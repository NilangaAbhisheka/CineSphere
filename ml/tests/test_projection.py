import hashlib
import io
import json
from uuid import UUID

import numpy as np
import pytest
from ml.clustering.contracts import Item
from ml.embeddings.inference import MODEL
from ml.scripts.project_catalogue import run


def sample():
    rng = np.random.default_rng(5)
    rows = []
    for i in range(42):
        v = rng.normal(size=768) * 0.002
        v[i % 2] += 1
        rows.append(
            dict(
                item=dict(
                    embeddingId=str(UUID(int=i + 1)),
                    mediaType="MOVIE",
                    mediaId=str(UUID(int=i + 100)),
                    contentHash="a" * 64,
                    metadataRevision=0,
                    title="Fixture",
                    genres=[],
                    keywords=[],
                    embedding=(v / np.linalg.norm(v)).tolist(),
                ),
                previous=None,
            )
        )
    return rows


def project(rows, digest=None):
    h = hashlib.sha256()
    for r in sorted(rows, key=lambda r: r["item"]["embeddingId"]):
        h.update(Item.model_validate_json(json.dumps(r["item"])).model_dump_json().encode() + b"\n")
    header = dict(
        version="umap-v1",
        count=len(rows),
        modelName=MODEL.model_id,
        modelVersion=MODEL.revision,
        inputSha256=digest or h.hexdigest(),
    )
    source = io.BytesIO(b"".join(json.dumps(r).encode() + b"\n" for r in [header, *rows]))
    output = io.StringIO()
    run(source, output)
    return [json.loads(s) for s in output.getvalue().splitlines()]


def test_repeatable_fit_and_incremental_transform():
    rows = sample()
    first = project(rows[:40])
    assert first == project(rows[:40][::-1])
    assert first[-1]["config"]["metric"] == "cosine"
    coords = np.array([[p["x"], p["y"]] for p in first[:-1]])
    assert np.isfinite(coords).all()
    distances = np.linalg.norm(coords[:, None] - coords, axis=2)
    np.fill_diagonal(distances, np.inf)
    assert (distances.argmin(axis=1) % 2 == np.arange(40) % 2).mean() > 0.9
    for row, point in zip(rows[:40], first[:-1], strict=True):
        row["previous"] = {k: point[k] for k in ("x", "y", "anchor")}
    expanded = project(rows)
    assert expanded[:40] == first[:-1]
    assert len(expanded) == 43 and all(not r["anchor"] for r in expanded[40:-1])
    rows[0]["previous"]["x"] += 1
    with pytest.raises(ValueError, match="Anchor drift"):
        project(rows)


def test_invalid_inventory():
    rows = sample()
    with pytest.raises(ValueError, match="changed"):
        project(rows, "0" * 64)
    with pytest.raises(ValueError, match="Duplicate"):
        project([*rows, rows[0]])
    with pytest.raises(ValueError, match="oversized"):
        run(io.BytesIO(b"{}"), io.StringIO())
