import io
import json
import subprocess
import sys
from collections import Counter
from pathlib import Path
from uuid import UUID

import numpy as np
import pytest
from ml.clustering.labels import describe, terms
from ml.embeddings.inference import MAX_LINE_BYTES, MODEL
from ml.scripts.cluster_catalogue import run


def test_labels_favour_broad_evidence_and_only_add_majority_genres():
    members = list(range(12))
    genres = [{"adventure"} if i < 7 else set() for i in range(30)]
    tags = [g.copy() for g in genres]
    for i in members:
        tags[i].update(terms(["Orbit", " orbit "]))
        if i < 2:
            tags[i].add("rare")
    totals = Counter(t for group in tags for t in group)
    name, evidence = describe(1, members, tags, totals, genres)
    assert name == "orbit / adventure"
    assert "orbit (12/12)" in evidence and "rare" not in evidence
    assert describe(1, members, tags, totals, [set() for _ in tags])[0] == "orbit"


def snapshot():
    header = dict(
        version="clustering-v1",
        modelName=MODEL.model_id,
        modelVersion=MODEL.revision,
        count=17,
        minClusterSize=5,
        minSamples=3,
    )
    rows = []
    for i in range(17):
        v = np.zeros(768)
        v[i // 8] = 1
        v[3] = (i % 8 - 3) * 0.001
        rows.append(
            dict(
                mediaType="MOVIE" if i % 2 else "TV",
                mediaId=str(UUID(int=i + 100)),
                embeddingId=str(UUID(int=i + 1)),
                metadataRevision=2,
                contentHash="a" * 64,
                title=f"private title {i}",
                genres=["Drama"],
                keywords=["Orbit", " orbit "] if i < 8 else ["Trial"] if i < 16 else [],
                embedding=(v / np.linalg.norm(v)).tolist(),
            )
        )
    return header, rows


def encode(header, rows):
    return b"".join(json.dumps(r).encode() + b"\n" for r in [header, *rows])


def execute(data):
    target = io.StringIO()
    run(io.BytesIO(data), target)
    return [json.loads(line) for line in target.getvalue().splitlines()]


def test_real_fit_and_order_independent_summary():
    header, rows = snapshot()
    result = execute(encode(header, rows))
    assert result == execute(encode(header, rows[::-1]))
    first, second, *assignments, summary = result
    assert [r["type"] for r in result] == ["cluster"] * 2 + ["assignment"] * 17 + ["summary"]
    assert [a["embeddingId"] for a in assignments] == [r["embeddingId"] for r in rows]
    assert [a["clusterId"] for a in assignments] == [1] * 8 + [2] * 8 + [None]
    assert all(
        0 <= a["strength"] <= 1 and a["noise"] == (a["clusterId"] is None) for a in assignments
    )
    assert summary["clusterCount"] == 2 and summary["noiseCount"] == 1
    assert summary["minSize"] == summary["medianSize"] == summary["maxSize"] == 8
    assert summary["config"] == header and len(summary["inputSha256"]) == 64
    for group, start, label in [(first, 0, "orbit"), (second, 8, "trial")]:
        assert group["size"] == 8 and group["label"] == label
        assert "8/8" in group["description"]
        ids = group["representativeIds"]
        assert len(set(ids)) == 5 and set(ids) <= {
            r["embeddingId"] for r in rows[start : start + 8]
        }
        assert ids[0] in [rows[start + j]["embeddingId"] for j in (3, 4)]
    rows[0]["metadataRevision"] += 1
    assert execute(encode(header, rows))[-1]["inputSha256"] != summary["inputSha256"]


def test_all_noise_and_insufficient_metadata():
    header, rows = snapshot()
    header["minClusterSize"] = 10
    *assignments, summary = execute(encode(header, rows))
    assert summary["noiseCount"] == 17 and summary["clusterCount"] == 0
    assert summary["medianSize"] is None
    assert all(a["noise"] and a["clusterId"] is None for a in assignments)
    header["minClusterSize"] = 5
    for r in rows:
        r["keywords"] = []
    assert execute(encode(header, rows))[0]["label"] == "drama"
    for r in rows:
        r["genres"] = []
    assert execute(encode(header, rows))[0]["label"] == "Cluster 1"


@pytest.mark.parametrize(
    "key,value",
    [
        ("embedding", None),
        ("embedding", [1.0] * 767),
        ("embedding", [0.0] * 768),
        ("embedding", [2.0] + [0.0] * 767),
        ("embedding", [float("inf")] + [0.0] * 767),
        ("embedding", [float("nan")] + [0.0] * 767),
        ("mediaType", "BOOK"),
        ("title", " "),
        ("metadataRevision", -1),
        ("contentHash", "bad"),
        ("extra", 1),
        ("embeddingId", str(UUID(int=2))),
        ("mediaId", str(UUID(int=102))),
    ],
)
def test_bad_input(key, value):
    header, rows = snapshot()
    rows[0][key] = value
    with pytest.raises(ValueError):
        execute(encode(header, rows))


@pytest.mark.parametrize(
    "key,value",
    [
        ("modelName", "wrong"),
        ("modelVersion", "other"),
        ("version", "v2"),
        ("count", 18),
        ("count", 16),
        ("count", 10001),
        ("minSamples", 0),
        ("minClusterSize", 1),
        ("minSamples", 18),
        ("minClusterSize", 18),
    ],
)
def test_bad_header(key, value):
    header, rows = snapshot()
    header[key] = value
    with pytest.raises(ValueError):
        execute(encode(header, rows))


def test_protocol():
    data = encode(*snapshot())
    for bad in (b"", b"{bad}\n", data[:-1], data + b"\n", b" " * MAX_LINE_BYTES + b"\n" + data):
        with pytest.raises(ValueError):
            execute(bad)


def test_cli():
    script = Path(__file__).resolve().parents[1] / "scripts" / "cluster_catalogue.py"
    data = encode(*snapshot())

    def invoke(payload):
        return subprocess.run(
            [sys.executable, "-B", str(script)],
            input=payload,
            capture_output=True,
            timeout=60,
            check=False,
        )

    success = invoke(data)
    assert success.returncode == 0
    assert [json.loads(line) for line in success.stdout.splitlines()] == execute(data)
    failure = invoke(data[:-1])
    assert failure.returncode != 0 and not failure.stdout
    assert failure.stderr.strip() == b"CLUSTERING_FAILED"
