# CineSphere — System Architecture

**Status:** Phases 1–5 complete for the approved scope. Phase 6 complete with limitations. Phase 7 deferred. Phase 8 complete with limitations. Phase 9 local QA complete with limitations. Phase 10.2 verified locally. Deployment pending.<br>
**Last Updated:** 2026-12-30<br>
**Version:** 2.6

> This document describes the CineSphere system architecture. Phases 1–4, Stage 5.0, the observability foundation, Stage 5.1 M1-A schema/provenance/integrity work, and M1-B read-only provenance-audit tooling are implemented. M1-C has a guarded TMDB-only administrative implementation; Gate H completed and independently verified its separately owner-approved development backfill of 1,999 rows in 40 chunks with accepted limitations. Synthetic provenance work remains deferred. Stage 5.1 generation and verification are complete for the TMDB scope. Phase 6 extends the accepted baseline with diversity, feedback and evaluation. The web client renders Movie Universe from the read-only API.

The M1-C administrative workflow supports the explicitly authorized Gate E development policy as well as disposable rehearsal; its lower legacy test path remains disposable-only. Gate F.2 applied the two development receipt/recovery migrations, and Gate G prepared a fresh owner-review package without executing backfill. Gate H subsequently executed the exact approved package successfully; 3,636 excluded catalogue rows remain UNKNOWN. Its transaction, concurrency, authorization and recovery limits are documented in the [M1-C runbook](STAGE_5_1_M1_C_FEASIBILITY_AND_RUNBOOK.md). It is not an application runtime path.

The M1-D taxonomy correction (`20261204090000_m1d_taxonomy_rename_integrity`) was deployed to development on 2026-12-27. Taxonomy name writers acquire the existing coordination lock, fence concurrent relationship changes, then increment affected movie/TV revisions; existing triggers mark ACTIVE/STAGED embeddings stale without replacing vectors. The per-rename order is coordination → taxonomy → sorted movies → sorted TV → embeddings. Actual renames require READ COMMITTED visibility (READ UNCOMMITTED is equivalent); higher-isolation attempts fail closed, and transaction-level deadlock retries remain the caller’s responsibility. The initial development generation and continuation campaign ran under separate owner approvals. The final reconciliation covered 1,999 eligible records.

The implemented generation path is NestJS → JSONL → stateless Python → JSONL → NestJS → PostgreSQL. Contract v2 binds every successful or failed output to the run UUID (one inference invocation per run), candidate, canonical hash/revision and accepted model. Canonical UTC millisecond timestamps must fall within the host-observed invocation bounds; existing stored vectors are not revalidated against a new attempt's time window. The entire ordered output is validated before any vector persistence. The shared TypeScript package compiles to a CommonJS runtime entry; API build/test/dev/start commands build it before loading runtime constants; administrative CLI commands use that build path too. Shared-package edits during a watch session require a rebuild/restart.

`VectorRepository` uses READ COMMITTED and lease → coordination → media → embedding lock order. Empty-run start and terminal telemetry cross the same lease/model/pending-cutover checks as persistence. Each record's archive, staging, promotion and run attribution commit atomically; a whole batch is not one transaction. Restart discovers committed current vectors, retries remaining candidates, and uses the existing stale-run reconciler for abandoned telemetry. Terminal counters commit under fencing. Subsequent journal, lease-release or temporary-file cleanup failures return explicit warnings without contradicting an already committed result. The disposable runner and the one-use development runner have separate capabilities. Neither a generation request nor its lease grants model-cutover authority. The bounded correction limits each invocation to 16 candidates by default and at most 32, independently of Python batches (default four). Discovery still scans the inventory in pages of 32; it is not a global snapshot. Existing pipeline metadata stores the cyclic MOVIE/TV UUID selection cursor under the lease fence before input preparation. Numeric fencing-token order provides continuation even after failed cohorts; repository eligibility/currentness remains authoritative. Cohort success explicitly does not assert catalogue completion. The child inference deadline stays at 30 minutes. Oversized selected JSONL inputs are explicitly reported as candidate failures and omitted from inference transport; healthy peers proceed within the same cohort. Selected/rejected counts still include those records, mixed results are PARTIAL_SUCCESS, and all-invalid cohorts fail without starting Python. Invalid candidates remain eligible, while committed healthy peers become CURRENT and are skipped on retry. Serialization, file I/O, transport-validation, inference and persistence exceptions remain cohort failures; they are not reclassified as invalid inputs.

The repository cutover wrapper requires a verified disposable target and an independently held `model_cutover` lease. It locks the lease before coordination and runs `execute_model_cutover` inside the same READ COMMITTED transaction. The wrapper verifies the selected rows against canonical metadata in batches and checks lease expiry again before commit. Any mismatch rolls back the complete switch.

---

## 1. Architectural Overview

CineSphere is structured as a **TypeScript monorepo** containing a Next.js frontend and a NestJS backend, with a **separate Python ML package** that runs as offline or on-demand scripts. All components share a single PostgreSQL database.

The design prioritizes:

- **Clarity of responsibility** — the frontend, backend, and ML layer each have well-defined boundaries.
- **Simplicity** — no microservices, no message queues, no containers that wouldn't exist in a simple project. Complexity is introduced only when it solves a demonstrated problem.
- **Offline-first ML** — Python ML scripts run on-demand rather than as a permanently running service, which avoids premature infrastructure complexity.
- **Single data store** — PostgreSQL with the pgvector extension serves as both the relational application database and the vector similarity engine.

```mermaid
flowchart TD
    subgraph Client["Browser"]
        UI["Next.js Frontend\n(apps/web)"]
    end

    subgraph Backend["NestJS API\n(apps/api)"]
        API["REST API Layer"]
        Services["Business Logic Services"]
        PrismaClient["Prisma ORM Client"]
        Similarity["VectorRepository · exact pgvector top 20"]
        Scoring["Recommendation scoring"]
    end

    subgraph MLLayer["Python ML Inference CLI\n(ml/) — stateless JSONL subprocess"]
        EmbedGen["Embedding Inference\n(all-mpnet-base-v2, 768d)"]
        Preferences["Preference signals"]
        Clustering["HDBSCAN Clustering\n(offline)"]
        UMAP["UMAP 2D Reduction\n(viz only)"]
        TasteProfiling["Taste Profiling\n(planned)"]
    end

    subgraph DataLayer["Data & Reporting Layer"]
        PG[("PostgreSQL 16+\nwith pgvector")]
        ReportingViews["Reporting Views\n(reporting schema, planned)"]
        PowerBI["Power BI Desktop\n(Import mode, planned)"]
        TMDB["TMDB API\n(external)"]
        Ollama["Ollama\n(optional, local)"]
    end

    UI -->|REST HTTP| API
    API --> Services
    Services --> PrismaClient
    Services --> Similarity --> PrismaClient
    Services --> Scoring
    Services -->|HTTP| TMDB
    Services -->|HTTP (optional)| Ollama
    Services -->|spawn + JSONL| MLLayer
    MLLayer -->|JSONL output| Services
    PrismaClient -->|SQL + pgvector| PG
    PG --> ReportingViews
    ReportingViews -->|Read-only role| PowerBI
```

---

## 2. Component Responsibilities

### 2.1 Frontend — `apps/web/` [Implemented & Active]

**Technology:** Next.js 14+ (App Router) with TypeScript, Tailwind CSS

**Implemented Routes & Pages:**

- `/` — Personal Dashboard with Viewing Summary cards, Continue Watching section (progress bars, next-episode calculations), Recent Activity feed, and Quick Picks catalogue recommendations.
- `/profile/taste` — Private, on-demand Taste Profile linked from For You.
- `/recommendations` — For You displays the latest saved recommendations with score explanations. This read-only page does not generate lists, acknowledge impressions or submit feedback.
- `/discover` — TMDB search, curated popular/trending content, genre/year filters, and catalogue browsing with debounced search input.
- `/library` — My Library page with 5 status tabs (All, Watching, Plan to Watch, Completed, Dropped), media type filtering, sorting, pagination, and empty/error states.
- `/statistics` — Personal viewing analytics and tracking intelligence with live backend API integration: Summary cards, Genre distribution, Viewing activity timeline, and Personal rating distribution with loading skeletons and retry error handling.
- `/import` — Data import page for importing personal movie and TV tracking history from JSON and CSV files, featuring drag-and-drop dropzone, format auto-detection, progress spinner, summary metrics, and item-level validation diagnostics.
- `/export` — Data export page for downloading personal tracking data as full-fidelity JSON backups or flat RFC 4180 CSV exports, featuring dedicated format cards, explicit limitation notices, immediate download triggers, and error resilience.

**Implemented Components:**

- `Navbar` — Responsive navigation header with active page indicators (Dashboard, Discover, My Library, Statistics, and Import link).
- `StatisticsView` — Container component rendering live summary cards, charts, and interactive controls.
- `StatsSummaryCards` — Primary metric cards (Movies Completed, Episodes Watched, Shows Completed, Average Personal Rating) with secondary metrics and unavailable placeholders (`—`).
- `GenreDistributionChart` — Pure SVG + Tailwind horizontal bar chart displaying top 8 genres (with expansion modal), multi-genre safe calculations, and hidden accessible table.
- `ActivityTimelineChart` — Pure SVG + Tailwind stacked column chart for monthly movie and episode viewing volume with accessible table.
- `RatingDistributionChart` — Pure SVG + Tailwind 19-bucket histogram for 1.0–10.0 ratings with average guideline marker and accessible table.
- `ImportDropzone` / `ImportFormatGuides` / `ImportResultsPanel` / `ImportErrorsPanel` — Components for file drag-and-drop, format guidance, import results, and error lists.
- `StatCard` / `ContinueWatchingCard` / `RecentActivityRow` / `QuickPickCard` — Dashboard widget components with loading skeletons and empty states.
- `LibraryCard` — Visual card displaying poster, title, status badge, media type badge, personal rating badge, watch counts (movies) or episode progress bar (TV), and "Manage Tracking" trigger.
- `AddLibraryModal` — Dialog for adding any movie or TV show to the personal library with status selection, optional 1.0–10.0 rating, notes, and 409 conflict handling.
- `LibraryDetailModal` — Comprehensive tracking modal:
  - Status pill selection and personal rating dropdown.
  - Personal notes editor with save feedback.
  - Movie tracking: viewing event logging form (date, rating, notes) and chronological viewing history timeline.
  - TV tracking: overall progress bar, "Mark All Watched" batch action (with specials toggle), season-by-season accordion, per-episode watched toggles, and per-season ratings.
  - Delete entry action with confirmation modal.
- `MediaCard` — Reusable catalogue card with image generator, TMDB attribution, and "Add to Library" integration.
- `EmptyState`, `ErrorState`, `LoadingSpinner`, `TmdbAttribution`.

**State Management & Data Fetching:**

- Typed `ApiClient` class (`apps/web/src/lib/api-client.ts`) with custom fetch wrapper, typed error handling, and abort controller support.
- React state with custom hooks (`useDebounce`) and modal lifecycle state.

**Does not:**

- Contain business logic (recommendation scoring, statistics aggregation, etc.).
- Connect to TMDB, PostgreSQL, or Ollama directly.
- Perform embedding or ML operations.

---

### 2.2 Backend — `apps/api/` [Implemented & Active]

**Technology:** NestJS with TypeScript

**Implemented Modules & Services:**

- `DatabaseModule`: Global database access via `PrismaService`, `VectorRepository` (pgvector raw SQL operations), `SingleUserBootstrap` (validates and seeds deterministic user anchor), and `DatabaseErrorMapper` (maps Prisma/Postgres/trigger errors to HTTP exceptions).
- `ObservabilityModule`: Operational pipeline execution tracking via `PipelineTrackingService` (`startRun`, `completeRun`, `failRun`, `heartbeat`, `reconcileStaleRuns`) and `HeartbeatThrottler`, backed by `pipeline_runs` using PostgreSQL `clock_timestamp()`, strict metadata allowlists, authored safe error summaries, non-blocking error handling, and `OnModuleInit` stale-run reconciliation. Kept strictly separate from personal viewing analytics (`StatsModule`, `DashboardModule`).
- `HealthModule`: System health checks and pgvector status diagnostics (`GET /api/health`).
- `TmdbModule`: TMDB integration with `TmdbHttpClient` (Bearer token auth, transport-level pacing with $\ge$100ms serialized promise chain, exponential retry, rate limiting), `TmdbMapper`, `CatalogueRepository`, `TmdbService`, `DiscoverController`, and `TmdbController`. (Interactive single-title ingestion endpoints remain uninstrumented in `pipeline_runs`.)
- `CatalogueModule`: Local database catalogue browsing, filtering, search, and details endpoints (`GET /api/catalogue/movies`, `/tv`, `/movies/:id`, `/tv/:id`).
- `LibraryModule`: Personal library management (`POST/GET/PATCH/DELETE /api/library`, viewing events, episode progress, mark-all-watched, season ratings).
- `DashboardModule`: Consolidated dashboard data aggregation (`GET /api/dashboard/overview`, `/stats`, `/continue-watching`, `/recent-activity`, `/quick-picks`).
- `StatsModule`: Live viewing statistics calculations and metrics (`GET /api/stats/overview`, `/genres`, `/activity`, `/ratings`).
- `ImportModule`: Personal tracking data import with RFC 4180 CSV parsing, strict ISO 8601 validation, TMDB catalogue resolution, atomic `READ COMMITTED` transactions, and `PipelineTrackingService` instrumentation (`import_json`, `import_csv`) recording non-PII counters and outcomes (`POST /api/import/json`, `/api/import/csv`).
- `ExportModule`: Personal tracking data export providing full-fidelity JSON backups (symmetric with v1.0 import) and flat RFC 4180 CSV exports with `REPEATABLE READ` snapshot isolation, zero silent data loss enforcement, and `no-store` cache headers (`GET /api/export/json`, `/api/export/csv`).
- **Stage 5.1–5.2 Runtime Integration:** All generation paths emit `ml_embedding_generation` run history through `PipelineTrackingService`. Manual development generation requires one-use approval. NestJS owns telemetry and Python remains a stateless JSONL compute CLI.
- **Daily catalogue synchronization:** The API registers an opt-in UTC cron job with NestJS. `CatalogueSyncService` acquires the `sync_catalogue` lease, reads bounded trending, popular and release pages, and checkpoints unique media IDs before fetching details. Each title transaction checks the lease and preserves existing UNKNOWN and SYNTHETIC rows. Changed embedding inputs use the existing revision and staleness triggers. The final checkpoint and pipeline outcome commit together.
- **Ongoing TV series.** Daily discovery includes verified ongoing shows outside the feeds. The checkpoint retains season refresh requests across status changes. Each season transaction rechecks the catalogue lease and parent identity. For a numbering change, every existing TMDB episode ID must appear in the same season. The transaction moves affected rows through unused positions to support swaps without changing IDs or progress links. Count discrepancies allow additions only and leave the show pending. Header transactions batch new cast and credit rows and retain the existing revision triggers on name changes.
- **Scheduled embeddings.** The local scheduler chains generation to a committed daily success or partial success, after releasing the catalogue lease. The separate scheduled capability checks the latest daily run, a one-hour time limit, and a local database, role, model and activation-time binding. Selection and persistence restrict titles to the activation window through sync completion. The existing embedding lease, model checks and atomic promotion apply to every cohort. Scheduled generation grants no cutover authority. See [local settings and retry behavior](../README.md#automatic-embeddings-after-the-daily-sync).
- Swagger / OpenAPI documentation automatically generated and served at `/api/docs`.

**Does not:**

- Contain ML logic (embedding generation, clustering, UMAP). Those live in the Python `ml/` package.
- Render the UI.

---

### 2.3 Shared Packages — `packages/` [Implemented & Active]

**`packages/shared/`:** Shared TypeScript types, interfaces, DTOs, and utility functions used by both `apps/web` and `apps/api`:

- Dashboard types: `DashboardOverviewResponse`, `DashboardStats`, `ContinueWatchingItem`, `RecentActivityItem`, `QuickPickItem`, `NextEpisodeInfo`.
- Statistics types: `StatsOverviewSummary`, `GenreStatItem`, `ActivityTimelineItem`, `ActivityTimelineData`, `RatingDistributionBucket`, `RatingStatsData`, `StatisticsPageData`.
- Import & Export types: `ExportDocument`, `ImportDocument`, `ImportEntry`, `ImportViewingEvent`, `ImportEpisodeProgress`, `ImportSeasonRating`, `ImportResponse`, `ImportValidationError`, `CsvImportRow`.
- Library types: `LibraryMediaType`, `LibraryStatus`, `LibraryEntryResponse`, `ViewingEventResponse`, `EpisodeProgressResponse`, `SeasonRatingResponse`, `LibraryEntryStats`.
- Media types: `MovieDetails`, `TvShowDetails`, `SeasonDetails`, `EpisodeDetails`, `Genre`, `PersonCredit`.
- TMDB types: search results, trending/popular responses, pagination contracts.
- Health and vector diagnostic types.

**`packages/config/`:** Shared ESLint, Prettier, and TypeScript configurations ensuring strict type checking and consistent formatting across the monorepo.

---

### 2.4 Python ML Package — `ml/` [Offline computation]

**Technology:** Python 3.12, Pytest, Ruff, Sentence Transformers and scikit-learn HDBSCAN. UMAP supplies the map layout.

**Active Baseline & Implemented Tooling:**

- Python virtual environment with `pyproject.toml` packaging and dependency groups (`ci`, `dev`, `ml`).
- Ruff linting and formatting configured and clean across `ml/`.
- Predefined Evaluation Probes (`ml/benchmark/fixtures/probes_v1.json`): 50 probes across 5 strata (38 movies, 12 TV shows) with verified canonical TMDB IDs and PB-45 approved alias handling.
- Catalogue Fixture Extraction Pipeline (`ml/benchmark/scripts/prepare_catalogue_fixture.py`): bracketed canonical text serialization, deterministic cast ordering, synthetic-title regex filtering, read-only session enforcement, staged artifact publication with atomic rollback, and probe identity validation (`matches_probe_identity()`, `APPROVED_PROBE_ALIASES`, `ProbeIdentityMismatchError`).
- Seeding Pipeline Infrastructure (`ml/benchmark/scripts/generate_candidate_manifest.py`, `run_seeding_batch.py`): Candidate manifest generation with TMDB discovery endpoints, 25% non-English language quota, probe exclusion, atomic write, deterministic SHA-256 digest; resumable batch runner with dry-run default, dual `--execute` + `CINESPHERE_ALLOW_CATALOGUE_SEEDING=true` safeguards, atomic checkpointing, and partial TV retry queue.
- Pytest suite configured with 105 automated unit and integration tests passing in `ml/tests/` (including disposable PostgreSQL integration tests and 57 tests for candidate validation, diversity quotas, execution safeguards, checkpoints, and partial TV recovery).

**Implemented Benchmark Outcome:** Stage 5.0.4 evaluated MiniLM and MPNet across 50 probes; TD-08 accepted MPNet. Nemotron was excluded by owner decision.

**Production ML responsibilities (implemented and planned):**

- Generate semantic embeddings for catalogue items using Sentence Transformers.
- Derive positive and negative preference vectors from eligible title embeddings. NestJS owns the similarity cache and its refresh.
- Run HDBSCAN clustering on high-dimensional embedding space.
- Run UMAP to generate 2D coordinates for visualization only.
- Leave taste snapshots and recommendation scoring to NestJS.
- Emit validated JSONL output to NestJS, which performs all runtime PostgreSQL persistence, lease fencing, and cutover via `VectorRepository`.

**Operating model:** Scripts run on-demand — triggered manually, by the backend, or on a schedule. There is no permanently running ML service.

---

### 2.5 Infrastructure & CI — `infrastructure/` & `.github/` [Implemented & Active]

**Local Development Environment:**

- PostgreSQL 16 with pgvector extension (`pgvector/pgvector:pg16`) via `docker-compose.yml`.
- Next.js and NestJS run on the host system with fast HMR.

**Continuous Integration (`.github/workflows/ci.yml`):**

The repository enforces automated CI across three discrete, reliable jobs:

1. **`typescript` (TypeScript Monorepo):** Runs against a containerized `pgvector/pgvector:pg16` service; executes `pnpm install --frozen-lockfile`, `prisma generate`, `typecheck`, `lint`, `format:check` (Prettier), `pnpm test` (unit tests across monorepo), `prisma migrate deploy`, `pnpm test:integration` (backend PostgreSQL integration tests), and `pnpm build`.
2. **`python` (Python ML Package):** Runs on Python 3.12; installs the dedicated, lightweight `ci` dependency group (`pip install "./ml[ci]"`, containing `pytest`, `ruff`, and `psycopg2-binary` without unnecessary heavy ML packages); executes `python -m ruff check ml/`, `python -m ruff format --check ml/`, and `python -m pytest ml/tests -v` (48 tests).
3. **`e2e` (E2E Tests via Playwright):** Runs upon successful completion of the `typescript` job (`needs: typescript`); spins up the PostgreSQL service container; deploys migrations; builds the API; starts the NestJS API and Next.js web server in the background with fail-closed polling loops; warms up application routes; executes the 39 Playwright workflow tests against the dedicated test database (`CINESPHERE_E2E_DATABASE_URL`); and uploads Playwright report artifacts upon failure.

---

## 3. Data Flow

### 3.1 User Requests a Recommendation

```mermaid
sequenceDiagram
    participant UI as Frontend (Next.js)
    participant API as Backend (NestJS)
    participant DB as PostgreSQL
    participant ML as Python preference CLI

    UI->>API: POST /api/recommendations/generate
    API->>DB: Read library and eligible embeddings
    opt Changed preference input
        API->>ML: Send JSONL snapshot
        ML-->>API: Return separate preference signals
    end
    API->>DB: Retrieve candidates and recent history
    API->>API: Score, rank and explain
    API->>DB: Save batch, ranked records and successful run atomically
    API-->>UI: Return saved batch
    UI->>API: GET /api/recommendations
    API->>DB: Read latest saved batch
    API-->>UI: Return snapshot without generating or counting views
    UI->>API: POST /api/recommendations/:id/impressions after display
    API->>DB: Record display event once per event ID
```

### 3.2 ML Pipeline Execution (NestJS-Orchestrated Stateless JSONL — Stage 5.1+)

```mermaid
sequenceDiagram
    participant API as NestJS (EmbeddingBatchService)
    participant Track as PipelineTrackingService
    participant DB as PostgreSQL (pgvector + job_leases)
    participant Py as Python CLI (ml/scripts/generate_embeddings.py)

    API->>Track: startRun('ml_embedding_generation')
    API->>DB: acquireLease('embedding_generation')
    API->>DB: Query eligible/stale catalogue metadata
    API->>Py: spawn(JSONL input)
    Py-->>API: JSONL output (768d L2-normalized vectors)
    API->>DB: Verify lease & locks -> stage/promote vectors (VectorRepository)
    API->>DB: releaseLease('embedding_generation')
    API->>Track: completeRun(SUCCEEDED / PARTIAL_SUCCESS)
```

> **Note:** Stage 5.0 offline benchmark scripts in `ml/benchmark/` used read-only `psycopg2` connections to extract the 2,000-item `catalogue_snapshot_v1.jsonl` fixture. For Stage 5.1+ production execution, runtime PostgreSQL access is consolidated strictly in NestJS (`V0.7.9` Section 5).

### 3.3 TMDB Data Fetch and Cache

```mermaid
sequenceDiagram
    participant UI as Frontend
    participant API as Backend
    participant DB as PostgreSQL
    participant TMDB as TMDB API

    UI->>API: GET /api/catalogue/movie/:tmdbId
    API->>DB: Check if movie is cached
    alt Movie cached
        DB-->>API: Return cached record
    else Not cached
        API->>TMDB: Fetch movie details
        TMDB-->>API: Return movie data
        API->>DB: Store in catalogue
        DB-->>API: Return stored record
    end
    API-->>UI: Return movie details
```

---

## 4. Database Responsibilities

PostgreSQL with pgvector serves as the single data store. Its responsibilities:

| Responsibility                                        | Table/Schema Area                                    |
| ----------------------------------------------------- | ---------------------------------------------------- |
| Catalogue metadata (movies, TV, seasons, episodes)    | Catalogue tables                                     |
| Personal library entries, statuses, ratings, progress | Library tables                                       |
| Semantic embeddings (pgvector `vector` type)          | `MediaEmbedding`                                     |
| Precomputed cosine similarity neighbours              | `MediaSimilarity`                                    |
| Cluster assignments and UMAP 2D coordinates           | `ClusterAssignment`, `UniversePoint`                 |
| Recommendation records, scores, and reasons           | `RecommendationRecord`                               |
| Recommendation feedback and impressions               | `RecommendationFeedback`, `RecommendationImpression` |
| Taste profile and historical snapshots                | Computed profile and daily snapshots                 |
| User preferences and settings                         | `UserPreference`                                     |

> See [`DATABASE_DESIGN.md`](DATABASE_DESIGN.md) for the full proposed schema.

---

## 5. Embedding and Similarity Architecture

This is a critical design area. The rules are firm:

1. **Embeddings are generated from:** item overview, genres, keywords, cast/character names where available, inferred themes, tone descriptors, and narrative style descriptors. The specific content representation is a pending decision (TD-07, TD-08) to be validated on real data.

2. **Cosine similarity is used** for all nearest-neighbour calculations. This is computed in high-dimensional embedding space — never on UMAP 2D coordinates.

3. **UMAP coordinates are for visualization only.** They are stored separately from embeddings and must never be used as input to similarity computation, recommendation scoring, or clustering.

4. **HDBSCAN clusters** are computed on the high-dimensional embedding space. HDBSCAN is preferred over k-means because it handles variable-density clusters and correctly marks noise points (items that don't belong to any cluster).

5. **Nearest neighbours are precomputed** and stored in `MediaSimilarity`. The pgvector `<=>` operator (cosine distance) is used for database-side vector operations. Exact nearest neighbour search is acceptable at typical catalogue sizes; approximate nearest neighbour (pgvector HNSW index) may be enabled if performance requires it.

```mermaid
flowchart LR
    Raw["Item content\n(overview, genres,\nkeywords, cast, themes)"]
    Embed["Sentence Transformer\nEmbedding\n(high-dimensional)"]
    pgvector[("pgvector\n(stored in PostgreSQL)")]

    Cosine["Cosine Similarity\nNearest Neighbours"]
    HDBSCAN["HDBSCAN Clustering"]
    UMAP["UMAP\n(2D coords only)"]

    Reco["Recommendation\nScoring"]
    Map["Movie Universe\nVisualization"]

    Raw --> Embed
    Embed --> pgvector
    pgvector --> Cosine
    pgvector --> HDBSCAN
    pgvector --> UMAP
    Cosine --> Reco
    HDBSCAN --> Map
    UMAP -->|"2D coords\n(viz only)"| Map
    Cosine -->|"precomputed\nneighbours"| Map
```

---

## 6. Recommendation System Architecture

The recommendation engine is **independent of LLM availability**. Ollama enhances certain features but is never required for recommendations.

### 6.1 Scoring Model

```
Score = 0.35·S + 0.25·P + 0.20·M + 0.10·Q + 0.10·N
```

| Component               | Description                                                                     | Source                     |
| ----------------------- | ------------------------------------------------------------------------------- | -------------------------- |
| S — Semantic Similarity | Cosine similarity between item embedding and positive user preference embedding | pgvector                   |
| P — Preference Match    | Match against genre, theme, and style preference signals derived from library   | Library ratings + feedback |
| M — Mood Match          | Match against current mood context (predefined mood categories or LLM-parsed)   | User input / Ollama        |
| Q — Quality Signal      | Normalized TMDB rating × popularity, adjusted for recency                       | TMDB metadata              |
| N — Novelty             | Penalizes items too similar to recently recommended or recently watched         | Recommendation history     |

**These weights are initial experimental values and must be configurable.** They are not proven optimal. Weights should be tunable via configuration and evaluated over time against stored recommendation outcome data.

#### Stage 5.6 baseline calculations

The internal NestJS `ScoringService.rank()` scores the Stage 5.5 pool without an LLM. It returns the five unweighted components and their weighted sum in `RecommendationScoreBreakdown`. Results sort by descending total, retaining candidate order on ties. A missing positive profile still returns `NO_POSITIVE_PROFILE`.

To override the defaults, set `RECOMMENDATION_WEIGHTS` to a JSON object such as `{"S":0.35,"P":0.25,"M":0.20,"Q":0.10,"N":0.10}`. Supply exactly these five finite, nonnegative numbers with sum one. Invalid configuration stops scoring.

- **S** clamps the positive-profile cosine to [0, 1].
- **P** uses genres and TMDB keywords as proxies for themes and style. Each distinct tag on a current eligible library title receives positive support equal to its rating for 7–10 or opposition of `11 − rating` for 1–4. Unrated and neutral entries contribute neither. For each candidate tag use `(support + 5) / (support + opposition + 10)` to shrink sparse evidence toward 0.5. Average tags within each available group, then average the groups equally. No tags gives 0.5.
- **M** matches a predefined mood (`light`, `tense`, `adventurous`, `romantic` or `reflective`) against trimmed, lowercased genre and keyword names. Any exact match scores 1, a miss scores 0 and absent mood or tags score 0.5.
- **Q** multiplies the vote average divided by 10, popularity scaled as `p / (p + 50)` for nonnegative p, and a release factor of `0.9 + 0.1 × 2^(-ageDays / 365)`. Age starts at zero on release or first air. An unknown date gets no recency bonus. Missing rating or popularity gives 0.5.
- **N** subtracts the highest cosine clamped to [0, 1] from 1 across current embeddings of titles viewed in the previous 30 days and any caller-supplied recent recommendations. An exact repeat scores 0. No usable history gives 0.5. Generation supplies the last 30 days of saved recommendations. Impressions are tracked separately.

Scoring uses a separate read-only snapshot and rejects a candidate that changed embedding or revision, lost eligibility or entered the library after retrieval. These heuristics are experimental. Synthetic tests verify calculations and ordering, and do not measure personal satisfaction.

### 6.2 User Preference Representation

A single averaged "user embedding" loses information about preference polarity. CineSphere maintains:

- **Positive preference embedding:** weighted average of embeddings of titles rated highly or given positive feedback. Weights are proportional to rating or feedback strength.
- **Negative preference embedding:** low personal ratings or explicit dislike. An unrated drop, an unscored watch and `already_watched` carry no negative weight.

The stateless `ml/scripts/derive_preferences.py` CLI reads one JSONL snapshot from stdin. Each eligible movie or show contributes at most once. It returns separate weighted means, counts and a null vector for an absent or cancelling direction. The internal NestJS `PreferenceService.current()` reads the configured user’s title ratings and current eligible vectors in one read-only snapshot. The transaction closes before Python runs. The next read after a committed edit, import, removal or vector change derives fresh signals if the input changed. Only the latest successful result and its input digest are cached in memory. A failed refresh returns an error. No profile table or public endpoint is required.

Personal ratings take precedence. Ratings of 7–10 contribute their value to the positive mean. Ratings of 1–4 contribute `11 − rating` to the negative mean. Half-steps from 4.5 to 6.5 are neutral. Without a rating, the initial weights are 10 positive for `watched_and_loved`, 10 negative for `watched_and_disappointed` and 7 negative for `not_my_type`. Interest, lack of interest and prior viewing do not imply a taste judgment. The same weights feed genre and keyword preferences. Feedback never creates library entries or assigns personal ratings.

Stage 6.2 resolves the most recent feedback per owner and movie or TV title across batches. A fresh decision supersedes the previous one for future passes. Only `interested` keeps the item eligible, subject to normal exclusions. `not_interested` and `already_watched` suppress the item without penalizing related titles. Explicit taste judgments suppress the item and contribute the weights above. Candidate retrieval filters before limiting. Scoring and publication recheck exclusions. The original weighted formula and MMR remain unchanged.

#### Candidate retrieval

The internal `CandidateService.generate(take)` requests the current positive profile. Without a positive direction it returns `NO_POSITIVE_PROFILE`. Otherwise, `VectorRepository` takes a separate read-only snapshot, applies the Stage 5.3 eligibility checks and excludes all current library entries before limiting results. Viewing events belong to these entries. A concurrent rating edit can affect the next call.

The profile is a weighted mean, so the query ranks the full eligible set with pgvector cosine distance instead of merging cached title neighbours. Equal distances sort by movie first, then UUID within type. The pool defaults to 100 and accepts 1–500. An empty `READY` pool means no eligible titles remain outside the library. Stage 5.6 owns composite scoring.

### 6.3 Diversity Modes

| Mode            | Behaviour                                                                       |
| --------------- | ------------------------------------------------------------------------------- |
| Safe (Familiar) | High weight on semantic similarity. Narrow candidate pool. Low novelty penalty. |
| Balanced        | Default weights as above.                                                       |
| Experimental    | Increased novelty weight. Broader candidate pool. Wider diversity within batch. |

Both `diversity-v1` and `discovery-v1` use these experimental settings. An explicit `diversityMode` overrides the saved preference for one request. The initial default is `balanced`. Multiply the configured semantic and novelty weights by the factors below and normalize all five weights to sum to one. Balanced uses the original weights unchanged.

| Mode         | Pool limit | S factor | N factor | Relevance λ |
| ------------ | ---------: | -------: | -------: | ----------: |
| safe         |         50 |      1.5 |      0.5 |        0.95 |
| balanced     |        100 |        1 |        1 |        0.80 |
| experimental |        200 |     0.75 |        2 |        0.65 |

After scoring, greedy maximal marginal relevance keeps the highest-scoring title first. Each subsequent selection maximizes `λ × totalScore − (1 − λ) × redundancy`. Redundancy is the maximum cosine similarity to any selected title, clamped to [0, 1]. Vectors come from the same read-only scoring snapshot. Ties preserve the original scoring order. Selection ends at the requested limit or pool exhaustion. Stored ranks reflect selection order and stored scores remain the weighted totals.

An optional category filters the scored pool before diversification. The first matching rule wins for each candidate in a given snapshot. These experimental thresholds use the existing semantic (S), preference (P) and novelty (N) scores.

1. Hidden Gems requires S ≥ 0.35, TMDB average ≥ 7 from at least 100 votes and known popularity in [0, 50).
2. Similar to Favourites requires S ≥ 0.60 against the positive profile.
3. Unexpected Discoveries requires 0.35 ≤ S < 0.60, P > 0.50 and N ≥ 0.40.

A sparse category returns fewer items without fallback. Omitting the category includes unclassified candidates too. The standard eligibility checks and library exclusions apply throughout.

Phase 6 acceptance compared one Familiar and one Experimental batch generated sequentially. Both saved ten unique titles with reconciled scores and successful pipeline runs. Familiar returned ten TV shows with mean novelty 0.184. Experimental returned four movies and six TV shows with mean novelty 0.441. Recent recommendations can influence novelty in the second run. These observations do not establish subjective quality or guarantee a media ratio.

The Phase 5 baseline produced an all-TV list. Semantic diversification can reduce repeated themes but imposes no movie or TV quotas. Existing `baseline-v1` batches keep their original ranks and scores.

### 6.4 Recommendation Evaluation

Stage 6.3 reads the local owner's READY batches, feedback, impressions and library in one read-only repeatable-read transaction. It reports each batch and groups comparisons by recorded algorithm version. This is observational evidence. Differences in exposure, mood, diversity mode and category can confound comparisons.

- Each record counts once as exposed if it has an impression or feedback. For each typed title, only the newest generated batch with exposure strictly before library creation gets credit for the retained entry's current rating and first observed watchlist addition. Timestamp ties at millisecond precision receive no library credit. Repeated displays never multiply conversions.
- Acceptance is interested or watched and loved divided by all latest per-record decisions except already watched. Watchlist conversion is credited additions divided by exposed records. It is a lower bound when tracking started late. Imports can also cause additions. Current ratings and retained library entries can change, so reports can change without modifying scores.
- The evaluation rubric grades personal ratings of 9–10, 7–8.5, 4.5–6.5 and 1–4 as 3, 2, 1 and 0 respectively. Otherwise loved earns 3, interested 2 and explicit negative decisions 0. Prior viewing and missing feedback alone are unjudged. These grades never feed back into scoring.
- Precision@10 counts grades ≥ 2 in the first ten stored ranks divided by ten. NDCG@10 discounts gain `2^grade − 1` by `log2(rank + 1)` and divides by the best ten gains in the entire batch. Unjudged ranks retain their slots with zero observed gain. Inspect `judgedAt10` for coverage.
- Fewer than ten items or no top-ten judgments yields null for both metrics. Zero ideal gain yields null NDCG. Version rankings average defined batch values equally. Rates and mean personal ratings pool counts. Zero denominators yield null.

### 6.5 Recommendation Explanations

Stage 6.4 uses the five saved component scores and the batch's effective weights. NestJS multiplies each score by its weight, orders contributions from largest to smallest and describes the leading contributors, including ties. Neutral mood and preference values are labelled explicitly. Midpoint quality and novelty values can reflect missing inputs, so the explanation avoids inferring their cause. No language model or current preference lookup is involved.

New records store the summary as their reason. Reads preserve the original reason and return a separate `explanation` with the summary and ordered contributions. Missing or invalid weights yield `null` and the UI falls back to the saved reason. The web app scales contributions to points out of 100 and rounds for display only. They explain relevance, while the stored rank also reflects any diversification.

### 6.6 Taste Profile

Stage 6.5 serves `GET /api/profile/taste` in local mode only. NestJS reads library ratings, latest feedback and verified TMDB taxonomy in one read-only repeatable-read transaction. A movie and series with the same UUID remain distinct. Personal ratings override feedback, including neutral ratings. The Stage 6.2 taste weights apply. Unrated drops, interest, lack of interest and prior viewing alone are neutral. The profile does not require embeddings or change recommendation scores.

The `taste-v1` rules use genres directly and map normalized keywords through an explicit vocabulary for the other five dimensions. Each title contributes once per label. The share is the supporting weight divided by all weight on that side, including unclassified titles. Labels sort by descending share, then title count, then name. A title can support several labels, and a label can have evidence on both sides.

Confidence is a volume heuristic, `n / (n + 5)`. For each label, n counts distinct supporting titles on that side. Overall, n counts non-neutral titles with at least one matched label. Five titles give 50% confidence. This does not estimate predictive accuracy. Sparse metadata yields explicit gaps. Optional narration remains separate.

### 6.7 Taste Evolution

Stage 6.6 reuses the same profile builder in an opt-in local NestJS job. The job reads a consistent profile and library count under repeatable read and inserts once per owner and UTC day. Concurrent captures preserve the first successful insert. Startup and midnight UTC use the same operation. Failed captures log a sanitized error. Hosted mode disables capture and refuses history reads.

`GET /api/profile/taste/evolution` returns the latest 90 snapshots newest first with private, no-store caching. The page compares weighted shares in percentage points only when each date has at least five titles on the chosen side and three supporting that label. This heuristic limits early noise without establishing statistical significance.

---

### For You controls

After loading the private saved list, the web client reads the diversity preference. The selected mode applies to the next generation. A separate PUT saves only that mode. The client omits unset mood and discovery filters. Only an explicit generation request can replace the displayed list. If the result is uncertain, the user can review History before reloading. No write retries run automatically.

Each card submits feedback against the saved recommendation ID. A failed submission retains its decision and UUID for an explicit retry. A different decision receives a fresh UUID. While a mutation is pending, the page disables other mutations. Opening the page records no impression.

### 6.8 Recommendation History

Stage 6.7 serves `GET /api/recommendations/history` only to the local owner with private, no-store caching. One read-only repeatable-read transaction retrieves every batch in descending generation time and UUID order. Records retain their original ranks, scores, reasons and source. The first recorded impression and latest feedback belong to that specific record.

A typed movie or TV ID links each occurrence to the current library entry. The addition time can predate the batch. A completed entry or a viewing event indicates a watch. Ratings use the current personal rating. Removing an entry removes the library evidence. These descriptive outcomes do not change the evaluation attribution rules or imply clicks.

---

## 7. Local vs. Hosted Operating Mode

| Capability                | Local Mode                        | Hosted Portfolio Mode                  |
| ------------------------- | --------------------------------- | -------------------------------------- |
| Core library tracking     | ✓ Available                       | Five fictional favourites              |
| TMDB search and catalogue | ✓ Available                       | Search within the curated subset       |
| Recommendation engine     | ✓ Available (live computation)    | Ten static similar-title examples      |
| Movie Universe map        | ✓ Available (live embedding data) | ✓ Available (precomputed fixture)      |
| Statistics                | ✓ Available                       | ✓ Available (from fixture data)        |
| Ollama LLM features       | ✓ Available (if Ollama running)   | ✗ Disabled                             |
| Conversational discovery  | ✓ Available (if Ollama running)   | ✗ Disabled                             |
| Personal data             | ✓ Full personal data              | ✗ Anonymized/curated fixture only      |
| Embedding generation      | ✓ Runs on-demand                  | Pre-deployed — no on-demand generation |

**Hosted portfolio mode is isolated.** With `HOSTED_MODE=true`, NestJS boots `PortfolioModule` with the approved archive. It registers `GET /api/portfolio` and the three Universe reads. The API binds to loopback for local rehearsal. The personal application, Prisma, `SingleUserBootstrap`, scheduled jobs, telemetry, Swagger and write controllers are absent. The server checks the compressed bytes before decompression and explicitly selects display fields. Vectors, hashes and personal overlays stay out of responses.

Next.js selects a separate read-only shell at build time. It mounts the existing interactive map on `/universe` and renders fixture views elsewhere. Direct personal links show an unavailable message. The server enforces access independently of the UI.

The public demo still needs a hosting decision and explicit deployment approval.

---

## 8. Optional LLM Integration Architecture

```mermaid
flowchart TD
    Request["API Request requiring LLM"]
    Check{"Ollama\navailable?"}
    OllamaCall["Ollama HTTP API\nCall"]
    Fallback["Return structured\nfallback response"]
    Response["API Response"]

    Request --> Check
    Check -->|"Yes (OLLAMA_ENABLED=true\n+ health check passes)"| OllamaCall
    Check -->|"No"| Fallback
    OllamaCall --> Response
    Fallback --> Response
```

Ollama integration points:

1. **Conversational discovery** — parse natural language into catalogue filter parameters.
2. **Taste profile narration** — generate a readable prose description of the structured taste profile.
3. **Mood interpretation** — map freeform mood descriptions to genre/theme/tone signals.

None of these integration points affect the recommendation scoring pipeline. The recommendation engine never calls Ollama.

---

## 9. Error Handling Strategy

**At the API boundary:**

- All controllers use validation pipes (NestJS `ValidationPipe`) to reject malformed requests with clear error messages.
- API errors return consistent JSON error shapes with an HTTP status code, error code, and message.
- 500-level errors are caught by a global exception filter and logged without exposing internal stack traces to the client.

**TMDB API failures:**

- If TMDB is unavailable, return cached data if present, or a clear error message.
- Apply retry logic with exponential backoff for transient failures.
- Rate limit errors (429) are handled with automatic retry after the specified delay.

**Ollama failures:**

- If Ollama is not reachable, the backend marks LLM features as unavailable.
- LLM-dependent API endpoints return a `503` with a `LLM_UNAVAILABLE` error code.
- The frontend renders an appropriate fallback or disabled state — no unhandled error.

**Import failures:**

- Validation errors for individual import records are collected and returned in the response.
- Invalid records are never silently discarded.
- If the transaction fails mid-import, the entire operation rolls back.

**ML pipeline failures:**

- Scripts emit detailed error output and exit with non-zero codes.
- Partial results are not written to the database — write operations occur after all computations succeed.
- The API does not expose ML pipeline failures directly to users; it surfaces a simplified status.

---

## 10. Security Boundaries

- **Secrets:** All API keys, database credentials, and configuration are injected via environment variables. `.env` is excluded from version control. `.env.example` documents required variables without values.
- **Input validation:** NestJS uses a global validation pipe with transformation, whitelisting and rejection of unknown DTO fields. Individual routes still need explicit DTOs or parameter validation.
- **Database:** Use Prisma queries or tagged SQL with bound values. Three provenance services use the fixed statement `SET TRANSACTION READ ONLY` without dynamic input.
- **Import files:** Uploaded files are validated for content type, structure, and size before processing. File contents are never executed or eval'd.
- **Access:** `SingleUserBootstrap` identifies the local owner. The local API has no sign-in or global authentication guard. CORS limits browser origins. Keep the personal API private. Only the separate fixture application is intended for demonstration.
- **Rate limits:** `TmdbHttpClient` paces outbound calls, limits concurrency and retries 429 responses. The API has no global inbound request limiter.
- **Logging:** Keep personal data out of diagnostics. Import request logs use format and byte count. Database health failures and mapped database errors use fixed messages. Review other logging paths separately.

---

## 11. Scalability Considerations

CineSphere is a single-user personal application. The architectural choices below are appropriate for this scale:

| Area                  | Current Approach             | Upgrade Path (If Needed)                                                       |
| --------------------- | ---------------------------- | ------------------------------------------------------------------------------ |
| Vector search         | pgvector exact cosine search | Enable HNSW index for approximate nearest neighbour if search latency degrades |
| Embedding computation | On-demand Python scripts     | Dedicated ML service (not needed now)                                          |
| Database              | Single PostgreSQL instance   | Managed PostgreSQL (Neon, Supabase) for hosted deployment                      |
| Caching               | No explicit cache layer      | Add database query result caching if measured latency warrants it              |
| Background jobs       | On-demand scripts            | Simple job queue (pg-boss, BullMQ) if real-time triggers become necessary      |

**Do not introduce Redis, Kafka, Kubernetes, or other infrastructure without a demonstrated, measured performance problem.** Document the problem before proposing the solution.

---

## 12. Architectural Decisions Log

| ID    | Decision                                            | Rationale                                                                                                                                                                                                                            |
| ----- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| AD-01 | TypeScript monorepo                                 | Shares types between frontend and backend without duplication. Single repository simplifies development.                                                                                                                             |
| AD-02 | Python ML as offline scripts, not a service         | No justification for a persistent ML service at this scale. Scripts are simpler to maintain and debug.                                                                                                                               |
| AD-03 | PostgreSQL as the sole data store                   | Avoids polyglot persistence complexity. pgvector brings vector operations into PostgreSQL.                                                                                                                                           |
| AD-04 | Prisma ORM                                          | Type-safe database access. Prisma's migration system is appropriate for a TypeScript project. Raw SQL used only where Prisma cannot express the operation (pgvector).                                                                |
| AD-05 | UMAP for visualization only                         | UMAP distorts distances. Using 2D coordinates for similarity would produce incorrect results. The original high-dimensional embeddings are the semantic source of truth.                                                             |
| AD-06 | HDBSCAN over k-means                                | HDBSCAN finds natural cluster boundaries and handles noise. k-means requires a predetermined cluster count and assumes spherical clusters.                                                                                           |
| AD-07 | Recommendation engine independent of LLM            | LLM unavailability must not break recommendations. LLMs are probabilistic and difficult to evaluate. Deterministic scoring is auditable and improvable.                                                                              |
| AD-08 | On-demand TMDB fetch and local cache                | Avoids bulk catalogue processing upfront. Grows the local catalogue incrementally as the user explores.                                                                                                                              |
| AD-09 | Separate positive and negative preference signals   | A single averaged user embedding loses polarity information. Maintaining both produces more precise preference matching.                                                                                                             |
| AD-10 | Atomic import transactions                          | Partial imports that corrupt the database are worse than failed imports. Roll back cleanly.                                                                                                                                          |
| AD-11 | Turborepo with pnpm workspaces (TD-02 resolved)     | Selected over Nx. Provides fast task orchestration, pipeline caching, and native Next.js integration without Nx's high maintenance overhead or enterprise complexity.                                                                |
| AD-12 | Prisma + pgvector isolated pattern (TD-04 resolved) | Prisma manages standard relational schema and migrations (`CREATE EXTENSION IF NOT EXISTS vector`). pgvector vector calculations are strictly encapsulated in `VectorRepository` via parameterized `$queryRaw`. Avoids a second ORM. |

---

## 13. Resolved Technical Decisions Detail

### 13.1 Resolution of TD-02: Monorepo Tooling (Turborepo vs. Nx)

- **Selected:** Turborepo 2.x with pnpm 10 workspaces (`pnpm-workspace.yaml`).
- **Evaluation Summary:**
  1. _Configuration Complexity:_ Turborepo uses a single declarative `turbo.json`, whereas Nx introduces project graphs, executors, and heavy generator plugins.
  2. _Next.js & NestJS Integration:_ Turborepo natively supports Next.js App Router and allows NestJS to compile cleanly via Nest CLI without framework plugins.
  3. _Dependency Management:_ Fully delegated to pnpm workspaces (`workspace:*`), ensuring fast, symlinked, deterministic installations.
  4. _Maintenance Overhead:_ Minimal. Turborepo stays unobtrusive and does not require periodic monorepo framework migration scripts.
- **Python ML Decoupling:** The `ml/` Python package operates independently with its own `pyproject.toml` and virtual environment, completely decoupled from JavaScript workspace dependency graphs.

### 13.2 Resolution of TD-04: Prisma + pgvector Integration Pattern

- **Selected:** Hybrid Prisma Relational + Encapsulated pgvector Raw SQL (`VectorRepository`).
- **Evaluation Summary:**
  1. _Relational Operations:_ Handled 100% by Prisma Client (type-safe queries, relations, interactive transactions).
  2. _Extension & Migration Management:_ Handled via Prisma migrations (`CREATE EXTENSION IF NOT EXISTS vector;` executed in migration SQL).
  3. _Vector Operations:_ pgvector cosine similarity operators (`<=>`) are executed via parameterized `prisma.$queryRaw` queries strictly inside `apps/api/src/database/vector.repository.ts`.
  4. _Anti-Scatter Rule:_ Raw SQL is never permitted inside NestJS controllers or general domain services. All vector operations must route through `VectorRepository`.
  5. _TD-08 Dependency Handling:_ Vector dimensions were resolved in Stage 5.0.4 (`all-mpnet-base-v2`, `N = 768`). Stage 5.1 M1-A migrated `media_embeddings` (`vector(768)`), `embedding_coordination`, `job_leases`, and the partial HNSW index; production vector generation remains pending.

---

## 14. Operational Observability & Power BI Reporting Architecture

CineSphere separates **operational observability** from **personal viewing statistics** (`StatsModule`, `DashboardModule`).

### 14.1 Three-Domain Data Boundary

1. **Domain A — Application Data (`public` schema):** Catalogue metadata (`movies`, `tv_shows`, `seasons`, `episodes`, `genres`, `keywords`, `persons`, `person_credits`), personal library & tracking (`users`, `user_library_entries`, `viewing_events`, `episode_progress`, `season_ratings`), and future vectors/recommendations.
2. **Domain B — Operational Telemetry (`public` schema, zero FKs to personal tables):** `pipeline_runs` (Implemented) plus proposed `data_quality_results` and `database_metric_snapshots`. Never stores `userId`, private filenames, personal ratings, notes, watch history, or credentials.
3. **Domain C — Reporting Layer (`reporting` schema, Planned):** Read-only SQL views (`vw_*`) exposed exclusively to a least-privilege read-only PostgreSQL role (`cinesphere_bi_ro`) for Power BI Desktop (Import mode). Never exposes personal user tables.

### 14.2 Five Observability Layers

| Layer                                 | Purpose                                                                              | Current State                                                                                      | Planned Additions                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **1. Pipeline Execution Tracking**    | Run status, trigger, `clock_timestamp()` duration, heartbeats, counters, safe errors | **Implemented:** `pipeline_runs`, `PipelineTrackingService`, `HeartbeatThrottler`, `ImportService` | `ml_embedding_generation` verified on development; `CatalogueSyncService` (Stage 5.2) verified |
| **2. Data Quality Monitoring**        | Aggregated DQ check results & bounded failure diagnostics                            | **Planned** (Stages 5.3–5.4)                                                                       | `data_quality_results` table + scheduled/on-demand DQ checks                                   |
| **3. Ingestion & Catalogue Health**   | Catalogue completeness, missing overviews, stale metadata, ingestion failure rates   | **Partial:** catalogue `syncedAt` + `pipeline_runs` exist                                          | `vw_catalogue_health` & `vw_embedding_coverage` views                                          |
| **4. Database & Storage Performance** | Table/index/pgvector sizes, dead tuples, vacuum stats, index usage                   | **Planned** (Post-Stage 5.1)                                                                       | Lightweight periodic `database_metric_snapshots` + `vw_database_storage_summary`               |
| **5. Data Lineage & Impact**          | Dataset-level source → transformation → downstream dependency map                    | **Planned** (Post-Stage 5.4)                                                                       | Static dataset-level lineage metadata + `vw_dataset_lineage` (no column-level engine)          |

### 14.3 Observability & Reporting Flow

```mermaid
flowchart LR
    subgraph Implemented["Implemented"]
        Import["ImportService\n(import_json / import_csv)"]
        TMDBIngest["TmdbService\n(interactive cache-fill)"]
        Cat["Catalogue Tables\n(movies, tv_shows, ...)"]
        PT["PipelineTrackingService\n& HeartbeatThrottler"]
        PR[("pipeline_runs\n(PostgreSQL)")]
    end

    subgraph Planned["Planned (Stages 5.1–5.4+)"]
        Embed["EmbeddingBatchService\n(ml_embedding_generation)"]
        Vec[("media_embeddings\n(pgvector 768d)")]
        DQ["DQ Runner\n(Aggregated Checks)"]
        DQR[("data_quality_results\n& db_metric_snapshots")]
        Views["reporting.vw_*\n(Read-Only SQL Views)"]
        Role["cinesphere_bi_ro\n(Read-Only Role)"]
        PBI["Power BI Desktop\n(Import Mode, 5 Dashboards)"]
    end

    Import --> PT
    Embed --> PT
    Embed --> Vec
    TMDBIngest --> Cat
    PT --> PR
    DQ --> DQR
    PR --> Views
    DQR --> Views
    Cat --> Views
    Vec --> Views
    Views --> Role
    Role --> PBI
```

## Movie Universe clustering

Phase 8.1 Unit 1 runs offline with `python ml/scripts/cluster_catalogue.py` from the repository root using the ML or CI dependencies. It consumes one newline-terminated UTF-8 JSON object per line on stdin. The caller supplies eligible records and closes stdin. The CLI has no database access.

- The header requires `version` set to `clustering-v1`, the pinned `modelName` and `modelVersion`, `count` (2–10,000), `minClusterSize` (2–count) and `minSamples` (1–count, including the point itself).
- Exactly that many items follow. Each contains UUIDs `embeddingId` and `mediaId`, `mediaType` (MOVIE or TV), `metadataRevision`, lowercase SHA-256 `contentHash`, `title`, string arrays `genres` and `keywords`, and a finite unit-length 768-value `embedding`. Limits are 1 MiB per line and 256 MiB total. The complete inventory must fit in memory.
- One scikit-learn HDBSCAN fit uses Euclidean distance and excess of mass on the original vectors in embedding UUID order. Each group takes its number in first-member order. The closest members to the mean direction supply up to five representative IDs. Repeated terms enriched over the inventory supply labels, with genre and numbered fallbacks.
- Stdout contains cluster records, one assignment per embedding (null cluster for noise), then a summary with sizes, noise count, configuration and library versions. The input digest covers UUID-sorted validated item JSON serialized by Pydantic with LF after each item. Retain the header alongside the digest. Require exit zero, a final summary and matching identities and counts before consuming any output.

Unit 2 adds a read-only NestJS operator. From the repository root, use `pnpm --filter @cinesphere/api evaluate:clustering <database-oid> <cluster-system-identifier> <absolute-python-path>` with an approved local development target. This command uses the API database configuration and refuses E2E overrides. It instantiates the repository directly to avoid application startup jobs. A read-only repeatable-read transaction verifies the target, selects current media and retrieves vectors in pages of 512. The database connection closes before fitting.

The operator compares minimum cluster sizes 10, 20 and 30 with minimum samples 5 and 10 on one inventory of 30–10,000 items. Append `--refine` after the Python path to run the 10/5 baseline and [seven smaller settings](PROJECT_PLAN.md#81-clustering-evaluation) instead. The operator checks assignment order, membership, representatives, sizes and the shared input digest. Stdout includes representative catalogue titles and aggregate statistics. Keep this output local. Pairwise cosine means weight every unordered pair equally and exclude noise. Empty comparisons return null. Evaluation never saves telemetry or assignments. UMAP provides visualization coordinates separately. Neither clustering nor recommendation scoring depends on Ollama.

Labels require support from at least two members and at least a quarter of the group. Enriched terms rank by support times a rarity factor of `sqrt(log(inventory size / titles with term))`. Only a genre on at least half the members can appear as a second term. NestJS appends a representative title to repeated display labels. These labels can change independently of membership and must never serve as cluster identifiers.

After separate migration and publication approval, run `pnpm --filter @cinesphere/api persist:clustering --publish-g <database-oid> <system-identifier> <absolute-python-path> <reviewed-input-sha256>` from the repository root. Use the Python worker's input digest from read-only evaluation, which hashes the ordered Pydantic item JSON lines including line feeds. The command verifies the local development target before starting a pipeline run and fits only G (5/2, Euclidean EOM).

The fit runs outside the transaction. Publication takes short SHARE locks on movies, TV shows, embedding coordination and vectors, reloads the complete input and rejects drift. Cluster rows, assignments including noise and pipeline success commit together. Duplicate input and recipe pairs fail without replacing a version. Check pipeline history and [version records](DATABASE_DESIGN.md#318-clusterassignment) before attempting another publication. No automatic runs or retries.

### Universe projection

From the root use `pnpm --filter @cinesphere/api project:universe --preview <database-oid> <system-identifier> <absolute-python-path> <cluster-run-id> [parent-cluster-run-id]`. Preview reads the current inventory and matching published version in read-only transactions. It returns local embedding IDs and coordinates without telemetry. Only after separate migration and publication approval, replace `--preview` with `--publish` to commit a new projection, points and pipeline success atomically after rechecking the inventory.

The stateless Python worker checks the ordered cluster input digest and projects all 30 to 10,000 original unit vectors, including noise. UMAP 0.6.1 uses cosine distance, 15 neighbours, minimum distance 0.1, compatibility layout, one thread and seed 42 for fit and transform. Coordinates are signed integer millionths to preserve exact positions through JSON and PostgreSQL. Divide both axes by 1,000,000 for layout units. Semantic neighbours always come from the high-dimensional system.

To extend a map, first publish a new cluster inventory containing all previous items unchanged plus additions. Supply the prior cluster run as parent. The worker recomputes the original anchor fit in UUID order, checks exact positions at stored precision, preserves previous points and transforms only additions. This saves layout movement, not fit time. For removals, changed records or anchor drift, review a fresh layout without a parent. Reproducibility across different numerical environments is not guaranteed.

### Movie Universe API

NestJS serves the latest successful projection in a read-only, repeatable-read transaction per request. Pass the returned `version` (cluster run UUID) to pin the layout across calls. Missing maps or unavailable source IDs return 404. Catalogue visibility and library status remain current even with a pinned layout.

- `GET /api/universe/items` returns points in embedding UUID order with titles, genres, posters, catalogue IDs, cluster numbers and coordinates in layout units. Use `page` (from 1), `limit` (default 100, maximum 500), inclusive `bbox=minX,minY,maxX,maxY`, `mediaType=movie|tv`, `cluster` (0 selects unassigned points), `genre` (exact name) and `q` (title substring). Both text filters ignore case.
- `GET /api/universe/clusters` returns versioned labels, descriptions, stable CSS colours and published sizes, including a separate noise count. Sizes describe the original layout. Item totals reflect filters and exclude removed, stale or replaced embeddings.
- `GET /api/universe/item/:id/neighbours` takes the point's embedding UUID. It returns the source and up to 20 visible targets in cached cosine rank order. Missing targets leave rank gaps. Map distance never determines relevance.

Items and neighbours include only the local owner's library status as an overlay. Hosted mode skips the library query and omits this field.

### Movie Universe visualization

The Next.js `/universe` route fetches the legend first and pins its version across 500-item pages. A changed total, wrong version, duplicate ID or incomplete page stops the load. The 10,000-item projection limit bounds the client inventory. Filters and title highlighting operate locally. The detail panel reads cached semantic neighbours on demand.

PixiJS loads in the browser. Shared circle textures display cluster colours, grey unassigned points and optional cyan library rings. The renderer draws on changes, including resize, pan and pointer-centred zoom. The searchable title list provides a keyboard path and remains available if graphics initialization fails.
