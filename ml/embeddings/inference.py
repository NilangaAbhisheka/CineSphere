"""Bounded JSONL embedding inference with the accepted offline CPU model."""

from __future__ import annotations

import json
import math
from collections.abc import Callable, Iterator, Sequence
from datetime import UTC, datetime
from hashlib import sha256
from itertools import islice
from pathlib import Path
from typing import BinaryIO, Literal, TypedDict

from ml.benchmark.scripts.config import CPU_THREADS, MODELS, RANDOM_SEED
from ml.embeddings.canonical import EmbeddingInput, canonical_text, has_usable_metadata

MODEL = MODELS["model_b"]
MAX_LINE_BYTES = 1024 * 1024
MAX_BATCH_SIZE = 32
NORM_TOLERANCE = 0.001
Encoder = Callable[[list[str]], Sequence[Sequence[float]]]


class InputError(ValueError):
    """Malformed JSONL or embedding input contract."""


class ModelError(RuntimeError):
    """Unavailable or incompatible model, or failed batch inference."""


class EmbeddingOutput(TypedDict):
    runId: str
    mediaId: str
    mediaType: Literal["MOVIE", "TV"]
    metadataRevision: int
    contentHash: str
    modelName: str
    modelVersion: str
    dimension: int
    generatedAt: str
    status: Literal["COMPLETED", "FAILED"]
    embedding: Sequence[float] | None
    error: str | None


def load_encoder() -> Encoder:
    import numpy as np
    import torch
    from sentence_transformers import SentenceTransformer

    np.random.seed(RANDOM_SEED)
    torch.manual_seed(RANDOM_SEED)
    torch.set_num_threads(CPU_THREADS)
    torch.use_deterministic_algorithms(True)
    model = SentenceTransformer(
        MODEL.model_id,
        revision=MODEL.revision,
        device="cpu",
        local_files_only=True,
    )
    model.max_seq_length = MODEL.max_seq_length
    model.tokenizer.truncation_side = "right"
    if (
        model.get_sentence_embedding_dimension() != MODEL.dim
        or model.max_seq_length != MODEL.max_seq_length
        or model.tokenizer.truncation_side != "right"
    ):
        raise ModelError("MODEL_CONFIGURATION_MISMATCH")

    def encode(texts: list[str]) -> Sequence[Sequence[float]]:
        matrix = model.encode(
            texts,
            batch_size=len(texts),
            normalize_embeddings=True,
            show_progress_bar=False,
            convert_to_numpy=True,
        )
        return np.asarray(matrix).tolist()

    return encode


def _unique_fields(pairs: list[tuple[str, object]]) -> dict[str, object]:
    fields: dict[str, object] = {}
    for key, value in pairs:
        if key in fields:
            raise InputError("DUPLICATE_INPUT_FIELD")
        fields[key] = value
    return fields


def _read_records(source: BinaryIO) -> Iterator[EmbeddingInput]:
    while line := source.readline(MAX_LINE_BYTES + 1):
        if len(line) > MAX_LINE_BYTES:
            raise InputError("INPUT_LINE_TOO_LONG")
        try:
            record = EmbeddingInput.model_validate(
                json.loads(line.decode("utf-8"), object_pairs_hook=_unique_fields)
            )
            # Reject lone surrogates from JSON escapes before hashing or writing any result.
            record.model_dump_json()
        except (ValueError, RecursionError) as exc:
            raise InputError("INVALID_INPUT") from exc
        yield record


def _valid_vector(vector: Sequence[float]) -> bool:
    return (
        isinstance(vector, (list, tuple))
        and len(vector) == MODEL.dim
        and all(type(value) in (int, float) and math.isfinite(value) for value in vector)
        and abs(math.hypot(*vector) - 1) <= NORM_TOLERANCE
    )


def _ineligibility(item: EmbeddingInput) -> str | None:
    if item.provenance != "TMDB":
        return "INELIGIBLE_PROVENANCE"
    if not has_usable_metadata(item):
        return "INSUFFICIENT_METADATA"
    return None


def generate_embeddings(
    input_path: Path,
    output_path: Path,
    batch_size: int,
    encoder: Encoder | None = None,
    *,
    run_id: str,
) -> None:
    if not 1 <= batch_size <= MAX_BATCH_SIZE:
        raise ValueError("INVALID_BATCH_SIZE")
    with input_path.open("rb") as source, output_path.open("x", encoding="utf-8") as output:
        records = _read_records(source)
        while batch := list(islice(records, batch_size)):
            texts = [canonical_text(item) for item in batch]
            errors = [_ineligibility(item) for item in batch]
            eligible = [text for text, error in zip(texts, errors, strict=True) if error is None]
            vectors: Iterator[Sequence[float]] = iter(())
            if eligible:
                try:
                    if encoder is None:
                        encoder = load_encoder()
                    encoded = encoder(eligible)
                    if len(encoded) != len(eligible):
                        raise ModelError("VECTOR_COUNT_MISMATCH")
                    vectors = iter(encoded)
                except Exception as exc:
                    raise ModelError("MODEL_FAILURE") from exc
            for item, text, error in zip(batch, texts, errors, strict=True):
                vector = None if error is not None else next(vectors)
                if error is None and (vector is None or not _valid_vector(vector)):
                    vector = None
                    error = "INVALID_VECTOR"
                result: EmbeddingOutput = {
                    "runId": run_id,
                    "mediaId": item.media_id,
                    "mediaType": item.media_type,
                    "metadataRevision": item.metadata_revision,
                    "contentHash": sha256(text.encode("utf-8")).hexdigest(),
                    "modelName": MODEL.model_id,
                    "modelVersion": MODEL.revision,
                    "dimension": MODEL.dim,
                    "generatedAt": datetime.now(UTC)
                    .isoformat(timespec="milliseconds")
                    .replace("+00:00", "Z"),
                    "status": "COMPLETED" if error is None else "FAILED",
                    "embedding": vector,
                    "error": error,
                }
                output.write(json.dumps(result, allow_nan=False, separators=(",", ":")) + "\n")
