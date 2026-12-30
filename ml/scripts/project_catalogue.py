"""Stateless, visualization-only projection of one versioned cluster inventory."""

import hashlib
import json
import sys
from pathlib import Path
from typing import BinaryIO, Literal, TextIO

import numpy as np
from pydantic import BaseModel, ConfigDict, Field

if __name__ == "__main__" and not __package__:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from ml.clustering.contracts import Item  # noqa: E402
from ml.embeddings.inference import MAX_LINE_BYTES, MODEL  # noqa: E402


class Header(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    version: Literal["umap-v1"]
    count: int = Field(ge=30, le=10000)
    modelName: str
    modelVersion: str
    inputSha256: str = Field(pattern=r"^[a-f0-9]{64}$")


class Point(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)
    x: int = Field(ge=-(2**31), lt=2**31)
    y: int = Field(ge=-(2**31), lt=2**31)
    anchor: bool


class Row(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    item: Item
    previous: Point | None


def run(source: BinaryIO, output: TextIO) -> None:
    remaining = 256 * 1024 * 1024

    def line() -> bytes:
        nonlocal remaining
        data = source.readline(MAX_LINE_BYTES + 1)
        remaining -= len(data)
        if remaining < 0 or len(data) > MAX_LINE_BYTES or not data.endswith(b"\n"):
            raise ValueError("Missing or oversized record")
        return data

    header = Header.model_validate_json(line())
    if (header.modelName, header.modelVersion) != (MODEL.model_id, MODEL.revision):
        raise ValueError("Wrong embedding model")
    rows = [Row.model_validate_json(line()) for _ in range(header.count)]
    if source.read(1):
        raise ValueError("Trailing input")
    rows.sort(key=lambda row: row.item.embeddingId)
    if (
        len({r.item.embeddingId for r in rows}) != header.count
        or len({(r.item.mediaType, r.item.mediaId) for r in rows}) != header.count
    ):
        raise ValueError("Duplicate input")
    digest = hashlib.sha256()
    for row in rows:
        digest.update(row.item.model_dump_json().encode() + b"\n")
    if digest.hexdigest() != header.inputSha256:
        raise ValueError("Cluster input changed")

    from umap import UMAP, __version__

    # Recreate the original fit in UUID order. Never deserialize a model from disk.
    anchors = [i for i, r in enumerate(rows) if r.previous and r.previous.anchor]
    new = [i for i, r in enumerate(rows) if r.previous is None]
    incremental = len(new) != header.count
    if not incremental:
        anchors = new
    if len(anchors) < 30 or not new:
        raise ValueError("Invalid extension")
    config = dict(
        n_components=2,
        n_neighbors=15,
        min_dist=0.1,
        metric="cosine",
        random_state=42,
        transform_seed=42,
        n_jobs=1,
        compatibility_layout=True,
    )
    model = UMAP(**config)
    vectors = np.asarray([r.item.embedding for r in rows], dtype=np.float32)
    fitted = model.fit_transform(vectors[anchors])
    if incremental:
        # Compare exactly at the persisted display precision, independent of JSON float parsing.
        prior = [[p.x, p.y] for r in rows if (p := r.previous) and p.anchor]
        if not np.array_equal(np.rint(fitted.astype(np.float64) * 1_000_000), prior):
            raise ValueError("Anchor drift")
        coords = model.transform(vectors[new])
    else:
        coords = fitted
    points = {
        i: Point(
            x=round(float(x) * 1_000_000), y=round(float(y) * 1_000_000), anchor=not incremental
        )
        for i, (x, y) in zip(new, coords, strict=True)
    }
    for i, row in enumerate(rows):
        point = row.previous or points[i]
        output.write(
            json.dumps(
                dict(embeddingId=str(row.item.embeddingId), **point.model_dump()), allow_nan=False
            )
            + "\n"
        )
    output.write(json.dumps(dict(**header.model_dump(), config=config, umap=__version__)) + "\n")
    output.flush()


if __name__ == "__main__":
    try:
        run(sys.stdin.buffer, sys.stdout)
    except Exception:
        print("PROJECTION_FAILED", file=sys.stderr)
        sys.exit(1)
