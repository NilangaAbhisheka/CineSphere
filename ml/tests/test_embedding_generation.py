"""Cross-language contract and stateless JSONL runner coverage."""

import hashlib
import json
import subprocess
import sys
from pathlib import Path

import pytest
from ml.benchmark.scripts.config import MODELS
from ml.embeddings.canonical import (
    EmbeddingInput,
    canonical_text,
    content_hash,
    has_usable_metadata,
)
from ml.embeddings.inference import generate_embeddings, load_encoder
from ml.scripts.generate_embeddings import main

FIXTURES = json.loads(
    Path(__file__).with_name("fixtures").joinpath("embedding-canonical.json").read_text("utf-8")
)
RUN_ID = "21fb130e-72cf-4faa-8ff1-b38f4ec9b0e1"
DIMENSION = 768
UNIT_VECTOR = [1.0] + [0.0] * (DIMENSION - 1)


@pytest.mark.parametrize("fixture", FIXTURES, ids=[case["input"]["mediaId"] for case in FIXTURES])
def test_contract_parity(fixture):
    item = EmbeddingInput.model_validate(fixture["input"])
    expected = fixture["text"]
    assert canonical_text(item) == expected
    assert content_hash(item) == hashlib.sha256(expected.encode("utf-8")).hexdigest()
    assert has_usable_metadata(item) == fixture["usable"]


def test_runner_preserves_order_and_reports_item_eligibility(tmp_path):
    source = tmp_path / "input.jsonl"
    output = tmp_path / "output.jsonl"
    records = [case["input"] for case in FIXTURES]
    records[1] = {**records[1], "provenance": "UNKNOWN"}
    source.write_text("".join(json.dumps(item) + "\n" for item in records), encoding="utf-8")
    seen_batches = []

    def encode(texts):
        seen_batches.append(texts)
        return [UNIT_VECTOR for _ in texts]

    generate_embeddings(source, output, 2, encode, run_id=RUN_ID)
    results = [json.loads(line) for line in output.read_text("utf-8").splitlines()]
    assert all(result["runId"] == RUN_ID for result in results)
    assert seen_batches == [[FIXTURES[0]["text"]], [""]]
    assert [result["mediaId"] for result in results] == [record["mediaId"] for record in records]
    assert [result["status"] for result in results] == [
        "COMPLETED",
        "FAILED",
        "FAILED",
        "COMPLETED",
    ]
    assert [result["error"] for result in results] == [
        None,
        "INELIGIBLE_PROVENANCE",
        "INSUFFICIENT_METADATA",
        None,
    ]
    completed = results[0]
    assert completed["embedding"] == UNIT_VECTOR
    assert completed["modelName"] == "sentence-transformers/all-mpnet-base-v2"
    assert completed["modelVersion"] == "9a3225965996d404b775526de6dbfe85d3368642"
    assert completed["dimension"] == DIMENSION
    assert completed["metadataRevision"] == 3
    assert (
        completed["contentHash"] == hashlib.sha256(FIXTURES[0]["text"].encode("utf-8")).hexdigest()
    )
    assert completed["generatedAt"].endswith("Z")


@pytest.mark.parametrize(
    "invalid",
    [
        [1.0],
        [0.0] * DIMENSION,
        [float("nan")] * DIMENSION,
        [float("inf")] * DIMENSION,
        [True] + [0.0] * (DIMENSION - 1),
    ],
)
def test_runner_rejects_only_the_invalid_vector(tmp_path, invalid):
    source = tmp_path / "input.jsonl"
    output = tmp_path / "output.jsonl"
    source.write_text(
        "".join(json.dumps(case["input"]) + "\n" for case in FIXTURES[:2]), encoding="utf-8"
    )
    generate_embeddings(source, output, 2, lambda _: [invalid, UNIT_VECTOR], run_id=RUN_ID)
    failed, completed = [json.loads(line) for line in output.read_text("utf-8").splitlines()]
    assert (failed["status"], failed["error"], failed["embedding"]) == (
        "FAILED",
        "INVALID_VECTOR",
        None,
    )
    assert completed["status"] == "COMPLETED"


@pytest.mark.parametrize(
    "invalid",
    [b"{broken\n", b"{}\n", b"\xff\n", b" " * (1024 * 1024 + 1)],
    ids=["invalid-json", "invalid-contract", "invalid-utf8", "oversize"],
)
def test_malformed_transport_exits_nonzero(tmp_path, invalid, capsys):
    source = tmp_path / "input.jsonl"
    output = tmp_path / "output.jsonl"
    source.write_bytes(invalid)
    assert (
        main(
            [
                "--run-id",
                RUN_ID,
                "--input",
                str(source),
                "--output",
                str(output),
                "--batch-size",
                "2",
            ]
        )
        != 0
    )
    assert "INVALID_INPUT" in capsys.readouterr().err


def test_cli_refuses_existing_output(tmp_path):
    output = tmp_path / "output.jsonl"
    output.write_text("keep", encoding="utf-8")
    source = tmp_path / "input.jsonl"
    source.write_text(json.dumps(FIXTURES[0]["input"]), encoding="utf-8")
    cli = Path(__file__).resolve().parents[1] / "scripts" / "generate_embeddings.py"
    result = subprocess.run(
        [
            sys.executable,
            str(cli),
            "--run-id",
            RUN_ID,
            "--input",
            str(source),
            "--output",
            str(output),
            "--batch-size",
            "1",
        ],
        capture_output=True,
        check=False,
    )
    assert result.returncode != 0
    assert output.read_text("utf-8") == "keep"


def test_cli_aborts_on_model_failure(tmp_path, monkeypatch, capsys):
    source = tmp_path / "input.jsonl"
    output = tmp_path / "output.jsonl"
    source.write_text(json.dumps(FIXTURES[0]["input"]), encoding="utf-8")

    def fail_loader():
        raise RuntimeError("private debug information")

    monkeypatch.setattr("ml.embeddings.inference.load_encoder", fail_loader)
    assert (
        main(
            [
                "--run-id",
                RUN_ID,
                "--input",
                str(source),
                "--output",
                str(output),
                "--batch-size",
                "1",
            ]
        )
        != 0
    )
    assert capsys.readouterr().err.strip() == "MODEL_FAILURE"


def test_load_encoder_pins_offline_cpu_and_truncation(monkeypatch):
    from types import SimpleNamespace

    settings = {}

    class Model:
        tokenizer = SimpleNamespace(truncation_side="left")
        max_seq_length = None

        def __init__(self, model_id, **kwargs):
            settings.update(model_id=model_id, **kwargs)

        def get_sentence_embedding_dimension(self):
            return DIMENSION

        def encode(self, texts, **kwargs):
            assert self.tokenizer.truncation_side == "right"
            assert self.max_seq_length == 384
            assert kwargs["normalize_embeddings"] is True
            return [UNIT_VECTOR for _ in texts]

    torch = SimpleNamespace(
        manual_seed=lambda value: settings.update(seed=value),
        set_num_threads=lambda value: settings.update(threads=value),
        use_deterministic_algorithms=lambda value: settings.update(deterministic=value),
    )
    monkeypatch.setitem(sys.modules, "torch", torch)
    monkeypatch.setitem(
        sys.modules, "sentence_transformers", SimpleNamespace(SentenceTransformer=Model)
    )
    assert load_encoder()(["test"]) == [UNIT_VECTOR]
    assert settings == {
        "model_id": MODELS["model_b"].model_id,
        "revision": "9a3225965996d404b775526de6dbfe85d3368642",
        "device": "cpu",
        "local_files_only": True,
        "seed": 42,
        "threads": 4,
        "deterministic": True,
    }
