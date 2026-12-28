"""Run stateless JSONL inference with the locally cached production model."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from uuid import UUID

if __name__ == "__main__" and not __package__:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from ml.embeddings.inference import (  # noqa: E402
    MAX_BATCH_SIZE,
    InputError,
    ModelError,
    generate_embeddings,
)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-id", required=True, type=UUID)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument(
        "--batch-size", required=True, type=int, choices=range(1, MAX_BATCH_SIZE + 1)
    )
    args = parser.parse_args(argv)
    try:
        generate_embeddings(args.input, args.output, args.batch_size, run_id=str(args.run_id))
    except InputError:
        print("INVALID_INPUT", file=sys.stderr)
        return 1
    except ModelError:
        print("MODEL_FAILURE", file=sys.stderr)
        return 1
    except OSError:
        print("TRANSPORT_FAILURE", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
