"""Version 1 embedding input and the matching API canonical text format."""

from __future__ import annotations

from hashlib import sha256
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

# Explicit Unicode White_Space set shared with apps/api/src/embeddings/canonical-text.ts.
WHITESPACE = (
    "\t\n\v\f\r \x85\xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005"
    "\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000"
)


class EmbeddingInput(BaseModel):
    """Strict input record from the API JSONL transport."""

    model_config = ConfigDict(extra="forbid", strict=True)

    media_id: str = Field(alias="mediaId", min_length=1)
    media_type: Literal["MOVIE", "TV"] = Field(alias="mediaType")
    metadata_revision: int = Field(alias="metadataRevision", ge=0, le=2_147_483_647)
    provenance: Literal["TMDB", "UNKNOWN", "SYNTHETIC"]
    title: str
    original_title: str | None = Field(alias="originalTitle")
    year: int | None = Field(ge=-9_007_199_254_740_991, le=9_007_199_254_740_991)
    genres: list[str]
    cast: list[str]
    keywords: list[str]
    overview: str | None
    tagline: str | None


def _trim_list(values: list[str]) -> str:
    return ", ".join(trimmed for value in values if (trimmed := value.strip(WHITESPACE)))


def canonical_text(item: EmbeddingInput) -> str:
    fields = (
        ("TITLE", item.title),
        ("ORIGINAL_TITLE", item.original_title),
        (
            "FIRST_AIR_YEAR" if item.media_type == "TV" else "YEAR",
            str(item.year) if item.year is not None else None,
        ),
        ("GENRES", _trim_list(item.genres)),
        ("CAST", _trim_list(item.cast)),
        ("KEYWORDS", _trim_list(item.keywords)),
        ("OVERVIEW", item.overview),
        ("TAGLINE", item.tagline),
    )
    return " ".join(
        f"[{label}] {trimmed}"
        for label, value in fields
        if value is not None and (trimmed := value.strip(WHITESPACE))
    )


def content_hash(item: EmbeddingInput) -> str:
    return sha256(canonical_text(item).encode("utf-8")).hexdigest()


def has_usable_metadata(item: EmbeddingInput) -> bool:
    """Match PostgreSQL btrim(text), which removes only U+0020."""
    return bool(item.title.strip(" ") and item.overview is not None and item.overview.strip(" "))
