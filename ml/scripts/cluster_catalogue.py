"""Read one clustering-v1 header and exactly count JSONL items from stdin."""

import json
import sys
from pathlib import Path
from typing import BinaryIO, TextIO

if __name__ == "__main__" and not __package__:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from ml.clustering.contracts import Item, Snapshot  # noqa: E402
from ml.clustering.pipeline import cluster  # noqa: E402
from ml.embeddings.inference import MAX_LINE_BYTES  # noqa: E402


def run(source: BinaryIO, output: TextIO) -> None:
    remaining = 256 * 1024 * 1024

    def line() -> bytes:
        nonlocal remaining
        data = source.readline(MAX_LINE_BYTES + 1)
        remaining -= len(data)
        if remaining < 0 or len(data) > MAX_LINE_BYTES or not data.endswith(b"\n"):
            raise ValueError("Missing or oversized record")
        return data

    config = Snapshot.model_validate_json(line())
    items = [Item.model_validate_json(line()) for _ in range(config.count)]
    if source.read(1):
        raise ValueError("Trailing input")
    for record in cluster(config, items):
        output.write(json.dumps(record, allow_nan=False, separators=(",", ":")) + "\n")
    output.flush()


if __name__ == "__main__":
    try:
        run(sys.stdin.buffer, sys.stdout)
    except Exception:
        print("CLUSTERING_FAILED", file=sys.stderr)
        sys.exit(1)
