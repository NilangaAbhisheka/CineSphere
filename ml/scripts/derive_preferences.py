"""Read a private JSONL snapshot on stdin and emit one preference result."""

from __future__ import annotations

import sys
from collections.abc import Iterator
from pathlib import Path
from typing import BinaryIO

if __name__ == "__main__" and not __package__:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from ml.embeddings.inference import MAX_LINE_BYTES  # noqa: E402
from ml.recommendations.preference_signals import PreferenceInput, derive_signals  # noqa: E402


def read_snapshot(source: BinaryIO) -> Iterator[PreferenceInput]:
    while line := source.readline(MAX_LINE_BYTES + 1):
        if len(line) > MAX_LINE_BYTES:
            raise ValueError("Record too large")
        yield PreferenceInput.model_validate_json(line)


def main() -> int:
    try:
        signals = derive_signals(read_snapshot(sys.stdin.buffer))
        print(signals.model_dump_json())
    except (ValueError, OSError):
        print("PREFERENCE_INPUT_OR_TRANSPORT_ERROR", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
