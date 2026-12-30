"""Describe clusters using distinct titles supporting each catalogue term."""

import math
from collections import Counter


def terms(values: list[str]) -> set[str]:
    return {" ".join(value.casefold().split()) for value in values if value.strip()}


def describe(
    number: int,
    members: list[int],
    tags: list[set[str]],
    totals: Counter[str],
    genres: list[set[str]],
) -> tuple[str, str]:
    counts = Counter(term for i in members for term in tags[i])

    # Temper rarity so an obscure tag on a few titles cannot dominate a broad theme.
    def weight(term: str) -> float:
        return counts[term] * math.sqrt(math.log(len(tags) / totals[term]))

    minimum = max(2, math.ceil(len(members) / 4))
    selected = sorted(
        (t for t, n in counts.items() if n >= minimum and n * len(tags) > totals[t] * len(members)),
        key=lambda t: (-weight(t), -counts[t], t),
    )[:3]
    if not selected:
        counts = Counter(term for i in members for term in genres[i])
        selected = sorted(
            (t for t, n in counts.items() if n >= minimum), key=lambda t: (-counts[t], t)
        )[:2]
    if not selected:
        return f"Cluster {number}", f"{len(members)} titles without sufficiently supported tags."
    # Keep secondary evidence in the description. Only add a common genre to the name.
    genre_counts = Counter(term for i in members for term in genres[i])
    secondary = next((t for t in selected[1:] if genre_counts[t] * 2 >= len(members)), None)
    label = selected[0] if secondary is None else f"{selected[0]} / {secondary}"
    evidence = ", ".join(f"{t} ({counts[t]}/{len(members)})" for t in selected)
    return label, f"Shared catalogue terms include {evidence}."
