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

    # Require repeat evidence and prefer terms enriched over the whole inventory.
    def weight(term: str) -> float:
        return counts[term] * math.log(len(tags) / totals[term])

    selected = sorted(
        (t for t, n in counts.items() if n >= 2 and n * len(tags) > totals[t] * len(members)),
        key=lambda t: (-weight(t), -counts[t], t),
    )[:3]
    if not selected:
        counts = Counter(term for i in members for term in genres[i])
        selected = sorted((t for t, n in counts.items() if n >= 2), key=lambda t: (-counts[t], t))[
            :2
        ]
    if not selected:
        return f"Cluster {number}", f"{len(members)} titles without repeated descriptive tags."
    label = " / ".join(selected[:2])
    evidence = ", ".join(f"{t} ({counts[t]}/{len(members)})" for t in selected)
    return label, f"Shared catalogue terms include {evidence}."
