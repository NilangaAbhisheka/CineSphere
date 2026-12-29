"""Derive separate taste vectors from a snapshot of current title embeddings."""

from __future__ import annotations

import math
from collections.abc import Iterable
from typing import Literal
from uuid import UUID

import numpy as np
from ml.embeddings.inference import MODEL, NORM_TOLERANCE
from pydantic import BaseModel, ConfigDict, Field, field_validator


class PreferenceInput(BaseModel):
    """One resolved library or feedback record per eligible movie or show."""

    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)

    media_type: Literal["MOVIE", "TV"] = Field(alias="mediaType")
    media_id: UUID = Field(alias="mediaId")
    rating: float | None = Field(ge=1, le=10, multiple_of=0.5)
    feedback: (
        Literal[
            "interested",
            "not_interested",
            "already_watched",
            "not_my_type",
            "watched_and_loved",
            "watched_and_disappointed",
        ]
        | None
    ) = None
    embedding: list[float] = Field(min_length=MODEL.dim, max_length=MODEL.dim)

    @field_validator("embedding")
    @classmethod
    def unit_vector(cls, vector: list[float]) -> list[float]:
        if abs(math.hypot(*vector) - 1) > NORM_TOLERANCE:
            raise ValueError("Expected a unit embedding")
        return vector

    def weight(self) -> float:
        """Status alone, including DROPPED, supplies no evidence of taste."""
        if self.rating is not None:
            if self.rating >= 7:
                return self.rating
            if self.rating <= 4:
                return -(11 - self.rating)
            return 0
        # Intent and prior viewing are distinct from an explicit taste judgment.
        return {
            "watched_and_loved": 10,
            "watched_and_disappointed": -10,
            "not_my_type": -7,
        }.get(self.feedback or "", 0)


class PreferenceSignals(BaseModel):
    positive: list[float] | None
    negative: list[float] | None
    positive_count: int
    negative_count: int
    neutral_count: int


def derive_signals(records: Iterable[PreferenceInput]) -> PreferenceSignals:
    """Rebuild from the current snapshot so edits and deletions leave no residue."""
    seen: set[tuple[str, UUID]] = set()
    sums = np.zeros((2, MODEL.dim), dtype=np.float64)
    weights = [0.0, 0.0]
    counts = [0, 0]
    for record in records:
        key = (record.media_type, record.media_id)
        if key in seen:
            raise ValueError("Duplicate preference input")
        seen.add(key)
        weight = record.weight()
        if weight == 0:
            continue
        side = 0 if weight > 0 else 1
        sums[side] += abs(weight) * np.asarray(record.embedding)
        weights[side] += abs(weight)
        counts[side] += 1

    def mean(side: int) -> list[float] | None:
        # Zero vectors have no cosine direction, even when evidence cancels exactly.
        if not weights[side] or not sums[side].any():
            return None
        return (sums[side] / weights[side]).tolist()

    return PreferenceSignals(
        positive=mean(0),
        negative=mean(1),
        positive_count=counts[0],
        negative_count=counts[1],
        neutral_count=len(seen) - sum(counts),
    )
