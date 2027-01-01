# CineSphere

> A personal movie and television tracking, discovery, recommendation, and analytics platform.

---

## Overview

CineSphere is a personal entertainment intelligence platform built for one purpose: to give a single person deep, meaningful insight into their own viewing history and help them discover content that genuinely matches their taste.

It goes beyond a simple watchlist. CineSphere combines semantic embeddings, content-based machine learning, and an interactive visual map of the film landscape to surface recommendations that are explainable, personalized, and not dependent on what everyone else is watching.

This project is built as a serious Computer Science portfolio piece, demonstrating full-stack engineering, applied machine learning, and thoughtful system design across a production-quality codebase.

---

## Problem Statement

Existing streaming platforms and tracking tools share the same fundamental limitations:

- Recommendations are driven by aggregate popularity, not personal taste.
- Watch history is fragmented across multiple services with no unified view.
- No platform provides a semantic understanding of _why_ a viewer likes what they like.
- Personal analytics and taste evolution are unavailable or superficial.
- Data portability is limited or absent.

CineSphere addresses these problems for a single user who wants to own their entertainment data and receive genuinely personalized recommendations.

---

## Project Goals

1. Provide a unified personal library for tracking movies and TV shows across any source.
2. Build a recommendation engine grounded in semantic similarity and personal preference signals — not collaborative filtering or popularity alone.
3. Generate an evolving, structured model of the user's taste.
4. Render an interactive visual map of the semantic film landscape.
5. Keep all core functionality available locally without paid AI APIs.
6. Demonstrate production-quality engineering practices for portfolio purposes.

---

## Core Features

| Feature                | Description                                                            | Status                      |
| ---------------------- | ---------------------------------------------------------------------- | --------------------------- |
| **Dashboard**          | Activity overview, continue watching, recent activity, and quick picks | Implemented (Phase 3.6)     |
| **My Library**         | Track movies and TV shows with status, ratings, progress, and notes    | Implemented (Phase 3.5)     |
| **Discover**           | Search, browse trending content, apply mood and genre filters          | Implemented (Phase 2)       |
| **For You**            | Hybrid recommendation engine with diversity controls and explanations  | API and saved list UI       |
| **Taste Profile**      | Structured model of personal viewing preferences                       | Local API and UI            |
| **Taste Evolution**    | Snapshots of preference changes over time                              | Local API and UI            |
| **Movie Universe**     | Interactive 2D semantic map of movies powered by embeddings and PixiJS | Implemented (Phase 8)       |
| **Statistics**         | Personal viewing analytics, summary cards, and SVG charts              | Implemented (Phase 4.1–4.3) |
| **Import / Export**    | JSON and CSV data portability (Full-fidelity JSON & flat RFC 4180 CSV) | Implemented (Phase 4.4–4.5) |
| **Observability**      | `pipeline_runs` operational tracking for batch & import workflows      | Implemented (Pre-Stage 5.1) |
| **Power BI Analytics** | Operational dashboards over read-only PostgreSQL `reporting` views     | Planned (Post-Stage 5.4)    |
| **Local LLM**          | Optional conversational discovery via Ollama (local only)              | Planned (Phase 7)           |

---

## Technology Stack

| Area                      | Technology                              |
| ------------------------- | --------------------------------------- |
| Frontend                  | Next.js 14+ with TypeScript             |
| Styling                   | Tailwind CSS                            |
| Backend                   | NestJS with TypeScript                  |
| API                       | REST                                    |
| Database                  | PostgreSQL 16+                          |
| Vector search             | pgvector                                |
| ORM                       | Prisma                                  |
| Machine Learning          | Python 3.11+                            |
| Embeddings                | Sentence Transformers                   |
| ML utilities              | scikit-learn                            |
| Clustering                | HDBSCAN                                 |
| Dimensionality reduction  | UMAP                                    |
| Interactive visualization | PixiJS                                  |
| Movie metadata            | TMDB API                                |
| Local LLM                 | Ollama (optional)                       |
| Frontend testing          | Playwright, Jest, React Testing Library |
| Backend testing           | Jest                                    |
| Python testing            | Pytest                                  |
| Local infrastructure      | Docker Compose                          |
| Version control           | Git + GitHub                            |

---

## Architecture Overview

CineSphere uses a TypeScript monorepo with a separate Python ML package. Responsibilities are cleanly separated:

- **`apps/web/`** — Next.js frontend. All user interface, state management, and API consumption.
- **`apps/api/`** — NestJS backend. Business logic, TMDB integration, library management, recommendation coordination, and data access.
- **`packages/`** — Shared TypeScript types, utilities, and configuration shared between frontend and backend.
- **`ml/`** — Python package for embedding generation, clustering, similarity computation, and recommendation scoring. Runs as offline/on-demand scripts, not a persistent service.
- **`infrastructure/`** — Docker Compose configuration, database setup, and deployment resources.

The NestJS backend owns all runtime PostgreSQL access (via Prisma and `VectorRepository` for pgvector), lease coordination, and operational telemetry (`ObservabilityModule`). For Stage 5.1+ production ML inference, NestJS orchestrates the Python CLI (`ml/`) as a stateless JSONL subprocess (`NestJS → JSONL → Python → JSONL → NestJS → PostgreSQL`) rather than having Python manage runtime database locks or vector persistence directly. The frontend communicates exclusively with the NestJS API. Operational analytics (Power BI Desktop Import mode) will read from dedicated read-only `reporting` SQL views without exposing personal library data.

> See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the full architecture specification.

---

## Planned Repository Structure

```
cinesphere/
├── .cursor/
│   └── rules/
│       └── cinesphere.mdc # Cursor IDE project rules
├── apps/
│   ├── web/               # Next.js + TypeScript frontend
│   └── api/               # NestJS + TypeScript backend
├── packages/
│   ├── shared/            # Shared TypeScript types and utilities
│   └── config/            # Shared ESLint, Prettier, TypeScript config
├── ml/
│   ├── embeddings/        # Embedding generation scripts
│   ├── clustering/        # HDBSCAN clustering
│   ├── similarity/        # Cosine similarity and nearest-neighbour computation
│   ├── recommendations/  # Scoring and candidate generation
│   ├── taste-profiling/  # Taste profile generation
│   ├── movie-map/         # Reserved for map tooling
│   └── scripts/           # Offline CLI scripts including UMAP
├── infrastructure/
│   ├── docker/            # Dockerfile definitions
│   ├── database/          # Database initialization scripts
│   └── deployment/        # Hosting and deployment configuration
├── docs/
│   ├── ARCHITECTURE.md
│   ├── DATABASE_DESIGN.md
│   ├── PROJECT_PLAN.md
│   └── AI_DEVELOPMENT_GUIDE.md
├── tasks.md               # Central project progress tracker
├── AGENTS.md              # Tool-neutral AI coding-agent instructions
├── docker-compose.yml     # Local multi-service infrastructure
├── .env.example           # Tracked environment variable template
├── .env                   # Local environment file (untracked / git-ignored)
├── .editorconfig          # Consistent editor formatting rules
├── .gitattributes         # Line-ending normalization (LF)
├── .gitignore             # Comprehensive exclusion rules
├── .dockerignore          # Docker build exclusion rules
├── .nvmrc                 # Node.js runtime version
└── README.md
```

> Directories are introduced when needed, not created empty upfront.

---

## AI Agent Guidelines

CineSphere enforces production-quality engineering standards and architectural boundaries across all AI coding assistants:

- **AI coding agents:** Guided by the tool-neutral [`AGENTS.md`](AGENTS.md) at the repository root. It defines architectural rules, non-goals, coding conventions, approval boundaries, and the task workflow.
- **Cursor:** Supported via [`.cursor/rules/cinesphere.mdc`](.cursor/rules/cinesphere.mdc), providing tool-compatible instructions that mirror `AGENTS.md`.
- **General Reference:** See [`docs/AI_DEVELOPMENT_GUIDE.md`](docs/AI_DEVELOPMENT_GUIDE.md) for full technology guidelines and testing expectations.
- **Reusable workflows:** See [`PROMPTS.md`](PROMPTS.md) for copy-ready orientation, planning, execution, verification, review, and handoff prompts.

---

## Git & Version Control Standards

- **Primary Branch:** `main`.
- **Commit Style:** [Conventional Commits](https://www.conventionalcommits.org/) format:
  - `feat:` new user-facing or backend functionality
  - `fix:` bug resolution
  - `docs:` documentation updates
  - `refactor:` code restructuring without behaviour changes
  - `test:` test additions or fixes
  - `chore:` maintenance and configuration
  - `build:` Docker, monorepo, or CI/CD configuration
- **Exclusions (`.gitignore`):** Excludes local secrets (`.env`), build outputs (`dist/`, `.next/`, `build/`), dependencies (`node_modules/`, Python virtual environments `.venv/`), test caches, machine learning model weights (`ml/models/`), embedding caches (`ml/embeddings/cache/`), database storage volumes, and OS artifacts. See [`.gitignore`](.gitignore) for the complete list.

---

## Local Development Setup

### Prerequisites

- Node.js 20+ (managed via `.nvmrc`)
- pnpm 10+ (`npm install -g pnpm`)
- Python 3.11+
- Docker and Docker Compose
- Git

### 1. Clone the repository

```bash
git clone https://github.com/<your-username>/cinesphere.git
cd cinesphere
```

### 2. Configure environment variables

```bash
cp .env.example .env
# Edit .env and supply your TMDB_READ_ACCESS_TOKEN for catalogue access
```

Key environment variables:

- `DATABASE_URL`: PostgreSQL connection string (defaults to `postgresql://cinesphere_user:cinesphere_dev_password@localhost:5432/cinesphere?schema=public`)
- `CINESPHERE_SINGLE_USER_ID`: Fixed UUID for deterministic single-user bootstrap (`a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11`)
- `TMDB_READ_ACCESS_TOKEN`: TMDB v4 Read Access API Token (Bearer token authentication)

### 3. Start the database infrastructure

```bash
docker compose up -d
# Verifies pgvector/pgvector:pg16 container on localhost:5432
```

### 4. Install dependencies and generate Prisma client

```bash
# Install TypeScript monorepo dependencies
pnpm install

# Generate Prisma Client types
pnpm prisma:generate

# Set up Python ML virtual environment
cd ml
python -m venv .venv
# Linux/macOS: source .venv/bin/activate
# Windows PowerShell: .venv\Scripts\Activate.ps1
pip install -e ".[dev]"
cd ..
```

### 5. Run database migrations

```bash
# Apply all tracked database migrations to PostgreSQL
pnpm --filter @cinesphere/api prisma:deploy
```

### 6. Start development servers

```bash
# Concurrently run Next.js frontend (port 3000) and NestJS API (port 4000)
pnpm dev
```

- Frontend starter: `http://localhost:3000`
- My Library: `http://localhost:3000/library`
- Discover: `http://localhost:3000/discover`
- API health check: `http://localhost:4000/api/health`
- Swagger OpenAPI: `http://localhost:4000/api/docs`

---

## Environment Variables

CineSphere uses environment variables to configure application parameters, external API keys, database connections, and optional AI services.

### Configuration Template & Local Setup

- **Template (`.env.example`):** The tracked template file defining all configuration keys with safe example defaults or empty placeholders.
- **Local File (`.env`):** Created by copying `.env.example` (`cp .env.example .env`). This file contains your machine's local configuration and API keys. It is strictly excluded from version control via `.gitignore`.

### Server-Side vs. Client-Side Variables

- **Public Variables (`NEXT_PUBLIC_*`):** Next.js exposes variables prefixed with `NEXT_PUBLIC_` directly to browser-side JavaScript bundles (e.g., `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_HOSTED_MODE`). Only non-sensitive URLs and feature flags may use this prefix.
- **Server-Only Secrets:** All database credentials (`DATABASE_URL`, `POSTGRES_PASSWORD`), TMDB API tokens (`TMDB_READ_ACCESS_TOKEN`), and session secrets (`SESSION_SECRET`) omit the `NEXT_PUBLIC_` prefix and are strictly confined to server-side runtimes (NestJS and Next.js server components). Never expose secrets to the client.

Key variables:

| Variable                    | Scope           | Description                                             |
| --------------------------- | --------------- | ------------------------------------------------------- |
| `DATABASE_URL`              | Server          | PostgreSQL + pgvector connection string                 |
| `CINESPHERE_SINGLE_USER_ID` | Server          | Deterministic single-user UUID anchor                   |
| `TMDB_READ_ACCESS_TOKEN`    | Server          | TMDB API v4 read access token (Bearer authentication)   |
| `OLLAMA_BASE_URL`           | Server          | Ollama API base URL (default: `http://localhost:11434`) |
| `OLLAMA_MODEL`              | Server          | Ollama model tag (e.g., `llama3.2`)                     |
| `OLLAMA_ENABLED`            | Server          | Set to `true` to enable local AI features               |
| `NEXT_PUBLIC_API_URL`       | Client & Server | Public backend API URL consumed by the web browser      |
| `HOSTED_MODE`               | Server          | `true` starts the fixture-only API                      |
| `NEXT_PUBLIC_HOSTED_MODE`   | Client & Server | Set `true` when building the read-only demo             |

---

## Testing

CineSphere maintains a comprehensive multi-layered automated test suite across all monorepo packages.

```bash
# TypeScript unit tests across all workspaces (NestJS API + Next.js Web)
pnpm test

# Backend PostgreSQL integration tests (152 tests across 8 suites)
pnpm test:integration

# Playwright End-to-End workflow tests (requires CINESPHERE_E2E_DATABASE_URL targeting a dedicated test database)
# The test database name must contain "test" or "e2e" as a distinct token (e.g., cinesphere_test)
# 1. Create test DB & deploy migrations (one-time setup):
#    docker exec -it cinesphere-postgres psql -U cinesphere_user -c "CREATE DATABASE cinesphere_test;"
#    DATABASE_URL="postgresql://cinesphere_user:cinesphere_dev_password@localhost:5432/cinesphere_test?schema=public" pnpm --filter @cinesphere/api exec prisma migrate deploy
# 2. Use Python 3.11+ on PATH for preference computation. From the repo root:
python -m pip install ./ml
# 3. Use a disposable, migrated database. Playwright seeds fixed vectors and
# saves test recommendation history. No model download or TMDB token is needed.
export CINESPHERE_E2E_DATABASE_URL="postgresql://cinesphere_user:cinesphere_dev_password@localhost:5432/cinesphere_test?schema=public"
pnpm test:e2e

# Optional Phase 9.6 load check. Use a separate empty, migrated local pgvector
# database named cinesphere_test_load. Set CINESPHERE_E2E_DATABASE_URL to its
# URL and NEXT_PUBLIC_API_URL to http://localhost:4000/api before building.
# Leave ports 3000/4000 free. This writes synthetic test data and history.
pnpm --filter @cinesphere/api build
pnpm --filter @cinesphere/web build
pnpm --filter @cinesphere/web exec playwright test --config ../../playwright.load.config.ts

# Frontend component tests specifically
pnpm --filter @cinesphere/web test

# Python ML package tests (Pytest)
cd ml && pytest
```

---

## Local LLM (Ollama)

CineSphere optionally integrates with [Ollama](https://ollama.com/) to power conversational discovery and enhanced taste profile descriptions.

**Ollama is entirely optional.** All core features — including the recommendation engine, library tracking, statistics, and Movie Universe — work without it.

To enable Ollama:

1. Install Ollama locally: https://ollama.com/download
2. Pull a model: `ollama pull llama3.2`
3. Set `OLLAMA_ENABLED=true` and `OLLAMA_MODEL=llama3.2` in your `.env`

LLM-dependent features degrade gracefully when Ollama is unavailable — they either show a fallback or indicate that local AI is not configured.

---

## Operating Modes

### Local Mode

Full functionality including optional LLM features. Requires Docker Compose and a TMDB API key. No paid services required.

### Hosted Portfolio Mode

Phase 10.2 runs locally as a read-only rehearsal. No public deployment exists. Search 96 curated titles, explore the Movie Universe, or view catalogue statistics, five fictional favourites and ten precomputed similar picks. No personal profile, live generation, TMDB calls, PostgreSQL or Ollama is required.

The API requires the exact approved [portfolio bundle](ml/README.md#portfolio-fixture) at `data/temp/portfolio-v1.json.gz` (SHA-256 `0bcd30c8fc1f36051214fb6b1980da5ed58c9cf1412830c7abc5403b32a4508a`). It is ignored by Git. A new checkout needs that artifact. A different archive fails startup even if its filename matches.

To rehearse from the repository root with dependencies and Playwright Chromium installed, use a separate PowerShell session and keep the normal web server stopped while rebuilding Next.js.

```powershell
$env:HOSTED_MODE = 'true'
$env:NEXT_PUBLIC_HOSTED_MODE = 'true'
$env:NEXT_PUBLIC_API_URL = 'http://127.0.0.1:4410/api'
pnpm --filter @cinesphere/api build
pnpm --filter @cinesphere/web build
pnpm --filter @cinesphere/web exec playwright test --config ../../playwright.portfolio.config.ts
```

Playwright starts its own loopback servers on ports 3410 and 4410. For manual review use the same build and flags, set `PORT=4410` and `APP_URL=http://127.0.0.1:3410` for `node apps/api/dist/main.js`, and run `pnpm --filter @cinesphere/web exec next start -H 127.0.0.1 -p 3410` in a second demo shell. Return to a fresh local shell and rebuild the web app before using the local production build. Never expose the personal API.

---

## TMDB Attribution

This product uses the TMDB API but is not endorsed or certified by TMDB.

Movie and TV metadata is sourced from [The Movie Database (TMDB)](https://www.themoviedb.org/). A TMDB v4 Read Access Token (`TMDB_READ_ACCESS_TOKEN`) with Bearer authentication is required for local development and catalogue ingestion. TMDB attribution must be displayed wherever TMDB data is shown, per their [API terms of use](https://www.themoviedb.org/documentation/api/terms-of-use).

---

## Project Status

**Current phase:** Phases 1-5 complete for the approved scope. Phase 6 is complete with limitations. Phase 7 is deferred. Phase 8 is complete with [documented limitations](docs/PROJECT_PLAN.md#84-interactive-map). Phase 9 local QA is complete with limitations. Phase 10.2 passed local rehearsal. Hosting selection is pending. The [Movie Universe API](docs/ARCHITECTURE.md#movie-universe-api) is implemented. Open **Universe** at `/universe` to explore the PixiJS map, search titles and inspect semantic neighbours. See [the handover](docs/HANDOVER.md).

**What exists & is verified:**

- **Phases 1–4 Complete Application Baseline:**
  - **TypeScript monorepo** with Turborepo 2.x and pnpm 10 workspaces
  - **Next.js 14+ App Router frontend** ([`apps/web`](apps/web)):
    - Personal Dashboard (`/`) with Viewing Summary stat cards, Continue Watching cards with next-episode calculations and progress bars, Recent Activity timeline, and Quick Picks catalogue recommendations
    - Discover experience with TMDB search, curated popular/trending sections, debounce, pagination, and `MediaCard` components
    - My Library experience (`/library`) with 5 status tabs, media type toggle, sorting, pagination, and `LibraryCard` components
    - Statistics Experience (`/statistics`) with live API integration (`ApiClient`), 4 primary summary cards, secondary metrics bar, top 8 genres breakdown, monthly stacked viewing activity timeline, 19-bucket personal rating histogram, accessible data tables, loading skeletons, and retry error handling
    - Data Import experience (`/import`) supporting JSON and CSV formats with file dropzone, format auto-detection, progress spinner, summary cards, and item-level error diagnostics
    - Data Export experience (`/export`) supporting full-fidelity JSON backups and flat RFC 4180 CSV exports with dedicated format cards, explicit limitation notices, immediate downloads, error banners, and cross-navigation
    - Tracking modals (`AddLibraryModal`, `LibraryDetailModal`) with movie viewing history, TV episode toggle progress, batch "Mark All Watched", per-season ratings, and notes editor
    - 242 frontend component unit tests passing across 18 suites
  - **NestJS REST API backend** ([`apps/api`](apps/api)):
    - Consolidated Dashboard API (`DashboardModule` with `/api/dashboard/overview`, `/stats`, `/continue-watching`, `/recent-activity`, `/quick-picks`)
    - Statistics API (`StatsModule` with `/api/stats/overview`, `/genres`, `/activity`, `/ratings`)
    - Import API (`ImportModule` with `/api/import/json` and `/api/import/csv` featuring RFC 4180 parsing, strict ISO 8601 datetimes, duplicate detection, catalogue resolution, and atomic `READ COMMITTED` transactions)
    - Export API (`ExportModule` with `/api/export/json` and `/api/export/csv` featuring `REPEATABLE READ` snapshot isolation, zero silent data loss enforcement, RFC 4180 CSV formatting, and `no-store` cache headers)
    - TMDB client with exponential backoff retry, Bearer token authentication, and catalogue ingestion layer (`TmdbModule`)
    - Local catalogue browsing, search, and details endpoints (`CatalogueModule`)
    - Personal library REST API (`LibraryModule`)
    - Deterministic single-user bootstrapping (`SingleUserBootstrap`)
    - Centralized database error mapping (`DatabaseErrorMapper`)
    - 283 backend unit tests passing across 22 suites
    - 199 PostgreSQL integration tests passing across 11 suites with real transactions and triggers
    - Total monorepo unit tests: 525 passing unit tests (283 backend + 242 frontend)
  - **End-to-End Testing & Hardening** ([`apps/web/e2e`](apps/web/e2e)):
    - Playwright E2E infrastructure with dedicated test database isolation (`CINESPHERE_E2E_DATABASE_URL`), fail-closed validation, and server isolation
    - 39 comprehensive workflow tests passing across 8 suites (Workflows A through H)
  - **Shared Packages & Infrastructure:**
    - Shared TypeScript contracts and DTOs ([`packages/shared`](packages/shared))
    - Shared linting, Prettier, and TypeScript configs ([`packages/config`](packages/config))
    - Dockerized PostgreSQL 16 database with `pgvector` extension enabled (`0.8.7`)
    - Prisma 6 ORM integration with tracked SQL migrations for catalogue tables, library tables, and integrity triggers
- **Phase 5 Stage 5.0 Benchmark Preparation & Seeding Pipeline Tooling:**
  - Authoritative candidate embedding model evaluation specification (`PHASE_5_TECHNICAL_DESIGN_PROPOSAL_V0.7.4_CORRECTION_ADDENDUM.md`, V0.7.8)
  - Predefined benchmark evaluation probes (`ml/benchmark/fixtures/probes_v1.json`): 50 probes across 5 strata (38 movies, 12 TV shows), with verified canonical TMDB IDs and PB-45 approved alias handling
  - Hardened catalogue fixture extraction pipeline (`ml/benchmark/scripts/prepare_catalogue_fixture.py`): bracketed canonical serialization, deterministic cast selection, cross-engine synthetic regex exclusions, read-only session enforcement, staged artifact publication with atomic rollback, and probe identity validation (`matches_probe_identity()`, `APPROVED_PROBE_ALIASES`, `ProbeIdentityMismatchError`)
  - Resumable TMDB seeding & probe-ingestion pipelines (`generate_candidate_manifest.py`, `run_seeding_batch.py`, `run_probe_ingestion.py`, `verify_personal_data_snapshot.py`, `TmdbHttpClient`): transport-level 100ms pacing (`TMDB_MAX_CONCURRENCY = 1`), independent runner-boundary probe ID rejection, separate 50-probe ingestion workflow, fail-closed `--execution-ready` database audits, strict `is_executable is True` gate, recomputed language diversity with metadata cross-checks, canonical target enforcement, extended SHA-256 digest protection, single-connection `REPEATABLE READ READ ONLY` personal-data snapshots via `set_session()` (identity query and all 6 table reads share one consistent snapshot), SQL instance-identity parity (`system_identifier`, `database_oid`, `inet_server_addr`, `inet_server_port`, `current_database`), atomic disk checkpointing, local target safeguards, structured `ExecutionSummary` reporting, and partial TV retry queue
  - Python ML test suite: 198 automated tests passing in `ml/tests/` (including disposable PostgreSQL integration tests for metadata extraction, POSIX regex execution, probe identity matching, adversarial seeding-pipeline tampering tests, probe-ingestion workflow tests, content-integrity fingerprint tests, SQL instance-identity verification tests, single-connection snapshot consistency tests, and live PostgreSQL `REPEATABLE READ` / `READ ONLY` / concurrent-commit snapshot-isolation tests)
- **Continuous Integration (`.github/workflows/ci.yml`):**
  - Three distinct, reliable jobs: TypeScript Monorepo, Python ML Package (with minimal `ci` dependency group), and Playwright E2E (with fail-closed service readiness loops)

**Phase 5 implementation:**

- **Stage 5.0.3 & 5.0.4 Complete:** Controlled live catalogue seeding (`50/50` probes, `1,408` candidate movies, `545/555` candidate TV shows), 2,000-record `catalogue_snapshot_v1.jsonl` fixture, two-model evaluation (`all-MiniLM-L6-v2` vs `all-mpnet-base-v2`), GPU profiling, and **TD-08 Accepted** (`sentence-transformers/all-mpnet-base-v2`, 768d).
- **Pre-Stage 5.1 Observability Foundation (`OBS-1`–`OBS-4`):** Persistent `pipeline_runs` operational table (`public` schema with non-negative, temporal, and lifecycle CHECK constraints + partial active heartbeat index), `ObservabilityModule` / `PipelineTrackingService` (`clock_timestamp()`, sanitization, stale-run reconciliation), and `ImportService` (`import_json`, `import_csv`) instrumentation.
- **Stage 5.1 M1-A/M1-B:** Catalogue provenance and metadata-revision schema, 768-dimensional embedding coordination/storage and lease foundations, cutover integrity triggers, provenance-safe catalogue ingestion, and a strictly read-only evidence-validated provenance audit CLI. The owner-supplied audit execution reported 1,999 verified TMDB rows, 1 verified synthetic row, and 3,635 unresolved `UNKNOWN` rows with no database modification.
- **Stage 5.1 embedding generation:** NestJS runs the pinned offline MPNet CLI, validates 768-dimensional vectors and persists them with lease fencing and pipeline attribution. The development catalogue reached 1,999 active embeddings across 63 runs. Synthetic provenance remains deferred. See [verification and limits](docs/PROJECT_PLAN.md#stage-51-completion).

- **Stages 5.2–5.7:** Daily TMDB synchronization, 39,980 cached similarity relationships, preference signals, exact candidate retrieval, configurable scoring and immutable recommendation history. The accepted baseline reconciled all 100 candidates and ten saved results.

### Daily catalogue synchronization

The NestJS API can refresh movie and TV headers from daily trending, popular and newly released titles. Automatic writes are disabled by default. To enable an approved deployment, supply a valid `TMDB_READ_ACCESS_TOKEN`, set `CATALOGUE_SYNC_ENABLED=true` and restart the API. The daily time is `CATALOGUE_SYNC_UTC=03:00` (24-hour UTC). `CATALOGUE_SYNC_PAGES_PER_FEED=5` accepts integers from 1 to 500. The hosted demo and dedicated E2E API do not run this scheduler.

At startup the API checks the most recent scheduled time in the background. On first use it waits for today's scheduled time if that time is still ahead. If a scheduled run was missed, the API starts one bounded daily pass, even after several days offline. A successful or partially successful daily pass started since the scheduled time counts as covered. Restarting does not repeat it. Failed or interrupted passes can resume at the next startup. A busy lease or an unavailable database prompts one more check after 125 seconds.

Discovery starts with the previous complete UTC day on first use. Later runs resume saved movie and TV release pages, refresh bounded trending and popular feeds, and retry failed titles. The internal service also supports `CatalogueSyncService.run('MANUAL', 5, 'daily')`. Check `pipeline_runs` under `sync_catalogue` for counts and failures. Overlapping calls return `BUSY`.

Daily passes also check every verified TMDB series marked `Returning Series` or `In Production`, including shows absent from the feeds. The API fetches missing seasons, seasons with changed episode counts and the latest season. It can pick up a finale even if the show just ended. The first pass can add older seasons for newly discovered shows. Existing UNKNOWN and SYNTHETIC records remain protected.

The API keeps local season and episode IDs stable. Within one season it can apply a numbering correction when TMDB still identifies every existing episode. Watch progress stays attached to the same episode. If the series summary and season details disagree on counts, the API can add validated new episodes, preserves existing data and keeps the show pending. Ambiguous identity changes roll back the season transaction.

#### Automatic embeddings after the daily sync

On an approved local database, the scheduler can generate embeddings after a successful or partially successful daily sync, including startup catch-up. This requires the Python environment in `ml/.venv-baseline` and the pinned `all-mpnet-base-v2` model in the local cache. Inference runs offline.

1. With daily sync enabled in the root `.env`, run `pnpm --filter @cinesphere/api build` and then `pnpm --filter @cinesphere/api exec dotenv -e ../../.env -- node dist/scripts/daily-embedding-settings.js` from the repository root. The second command reads the local database identity and prints two configuration values. It preserves an existing activation time.
2. Save the printed `CATALOGUE_EMBEDDINGS_SINCE` and `CATALOGUE_EMBEDDINGS_BINDING` in the root `.env`, set `CATALOGUE_EMBEDDINGS_ENABLED=true` and restart the API. A changed database identity, server address, role or model requires reviewing the target and regenerating the binding. Set the flag to `false` and restart to disable only automatic embeddings.

The API checks verified TMDB movies and shows added or updated since activation through the end of the sync. It requires a usable title and overview and skips current vectors. Episode changes alone do not affect a show's embedding. Each pass can run up to 16 cohorts of 32 titles within an hour of catalogue completion. Unfinished work remains eligible after the next daily sync. An embedding failure leaves the catalogue sync committed.

Check `pipeline_runs` for `ml_embedding_generation` with trigger `SCHEDULED`. Each cohort's `metadata.catalogueRunId` links to its `sync_catalogue` run. Local journals are under `data/processed/daily-embeddings`.

#### Checking the latest scheduled run

Run this read-only query against the local database. It returns the latest scheduled catalogue pass and each associated embedding cohort in execution order.

```sql
WITH latest AS (
  SELECT id FROM pipeline_runs
  WHERE pipeline_name = 'sync_catalogue' AND trigger_type = 'SCHEDULED'
    AND metadata->>'completionScope' = 'daily'
  ORDER BY started_at DESC LIMIT 1
)
SELECT r.pipeline_name, r.status, r.started_at, r.completed_at,
       r.records_read, r.records_inserted, r.records_updated, r.records_rejected,
       r.metadata->>'partialTvCount' AS incomplete_shows,
       r.metadata->>'deferredAtSelection' AS deferred_embeddings,
       r.error_code
FROM pipeline_runs r CROSS JOIN latest
WHERE r.id = latest.id
   OR (r.pipeline_name = 'ml_embedding_generation'
       AND r.metadata->>'catalogueRunId' = latest.id::text)
ORDER BY r.started_at;
```

Catalogue counters refer to titles. A show can gain episodes even if its header was unchanged. A partial pass can indicate remaining release pages, failed requests or an incomplete season. The API saves pending titles for retry. Check the last cohort's deferred count for remaining embedding work. A manual catalogue pass does not launch scheduled inference.

### Similarity refresh

After the similarity migration is deployed and the operator has approval, supply the local PostgreSQL `DATABASE_URL` privately in the process environment. Use independently verified identity values for the intended database. Run from the repository root.

```sh
pnpm --filter @cinesphere/api refresh:similarities --refresh <database> <database-oid> <cluster-system-identifier>
```

The script accepts `cinesphere` or `cinesphere_test` on loopback with the public schema. The test URL override is allowed only for `cinesphere_test`. The script checks identity before starting a `refresh_similarities` pipeline run. It refreshes the top 20 neighbours of eligible embeddings without generating vectors. The cache and successful completion commit together.

Run counters count eligible sources read, lists replaced and lists left unchanged. Metadata records full recomputations, incremental rerankings and obsolete edges removed. On a nonzero exit, check the target and pipeline history before another attempt. The script never retries automatically.

### Recommendation History

Open **For You → History** at `/recommendations/history` to browse saved lists newest first, including repeat picks. Expand a list to see original scores, reasons and the first recorded display alongside the latest feedback and current library outcomes. Opening history neither generates a list nor records an impression.

### Taste Profile

Open **For You → Taste Profile** at `/profile/taste` to see the genres, themes, storytelling styles, tones, character types and narrative patterns associated with your ratings and feedback. The page reads `GET /api/profile/taste` in local mode. It requires the Stage 6.2 feedback migration and works without an LLM or a generated recommendation list.

If saved recommendations return HTTP 503 on a pre-feedback installation, check for the pending `20261230000000_recommendation_feedback` migration. The saved list reads that table even when you have never submitted feedback. Rebuilding the recommendations will not supply the missing schema.

### Taste Evolution

After deploying the snapshot migration, enable `TASTE_SNAPSHOTS_ENABLED=true` in the local API environment to save the first profile observed at startup or midnight UTC each day. Capture defaults to off. Days when the API was offline stay empty. Open **Taste Profile → Show Taste Evolution** to compare two of the latest 90 saved days by dimension and signal. Low support hides the change estimate. A change in catalogue tags can also move a share.

Each label shows its supporting title count and share of positive or negative weight. Multiple labels can apply to one title. Missing catalogue keywords leave gaps. Confidence measures evidence volume. Reload to include newly committed ratings or feedback.

### Personal recommendations

Phase 6 is complete with limitations. Live Taste Evolution comparison awaits two distinct UTC snapshot days, and explicit click tracking remains pending.

Open **For You** (`/recommendations`) to see the latest saved list. Each card explains the strongest scoring factors. Expand **Score breakdown** to see weighted points out of 100. Diversity can change the order without changing those scores. If the saved weights are unavailable, the card displays the original reason. Opening the page does not generate a list or record an impression.

To make a new list, choose **Diversity**, **Discovery**, **Mood** and **Max picks** (1–50, default 10). Select **Generate recommendations** to save the result in History. Choose **Save diversity default** separately to keep Familiar, Balanced or Experimental for future visits. The other filters only affect the new list. If generation cannot be confirmed, check History and reload before requesting another list.

Choose a response on a card and select **Save feedback** to record it. An explicit retry reuses the same event ID. Feedback affects future recommendations and leaves the saved ranking and your library ratings intact.

Local mode requires the Stage 5.7 history and Stage 6.2 feedback migrations. The first baseline batch was generated and verified on development. Hosted mode refuses these personal endpoints.

- `POST /api/recommendations/generate` accepts `{}` or, for example, `{"limit":10,"mood":"light","diversityMode":"experimental"}`. The limit defaults to 10 and ranges from 1 to 50. Optional moods are `light`, `tense`, `adventurous`, `romantic` and `reflective`. Choose `safe` (Familiar), `balanced` (default) or `experimental` for this request. Each successful request saves ranks, scores and reasons. A less repetitive title can outrank a higher-scoring title.
- Optionally pass `category` to generation. Choose `similar_to_favourites` for close matches, `hidden_gems` for highly rated lower-popularity picks or `unexpected_discoveries` for less similar titles with positive genre or keyword signals. Lists can be short or empty. Omit the category for the full eligible pool within the selected mode.
- `GET /api/recommendations/preference` reads the saved mode. `PUT /api/recommendations/preference` with `{"diversityMode":"safe"}` saves it without generating a batch. Generation uses the request override first, then the saved mode, then Balanced. Overrides never change the saved preference.
- `GET /api/recommendations/evaluation` returns a private JSON report for saved READY batches and algorithm versions. It requires the Stage 6.3 watchlist migration. Check judgment counts alongside Precision@10 and NDCG@10. Missing metrics are `null`. The report also includes explicit acceptance, observed watchlist conversions and current personal ratings. It never generates recommendations. See [metric definitions](docs/ARCHITECTURE.md#64-recommendation-evaluation).
- `GET /api/recommendations` reads the most recent saved list without writing anything. Before generation the status is `NOT_GENERATED`. A missing positive profile returns `NO_POSITIVE_PROFILE`. A `READY` list can be empty when no eligible candidates remain.
- `POST /api/recommendations/:id/feedback` accepts `eventId` (new UUID v4 per decision) and `feedbackType` (`interested`, `not_interested`, `already_watched`, `not_my_type`, `watched_and_loved` or `watched_and_disappointed`). Use the recommendation record ID. An identical retry returns 204, conflicting event reuse returns 409. The latest list shows each record's latest feedback or `null`. Feedback affects future requests without generating a list or changing library ratings.
- `POST /api/recommendations/:id/impressions` records a displayed item using its recommendation ID. Send an `eventId` (fresh UUID v4 per display) and one-based `position`. Retry the same display with the same payload. Successful acknowledgments return 204.

**What does not exist yet (Upcoming Stages / Phases):**

- Data-quality checks and planned Power BI operational dashboards (Import mode over read-only reporting views)
- Explicit recommendation click tracking
- Phase 7 optional local LLM integration via Ollama (deferred)
- Phase 10 hosted deployment and portfolio preparation

> See [`tasks.md`](tasks.md) for the full project roadmap and current task status.

---

## Roadmap

| Phase  | Description                                                       |
| ------ | ----------------------------------------------------------------- |
| **1**  | Project foundation — monorepo, tooling, Docker, database baseline |
| **2**  | TMDB integration and catalogue management                         |
| **3**  | Personal library and tracking                                     |
| **4**  | Statistics and data import/export                                 |
| **5**  | Recommendation engine foundation                                  |
| **6**  | Recommendation intelligence, diversity, and taste profiling       |
| **7**  | Local LLM integration                                             |
| **8**  | Movie Universe interactive map                                    |
| **9**  | Testing, security, and QA                                         |
| **10** | Deployment and portfolio preparation                              |

---

## License

License: **Undecided**

A license has not yet been selected for this project. This will be resolved before public release. See [`tasks.md`](tasks.md) TD-01.

---

## Acknowledgements

- Movie and TV metadata: [The Movie Database (TMDB)](https://www.themoviedb.org/)
- Embedding models: [Sentence Transformers](https://www.sbert.net/)
- Vector search: [pgvector](https://github.com/pgvector/pgvector)
- Visualization: [PixiJS](https://pixijs.com/)
