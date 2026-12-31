# CineSphere — Python ML Package

This directory contains offline and on-demand machine learning pipelines for CineSphere:

- `embeddings/`: Semantic vector generation (Sentence Transformers).
- `clustering/`: HDBSCAN density clustering on high-dimensional embeddings.
- `similarity/`: Precomputed cosine nearest-neighbour similarity matrices.
- `recommendations/`: Candidate scoring formula validation.
- `taste-profiling/`: Structured preference modeling and snapshot comparison.
- `scripts/project_catalogue.py`: stateless UMAP projection for visualization only. See [usage and extension rules](../docs/ARCHITECTURE.md#universe-projection).
- `scripts/`: CLI entrypoints for on-demand batch runs.
- `tests/`: Pytest suite for mathematical correctness and pipeline validation.

## Portfolio fixture

From the repository root, run `python -m ml.scripts.prepare_portfolio` with the existing ML environment. This writes a new gzip JSON file at `data/temp/portfolio-v1.json.gz` and refuses to overwrite it. Keep the bundle outside Git and the web root. No database, network, inference or Ollama access is required.

The script pairs the frozen benchmark snapshot with its original row-aligned MPNet model B cache. The manifest is tracked, but `ml/benchmark/embeddings/embeddings_model_b.npy` is local. A fresh checkout needs that exact cache (SHA-256 `560df0180d093f9f24ded96af19f90819c5e5eb1c9373b5c65fea87beba9ab1b`). Missing or changed inputs stop the export. Tests use isolated vectors. Keep the original cache and review any proposed replacement separately.

The `portfolio-v1` bundle uses an explicit list of typed TMDB keys and fresh deterministic demo IDs. It includes title, year, genres, keywords, overview, vector and benchmark text hash. The hash describes the snapshot serialization. Never import these rows as live generation history. Neighbours use cosine similarity within the subset. HDBSCAN (5/2) and the seeded UMAP projection share the same input digest. Coordinates use integer millionths. Unassigned points remain visible.

Five fictional favourites seed two unique similar picks each. These are static examples without personal ratings, activity logs or personalized scoring. For the planned rehearsal, NestJS should expose only reviewed display fields and retain TMDB attribution. The bundle itself includes internal vectors and must stay server-side.

## Local Setup

```bash
# From within ml/
python -m venv .venv

# Activate environment:
# Linux/macOS:
source .venv/bin/activate
# Windows (PowerShell):
.venv\Scripts\Activate.ps1

# Install development dependencies:
pip install -e ".[dev,ci]"

# Run tests:
pytest

# Run linter:
ruff check .
```
