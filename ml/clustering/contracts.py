"""Validated, versioned snapshot supplied by the catalogue owner."""

import math
from typing import Literal
from uuid import UUID

from ml.embeddings.inference import MODEL, NORM_TOLERANCE
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class Snapshot(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    version: Literal["clustering-v1"]
    modelName: str
    modelVersion: str
    count: int = Field(ge=2, le=10000)
    minClusterSize: int = Field(ge=2)
    minSamples: int = Field(ge=1)

    @model_validator(mode="after")
    def validate_snapshot(self):
        if (self.modelName, self.modelVersion) != (MODEL.model_id, MODEL.revision):
            raise ValueError("Wrong embedding model")
        if max(self.minClusterSize, self.minSamples) > self.count:
            raise ValueError("Insufficient inventory")
        return self


class Item(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", allow_inf_nan=False)

    embeddingId: UUID
    mediaType: Literal["MOVIE", "TV"]
    mediaId: UUID
    metadataRevision: int = Field(ge=0)
    contentHash: str = Field(pattern=r"^[a-f0-9]{64}$")
    title: str
    genres: list[str]
    keywords: list[str]
    embedding: list[float] = Field(min_length=MODEL.dim, max_length=MODEL.dim)

    @field_validator("title")
    @classmethod
    def usable(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Missing title")
        return value

    @field_validator("embedding")
    @classmethod
    def unit(cls, value: list[float]) -> list[float]:
        if abs(math.hypot(*value) - 1) > NORM_TOLERANCE:
            raise ValueError("Invalid norm")
        return value
