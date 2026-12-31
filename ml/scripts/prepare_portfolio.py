"""Build a private, offline portfolio fixture from the frozen public catalogue snapshot."""

import gzip
import io
import json
from hashlib import sha256
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

import numpy as np
from ml.benchmark.scripts.embed_catalogue import get_embedding_path, load_cached_embeddings
from ml.benchmark.scripts.retrieve_candidates import rank_candidates_for_probe
from ml.benchmark.scripts.validate_fixture import (
    compute_sha256,
    load_fixture,
    validate_fixture_integrity,
)
from ml.clustering.contracts import Item, Snapshot
from ml.clustering.pipeline import cluster
from ml.embeddings.inference import MODEL
from ml.scripts.project_catalogue import Header, Row, run

# Public TMDB keys only. Keep the selection independent of any owner's library.
MOVIES = (
    157336,
    188927,
    13475,
    49047,
    54138,
    274870,
    62,
    286217,
    11,
    603,
    129,
    8392,
    916224,
    12429,
    4935,
    149871,
    354912,
    568124,
    14160,
    150540,
    120,
    121,
    122,
    49051,
    57158,
    122917,
    10140,
    411,
    671,
    1417,
    194,
    824,
    86837,
    2062,
    2841,
    59436,
    38,
    597,
    13,
    11216,
    98,
    1271,
    652,
    53182,
    346,
    89708,
    1667,
    425,
    329,
    135397,
    155,
    49026,
    414906,
    272,
    268,
    475557,
    559969,
    238,
    807,
    496243,
)
TV = (
    253,
    655,
    1855,
    580,
    67198,
    85949,
    75758,
    87917,
    58474,
    1044,
    35610,
    246,
    615,
    456,
    84773,
    1399,
    1891,
    46296,
    82596,
    60708,
    1396,
    60059,
    1398,
    1438,
    2288,
    21510,
    70523,
    124364,
    1920,
    95396,
    1400,
    1668,
    4589,
    48891,
    60573,
    1418,
)
CACHE_SHA256 = "560df0180d093f9f24ded96af19f90819c5e5eb1c9373b5c65fea87beba9ab1b"
OUTPUT = Path(__file__).resolve().parents[2] / "data/temp/portfolio-v1.json.gz"


def select(records: list[dict], vectors: np.ndarray) -> tuple[list[Item], list[dict]]:
    if vectors.shape != (len(records), MODEL.dim) or vectors.dtype != np.float32:
        raise ValueError("Unexpected vector inventory")
    keys = [("MOVIE", k) for k in MOVIES] + [("TV", k) for k in TV]
    positions = {(r["media_type"], r["tmdb_id"]): i for i, r in enumerate(records)}
    if (
        len(positions) != len(records)
        or len(set(keys)) != len(keys)
        or set(keys) - positions.keys()
    ):
        raise ValueError("Duplicate or missing catalogue keys")
    items, catalogue = [], []
    for kind, tmdb_id in keys:
        i = positions[kind, tmdb_id]
        r = records[i]
        if not r["overview"].strip() or not r["genres"]:
            raise ValueError("Incomplete catalogue metadata")
        media = uuid5(NAMESPACE_URL, f"cinesphere:portfolio:v1:{kind}:{tmdb_id}")
        digest = sha256(r["canonical_text"].encode()).hexdigest()
        item = Item(
            embeddingId=uuid5(media, MODEL.revision + digest),
            mediaId=media,
            mediaType=kind,
            metadataRevision=0,
            contentHash=digest,
            title=r["title"],
            genres=r["genres"],
            keywords=r["keywords"] or [],
            embedding=vectors[i].tolist(),
        )
        items.append(item)
        catalogue.append(
            dict(
                tmdbId=tmdb_id,
                year=r["year"],
                overview=r["overview"],
                **item.model_dump(mode="json"),
            )
        )
    return items, catalogue


def discovery(items: list[Item], catalogue: list[dict]) -> dict:
    # Invented favourites and a static "similar to" shelf, never personal batch history.
    keys = [{"media_type": r["mediaType"], "tmdb_id": r["tmdbId"]} for r in catalogue]
    vectors = np.asarray([i.embedding for i in items], dtype=np.float64)
    vectors /= np.linalg.norm(vectors, axis=1, keepdims=True)
    neighbours = {}
    for i, row in enumerate(catalogue):
        ranked = rank_candidates_for_probe(i, vectors, keys, top_k=20)
        neighbours[row["embeddingId"]] = [
            dict(embeddingId=catalogue[j]["embeddingId"], score=score, rank=rank)
            for rank, (j, score) in enumerate(ranked, 1)
        ]
    anchors = [("MOVIE", 157336), ("TV", 1396), ("MOVIE", 129), ("TV", 1400), ("MOVIE", 98)]
    ids = {(r["mediaType"], r["tmdbId"]): r["embeddingId"] for r in catalogue}
    favourites = [ids[key] for key in anchors]
    seen = set(favourites)
    picks = []
    for source in favourites:
        available = [n for n in neighbours[source] if n["embeddingId"] not in seen]
        for match in available[:2]:
            seen.add(match["embeddingId"])
            picks.append(dict(sourceId=source, embeddingId=match["embeddingId"]))
    return dict(neighbours=neighbours, fictionalFavourites=favourites, similarPicks=picks)


def build() -> dict:
    fixture = validate_fixture_integrity()
    if compute_sha256(get_embedding_path(MODEL.key)) != CACHE_SHA256:
        raise ValueError("Unexpected benchmark vector cache")
    items, catalogue = select(load_fixture(), load_cached_embeddings(MODEL.key))
    config = Snapshot(
        version="clustering-v1",
        modelName=MODEL.model_id,
        modelVersion=MODEL.revision,
        count=len(items),
        minClusterSize=5,
        minSamples=2,
    )
    *results, summary = cluster(config, items)
    header = Header(
        version="umap-v1",
        modelName=MODEL.model_id,
        modelVersion=MODEL.revision,
        count=len(items),
        inputSha256=summary["inputSha256"],
    )
    rows = [
        header.model_dump_json(),
        *(Row(item=i, previous=None).model_dump_json() for i in items),
    ]
    output = io.StringIO()
    run(io.BytesIO(("\n".join(rows) + "\n").encode()), output)
    *points, projection = map(json.loads, output.getvalue().splitlines())
    return dict(
        version="portfolio-v1",
        fixtureSha256=fixture,
        cacheSha256=CACHE_SHA256,
        catalogue=catalogue,
        clustering=summary,
        clusters=[r for r in results if r["type"] == "cluster"],
        assignments=[r for r in results if r["type"] == "assignment"],
        projection=projection,
        points=points,
        **discovery(items, catalogue),
    )


def export(bundle: dict, path: Path) -> None:
    data = json.dumps(bundle, allow_nan=False, sort_keys=True, separators=(",", ":")).encode()
    compressed = gzip.compress(data, mtime=0)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as stream:
        stream.write(compressed)
    print(f"{len(bundle['catalogue'])} titles, SHA-256 {compute_sha256(path)}")


if __name__ == "__main__":
    export(build(), OUTPUT)
