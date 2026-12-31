"""Portfolio export uses frozen public metadata and isolated test vectors only."""

import gzip
import json
from pathlib import Path

import numpy as np
import pytest
from ml.scripts import prepare_portfolio as demo


def vectors(count: int) -> np.ndarray:
    data = np.random.default_rng(7).normal(size=(count, 768)).astype(np.float32)
    return data / np.linalg.norm(data, axis=1, keepdims=True)


def test_fixture_export(monkeypatch, tmp_path):
    records = demo.load_fixture()
    for r in records:
        r["notes"] = "PRIVATE_MARKER"
        r["userId"] = "PRIVATE_MARKER"
    matrix = vectors(len(records))
    monkeypatch.setattr(demo, "load_fixture", lambda: records)
    monkeypatch.setattr(demo, "load_cached_embeddings", lambda key: matrix)
    monkeypatch.setattr(demo, "get_embedding_path", lambda key: Path(__file__))
    monkeypatch.setattr(demo, "CACHE_SHA256", demo.compute_sha256(Path(__file__)))
    bundle = demo.build()
    path = tmp_path / "demo.json.gz"
    demo.export(bundle, path)
    with pytest.raises(FileExistsError):
        demo.export(bundle, path)
    raw = gzip.decompress(path.read_bytes())
    assert b"PRIVATE_MARKER" not in raw
    result = json.loads(raw)
    rows = result["catalogue"]
    assert len(rows) == 96
    assert sum(r["mediaType"] == "TV" for r in rows) == 36
    assert all(
        set(r)
        == {
            "tmdbId",
            "year",
            "overview",
            "embedding",
            "embeddingId",
            "mediaId",
            "mediaType",
            "title",
            "genres",
            "keywords",
            "metadataRevision",
            "contentHash",
        }
        for r in rows
    )
    ids = {r["embeddingId"] for r in rows}
    assert len(ids) == len({r["mediaId"] for r in rows}) == 96
    assert result["projection"]["inputSha256"] == result["clustering"]["inputSha256"]
    for field in ("assignments", "points"):
        assert len(result[field]) == len(ids)
        assert {r["embeddingId"] for r in result[field]} == ids
    assert set(result["neighbours"]) == ids
    for source, neighbours in result["neighbours"].items():
        assert [n["rank"] for n in neighbours] == list(range(1, 21))
        targets = {n["embeddingId"] for n in neighbours}
        assert len(targets) == 20 and targets <= ids - {source}
        scores = [n["score"] for n in neighbours]
        assert scores == sorted(scores, reverse=True)
    favourites = set(result["fictionalFavourites"])
    assert len(favourites) == 5 and favourites <= ids
    picks = result["similarPicks"]
    assert len(picks) == len({p["embeddingId"] for p in picks}) == 10
    for p in picks:
        assert p["sourceId"] in favourites and p["embeddingId"] not in favourites
        assert p["embeddingId"] in {n["embeddingId"] for n in result["neighbours"][p["sourceId"]]}


def test_unapproved_cache_rejected(monkeypatch):
    monkeypatch.setattr(demo, "compute_sha256", lambda path: "0" * 64)
    with pytest.raises(ValueError, match="Unexpected benchmark"):
        demo.build()


def test_invalid_inputs_and_stable_identity():
    records = demo.load_fixture()
    data = vectors(len(records))
    items, _ = demo.select(records, data)
    reordered, _ = demo.select(records[::-1], data[::-1])
    assert items == reordered
    with pytest.raises(ValueError, match="inventory"):
        demo.select(records, data[:, :767])
    with pytest.raises(ValueError, match="Duplicate"):
        demo.select(records + [records[0]], vectors(len(records) + 1))
    first = next(
        i
        for i, r in enumerate(records)
        if r["media_type"] == "MOVIE" and r["tmdb_id"] == demo.MOVIES[0]
    )
    data[first] = 0
    with pytest.raises(ValueError, match="norm"):
        demo.select(records, data)
    with pytest.raises(ValueError, match="missing"):
        demo.select(records[:first] + records[first + 1 :], np.delete(data, first, axis=0))
