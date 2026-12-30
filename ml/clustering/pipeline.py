"""One global fit over the original embedding dimensions."""

import hashlib
from collections import Counter
from collections.abc import Iterator
from statistics import median

import numpy as np
import sklearn
from ml.clustering.contracts import Item, Snapshot
from ml.clustering.labels import describe, terms
from sklearn.cluster import HDBSCAN


def cluster(config: Snapshot, items: list[Item]) -> Iterator[dict]:
    n = config.count
    if len(items) != n or len({r.embeddingId for r in items}) != n:
        raise ValueError("Incomplete or duplicate embedding inventory")
    if len({(r.mediaType, r.mediaId) for r in items}) != n:
        raise ValueError("Duplicate title identity")
    rows = sorted(items, key=lambda r: r.embeddingId)
    digest = hashlib.sha256()
    for row in rows:
        digest.update(row.model_dump_json().encode() + b"\n")
    vectors = np.asarray([r.embedding for r in rows], dtype=np.float64)
    fit = HDBSCAN(
        min_cluster_size=config.minClusterSize,
        min_samples=config.minSamples,
        metric="euclidean",
        cluster_selection_method="eom",
        copy=True,
        n_jobs=1,
    ).fit(vectors)
    strengths = fit.probabilities_
    if not np.all((strengths >= 0) & (strengths <= 1)) or np.any(fit.labels_ < -1):
        raise ValueError("Invalid clustering result")

    # Number clusters by their smallest embedding UUID, independent of estimator labels.
    groups: dict[int, list[int]] = {}
    for i, raw in enumerate(fit.labels_):
        if raw >= 0:
            groups.setdefault(int(raw), []).append(i)
    sizes = [len(group) for group in groups.values()]
    if sizes and min(sizes) < config.minClusterSize:
        raise ValueError("Undersized cluster")
    genres = [terms(r.genres) for r in rows]
    tags = [terms(r.keywords) | g for r, g in zip(rows, genres, strict=True)]
    totals = Counter(term for group in tags for term in group)
    assignments: list[int | None] = [None] * n
    for number, members in enumerate(groups.values(), 1):
        for index in members:
            assignments[index] = number
        sample = vectors[members]
        sample /= np.linalg.norm(sample, axis=1, keepdims=True)
        center = sample.mean(axis=0)
        # Dot products with the mean preserve normalized centroid ordering.
        order = np.argsort(-(sample @ center), kind="stable")[:5]
        label, description = describe(number, members, tags, totals, genres)
        yield dict(
            type="cluster",
            clusterId=number,
            size=len(members),
            label=label,
            description=description,
            representativeIds=[str(rows[members[i]].embeddingId) for i in order],
        )
    for row, group, strength in zip(rows, assignments, strengths, strict=True):
        yield dict(
            type="assignment",
            embeddingId=str(row.embeddingId),
            clusterId=group,
            noise=group is None,
            strength=float(strength),
        )
    yield dict(
        type="summary",
        config=config.model_dump(),
        inputSha256=digest.hexdigest(),
        sklearnVersion=sklearn.__version__,
        numpyVersion=np.__version__,
        metric="euclidean",
        selection="eom",
        clusterCount=len(sizes),
        noiseCount=n - sum(sizes),
        minSize=min(sizes, default=None),
        medianSize=median(sizes) if sizes else None,
        maxSize=max(sizes, default=None),
    )
