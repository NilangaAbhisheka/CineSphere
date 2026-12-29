"""Offline preference tests with synthetic unit vectors only."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from uuid import UUID

import pytest
from ml.recommendations.preference_signals import PreferenceInput, derive_signals
from pydantic import ValidationError

X = [1.0, 0.0] + [0.0] * 766
Y = [0.0, 1.0] + [0.0] * 766


def item(index: int = 1, **overrides: object) -> PreferenceInput:
    return PreferenceInput.model_validate(
        {
            "mediaId": UUID(int=index),
            "mediaType": "MOVIE",
            "rating": None,
            "embedding": X,
            **overrides,
        }
    )


@pytest.mark.parametrize(
    ("rating", "weight"),
    zip(
        [half / 2 for half in range(2, 21)],
        [-10, -9.5, -9, -8.5, -8, -7.5, -7, 0, 0, 0, 0, 0, 7, 7.5, 8, 8.5, 9, 9.5, 10],
        strict=True,
    ),
)
def test_rating_bands(rating: float, weight: float) -> None:
    assert item(rating=rating).weight() == weight


@pytest.mark.parametrize(
    ("feedback", "weight"),
    [
        (None, 0),
        ("already_watched", 0),
        ("interested", 0),
        ("not_interested", 0),
        ("not_my_type", -7),
        ("watched_and_loved", 10),
        ("watched_and_disappointed", -10),
    ],
)
def test_unrated_and_rating_precedence(feedback: str | None, weight: int) -> None:
    assert item(feedback=feedback).weight() == weight
    assert item(feedback=feedback, rating=6).weight() == 0
    assert item(feedback=feedback, rating=9).weight() == 9
    assert item(feedback=feedback, rating=2).weight() == -9


def test_weighted_means_preserve_both_directions_and_media_identity() -> None:
    result = derive_signals(
        [
            item(rating=10),
            item(2, rating=7, embedding=Y),
            item(mediaType="TV", rating=4),
            item(2, mediaType="TV", rating=1, embedding=Y),
            item(3),
        ]
    )
    assert result.positive == pytest.approx([10 / 17, 7 / 17] + [0.0] * 766)
    assert result.negative == pytest.approx([7 / 17, 10 / 17] + [0.0] * 766)
    assert (result.positive_count, result.negative_count, result.neutral_count) == (2, 2, 1)


def test_fresh_snapshot_removes_old_contributions() -> None:
    assert derive_signals([item(rating=8)]).positive == X
    edited = derive_signals([item(rating=2)])
    assert edited.positive is None and edited.negative == X
    unrated = derive_signals([item()])
    assert unrated.negative is None and unrated.neutral_count == 1
    empty = derive_signals([])
    assert empty.positive is empty.negative is None
    assert empty.positive_count == empty.negative_count == empty.neutral_count == 0


def test_cancelled_direction_is_unavailable() -> None:
    result = derive_signals([item(rating=8), item(2, rating=8, embedding=[-x for x in X])])
    assert result.positive_count == 2
    assert result.positive is None


@pytest.mark.parametrize(
    "invalid",
    [
        {"rating": 0.5},
        {"rating": 10.5},
        {"rating": 6.9},
        {"rating": True},
        {"embedding": X[:-1]},
        {"embedding": [0.0] * 768},
        {"embedding": [float("nan")] + X[1:]},
        {"embedding": [2.0] + X[1:]},
        {"feedback": "unknown"},
        {"notes": "private"},
    ],
)
def test_invalid_record_is_rejected(invalid: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        item(**invalid)


def test_jsonl_cli_is_atomic_and_redacts_invalid_input() -> None:
    script = Path(__file__).resolve().parents[1] / "scripts" / "derive_preferences.py"
    line = item(rating=9).model_dump_json(by_alias=True) + "\n"

    def run(data: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(script)], input=data, text=True, capture_output=True, timeout=15
        )

    valid = run(line)
    assert valid.returncode == 0 and valid.stderr == ""
    assert json.loads(valid.stdout)["positive"] == X
    for bad in [line, '{"notes":"private"}\n']:
        failed = run(line + bad)
        assert failed.returncode != 0
        assert failed.stdout == ""
        assert failed.stderr.strip() == "PREFERENCE_INPUT_OR_TRANSPORT_ERROR"
