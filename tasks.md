# CineSphere — Project Progress Tracker

> **Maintenance Rule:** Update this file whenever a task is completed, deferred, added, or blocked. Never claim progress that has not been verified and tested. Mark tasks complete only after implementation is confirmed working.

---

## Project Overview

| Field             | Value                                                                             |
| ----------------- | --------------------------------------------------------------------------------- |
| Project           | CineSphere                                                                        |
| Type              | Personal movie and TV tracking, discovery, recommendation, and analytics platform |
| Architecture      | TypeScript monorepo (Next.js + NestJS) with separate Python ML package            |
| Phase             | **Phase 10 — Deployment and Portfolio Preparation**                               |
| Current Milestone | 10.2 local rehearsal passed. Hosting undecided. Phase 7 remains deferred.         |
| Last Updated      | 2026-12-31                                                                        |

### 5.0.4 Embedding Model Benchmark Execution (Stage 5.0.4)

**Decision:** Model C (Nemotron) excluded by explicit owner decision. Two models remain:

- **Model A:** `sentence-transformers/all-MiniLM-L6-v2` (384d, efficiency baseline)
- **Model B:** `sentence-transformers/all-mpnet-base-v2` (768d, quality baseline)

**Headline Metrics:** MacroPooledRecall@10, MRR@10, ILD per spec Section 8.5

- [x] Stage 5.0.4-A: Benchmark readiness audit completed
- [x] Stage 5.0.4-A: Spec corrected in-place for two-model protocol
- [x] Stage 5.0.4-B: Benchmark foundation implemented and verified
  - [x] `config.py` — model config & path constants
  - [x] `validate_fixture.py` — fixture integrity + schema validation
  - [x] `tokenizer_audit.py` — token-count audit for both models
  - [x] `embed_catalogue.py` — embedding generation + cache with manifest
  - [x] `retrieve_candidates.py` — top-20 retrieval + union pool
  - [x] `generate_annotation_sheet.py` — blinded annotation artifacts
  - [x] `compute_metrics.py` — MacroPooledRecall@10, MRR@10, ILD + paired bootstrap CI
  - [x] `hardware_profile.py` — warmup, latency, throughput, RSS
  - [x] `run_benchmark.py` — orchestrator CLI
  - [x] `test_benchmark_foundation.py` — fixture + config + cache tests
  - [x] `test_benchmark_runner.py` — retrieval + metrics + bootstrap tests
- [x] Stage 5.0.4-C: Tokenizer audit completed
- [x] Stage 5.0.4-D: Embedding generation + cache completed
- [x] Stage 5.0.4-E: Retrieval + union pool completed
- [x] Stage 5.0.4-F: Blinded annotation artifacts generated
- [x] Stage 5.0.4-G: Human annotation & integrity audit completed (1,623 candidates across 50 probes; 1,612 graded, 11 null placeholders in PB-40; audit verdict: READY WITH DOCUMENTED EXCLUSIONS)
- [x] Stage 5.0.4-H: Metric computation + bootstrap CI completed
  - [x] `evaluation_exclusions_v1.json` — explicit 42-record Option A exclusion manifest (including PB-40 grade-3 `005f1807-2fb3-5e9f-925b-edee776404c3`), leaving original worksheet & pools untouched
  - [x] `evaluate_benchmark_h.py` — exclusion-aware evaluation (1,581 valid candidates across 50 probes, 679 relevant / 902 non-relevant, PB-40 retained=27), MacroPooledRecall@10 (`min(10, |PooledRelevant_q|)` denominator), MRR@10, ILD@10, and 10,000-iter stratified paired bootstrap (`seed=42`)
  - [x] `benchmark_metrics_h_v1.json`, `benchmark_report_h_v1.md`, `reproducibility_manifest_h_v1.json` generated and verified reproducible
  - [x] `test_stage_5_0_4_h.py` — 55 tests covering manifest integrity, filtered annotations, Recall/MRR/ILD, bootstrap, and determinism
- [x] Stage 5.0.4-I: TD-08 Decision Record — **ACCEPTED** by project owner (`sentence-transformers/all-mpnet-base-v2`, revision `9a3225965996d404b775526de6dbfe85d3368642`, 768d, `max_seq_length=384`, right-side truncation, L2 normalized; `all-MiniLM-L6-v2` rejected; evidence: Stage 5.0.4-H/I)
- [x] Stage 5.0.4-J: CUDA / GPU Embedding Performance Evaluation completed (`NVIDIA GeForce RTX 3050 6GB Laptop GPU`, `torch 2.14.1+cu126`, isolated `.venv-gpu`; FP32 `batch_size=32` achieved `86.41 rec/s` / `56.09×` speedup vs CPU with `1.0` Top-10 overlap)

---

## Overall Progress

```
Phase 1  — Project Foundation                  ████████████████  100% (monorepo, docker, pgvector, prisma, tooling, CI workflow stabilized)
Phase 2  — Catalogue and TMDB Integration      ████████████████  100% (Phase 2A schema, Phase 2B ingestion, Phase 2C discovery, Phase 2.5 Discover UI)
Phase 3  — Personal Library and Tracking       ████████████████  100% (Stages 3.0–3.8: DB foundation, integrity, REST API, Frontend Library, Dashboard, Statistics Foundation, E2E hardening — COMPLETE)
Phase 4  — Statistics and Data Import/Export   ████████████████  100% (Stages 4.1, 4.2, 4.3, 4.4, 4.5 complete — Phase 4 COMPLETE)
Phase 5  — Recommendation Engine Foundation    ████████████████  100% (accepted with limitations)
Phase 6  — Recommendation Intelligence         Complete with limitations
Phase 7  — Local LLM Integration               Deferred (optional)
Phase 8  — Movie Universe                      Complete with limitations
Phase 9  — Testing, Security and QA            Complete with limitations
Phase 10 — Deployment and Portfolio Prep       10.1–10.2 verified locally, deployment pending
```

---

## Blocked Tasks

1. ~~**Benchmark Fixture Generation (`catalogue_snapshot_v1.jsonl`):** RESOLVED — Stage 5.0.3-B.2-G seeding and fixture generation completed. Fixture committed at HEAD `55caa62`.~~
2. **Production Embedding Infrastructure (Stage 5.1):**
   - **COMPLETE (2026-12-28)** — Stage 5.1 complete for the approved TMDB scope. The last verified development run covered all 1,999 eligible titles. The 3,636 UNKNOWN records remain excluded. The four absent probes and synthetic provenance remain outside the approved scope.

---

## Pending Technical Decisions

| ID    | Decision                                | Context                                                                                                                                                                                                                                         | Status       |
| ----- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| TD-01 | License selection                       | No license chosen yet. Decide before public release.                                                                                                                                                                                            | **Open**     |
| TD-02 | Monorepo tooling                        | Choose between Turborepo and Nx. Resolved: Turborepo with pnpm workspaces (lightweight, zero unnecessary plugins).                                                                                                                              | **Resolved** |
| TD-03 | NestJS module structure                 | Decide on module boundary strategy. Resolved: Feature/domain modular architecture with global database module.                                                                                                                                  | **Resolved** |
| TD-04 | Prisma + pgvector strategy              | Prisma lacks native vector operators. Resolved: Prisma for relational models + isolated parameterized `$queryRaw` in `VectorRepository`.                                                                                                        | **Resolved** |
| TD-05 | Frontend state management               | Determine whether Zustand, Jotai, or React Context is sufficient for client state before significant UI work begins.                                                                                                                            | **Open**     |
| TD-06 | Recommendation weight tuning strategy   | Initial scoring weights (S=0.35, P=0.25, M=0.20, Q=0.10, N=0.10) are unvalidated. Document evaluation methodology and when weights should be revised.                                                                                           | **Open**     |
| TD-07 | TMDB data seeding scope                 | Decide which TMDB datasets to pre-fetch at startup versus on-demand. Avoids processing entire catalogue.                                                                                                                                        | **Open**     |
| TD-08 | Embedding model selection               | **ACCEPTED (2026-11-26):** `sentence-transformers/all-mpnet-base-v2` (`9a3225965996d404b775526de6dbfe85d3368642`), 768d, `max_seq_length=384`, right-side truncation, L2 normalized. Rejected: `all-MiniLM-L6-v2`. Evidence: Stage 5.0.4-H/I/J. | **Accepted** |
| TD-09 | Public portfolio anonymization strategy | Owner approved the frozen 96-title fixture with fictional favourites and static picks. Personal data is excluded by construction.                                                                                                               | **Resolved** |
| TD-10 | Authentication approach                 | Single-user local app may use a simple password or no auth. Hosted demo needs at minimum a read-only public view with optional owner login.                                                                                                     | **Open**     |

---

## Phase 1 — Project Foundation

**Objective:** Establish the monorepo structure, tooling, development environment, CI baseline, and documentation foundation.

**Dependencies:** None (starting phase).

**Completion Criteria:**

- Repository structure matches the documented target layout.
- All applications run locally via Docker Compose.
- Linting, formatting, and type-checking pass on an empty codebase.
- Core documentation files are in place and internally consistent.
- `.env.example` is defined with all required variables.

---

### 1.1 Documentation and Architecture

- [x] Create `tasks.md` — project progress tracker
- [x] Create `README.md` — project overview and local setup guide
- [x] Create `docs/PROJECT_PLAN.md` — vision, scope, requirements, phases
- [x] Create `docs/ARCHITECTURE.md` — system architecture and component design
- [x] Create `docs/DATABASE_DESIGN.md` — proposed database schema and ER diagram
- [x] Create `docs/AI_DEVELOPMENT_GUIDE.md` — AI coding agent standards and workflow
- [x] Create `.cursor/rules/cinesphere.mdc` — Cursor project-wide instructions
- [x] Create `AGENTS.md` — Antigravity engineering guidelines & project instructions
- [x] API specification documentation — Superseded by live OpenAPI/Swagger documentation generated at `/api/docs`
- [x] Cross-check all documentation for consistency

### 1.2 Repository Initialization

- [x] Initialize Git repository with a meaningful `.gitignore`
- [x] Establish root configuration files (`.editorconfig`, `.gitattributes`, `.dockerignore`, `.nvmrc`)
- [x] Set up TypeScript monorepo root (`package.json`, `tsconfig.json`, `pnpm-workspace.yaml`, `turbo.json`)
- [x] Choose and configure monorepo tool (Turborepo with pnpm workspaces) — see TD-02
- [x] Scaffold `apps/web/` — Next.js 14+ App Router + TypeScript + Tailwind CSS
- [x] Scaffold `apps/api/` — NestJS + TypeScript REST API + Swagger
- [x] Scaffold `packages/shared/` — shared TypeScript types, DTOs, and contracts
- [x] Scaffold `packages/config/` — shared ESLint and TypeScript configurations
- [x] Scaffold `ml/` — Python package with `pyproject.toml` and test suite
- [x] Add `docs/` directory structure

### 1.3 Developer Tooling

- [x] Configure ESLint for TypeScript (frontend and backend)
- [x] Configure Prettier project-wide
- [x] Configure TypeScript strict mode in all TypeScript packages
- [x] Configure Python linting and formatting (Ruff)
- [ ] Configure pre-commit hooks (Husky + lint-staged or pre-commit for Python) — Optional / Deferred (enforced via Turbo & CI)
- [x] Confirm all tooling passes across packages (`build`, `typecheck`, `lint`, `format:check`, `test`)

### 1.4 Docker Compose and Infrastructure

- [x] Create `docker-compose.yml` for local development
  - [x] PostgreSQL 16 with pgvector extension enabled (`pgvector/pgvector:pg16`)
  - [ ] Next.js dev server container (Optional / Deferred — run outside Docker on host for fast HMR)
  - [ ] NestJS dev server container (Optional / Deferred — run outside Docker on host for fast HMR)
  - [ ] Optional Ollama container (Deferred to Phase 7)
- [x] Create `.env.example` with all required environment variables documented
- [x] Create local `.env` with development defaults (git-ignored)
- [x] Confirm `docker compose up` starts all core services without errors
- [x] Verify PostgreSQL is accessible with the configured credentials
- [x] Verify pgvector extension installs and operates correctly (`<vector 0.8.7>`)
- [x] Verify database volume persistence across container restarts

### 1.5 Database and ORM Baseline

- [x] Configure Prisma with PostgreSQL connection
- [x] Enable pgvector extension via initial migration (`20261105000000_init_pgvector`)
- [x] Document Prisma + pgvector interaction pattern (see TD-04)
- [x] Create initial Prisma schema skeleton (`User`, `SystemConfig`)
- [x] Confirm Prisma client generates successfully (`prisma generate`)
- [x] Verify VectorRepository parameterized vector queries and health status diagnostic endpoint

### 1.6 CI Baseline (Complete & Stabilized)

- [x] Set up GitHub Actions workflow (`.github/workflows/ci.yml`)
  - [x] Containerized PostgreSQL 16 service with `pgvector/pgvector:pg16` and healthcheck
  - [x] Prisma Client code generation (`pnpm prisma:generate`) prior to typecheck
  - [x] Type-check across monorepo packages (`pnpm typecheck`)
  - [x] Lint (`pnpm lint`) and code formatting check (`pnpm format:check`)
  - [x] Unit tests across monorepo packages (`pnpm test` — 189 tests passing)
  - [x] Database migration deployment (`prisma migrate deploy`)
  - [x] Backend PostgreSQL integration tests (`pnpm test:integration` — 137 tests passing across 7 suites)
  - [x] Production build compilation (`pnpm build` — Next.js static pages + NestJS build)
  - [x] Python ML checks (Ruff lint/format & Pytest — 4/4 passing)
  - [x] Dedicated E2E job: explicitly pre-starts Next.js dev server and waits for readiness before Playwright runs (fixes CI environment timing regression)

---

## Phase 2 — Catalogue and TMDB Integration

**Objective:** Integrate with the TMDB API to fetch, store, and search movie and TV metadata. Establish the catalogue as a local cache.

**Dependencies:** Phase 1 complete (database running, Prisma configured).

**Completion Criteria:**

- TMDB API integration fetches movie and TV details reliably.
- Catalogue records are stored in PostgreSQL.
- Search returns accurate results.
- Rate limiting and error handling are in place.
- TMDB attribution is correctly implemented.

---

### 2.1 TMDB API Client (Phase 2B Complete)

- [x] Implement a typed TMDB API client (`TmdbHttpClient`) with Bearer token authentication
- [x] Implement configurable base URL, timeout handling, and exponential backoff retries (respecting `Retry-After`)
- [x] Separate concerns cleanly: `TmdbHttpClient` (HTTP/retry), `TmdbMapper` (transform), `CatalogueRepository` (Prisma upsert/transactions), and `TmdbService` (orchestration)
- [x] Store and validate TMDB credentials securely via backend environment variable (`TMDB_READ_ACCESS_TOKEN` required; Bearer token auth; API-key query fallback removed during Phase 2B security audit)
- [x] Unit test client retry logic, rate limit handling, authentication headers, and response mappings without external API calls

### 2.2 Catalogue Data Model (Phase 2A Complete & Verified)

- [x] Finalize and migrate simplified `Movie`, `TvShow`, `Season`, `Episode` schema
- [x] Migrate `Genre`, `Keyword`, `Person`, and single combined `PersonCredit` models
- [x] Write Prisma migration (`20261106000000_catalogue_foundation`) with PostgreSQL CHECK constraint
- [x] Create `migration_lock.toml` for PostgreSQL connector tracking
- [x] Add nullable unique constraints on `Season.tmdbId` and `Episode.tmdbId` (`20261106232000_catalogue_constraints_alignment`)
- [x] Clean up redundant indexes (`movies_tmdbId_idx`, `tv_shows_tmdbId_idx`, `persons_tmdbId_idx`)
- [x] Confirm Prisma client reflects the schema correctly (`prisma generate`)
- [x] Add PostgreSQL integration tests for database constraints, relationships, unique indexes, and cascade behaviors (37/37 passing)

### 2.3 Catalogue Seeding and Ingestion (Phase 2B Complete)

- [x] Implement on-demand movie ingestion by TMDB ID (`POST /api/catalogue/ingest/movie/:tmdbId`)
  - [x] Ingest metadata, release date, runtime, poster/backdrop paths, adult flag
  - [x] Ingest and associate genres and keywords
  - [x] Ingest and link cast members via `PersonCredit`
- [x] Implement on-demand TV show ingestion by TMDB ID (`POST /api/catalogue/ingest/tv/:tmdbId`)
  - [x] Ingest TV metadata, first/last air dates, season/episode counts, genres, keywords, cast
  - [x] Ingest individual seasons and episodes (supporting specials / season 0) with bounded per-season transactions
- [x] Ensure 100% idempotent ingestion and relationship synchronization on repeated requests
- [x] Document endpoints in Swagger/OpenAPI
- [x] Automated PostgreSQL integration tests for movie and TV ingestion idempotency and concurrency (42/42 passing)
- [x] Conduct Phase 2B reliability and security audit (secret sanitization in error messages, Bearer-only auth, concurrent transaction timeouts)
- [x] Implement opt-in background sync for trending and popular content
- [x] Deduplicate catalogue records across discovery sweeps by media type and TMDB ID

### 2.4 Discover API Endpoints (Phase 2C Complete)

- [x] Remote TMDB search endpoints (`GET /api/discover/tmdb/movies`, `GET /api/discover/tmdb/tv`)
  - [x] Query validation, pagination (`page`, `totalPages`, `totalResults`, `results`)
  - [x] Adult filtering with default to `false`
  - [x] Query filters: `year`, `primaryReleaseYear`, `firstAirDateYear`
  - [x] Zero persistence to PostgreSQL during search queries
- [x] Local movie catalogue endpoint (`GET /api/catalogue/movies`)
  - [x] Database-side filtering by `query` (case-insensitive substring title matching)
  - [x] Filters: `genreId`, `year`, `minRating`, `maxRating`, `language`
  - [x] Stable secondary sorting by `id asc` and configurable primary sort (`popularity`, `rating`, `releaseDate`, `title`)
  - [x] Database-side pagination with enforced maximum page size (100)
- [x] Local TV show catalogue endpoint (`GET /api/catalogue/tv`)
  - [x] Database-side filtering by `query` (case-insensitive substring name matching)
  - [x] Filters: `genreId`, `firstAirDateYear`, `minRating`, `maxRating`, `language`, `status`
  - [x] Stable secondary sorting by `id asc` and configurable primary sort (`popularity`, `rating`, `firstAirDate`, `name`)
  - [x] Database-side pagination with enforced maximum page size (100)
- [x] Local movie details endpoint (`GET /api/catalogue/movies/:id`)
  - [x] Retrieve by internal UUID (v4) with `ParseUUIDPipe` validation
  - [x] Full metadata, genres, keywords, and associated cast members via `PersonCredit` -> `Person`
  - [x] 404 response on non-existent records
- [x] Local TV show details endpoint (`GET /api/catalogue/tv/:id`)
  - [x] Retrieve by internal UUID (v4) with `ParseUUIDPipe` validation
  - [x] Full metadata, genres, keywords, associated cast members, and hierarchical seasons and episodes
  - [x] Ordered seasons (`seasonNumber asc`, preserving season 0) and ordered episodes (`episodeNumber asc`)
  - [x] 404 response on non-existent records
- [x] Unit and PostgreSQL integration tests for TMDB search, local catalogue filtering, pagination, ordering, nullable field sorting, and details endpoints (53 unit tests, 58 integration tests passing)

### 2.5 Frontend Discover Page (Phase 2.5 Complete)

- [x] Implement search input with debounce (400ms debounce hook, abort controller request cancellation)
- [x] Implement trending and popular content sections (curated trending movies, trending TV, popular movies proxy endpoints)
- [x] Implement search results page with filter sidebar (unified discovery UI with remote TMDB search and local catalogue browsing)
- [x] Display movie/TV cards with poster, title, year, rating (`MediaCard` component with TMDB image generator and fallback SVG placeholder)
- [x] Implement and verify required TMDB attribution badge and disclaimer ("This product uses the TMDB API but is not endorsed or certified by TMDB")
- [x] Handle empty states and loading states correctly (`LoadingSkeletonGrid`, `EmptyState`, `ErrorState`)
- [x] Resolved Next.js production build file locking issue; verified Next.js App Router production build (`pnpm --filter @cinesphere/web build`) with exit code 0

---

## Phase 3 — Personal Library and Tracking

**Objective:** Allow the user to track their watch history, status, ratings, and progress across movies and TV shows.

**Dependencies:** Phase 2 complete (catalogue established).

**Completion Criteria:**

- User can add, update, and remove library entries.
- Movie tracking supports all required fields.
- TV tracking supports episode and season progress.
- Dashboard shows meaningful personal data.
- All library data is persisted correctly.

---

### 3.0 Single-User Bootstrap (Stage 3.0 Complete ✅)

- [x] Implement `SingleUserBootstrap` provider — validates `CINESPHERE_SINGLE_USER_ID` UUID from env, upserts the single system user on application startup
- [x] Register in `DatabaseModule` (providers + exports)
- [x] Add `CINESPHERE_SINGLE_USER_ID` to `.env` and `.env.example`
- [x] Unit tests: 6/6 passed (`single-user-bootstrap.spec.ts`)

### 3.1 Library Data Model (Stage 3.1 Complete ✅)

- [x] Add `MediaType` enum (`MOVIE`, `TV`) and `LibraryStatus` enum (`PLAN_TO_WATCH`, `WATCHING`, `COMPLETED`, `DROPPED`) to Prisma schema
- [x] Migrate `UserLibraryEntry` model — UUID PK, userId, mediaType, nullable movieId, nullable tvShowId, status, nullable personalRating (DECIMAL 4,2), nullable notes, createdAt, updatedAt
- [x] Migrate `ViewingEvent` model — UUID PK, libraryEntryId, watchedAt, nullable rating (DECIMAL 4,2), nullable notes
- [x] Migrate `EpisodeProgress` model — composite PK (libraryEntryId, episodeId); existence denotes watched
- [x] Migrate `SeasonRating` model — UUID PK, unique (libraryEntryId, seasonId), rating (DECIMAL 4,2)
- [x] Add reverse relations to `User`, `Movie`, `TvShow`, `Season`, `Episode`
- [x] Foreign-key delete behaviour: `onDelete: Cascade` for User→ULE; `onDelete: Restrict` for Movie/TvShow→ULE; cascade for child models
- [x] Migration applied and verified: `20261107154129_phase3_models`
- [x] `prisma validate` ✅, `prisma generate` ✅

### 3.2 Database Integrity (Stage 3.2 Complete ✅)

- [x] XOR CHECK on `user_library_entries`: exactly one of `movie_id` / `tv_show_id` must be set, consistent with `media_type`
- [x] Rating half-step CHECK on `user_library_entries.personal_rating`, `viewing_events.rating`, `season_ratings.rating` (1.00–10.00, increments of 0.5)
- [x] Partial unique index: at most one `user_library_entries` row per `(user_id, movie_id)` and `(user_id, tv_show_id)`
- [x] `trg_validate_episode_progress` (VOLATILE): lock ULE (FOR SHARE) → lock Episode (FOR SHARE) → read seasonId → lock Season (FOR SHARE) → validate tvShowId matches; rejects invalid inserts/updates with SQLSTATE P0001
- [x] `trg_validate_season_rating` (VOLATILE): lock ULE (FOR SHARE) → lock Season (FOR SHARE) → validate tvShowId matches; rejects invalid inserts/updates with SQLSTATE P0001
- [x] `trg_protect_ule_tv_show_id` (VOLATILE): prevents updating `tv_show_id` on ULE when EpisodeProgress or SeasonRating records exist
- [x] `trg_protect_episode_season_id` (VOLATILE): prevents updating `season_id` on Episode when EpisodeProgress records exist for that episode
- [x] `trg_protect_season_tv_show_id` (VOLATILE): prevents updating `tv_show_id` on Season when SeasonRating or EpisodeProgress records exist
- [x] All trigger functions declared `VOLATILE` — `SELECT EXISTS` reads fresh READ COMMITTED snapshot after lock acquisition
- [x] READ COMMITTED documented as mandatory isolation level for all transactions creating/modifying library/episode/season relationships
- [x] Migration applied and verified: `20261107154249_phase3_integrity`

### 3.3 Database Foundation Verification (Stage 3.3 Complete ✅)

- [x] Fresh database reset verification: `prisma migrate reset --force` applied all 5 migrations from scratch ✅
- [x] Constraint & ownership integration tests — 41/41 passed (`phase3-constraints.integration.spec.ts`): all valid/invalid ratings, XOR media type, partial unique indexes, trigger validation (EP & SR), parent protection triggers (all 3 cases), cascade/restrict deletion rules
- [x] Concurrency integration tests — 6/6 passed (`phase3-concurrency.integration.spec.ts`): uses three independent `pg.Client` connections, `waitForBlocked()` polls `pg_blocking_pids()` to prove actual lock contention; tests all 5 parent-update race scenarios + duplicate EP insert + READ COMMITTED documentation
- [x] Prisma error experiments — 6/6 passed (`phase3-prisma-errors.integration.spec.ts`): empirically verified Prisma 6.19.3 error structures for unique violations (P2002), FK violations (P2003), CHECK violations (PrismaClientUnknownRequestError), trigger P0001 (PrismaClientUnknownRequestError via model, PrismaClientKnownRequestError/P2010 via $executeRaw), deadlocks (pg DatabaseError)
- [x] All prior unit tests: 69/69 passed
- [x] All prior integration tests: 112/112 passed (phase3 + catalogue + catalogue-discovery + tmdb-ingestion)
- [x] TypeScript strict mode: `tsc --noEmit` ✅ (0 errors)
- [x] NestJS build: `nest build` ✅
- [x] ESLint: 0 errors
- [x] AGENTS.md updated with Phase 3 section 3.5 (four-model design, ownership invariants, READ COMMITTED requirement, trigger lock order, empirically verified Prisma error characteristics, migration workflow, test commands)

### 3.4 Library API Implementation (Stage 3.4 Complete ✅)

- [x] Centralized error mapping via `DatabaseErrorMapper` (translates Prisma P2002, P2003, P2025, P2010/trigger P0001, CHECK 23514, and raw pg 40P01 deadlock to clean HTTP exceptions)
- [x] Custom half-step rating validator (`IsHalfStepRating` decorator and validation function for 1.0–10.0 in 0.5 increments)
- [x] `POST /api/library` — add movie or TV show to library (resolving tmdbId via on-demand ingestion outside transactions; user ID enforced from `SingleUserBootstrap`)
- [x] `GET /api/library` — paginated listing with status, mediaType, sortBy, sortOrder filtering and total count
- [x] `GET /api/library/:id` — get single library entry with viewing events, episode progress, season ratings, and computed watch statistics
- [x] `PATCH /api/library/:id` — update entry status, personalRating, notes under READ COMMITTED transaction isolation
- [x] `DELETE /api/library/:id` — remove library entry (204 No Content, cascades cleanly to child records)
- [x] `POST /api/library/:id/viewing-events` — append-only viewing event creation (derived watch statistics recalculate dynamically)
- [x] `POST /api/library/:id/episode-progress` — idempotent episode progress tracking (`alreadyWatched: true` flag returned when already tracked)
- [x] `DELETE /api/library/:id/episode-progress/:episodeId` — idempotent episode progress removal (204 No Content)
- [x] `POST /api/library/:id/mark-all-watched` — atomic batch episode progress insertion using `INSERT ... SELECT ... ON CONFLICT DO NOTHING` (supports `includeSpecials` flag)
- [x] `POST /api/library/:id/season-ratings` — create season rating (enforces TV entry type and valid season belonging to show)
- [x] `PATCH /api/library/:id/season-ratings/:seasonId` — update season rating (1.0–10.0 half-step validation)
- [x] Shared library contracts & DTOs in `@cinesphere/shared` (`LibraryMediaType`, `LibraryStatus`, response and request types)
- [x] Unit test suite: 108/108 passing across 12 suites (including DatabaseErrorMapper, LibraryController, LibraryService)
- [x] Integration test suite: 137/137 passing across 7 suites (including 25 new library integration tests covering CRUD, cascade delete, idempotency, TV restrictions, batch mark-all-watched, and trigger validation)
- [x] Strict TypeScript (`tsc --noEmit`), NestJS build, and ESLint 0 errors / 0 warnings across all workspaces

### 3.5 Frontend Personal Library (Stage 3.5 — Complete)

- [x] Extended `ApiClient` with all 11 library API methods (`listLibrary`, `getLibraryEntry`, `createLibraryEntry`, `updateLibraryEntry`, `deleteLibraryEntry`, `createViewingEvent`, `createEpisodeProgress`, `deleteEpisodeProgress`, `markAllWatched`, `createSeasonRating`, `updateSeasonRating`)
- [x] Added `getBackdropPlaceholderUrl()` to `tmdb-image.ts` utilities
- [x] Added `My Library` navigation link to Navbar (`/library`)
- [x] `MediaCard` extended with optional `onAddToLibrary` prop and inline "Add to Library" button
- [x] `AddLibraryModal` — dialog for adding titles to the library with status selection (4 options), optional personal rating (1.0–10.0 half-step dropdown), optional notes, 409 duplicate handling, loading/success/error states, ESC-to-close
- [x] `LibraryCard` — library entry card with poster, status badge (colour-coded), media type badge, personal rating badge, movie watch count / TV episode progress bar, Manage Tracking button, keyboard navigation (Enter/Space)
- [x] `LibraryDetailModal` — full library management modal with:
  - Backdrop hero + poster + title metadata
  - Inline status pill selector and personal rating dropdown
  - Personal notes textarea with Save button
  - **Movie**: watch count stats, Log Viewing Event form (date/rating/notes), Viewing History timeline
  - **TV**: overall progress bar, Mark All Watched with includeSpecials toggle, season-by-season accordion with episode toggle rows, season rating dropdown per season
  - Delete with confirmation dialog
- [x] `/library` page — My Library with status tabs (All / Watching / Plan to Watch / Completed / Dropped), media type toggle, sort dropdown (6 options), result count, loading skeleton, error state, empty state, paginated 5-column grid, LibraryDetailModal wired with onEntryUpdated/onEntryDeleted callbacks
- [x] Discover page — `AddLibraryModal` integrated into all 6 `MediaCard` sections (search results, trending movies, trending TV, popular movies, popular TV, catalogue results)
- [x] Home page CTAs updated to point to `/library` and `/discover`
- [x] Jest test suite for `@cinesphere/web` configured (`jest.config.js`, `src/test/setup.ts`, `jest-environment-jsdom`, `@testing-library/react`)
- [x] Frontend test suite: **81/81 tests passing across 5 suites** (`api-client.library.spec.ts`, `library-card.spec.tsx`, `add-library-modal.spec.tsx`, `library/page.spec.tsx`, `library-detail-modal.spec.tsx`)
- [x] TypeScript `tsc --noEmit`: 0 errors
- [x] ESLint `next lint`: 0 warnings, 0 errors
- [x] Next.js production build `next build`: exit 0, all pages generated (`/library` 9.23 kB, `/discover` 8.2 kB)

### 3.5B Baseline Stabilization (Complete ✅)

- [x] **CI Pipeline Root-Cause Resolution:**
  - Added PostgreSQL 16 + pgvector container service (`pgvector/pgvector:pg16`) with healthcheck to `.github/workflows/ci.yml`
  - Added explicit Prisma Client generation (`pnpm prisma:generate`) step preceding typecheck
  - Removed unnecessary `dotenv` dependency from `apps/api/package.json` `prisma:generate`
  - Added migration deployment (`prisma migrate deploy`) and backend integration test run (`pnpm test:integration`) to CI workflow
- [x] **Monorepo Package Scripts:**
  - Added `"prisma:generate": "pnpm --filter @cinesphere/api prisma:generate"` to root `package.json`
  - Added `"test:integration": "pnpm --filter @cinesphere/api test:integration"` to root `package.json`
  - Added `--runInBand` to `test:integration` in `apps/api/package.json` for deterministic sequential test execution
- [x] **Automated Test Suite Verification (Clean Local Run):**
  - Monorepo unit tests: **189/189 passing** across 17 suites (108 backend across 12 suites + 81 frontend across 5 suites)
  - Backend integration tests: **137/137 passing** across 7 suites against PostgreSQL 16 + pgvector with committed migrations
  - Python ML checks: **4/4 passing** Pytest, 100% clean Ruff lint and format check
  - Typecheck: 0 errors across 3 workspaces (`pnpm typecheck`)
  - Linter: 0 warnings, 0 errors across 3 workspaces (`pnpm lint`)
  - Formatter: 100% clean across all repository files (`pnpm format:check`)
  - Production build: exit 0 (`pnpm build` Next.js + NestJS)
- [x] **Documentation Overhaul & Synchronization:**
  - `README.md`: Aligned project status (Phase 3 Stage 3.5 complete), corrected TMDB authentication documentation to `TMDB_READ_ACCESS_TOKEN` Bearer token auth, documented `CINESPHERE_SINGLE_USER_ID`, updated setup and testing commands
  - `docs/ARCHITECTURE.md`: Changed status from "Proposed / Pre-Implementation" to "Active / Implemented Baseline (Phases 1, 2, 3.0–3.5 Verified)", documented implemented routes, components, and backend modules
  - `docs/DATABASE_DESIGN.md`: Replaced superseded conceptual models (`WatchProgress`, `PersonalRating`, `Review`, `RewatchRecord`, `Media`) with implemented Phase 3 four-model architecture (`UserLibraryEntry`, `ViewingEvent`, `EpisodeProgress`, `SeasonRating`), documented XOR CHECK, rating CHECKs, partial unique indexes, locking order, `VOLATILE` triggers, and READ COMMITTED requirement
  - `docs/PROJECT_PLAN.md`: Synchronized implementation progress across phases and milestones
  - `docs/AI_DEVELOPMENT_GUIDE.md`: Aligned test commands and validation steps
  - `AGENTS.md`: Synchronized test commands and CI standards

### 3.6 Dashboard (Stage 3.6 Complete ✅)

- [x] Aggregated viewing statistics summary (`GET /api/dashboard/stats` and overview)
  - [x] Total movies tracked and completed
  - [x] Shows currently watching and completed
  - [x] Total episodes watched and viewing events recorded
  - [x] 30-day recent activity metric combining movie `ViewingEvent` records and TV `EpisodeProgress` records (each counted once)
- [x] Continue watching section (`GET /api/dashboard/continue-watching`)
  - [x] Queries TV library entries with status `WATCHING`
  - [x] Calculates progression using canonical regular episode rule (`seasonNumber > 0`, specials excluded)
  - [x] Determines exact `nextEpisode` (SxxExx · Name)
  - [x] Progress bar with percentage and episode ratio (e.g. 50/73)
  - [x] Automatically excludes fully-watched series from continuation list without mutating status
  - [x] Sorts by most recently watched (`lastWatchedAt` desc, nulls last)
  - [x] "Manage" trigger opens `LibraryDetailModal` with live refresh
- [x] Recently watched activity timeline (`GET /api/dashboard/recent-activity`)
  - [x] Merges movie `ViewingEvent` records and TV `EpisodeProgress` records
  - [x] Chronological descending sort with relative timestamps ("just now", "Xh ago", "Xd ago", or formatted date)
  - [x] Displays movie ratings (half-step decimal) or TV season/episode numbers and names
- [x] Quick picks recommendation strip (`GET /api/dashboard/quick-picks`)
  - [x] Serves balanced popular content from existing locally ingested catalogue
  - [x] Zero external TMDB requests triggered on dashboard page loads
  - [x] Efficiently filters out titles already present in the user's library
  - [x] Inline "+ Add" button triggers `QuickAddModal` with pre-filled metadata and status selector
- [x] Consolidated overview endpoint (`GET /api/dashboard/overview`)
  - [x] Fetches stats, continue watching, recent activity, and quick picks in a single initial payload
- [x] Frontend Dashboard page (`/` route)
  - [x] Replaces landing page with fully responsive, polished Dashboard
  - [x] Responsive layout with side-by-side Continue Watching and Recent Activity on desktop
  - [x] Loading skeletons for each section and graceful error state with Retry button
  - [x] Empty state messaging for each section
  - [x] Updated Navbar label from "Home" to "Dashboard"
- [x] Test coverage & verification:
  - [x] Backend unit tests: 35 tests passing across `dashboard.service.spec.ts` (20) and `dashboard.controller.spec.ts` (15)
  - [x] Backend integration tests: 15 tests passing in `dashboard.integration.spec.ts` against PostgreSQL 16 + pgvector
  - [x] Frontend unit tests: 26 tests passing in `page.spec.tsx` covering all sections, modal workflows, loading/error states, and navigation

### 3.7 Statistics Frontend Foundation (Stage 3.7 Complete ✅)

- [x] Shared TypeScript statistics data contracts in `@cinesphere/shared` (`StatsOverviewSummary`, `GenreStatItem`, `ActivityTimelineItem`, `ActivityTimelineData`, `RatingDistributionBucket`, `RatingStatsData`, `StatisticsPageData`)
- [x] Summary cards presentation component (`StatsSummaryCards`)
  - [x] Movies Completed, TV Episodes Watched, TV Shows Completed, Average Personal Rating
  - [x] Secondary metrics bar (Movie Viewings count, Phase 4 connection indicator)
  - [x] Authentic unavailable indicator (`—`) in foundation state without fabricated zeros
- [x] Genre distribution chart (`GenreDistributionChart`)
  - [x] Top 8 genres rendered by default (sorted descending by count) with "View all" / "Show top 8" expansion toggle
  - [x] No "Other" catch-all bucket to prevent double-counting across multi-genre items
  - [x] Accessible hidden data table with full screen reader semantics
  - [x] Authentic foundation placeholder ("Analytics not yet connected")
- [x] Viewing activity timeline chart (`ActivityTimelineChart`)
  - [x] Pure Tailwind + SVG stacked column visualization (Sky-400 for movies, Violet-400 for episodes)
  - [x] Preserves baseline for zero-activity months without frontend date synthesis
  - [x] Accessible hidden data table with headers and data rows
  - [x] Authentic foundation placeholder ("Analytics not yet connected")
- [x] Personal rating distribution chart (`RatingDistributionChart`)
  - [x] 19-bucket histogram for 1.0 to 10.0 scale in 0.5 increments
  - [x] Vertical dashed guideline marking average personal rating
  - [x] Footnote displaying unrated library entries count
  - [x] Accessible hidden data table
  - [x] Authentic foundation placeholder ("Analytics not yet connected")
- [x] Dedicated Statistics route at `/statistics`
  - [x] Page header and descriptive subtitle
  - [x] Notice banner explaining Phase 3.7 foundation state and Phase 4 backend integration
  - [x] Accessible landmarks and semantic HTML (`<main>`, `<section>`, `role="region"`)
- [x] Navigation bar integration
  - [x] Added "Statistics" link to desktop and mobile navigation menus (`/statistics`)
  - [x] Active route highlighting when viewing `/statistics`
- [x] Test coverage & verification:
  - [x] 28 new unit tests across 6 test suites (`stats-summary-cards.spec.tsx`, `genre-distribution-chart.spec.tsx`, `activity-timeline-chart.spec.tsx`, `rating-distribution-chart.spec.tsx`, `page.spec.tsx`, `navbar.spec.tsx`)
  - [x] Frontend test suite expanded to 135 passing unit tests across 12 suites (from 81)
  - [x] Monorepo unit test suite expanded to 304 passing unit tests (169 backend + 135 frontend)
  - [x] Zero-dependency implementation (no heavy charting libraries; lightweight inline SVG + Tailwind)

### 3.8 Testing and Hardening (Stage 3.8 Complete ✅)

- [x] Complete Playwright E2E testing framework (`playwright.config.ts`, `apps/web/e2e/`)
- [x] Dual-server webServer management in Playwright (auto-starts NestJS API on port 4000 and Next.js frontend on port 3000)
- [x] Global test catalogue seeding via direct PG connection (`E2E_MOVIE_TMDB_ID: 9000001`, `E2E_TV_TMDB_ID: 9000002`)
- [x] Workflow A (Movie Lifecycle): 5/5 tests passed (`a-movie-lifecycle.e2e.ts` — discover local library tab → add movie → verify in library → update status to Completed & rating 8.5 & notes → reload persistence → remove from library)
- [x] Workflow B (Movie Viewing History): 4/4 tests passed (`b-movie-viewing-history.e2e.ts` — log viewing event → verify in history → log second event → multi-event independence → navigation reload persistence → library entry decoupling)
- [x] Workflow C (TV Episode Progress): 5/5 tests passed (`c-tv-episode-progress.e2e.ts` — season & episode accordion display → mark Episode 1 watched → mark Episode 2 watched → reload persistence → unmark Episode 1 with Episode 2 intact)
- [x] Workflow D (Library Detail Modal Integration): 5/5 tests passed (`d-library-modal-integration.e2e.ts` — both movie & TV entries in library → open movie modal, edit, close, reopen with zero stale data → rating persistence → notes persistence → TV entry modal episode section discrimination)
- [x] Workflow E (Dashboard Consistency): 5/5 tests passed (`e-dashboard-consistency.e2e.ts` — dashboard renders without errors → 4 stat cards with semantic labels → no crash with library data → continue watching section rendering → reload consistency)
- [x] Workflow F (Navigation & Page Integration): 6/6 tests passed (`f-navigation.e2e.ts` — all 4 navbar links navigate correctly → direct URL access for all routes → statistics foundation state indicators without fabricated numbers → empty library state → browser back/forward navigation → console error hygiene)
- [x] Defect remediation: Fixed `AddLibraryModal` dual-identifier payload conflict (`mediaId` vs `tmdbId` mutual exclusion); resolved NestJS CLI production build emitting behavior with `incremental: false` in `tsconfig.build.json`
- [x] CI Integration: Added Playwright E2E pipeline job to `.github/workflows/ci.yml` (pgvector service, migration deployment, production API startup, Chromium installation, E2E run, and report artifact upload)
- [x] Full test suite verified: 30/30 Playwright E2E tests passing, 278 monorepo unit tests (143 backend + 135 frontend), 152 backend integration tests (8 suites), 4 Python ML tests. Phase 3 fully completed.
- [x] Post-completion hardening (commit `4bcb137`): scoped `cleanupAllLibraryEntries` to `[E2E]`-prefixed test entries only (isolation defect fix); corrected `role="tab"` Playwright locator in Workflow F4; set `reuseExistingServer: true` unconditionally in `playwright.config.ts` for CI compatibility. All 30 E2E tests re-verified passing after fixes. **Phase 3 formally closed.**
- [x] E2E Database Isolation Hardening & CI Recovery: enforced dedicated test database via `CINESPHERE_E2E_DATABASE_URL` with fail-closed validation (`database-config.ts`), removed dev DB fallbacks, isolated Playwright server reuse (`reuseExistingServer: false` locally), added 19 database isolation tests (297 total unit tests), and verified clean CI formatting.
- [x] Targeted E2E Safety Hardening: tightened database name validation from loose substring matching to delimiter-aware token matching (`APPROVED_DB_TOKEN_PATTERN: /(?:^|[_-])(test|e2e)(?:$|[_-])/i`), rejecting embedded substrings such as `contest`, `mycontestdb`, `cinesphere_testing`; replaced broad/marker-based cleanup (`cleanupAllLibraryEntries`, `cleanupTestLibraryEntries`) with exact suite-scoped ID tracking (`deleteLibraryEntriesByIds`); expanded database isolation regression test suite to 64 tests (342 total monorepo unit tests across 13 backend + 12 frontend suites).

---

## Phase 4 — Watch Statistics and Data Import/Export

**Objective:** Provide personal viewing statistics and support data import/export for portability.

**Dependencies:** Phase 3 complete (library data exists).

**Completion Criteria:**

- Statistics page renders correct aggregated data.
- Import and export work reliably without data loss.
- Invalid import records are reported and never silently discarded.

---

### 4.1 Statistics Calculations

- [x] Total movies watched (completed movie titles and repeat viewing events counted independently)
- [x] Total completed TV shows and episodes watched (decoupled TV shows from episode progress)
- [x] Genre distribution (by count, using all completed titles including genre-less titles as denominator)
- [x] Average personal rating overall (rounded to 1 decimal place, null when unrated)
- [x] Rating distribution histogram (all 19 half-step buckets 1.0–10.0 + unrated count)
- [x] Monthly viewing activity (UTC parameterized database-side monthly aggregation with zero-fill)
- [ ] Seasons watched, genre distribution by time, avg rating per genre, yearly viewing activity, library status distribution, highest-rated genres (deferred to subsequent statistics enhancements)

### 4.2 Statistics API

- [x] `GET /api/stats/overview` — summary statistics (movies completed, viewing events, episodes watched, TV completed, avg rating)
- [x] `GET /api/stats/genres` — genre breakdown (sorted by count desc, name asc tie-break, with percentage)
- [x] `GET /api/stats/activity` — activity over time (parameterized SQL, 4 date-range resolution cases, 60-month limit, zero-month filling)
- [x] `GET /api/stats/ratings` — rating distribution (19 half-step buckets + unrated entries count)

### 4.3 Statistics Live Integration

- [x] Connect `/statistics` page and components to Phase 4 statistics API endpoints
- [x] Implement live data fetching via `ApiClient` (`getStatsOverview`, `getStatsGenres`, `getStatsActivity`, `getStatsRatings`)
- [x] Real network loading skeletons and API error handling with retry trigger
- [x] Verify live rendering of summary cards, genre chart, activity timeline, and rating distribution

### 4.4 Data Import (Stage 4.4 Complete ✅)

- [x] JSON import endpoint with schema validation
  - [x] `POST /api/import/json` — NestJS `FileInterceptor`, 5 MB limit
  - [x] JSON schema v1.0 parser: `version`, `exportedAt`, `entries[]`
  - [x] Validates `mediaType` (MOVIE/TV), `status`, `personalRating` (half-step 1–10), date formats, `viewingEvents`, `episodeProgress`, `seasonRatings`
  - [x] Shared TypeScript contracts in `@cinesphere/shared` (`ImportDocument`, `ImportEntry`, `ImportResponse`, etc.)
- [x] CSV import endpoint with schema validation
  - [x] `POST /api/import/csv` — NestJS `FileInterceptor`, 2 MB limit
  - [x] RFC-compliant CSV parser with quote/escape support
  - [x] Required headers: `tmdb_id`, `media_type`, `status`; optional: `personal_rating`, `notes`, `created_at`
  - [x] Row-level validation errors with row number and field references
- [x] Duplicate detection logic
  - [x] Intra-file duplicate detection (same `mediaType` + `tmdbId` appears twice → validation error)
  - [x] Pre-import check against existing library — existing entries are **skipped** (not overwritten)
  - [x] Clear skip/import counts in the import result (`total`, `imported`, `skipped`)
- [x] Import validation with detailed error reporting
  - [x] Full error accumulation pass before any database write
  - [x] Errors identify entry index (or CSV row number) and field name
  - [x] Frontend renders structured error list with per-entry diagnostics
- [x] Atomic import transactions (all-or-nothing or rollback on failure)
  - [x] READ COMMITTED Prisma `$transaction` wrapping all persistence writes
  - [x] TMDB catalogue resolution (on-demand ingestion) runs **outside** the transaction
  - [x] On any validation or database error, the entire import rolls back
- [x] Never silently discard invalid records — report all errors
  - [x] Invalid records cause the entire import to fail with a full error list
  - [x] Frontend displays "No personal tracking records were written" notice when validation errors are present
- [x] Import UI (`/import`)
  - [x] File dropzone with drag-and-drop, format detection, format guide cards
  - [x] Loading state with spinner during import
  - [x] Success result panel: total, imported, skipped counts + summary + "View My Library" link
  - [x] Validation error panel with per-entry diagnostics and footer notice
  - [x] "Import Data" link on My Library page header
- [x] Unit tests: 66 validator + 14 service + 4 controller + 11 frontend page + 5 api-client = 100 tests
- [x] Integration tests: 28 tests covering valid imports, rollback, duplicate skipping, TMDB resolution, nullable watchedAt, calendar leap-year validation, and physical line CSV reporting
- [x] E2E tests: Workflow G (3 tests — page access, validation error, successful CSV import)
- [x] Post-implementation audit & corrective fixes:
  - [x] Fix navigateTo() route union type in `apps/web/e2e/helpers/pages.ts` to include `/import`
  - [x] Replace naive CSV splitting with RFC 4180 compliant state machine parser
  - [x] Enforce mandatory ISO 8601 `watchedAt` for all `viewingEvents` records (no silent substitution)
  - [x] Pre-validate episode and season TMDB references against catalogue (reject invalid refs; no silent skip)
  - [x] Clarify atomicity semantics in `docs/IMPORT_FORMAT.md` and UI notice
  - [x] Correct API documentation in `docs/IMPORT_FORMAT.md` to HTTP 200 on success
  - [x] Add regression integration and unit tests for all audit items
- [x] Final import hardening & documentation audit (commit `c4c9ec8`):
  - [x] Finding 1 — CSV physical row number accuracy: parser `record.rowNumber` propagated to error messages (`_rowNumber`), correctly handling multiline quoted fields
  - [x] Finding 2 — Strict ISO 8601 datetime validation: replaced `Date.parse()` with strict regex requiring full datetime + explicit timezone (`Z` or `±HH:mm`) and calendar/leap-year validation (`isStrictIso8601DateTime`)
  - [x] Finding 3 — Episode progress timestamp policy: migration `20261117223000_episode_progress_watched_at_nullable` applied; `null` stored on omission instead of fabricating `new Date()`; dashboard activity null-safe guards added
  - [x] Finding 4 — Import atomicity documentation: updated `docs/IMPORT_FORMAT.md` with explicit two-phase execution breakdown (Phase 1 catalogue ingestion, Phase 2 personal tracking atomic transaction)
- [x] Final CI recovery, documentation synchronization & verification:
  - [x] Prettier format check failure resolved across all markdown and configuration files
  - [x] Synchronized `README.md`, `docs/PROJECT_PLAN.md`, and `docs/ARCHITECTURE.md` with Phase 4 (Stages 4.1–4.4 complete)
  - [x] Corrected `docs/IMPORT_FORMAT.md` atomicity and lifecycle documentation to reflect true multi-phase execution boundaries
  - [x] Type-safe filter narrowing for `watchedAt` in `dashboard.service.ts` recent activity feed
  - [x] Aligned Playwright Workflow G test payload with strict ISO 8601 datetime requirements (`2026-11-17T00:00:00Z`)
  - [x] Verified clean Prisma migration application from baseline against fresh PostgreSQL database (`cinesphere_clean_verify`)
  - [x] Re-verified all Playwright E2E suites (Workflows A–G passing) and complete monorepo test/build pipeline

### 4.5 Data Export (Stage 4.5 Complete ✅)

- [x] Shared export contract in `@cinesphere/shared`
  - [x] `ExportDocument` interface extending `ImportDocument` contract with `version: '1.0'`, `exportedAt`, `entries: ImportEntry[]`
  - [x] Fully symmetric with v1.0 import schema
- [x] Backend export service and controllers in `apps/api`
  - [x] `ExportService` with `REPEATABLE READ` snapshot isolation transaction across relational queries
  - [x] Zero silent data loss enforcement (throws `InternalServerErrorException` on missing TMDB ID or broken relations)
  - [x] Deterministic ordering: entries by `createdAt ASC, id ASC`; viewing events by `watchedAt ASC, id ASC`; episode progress by `seasonNumber ASC, episodeNumber ASC, episodeId ASC`; season ratings by `seasonNumber ASC, seasonId ASC`
  - [x] Full-fidelity JSON serialization: `personalRating` decimal to number conversion, null-safe date serialization
  - [x] RFC 4180 compliant CSV serialization: strictly 6 columns (`tmdb_id,media_type,status,personal_rating,notes,created_at`), CRLF line endings (`\r\n`), escaping quotes with `""`
  - [x] `ExportController` with `GET /api/export/json` and `GET /api/export/csv`
  - [x] HTTP headers: `Content-Disposition: attachment`, `Content-Type`, `Cache-Control: no-store, no-cache, must-revalidate, private`, `Pragma: no-cache`
  - [x] `ExportModule` registered in root `AppModule`
- [x] Frontend export interface and API client in `apps/web`
  - [x] `ApiClient.downloadBlob()`, `exportJsonBlob()`, `exportCsvBlob()` with filename parsing and traversal sanitization
  - [x] Error handling preserving structured `ApiClientError` and `AbortError`
  - [x] Dedicated `/export` page with format cards, loading spinners, and download triggers via `URL.createObjectURL`
  - [x] Explicit limitation notice clarifying CSV restores only 6 core library fields (no viewing events, episode progress, or season ratings)
  - [x] Error banner with retry and dismiss controls (`data-testid="export-error-alert"`)
  - [x] "Export Data" navigation link in `/library` header action cluster
  - [x] `/export` added to E2E helper `navigateTo` route union
- [x] Testing & verification
  - [x] Backend unit tests: 9 service tests + 4 controller tests = 13 tests (`export.service.spec.ts`, `export.controller.spec.ts`)
  - [x] Frontend unit tests: 7 API client tests + 4 page tests = 11 tests (`api-client.spec.ts`, `export/page.spec.tsx`)
  - [x] PostgreSQL integration tests (6 tests in `export.integration.spec.ts`): empty JSON/CSV, single-user isolation, read-only invariant (0 mutations), JSON full-fidelity round-trip via `ImportService`, CSV limited round-trip with explicit non-restoration assertions
  - [x] Dedicated test database protection guards (`APPROVED_DB_TOKEN_PATTERN`)
  - [x] Playwright E2E tests (Workflow H, 5 tests): format cards rendering, JSON download stream verification, CSV download stream verification, direct URL routing, error banner handling
- [x] Documentation & format synchronization
  - [x] `docs/IMPORT_FORMAT.md` updated with comprehensive Data Export section, snapshot isolation explanation, zero data loss policy, and CSV round-trip limitations
  - [x] `README.md`, `docs/PROJECT_PLAN.md`, and `docs/ARCHITECTURE.md` synchronized with Stage 4.5 completion (Phase 4 100% complete)

---

## Phase 5 — Recommendation Engine Foundation

**Objective:** Build the core recommendation pipeline — embeddings, similarity computation, candidate generation, and baseline scoring.

**Dependencies:** Phase 3 complete (library data provides preference signals). Phase 2 complete (catalogue data for candidates).

**Completion Criteria:**

- Semantic embeddings are generated for catalogue items.
- Cosine similarity nearest neighbours are precomputed.
- Preference signals are derived from library data.
- Baseline recommendation candidates are generated.
- Scoring model produces ranked candidates.
- Recommendation records are stored with reasons.

---

### 5.0 Candidate Model Evaluation & Benchmark Preparation (Stage 5.0 Pre-Implementation)

**Objective:** Design, specify, and harden the Stage 5.0 candidate embedding model benchmark pipeline before selecting an embedding model (TD-08) or writing production recommendation code.

**Authoritative Specification:** `docs/PHASE_5_TECHNICAL_DESIGN_PROPOSAL_V0.7.4_CORRECTION_ADDENDUM.md` (Internal Version V0.7.8).

- [x] Predefined Evaluation Probes (`ml/benchmark/fixtures/probes_v1.json`)
  - [x] Exactly 50 evaluation probes across 5 strata (Mainstream, International, Indie, Serialized TV, Stress Cases)
  - [x] Fixed probe media allocation: 38 movies, 12 TV shows
  - [x] Unique probe IDs (`PB-01` to `PB-50`), unique composite identities `(media_type, tmdb_id)`
  - [x] Full probe metadata: `title`, `canonical_title`, `year`, `stratum`, `selection_rationale`, `evaluation_notes`
- [x] Catalogue Fixture Extraction Pipeline (`ml/benchmark/scripts/prepare_catalogue_fixture.py`)
  - [x] Quota calculation: 2,000 total items (1,400 movies + 600 TV shows); dynamic quotas (1,362 candidate movies + 588 candidate TV shows)
  - [x] Section 8.11.1 canonical serialization (`serialize_canonical_text`): bracketed token format, `[YEAR]` for movies, `[FIRST_AIR_YEAR]` for TV, strict null/empty/whitespace omission, zero fabricated scalar fields
  - [x] Deterministic cast selection: top 5 cast members ordered by `(p.name ASC, p."tmdbId" ASC)` via `get_cast_selection_sql()` helper
  - [x] Production query SQL interpolation: fixed movie and TV queries in `fetch_full_metadata()`
  - [x] Synthetic record exclusion: regex patterns anchored with `(\s|$)` for full cross-engine compatibility between PostgreSQL POSIX regex (`~*`) and Python `re`
  - [x] Strict session read-only enforcement: `conn.set_session(readonly=True, autocommit=True)` and `SET default_transaction_read_only = on`
  - [x] Section 8.11.3 manifest builder (`build_manifest`): includes all 12 required fields, cross-artifact consistency (`record_count == movie_count + tv_count`), SHA-256 digest
  - [x] Modular artifact staging (`write_jsonl_snapshot`, `stage_fixture_artifacts`)
  - [x] Publication rollback & cleanup hardening (`publish_artifacts`): staged replacement, backup of existing files (`.old`), rollback restoring backups and unlinking newly created destinations, `PublicationRollbackError` for dual failures, `PublicationCleanupError` for post-publication backup cleanup errors
- [x] Pipeline Test Suite & Verification (`ml/tests/test_prepare_catalogue_fixture.py`)
  - [x] 44 unit and integration tests passing in `test_prepare_catalogue_fixture.py` (48 total in `ml/tests/`)
  - [x] Real PostgreSQL integration tests for `fetch_full_metadata()` (Movie & TV queries against temporary tables)
  - [x] Real PostgreSQL POSIX regex integration test (`~*`) confirming portable syntax
  - [x] Real PostgreSQL session read-only enforcement test on disposable test DB
  - [x] Publication rollback & cleanup failure scenario tests (Scenarios A, B, C, D, E, F)
  - [x] Real PostgreSQL probe identity validation integration test
- [x] Stage 5.0.3-A — TMDB Catalogue Seeding Plan & Safety Audit (Completed ✅)
  - [x] Read-only database sufficiency audit: 138 eligible movies, 106 eligible TV shows, 0 probes
  - [x] Ingestion safety boundaries established (personal tables strictly forbidden)
  - [x] Two-stage ingestion architecture designed: offline candidate manifest generation + NestJS REST ingestion
- [x] Stage 5.0.3-A.1 — Probe Integrity Audit & Plan Correction (Completed ✅)
  - [x] Master probe inventory reconstructed 100% from authoritative `probes_v1.json` fixture
  - [x] Live TMDB audit executed: 46 exact matches, 1 valid alias (`PB-45`), 3 ID mismatches detected
- [x] Stage 5.0.3-A.2 — Mandatory Probe Identity Correction & Validation Hardening (Completed ✅)
  - [x] Corrected 3 TMDB IDs in `probes_v1.json`: PB-27 (334541), PB-40 (1438), PB-46 (89708)
  - [x] Preserved PB-45 (`tmdb_id: 1920`, _Twin Peaks: The Return_) with approved alias handling
  - [x] Added `ProbeIdentityMismatchError` and conservative identity matcher `matches_probe_identity()`
  - [x] Added auditable alias registry `APPROVED_PROBE_ALIASES`
  - [x] Hardened `verify_database_readiness()` to validate stored titles against probe identity
  - [x] Hardened `prepare_catalogue_snapshot()` to fail closed on identity mismatch
  - [x] 9 new automated unit and integration tests (Tests 25–33), bringing `ml/tests` to 48/48 passing
- [x] Stage 5.0.3-A.3 — Repository Reliability Recovery & Documentation Reconciliation (Completed ✅)
  - [x] Introduced `ci` optional dependency group in `ml/pyproject.toml` including `psycopg2-binary`
  - [x] Updated GitHub Actions workflow `.github/workflows/ci.yml` with fail-closed service readiness loops
  - [x] Resolved Prettier formatting issues across tracked Markdown, JSON, and workflow files
  - [x] Reconciled `tasks.md`, `STAGE_5.0.3_TMDB_CATALOGUE_SEEDING_PLAN.md`, `README.md`, `ARCHITECTURE.md`, `DATABASE_DESIGN.md`, `PROJECT_PLAN.md`, and `AI_DEVELOPMENT_GUIDE.md`
- [x] Stage 5.0.3-B.1 — Seeding Pipeline Implementation & Safety Validation (Completed ✅)
  - [x] Stage A: Transport-level pacing in `TmdbHttpClient` (promise-chain queue, $\ge$100ms min interval, shared across all callers, fail-closed concurrency control, extended tests)
  - [x] Stage B: `ml/benchmark/scripts/generate_candidate_manifest.py` (candidate discovery, 25% non-English diversity quota, 50-probe exclusion, atomic write, deterministic SHA-256 digest)
  - [x] Stage C/D: `ml/benchmark/scripts/run_seeding_batch.py` (dry-run default, dual `--execute` + `CINESPHERE_ALLOW_CATALOGUE_SEEDING=true` safeguards, atomic checkpointing with schema/digest/API-target validation, partial TV retry queue)
  - [x] Stage E: Corrected candidate quota arithmetic in `STAGE_5.0.3_TMDB_CATALOGUE_SEEDING_PLAN.md` ($\lceil 1,224 \times 1.15 \rceil = 1,408$, $\lceil 482 \times 1.15 \rceil = 555$, request counts $\approx 4,023$)
  - [x] Added 57 new automated unit tests in `ml/tests/test_seeding_pipeline.py`, bringing `ml/tests` to 105/105 passing
  - [x] Full monorepo and CI green (TypeScript 280 unit + 242 web tests, Python 105 tests, E2E passing, build successful)
- [x] Stage 5.0.3-B.1.1 — Pre-Seeding Safety Review & Fail-Closed Corrections (Completed ✅)
  - [x] Stage A: Structured `ExecutionSummary` dataclass tracking completed, failed, skipped, and partial items; exit code 1 returned whenever unresolved items remain; exit code 0 reserved exclusively for 100% completion
  - [x] Stage B: Manifest validation at runner boundary (independent probe loading from `probes_v1.json`, reject probe IDs, duplicate detection, count verification, target/diversity enforcement, reject diagnostic manifests in execution mode)
  - [x] Stage C: Fail-closed candidate generation (`load_existing_catalogue_ids` fails closed in `--execution-ready` mode if DB audit fails, `is_executable=False` when quotas not met, `math.ceil` rounding for diversity minimums, `is_executable` covered by SHA-256 digest)
  - [x] Stage D: Target safeguards (local loopback only by default, `CINESPHERE_ALLOW_REMOTE_SEEDING=true` override required for remote targets, target URL normalization with trailing slash and lowercase host stripping)
  - [x] Stage E: Accurate rate pacing declarations (`TMDB_MAX_CONCURRENCY = 1` in `TmdbHttpClient` matching sequential promise-chain queue, updated rate-limit documentation regarding TMDB's dynamic 429 Retry-After handling)
- [x] Stage 5.0.3-B.1.2 — Final Execution-Readiness Gate Corrections (Completed ✅)
  - [x] Correction A: Strict boolean identity check (`is_executable is not True`) in `run_seeding_batch.py` rejecting missing, `null`, `False`, `0`, `1`, and `"true"` values, plus `dry_run` mode rejection
  - [x] Correction B: Recomputed language diversity (`_recompute_noneng_fraction`) directly from candidate entries instead of trusting manifest metadata, with `0.0001`-tolerance cross-check against reported metadata
  - [x] Correction C: Enforced canonical project targets (`CANONICAL_MOVIE_TARGET = 1,408`, `CANONICAL_TV_TARGET = 555`, `CANONICAL_MOVIE_NONENG_FRACTION = 0.25`, `CANONICAL_TV_NONENG_FRACTION = 0.20`) at runner boundary
  - [x] Correction D: Extended SHA-256 manifest digest in both `generate_candidate_manifest.py` and `run_seeding_batch.py` to cover `(tmdb_id, original_language)` pairs and canonical targets
  - [x] Correction E: Added `TestAdversarialTampering` suite in `ml/tests/test_seeding_pipeline.py` (17 new tests, bringing `ml/tests/` to 145/145 passing)
  - [x] Correction F: Reconciled `STAGE_5.0.3_TMDB_CATALOGUE_SEEDING_PLAN.md`, `tasks.md`, `README.md`, `PROJECT_PLAN.md`, and `ARCHITECTURE.md`
- [x] Stage 5.0.3-B.2-P — Pre-Execution Readiness & Safety Closure (Completed ✅ — No Live Ingestion)
  - [x] Fresh read-only catalogue audit: `1,249` movies (`138` eligible, `1,111` synthetic), `2,174` TV shows (`106` eligible, `2,068` synthetic, `0` incomplete seasons), `0/50` probes present, `0` duplicate/invalid `person_credits`
  - [x] Separate probe-ingestion workflow (`ml/benchmark/scripts/run_probe_ingestion.py`): ingests only the 50 probes from `probes_v1.json`, preserves PB-45 alias handling, resumable `probe_ingestion_checkpoint.json`, partial TV retry queue, dry-run default
  - [x] Personal-data pre/post snapshot verification (`ml/benchmark/scripts/verify_personal_data_snapshot.py`): read-only row counts across all 6 personal/config tables (`users`, `user_library_entries`, `viewing_events`, `episode_progress`, `season_ratings`, `system_configs`) with fail-closed delta check
  - [x] API & DB target identity verification: non-secret `databaseName`, `host`, `port` in `/api/health` (`PrismaService.checkConnection()`) + `verify_api_and_db_target()` in both runners + Prisma `?schema=` stripping in `generate_candidate_manifest.py`
  - [x] Added 24 automated tests in `ml/tests/test_probe_and_snapshot.py`, bringing `ml/tests/` to `169/169` passing
  - [x] Generated and dry-run validated fresh execution-ready candidate manifest (`1,408` movies, `555` TV shows, `is_executable=True`, `0` personal-data mutations); live ingestion remains pending explicit authorization
- [x] Stage 5.0.3-B.2-C — Personal Data Integrity & Database Identity Verification Corrections (Completed ✅ — No Live Ingestion)
  - [x] Added deterministic, order-independent, cross-table-isolated SHA-256 content-integrity fingerprints across all 6 personal/config tables (`PERSONAL_TABLE_COLUMNS`) without persisting raw personal row values
  - [x] Upgraded `PrismaService.checkConnection()` and `fetch_sql_db_identity()` to query `current_database()`, `inet_server_addr()`, `inet_server_port()`, `pg_control_system().system_identifier`, and `pg_database.oid`, failing closed on any missing field or mismatch
  - [x] Added adversarial fingerprint and SQL instance-identity tests (`183/183` Python ML tests, `283` API unit tests, `242` Web unit tests passing)
  - [x] Reconciled milestone naming, authoritative test counts, and candidate buffer calculations (`+146` movie / `+61` TV candidate buffer) across documentation
  - [x] Stage F: Reconciled `STAGE_5.0.3_TMDB_CATALOGUE_SEEDING_PLAN.md`, `tasks.md`, `README.md`, `ARCHITECTURE.md`, `PROJECT_PLAN.md`, and `AI_DEVELOPMENT_GUIDE.md`
- [x] Stage 5.0.3-B.2-D — Snapshot Connection Consistency Correction (Completed ✅ — No Live Ingestion)
  - [x] Rewrote `capture_personal_snapshot()` to bind SQL identity and all six personal-data table reads to one PostgreSQL connection (note: B.2-D sent an explicit `BEGIN ISOLATION LEVEL ...` under `autocommit=False`, which B.2-E replaced with `set_session()` before the first query)
  - [x] Database identity in the snapshot provably describes the exact connection that supplied its fingerprinted rows (no two-connection race)
  - [x] Connection closes safely in `finally` on both success and failure (no resource leak)
  - [x] Added `TestSnapshotConnectionConsistency` (11 tests) verifying single-connection invariant, identity-failure fail-closed, table-read-failure fail-closed, transaction establishment, all-table reads through same connection, close-on-success, close-on-failure (identity), close-on-failure (table read), missing mandatory field fail-closed, credential redaction on connection failure, and snapshot identity reflection (`194/194` Python ML tests passing)
  - [x] Corrected stale Section 1 baseline commit, stale `128`-test statement, and Section 16 test count / verdict in `STAGE_5.0.3_TMDB_CATALOGUE_SEEDING_PLAN.md`
  - [x] Reconciled `tasks.md`, `README.md`, `ARCHITECTURE.md`, and `PROJECT_PLAN.md`
- [x] Stage 5.0.3-B.2-E — PostgreSQL Snapshot Transaction Semantics Verification (Completed ✅ — No Live Ingestion)
  - [x] Extracted `open_snapshot_connection()` using `conn.set_session(isolation_level="REPEATABLE READ", readonly=True, autocommit=False)` before any query executes (eliminating redundant explicit `BEGIN` after psycopg2's implicit transaction start and eliminating PostgreSQL `WARNING: there is already a transaction in progress`)
  - [x] Added `TestSnapshotTransactionPostgresIntegration` (4 real PostgreSQL integration tests against disposable `cinesphere_test`) verifying `SHOW transaction_isolation = 'repeatable read'`, `SHOW transaction_read_only = 'on'`, zero PostgreSQL warnings, `ReadOnlySqlTransaction` (SQLSTATE `25006`) write rejection, concurrent-commit snapshot isolation, and connection cleanup (`198/198` Python ML tests passing)
  - [x] Reconciled `STAGE_5.0.3_TMDB_CATALOGUE_SEEDING_PLAN.md` (V2.7.0), `tasks.md`, `README.md`, `ARCHITECTURE.md`, and `PROJECT_PLAN.md`
- [x] Stage 5.0.3-B.2-G — Catalogue Data Seeding Execution (Completed ✅)
  - [x] Ingested `50/50` mandatory benchmark probes via `run_probe_ingestion.py --execute` (`38` movies, `12` TV shows; `0` partial, `0` unresolved)
  - [x] Ingested `1,408/1,408` candidate movies and `545/555` candidate TV shows via `run_seeding_batch.py --execute` (10 long-running TV shows hit Prisma's 5s interactive transaction timeout; fixed `server_port` logging key in `run_seeding_batch.py`)
  - [x] Post-ingestion database audit (`prepare_catalogue_fixture.py --verify-only`): `1,584` eligible movies ($\ge 1,400$), `663` eligible TV shows ($\ge 600$), `38/38` probe movies, `12/12` probe TV shows, `0` missing probes
  - [x] Pre/post personal-data snapshot comparison (`verify_personal_data_snapshot.py`): `passed=True`, row counts and SHA-256 content fingerprints unchanged across all 6 personal/config tables (`users=1098`, `user_library_entries=765`, `viewing_events=38`, `episode_progress=205`, `season_ratings=138`, `system_configs=0`)
- [x] Candidate Embedding Model Benchmark Execution (Stage 5.0 Scientific Benchmark)
  - [x] Generate 2,000-item fixture (`catalogue_snapshot_v1.jsonl`, `.sha256`, `.manifest.json`; `1,400` movies + `600` TV shows including `50` probes = `2,000` records, SHA-256 `042dccd50ee4f01f9d63f56f3a161aa5c3de9d2ea7ed2a9b6cc6162a0d6d6fe9`)
  - [x] Benchmark Model A (`sentence-transformers/all-MiniLM-L6-v2`, 384-d)
  - [x] Benchmark Model B (`sentence-transformers/all-mpnet-base-v2`, 768-d)
  - [-] ~~Benchmark Model C (`nvidia/Nemotron-3.5-Embed-1B-BF16`, 2048-d)~~ — Excluded by owner decision (Stage 5.0.4-A)
  - [x] Multi-faceted relevance grading across 50 probes (Stage 5.0.4-G; 42 placeholders excluded in Stage 5.0.4-H)
  - [x] Compute retrieval quality metrics (MacroPooledRecall@10, MRR@10, ILD) and hardware profiling (Stage 5.0.4-H/I/J)
  - [x] Produce Recommendation Decision Record (RDR) to resolve TD-08 (**ACCEPTED 2026-11-26**: `all-mpnet-base-v2`, 768d)

### 5.0.5 Observability Foundation (Option C — Pre-Stage 5.1 Complete ✅)

**Accepted Strategy (Option C):** Establish minimal `pipeline_runs` operational tracking before Stage 5.1, integrate Stage 5.1 embedding generation and Stage 5.2 daily TMDB catalogue sync (TD-07 Option D), add DQ checks in Stages 5.3–5.4, and build the 5 Power BI dashboards incrementally (Release 1: Dashboards 1–3; Release 2: Dashboards 4–5) once real operational history exists.

- [x] **OBS-1:** Add `PipelineRunStatus`, `PipelineTriggerType`, and `PipelineRun` (`pipeline_runs`) to `schema.prisma` + tracked migrations (`20261127055711_observability_pipeline_runs`, `20261127055800_observability_pipeline_runs_integrity` with non-negative, temporal, and lifecycle CHECK constraints + `idx_pipeline_runs_active_heartbeat` partial index)
- [x] **OBS-2:** Implement `ObservabilityModule` and `PipelineTrackingService` (`startRun`, `completeRun`, `failRun`, `heartbeat`, `HeartbeatThrottler`, `reconcileStaleRuns` using PostgreSQL `clock_timestamp()`, metadata allowlist, safe error summaries, `OnModuleInit` non-fatal reconciliation) + unit & PostgreSQL integration tests
- [x] **OBS-3:** Instrument `ImportService.importJson()` and `ImportService.importCsv()` with single-run tracking, explicit exception/response outcome classification, distinct rejected counts, 60s throttled heartbeats, and privacy-safe metadata + unit & integration tests
- [x] **OBS-4:** Full regression verification, PostgreSQL catalog checks, documentation sync, and proposed Stage 5.1 compatibility amendment (`V0.7.9`)
- [x] **Baseline & CI Stabilization:** Reconciled `README.md`, `ARCHITECTURE.md`, `DATABASE_DESIGN.md`, `PROJECT_PLAN.md`, `AI_DEVELOPMENT_GUIDE.md`, `AGENTS.md`, and `.env.example` (TD-08 `all-mpnet-base-v2`); fixed CI `format:check` and gitignored-artifact gating in `test_stage_5_0_4_h.py`; documented 5-layer observability & 5-dashboard Power BI reporting architecture
- [ ] **Future Observability & Power BI (Planned / Deferred):**
  - [ ] **Workstream 2 (Stages 5.3–5.4+):** `data_quality_results` table, `reporting.vw_*` SQL views, `cinesphere_bi_ro` read-only role, and TMDB/embedding DQ checks (Planned)
  - [ ] **Workstream 4 Release 1 (Post-Stage 5.4):** Power BI Dashboards 1–3 (Pipeline Operations, Data Quality & Reliability, Ingestion & Catalogue Health) (Planned)
  - [ ] **Workstream 4 Release 2 (Deferred):** `database_metric_snapshots`, static dataset lineage metadata, and Power BI Dashboards 4–5 (Deferred)

- [x] **Stage 5.1 — Production Embedding Infrastructure (V0.7.9, Option A, TMDB-only)**
  - [x] **M1-A:** Schema, provenance & migrations (`CatalogueProvenance` enum `TMDB`/`SYNTHETIC`/`UNKNOWN` with `DEFAULT 'UNKNOWN'` on `movies` & `tv_shows`, `CatalogueRepository` provenance-safe upsert, synthetic test fixtures marked `SYNTHETIC`, `movies`/`tv_shows` `metadata_revision` + `tagline` + `movies.status`, `embedding_coordination` 768d TD-08 seed, `job_leases` 3 `AVAILABLE` rows, `media_embeddings` `vector(768)` + HNSW, coordination/revision/stale triggers, `TMDB AND hasUsableTitle AND hasUsableOverview` gated `execute_model_cutover`)
  - [x] **M1-B:** Read-only catalogue provenance audit (`ProvenanceAuditService`, `audit:provenance` CLI, strict `REPEATABLE READ` + `READ ONLY` execution, SHA-256 manifest/checkpoint & probe digest verification, zero DB mutations)
  - [x] **M1-C:** Controlled chunked TMDB-only provenance backfill implemented, executed and independently verified under Gate H; closed with accepted limitations (synthetic pass deferred).
    - [x] Feasibility assessment and execution plan documented in [`docs/STAGE_5_1_M1_C_FEASIBILITY_AND_RUNBOOK.md`](docs/STAGE_5_1_M1_C_FEASIBILITY_AND_RUNBOOK.md). Verdict: feasible with required corrections.
    - [x] TMDB-only administrative mechanism verified on disposable PostgreSQL and subsequently executed on development under Gate H.
    - [x] Fresh target plan, restored backup, pre-execution review and exact-package owner authorization verified for Gate H.
    - [x] Read-only reconciliation (2026-11-30): `cinesphere` snapshot verified 5,635 rows; 1,999 evidence-matched `UNKNOWN` TMDB candidates, four completed probe IDs absent, and one uncorroborated synthetic TV fixture. See the row-level inspection artifact linked from the feasibility assessment. These are snapshot counts, not execution authorization.
    - [x] Gate G/H fresh row-level plan and backup verified; exact execution set approved. Investigation retained unresolved synthetic origins and absent probe identities as exclusions; no identities were inferred or inserted.
  - [x] **M1-D:** Verified TMDB provenance and usable title/name and overview. Migrations A and B applied on 2026-12-27. The first 16 records and 62 subsequent cohorts yielded 1,444 movie and 555 TV embeddings. See [Stage 5.1 completion](docs/PROJECT_PLAN.md#stage-51-completion).
    - **Bounded execution decision:** Retain default 16 / maximum 32 candidates, separate default-four Python batches and the existing 30-minute inference deadline. The historical 52–54-minute whole-catalogue estimate is not a single-invocation execution plan. The approved first cohort contained 16 records. The continuation used durable rotation and current-vector skipping. Cohort success never establishes full-catalogue completion; do not increase the timeout to bypass this boundary.
    - **Operational boundaries** — Windows sandbox identity and ACL limitations remain deferred under owner-operated custody. The completed campaign grants no further execution authority.
    - **Reconciliation** — 63 distinct attributed runs, 1,999 unique active vectors and zero deferred eligible records at the final checkpoint. The lease was released. Future catalogue changes require fresh eligibility checks.
  - [x] **M2:** TypeScript and Python canonical text and SHA-256 parity verified against shared fixtures.
  - [x] **M3:** Stateless Python JSONL inference CLI (`ml/scripts/generate_embeddings.py`, `all-mpnet-base-v2` rev `9a3225965996d404b775526de6dbfe85d3368642`, 768d, max_seq_len 384, L2-normalized)
  - [x] **M4:** Option A lease fencing, 17 promotion invariants and transactional `VectorRepository.embeddings.executeModelCutover` verified on disposable PostgreSQL. Generation approval cannot authorize cutover.
  - [x] **M5:** Bounded, resumable `EmbeddingBatchService` with `PipelineTrackingService` attribution, subprocess cancellation and temporary JSONL cleanup.
  - [x] **M6:** Stage 5.1 verification and documentation sync completed locally on 2026-12-28.
- [x] **Stage 5.2 — Daily TMDB Discovery & `CatalogueSyncService`**
  - [x] Bounded movie and TV feeds, incremental persistence, protected provenance and trigger-based embedding invalidation.
  - [x] Lease fencing, pipeline telemetry, recoverable failures and idempotent replay.
  - [x] Configurable daily UTC scheduling and resumable new-release discovery. See [operator settings](README.md#daily-catalogue-synchronization).
  - [x] Local follow-up verified on disposable PostgreSQL with simulated TMDB data and the offline model. Daily runs refresh ongoing series and retry incomplete seasons. Opt-in scheduled embedding generation handles eligible changes since activation, preserves current vectors and records the source catalogue run. See [automatic embeddings](README.md#automatic-embeddings-after-the-daily-sync).
  - [x] **Live catalogue verification (2027-01-01 UTC).** The scheduled catch-up and a bounded recovery pass added 204 movies, 139 shows, 792 seasons and 83,820 episodes, including older seasons of ongoing shows. The first pass timed out on 14 large casts. Batched writes recovered all 14. Verification matched 892 distinct seasons and 85,654 episode IDs, numbers and air dates to TMDB responses. Four episode numbers changed within one season while their IDs stayed fixed. Personal tracking records were unchanged.
    - The recovery pass recorded zero rejected titles and `PARTIAL_SUCCESS`. Three shows remain queued because TMDB series summaries reported 20, 10 and 182 episodes while the corresponding season endpoints returned 30, 1 and 181. All returned episodes were present. The next daily pass rechecks these shows.
    - All 15 scheduled generation cohorts succeeded. The 439 verified vectors include 210 movie and 229 TV embeddings, with 121 replacements. Of 545 verified TMDB titles in the activation window, 495 had current vectors and 50 lacked usable metadata. No eligible work was deferred. Nine stale vectors predated activation and remain outside the scheduled scope.
  - [x] Published in `27936d6`. [GitHub CI passed](https://github.com/NilangaAbhisheka/CineSphere/actions/runs/52334274664), including 407 integration tests and 39 Playwright tests. Live development ingestion remains opt-in and requires separate approval.

### ML environment setup

- [x] Set up Python virtual environment and `pyproject.toml`
- [ ] Install Sentence Transformers, scikit-learn, numpy, pandas
- [x] Choose embedding model (TD-08 Accepted: `sentence-transformers/all-mpnet-base-v2`, 768d)
- [x] Confirm embedding generation runs on a small test set

### Embedding generation

- [x] Design content representation per media item (overview, genres, keywords, themes)
- [x] Implement embedding generation script (`ml/embeddings/`)
- [x] Store embeddings in PostgreSQL via pgvector
- [x] Support incremental embedding generation (missing and stale records, skipping current vectors)
- [x] Validate embedding quality on a sample (Stage 5.3).

### 5.3 Similarity Computation — accepted with limitations (2026-12-29)

- [x] Implement exact cosine similarity using current, verified 768-dimensional embeddings. `VectorRepository.computeSimilarityBatch` returns up to 20 neighbours by default across movies and TV, excluding the source. Each read-only batch has its own snapshot.
- [x] Implement exact top-20 precomputation and incremental refresh in `VectorRepository.refreshSimilarities`.
- [x] Define the directed similarity cache and transactional replacement of changed lists.
- [x] Verify the permanent cache migration on isolated PostgreSQL with pgvector, including both cascading foreign keys.
- [x] Implement the [manual similarity refresh](README.md#similarity-refresh) with transactional success telemetry.
- [x] Applied `20261228000000_media_similarities` and refreshed once at `a659a51`. Run `bb42d6ac-23b3-421d-b46f-171165cdcd7b` succeeded. All 1,999 embeddings were preserved and all 39,980 directed neighbours matched the independently computed identities and ranks. See [storage verification](docs/DATABASE_DESIGN.md#317-mediasimilarity).
- [x] Owner accepted the semantic sample. Across 15 movies and 15 shows, 48 of 150 top-five pairs were strong, 58 reasonable, 29 weak, 13 unrelated and 2 insufficiently described. Title overlap, sparse descriptions and franchise concentration limit relevance. These judgments describe a stratified sample, not personalized accuracy.

### 5.4 User Preference Signals — verified on isolated PostgreSQL

- [x] Compute separate rating-weighted means from supplied current movie and TV embeddings in the stateless Python CLI.
- [x] Derive negative preferences from low ratings or explicit dislikes. An unrated `DROPPED` entry alone remains neutral.
- [x] Preserve polarity, handle missing evidence and reject duplicate titles. See [preference representation](docs/ARCHITECTURE.md#62-user-preference-representation).
- [x] Connect NestJS to the current library and eligible embeddings. Refresh on the next preference read when the committed inputs change, including after imports and removals.

### 5.5 Candidate Generation — verified locally

- [x] Rank current eligible movie and TV embeddings by exact cosine similarity to the positive profile. Return `NO_POSITIVE_PROFILE` when no positive direction exists.
- [x] Exclude all current library entries, including watched titles, before limiting the pool.
- [x] Accept a per-call pool size of 1–500 (default 100).

### 5.6 Baseline Scoring Model

- [x] Implement scoring: `Score = 0.35·S + 0.25·P + 0.20·M + 0.10·Q + 0.10·N`
- [x] Make weights configurable (not hardcoded constants)
- [x] Implement semantic similarity component (S)
- [x] Implement preference match component (P)
- [x] Implement mood match component (M) — baseline implementation
- [x] Implement quality/popularity signal component (Q)
- [x] Implement novelty component (N)
- [x] Document [the five component calculations](docs/ARCHITECTURE.md#stage-56-baseline-calculations).

### 5.7 Recommendation Storage and API

- [x] `POST /api/recommendations/generate` — trigger generation
- [x] `GET /api/recommendations` — retrieve current recommendations
- [x] Store recommendation records with score breakdown and reason
- [x] Record actual displays via `POST /api/recommendations/:id/impressions`
- [x] Preserve historical recommendation records even when algorithm changes

Verified on disposable PostgreSQL with synthetic titles. The private API requires migration `20261229000000_recommendation_history`. Applied once on development on 2026-12-29 after a verified full restore. All 16 migration checksums matched, all 24 existing application table fingerprints were preserved and the three history tables were empty. The owner accepted Phase 5 with limitations on 2026-12-29.

After the first attempt failed, `1839462` moved metadata validation to ranked batches. The successful `baseline-v1` run took 2.533 seconds. All 100 candidates matched an exhaustive ranking over 1,988 eligible titles outside the library. All ten stored ranks and component scores reconciled within 0.000001. The 1,999 embeddings and 39,980 similarity rows were unchanged.

Limitations include partial library coverage, positive-only signals, neutral mood and novelty, and repetitive reasons. Despite 29 movies in the pool, all ten results were TV shows. The best movie ranked 42nd after scoring. This validates the baseline pipeline. Personal satisfaction and diversity still need evaluation.

---

## Phase 6 — Recommendation Intelligence and Diversity

**Objective:** Extend the recommendation engine with diversity, feedback collection, evaluation, Taste Profile, and Taste Evolution.

**Dependencies:** Phase 5 complete (baseline pipeline working).

**Completion Criteria:**

- Diversity modes (Familiar / Balanced / Experimental) work and differ meaningfully.
- Feedback is recorded correctly and influences subsequent recommendations.
- Recommendation quality metrics are calculated.
- Taste Profile is generated and viewable.
- Taste Evolution snapshots are stored and comparable.

---

### 6.1 Recommendation Diversity

- [x] Implement Safe (Familiar) diversity mode
- [x] Implement Balanced diversity mode
- [x] Implement Experimental diversity mode
- [x] Apply intra-list diversity within a recommendation batch
- [x] Support "Similar to Favourites", "Hidden Gems", "Unexpected Discoveries" categories
- [x] Expose diversity mode as a user setting

The local API supports a saved diversity mode, a per-request override and optional discovery categories. Balanced is the initial default. Unit tests verify distinct selections for all three modes. Isolated pgvector fixtures verify cross-media reranking and preservation of weighted scores. No Phase 6 development batch has been generated. Isolated tests cover preference persistence, category overlap, stable ties, library exclusions and sparse results. Category thresholds remain experimental. For You supports all three discovery categories, per-list diversity and a separately saved default.

### 6.2 Recommendation Feedback

- [x] Implement feedback options: Interested / Not Interested / Already Watched / Not My Type / Watched and Loved / Watched and Disappointed
- [x] Do not treat "Already Watched" as a negative signal
- [x] Store feedback against recommendation records
- [x] Apply feedback as signals in subsequent recommendation passes

The API records append-only decisions and resolves one signal per title. Isolated PostgreSQL tests verified the feedback migration, ownership, retries and immutable history. Development deployment passed. For You cards support all six decisions and explicit retries with the same event ID.

### 6.3 Recommendation Evaluation

- [x] Implement Precision@10 calculation
- [x] Implement NDCG@10 calculation
- [x] Track recommendation acceptance rate
- [x] Track watchlist conversion rate
- [x] Track eventual personal rating for recommended titles
- [x] Support versioned algorithm comparisons
- [x] Generate evaluation reports

The private `GET /api/recommendations/evaluation` report compares READY batches and algorithm versions. Local verification passed 38 unit tests and 55 isolated integration tests including library constraints. The feedback and watchlist migrations are deployed. The evaluation endpoint returned HTTP 200 on development. Watchlist tracking starts at deployment with no historical backfill.

### 6.4 Recommendation Explanation

- [x] Generate human-readable explanations from scoring signals (not LLM-generated)
- [x] Explain which factors contributed most to the score
- [x] Show explanation in recommendation card UI

The For You page displays saved ranks, explanations and expandable weighted contributions. API and component tests cover historical weights, ties, missing weights, empty lists and hosted refusal. Feedback and watchlist migrations subsequently passed on development.

### 6.5 Taste Profile

- [x] Generate structured taste profile from library data and feedback
- [x] Include: preferred genres, themes, storytelling styles, tone, character types, narrative preferences, positive/negative preferences, confidence signals
- [x] `GET /api/profile/taste` — retrieve taste profile
- [x] Display taste profile in frontend
- [ ] Optionally enhance profile description with local LLM (graceful degradation if unavailable) — tracked in Stage 7.3.

The For You page links to `/profile/taste`. The local read-only API computes six dimensions from verified TMDB tags and owner signals on every request. Synthetic fixtures cover rating precedence, feedback changes, sparse metadata, confidence and privacy. The live profile read passed after feedback deployment. No Stage 6.5 migration is needed.

### 6.6 Taste Evolution

- [x] Generate periodic taste profile snapshots
- [x] Store snapshots with timestamps
- [x] Compare snapshots across time
- [x] Visualize changing genre, theme, and storytelling preferences
- [x] Distinguish real preference changes from insufficient data effects

Daily capture is opt-in. The private timeline compares two saved days and flags sparse signals. Isolated PostgreSQL verified concurrent capture and history preservation. All three development migrations passed on 2026-12-30. All 27 pre-existing application-table fingerprints matched. The saved list returned HTTP 200 with ten ranks after deployment. No development snapshot was created.

### 6.7 Recommendation History

- [x] `GET /api/recommendations/history` — retrieve full recommendation history
- [x] Display recommendation history with outcomes
- [x] Show whether each recommendation was added, watched, and rated

The local history view preserves repeated titles and shows first display, latest feedback and current library evidence. Click tracking remains outside the existing impression model.

---

## Phase 7 — Local LLM Integration

**Status:** Deferred by owner decision. Phase 8 can proceed independently; this scope remains pending.

**Objective:** Integrate optional local LLM via Ollama for conversational discovery and enhanced taste descriptions. Must degrade gracefully when unavailable.

**Dependencies:** Phase 6 complete (recommendation system and taste profile exist).

**Completion Criteria:**

- LLM features work when Ollama is running locally.
- Application operates fully without Ollama (all non-LLM features unaffected).
- No LLM calls are made in hosted portfolio mode.
- No paid AI APIs are required.

### Phase 6 recommendation controls

- [x] Generate a list explicitly with optional category and mood and a 1–50 result limit.
- [x] Save a diversity default separately from the current selection.
- [x] Submit feedback without changing the saved list or library ratings.
- [x] Preserve the current list on failure and avoid automatic retries.

UI verification uses mocked HTTP responses.

### Phase 6 functional acceptance — 2026-12-30

- **PASS** — Familiar and Experimental each saved 10 unique, sequentially ranked records. All 20 weighted scores, library exclusions, feedback suppression and successful pipeline runs were verified. Headless Edge rendered both lists in History.
- **PASS WITH LIMITATIONS** — Familiar returned 0 movies and 10 TV shows, mean score 0.591 and novelty 0.184. Experimental returned 4 movies and 6 TV shows, mean score 0.532 and novelty 0.441. The lists had zero shared titles. Sequential generation can affect novelty. Semantic diversity does not guarantee a media ratio or subjective quality.
- **PASS WITH LIMITATIONS** — 33 feedback events persisted across 31 records. Evaluation and the taste profile read stored signals. Sparse judgments limit evaluation confidence. Explicit click tracking remains unavailable.
- **NOT VERIFIED** — Live Taste Evolution comparison has zero saved UTC days. Capture is opt-in. Two distinct days are needed for comparison. No snapshots were created for acceptance.

Phase 6 implementation is complete with these limitations. No additional generation or database writes were performed for this closure.

---

### 7.1 Ollama Integration

- [ ] Implement Ollama client service (NestJS)
- [ ] Health check: detect whether Ollama is available at startup
- [ ] Configure Ollama endpoint and model via environment variables
- [ ] Graceful degradation: LLM-dependent endpoints return appropriate fallback responses when Ollama is unavailable

### 7.2 Conversational Discovery

- [ ] Natural-language search/discovery endpoint (requires Ollama)
- [ ] Parse user intent from natural language and map to catalogue filters
- [ ] `POST /api/discover/chat` — conversational discovery endpoint
- [ ] Frontend chat/prompt UI for discovery

### 7.3 Enhanced Taste Profile (LLM-Assisted)

- [ ] Generate narrative taste profile description using LLM when available
- [ ] Fall back to structured preference summary when LLM unavailable
- [ ] Clearly mark LLM-generated content in the UI

### 7.4 Mood-Based Discovery (LLM-Enhanced)

- [ ] Accept natural language mood description
- [ ] Map mood to genre/theme/tone signals using LLM
- [ ] Feed mapped signals into recommendation scoring (M component)
- [ ] Work without LLM using predefined mood categories as fallback

---

## Phase 8 — Movie Universe

**Objective:** Build the interactive semantic map of movies and TV shows using embeddings, HDBSCAN clustering, UMAP dimensionality reduction, and PixiJS visualization.

**Dependencies:** Phase 5 complete (embeddings and similarity precomputed). Requires sufficient catalogue data to form meaningful clusters.

**Completion Criteria:**

- Clusters are semantically coherent.
- 2D UMAP coordinates are generated for visualization only (not used for similarity).
- PixiJS renders the map with acceptable performance.
- Library overlay, search, hover preview, and detail panel work correctly.

---

### 8.1 Clustering Pipeline

- [x] Implement HDBSCAN clustering on high-dimensional embeddings (`ml/clustering/`)
- [x] Compare six configurations on one read-only inventory. See [results](docs/PROJECT_PLAN.md#81-clustering-evaluation).
- [x] Evaluate seven refinements against A. Approved G (5/2) with 80 clusters and 37.22% coverage.
- [x] Store versioned clusters, representatives and noise assignments atomically (isolated PostgreSQL)
- [x] Deploy the cluster migration and reconcile G on development (1,999 assignments, 80 groups, 1,255 noise points)
- [x] Generate keyword and genre labels offline with a neutral fallback
- [x] Generate descriptive term counts and representative embedding IDs offline

### 8.2 UMAP Dimensionality Reduction

- [x] Run UMAP on high-dimensional embeddings to produce 2D coordinates
- [x] Store 2D coordinates on isolated PostgreSQL for visualization only — never use for similarity search
- [x] Support append-only layout extensions on new cluster versions
- [x] Inspect the real preview and measure local overlap. See [results](docs/PROJECT_PLAN.md#82-projection-preview).
- [x] Deploy projection storage and reconcile all 1,999 development coordinates and anchor flags against the preview

### 8.3 Movie Universe API

- [x] `GET /api/universe/items` — paginated item list with 2D coordinates and cluster
- [x] `GET /api/universe/clusters` — cluster list with labels and colour assignments
- [x] `GET /api/universe/item/:id/neighbours` — nearest neighbours for detail panel
- [x] Support bounding-box queries for viewport-based loading

### 8.4 PixiJS Visualization Frontend

- [x] Implement PixiJS canvas renderer for the universe map
- [x] Render items as points coloured by cluster
- [x] Pan and zoom navigation
- [x] Hover preview (title, poster thumbnail, cluster)
- [x] Click to open detail panel
- [x] Show library status as overlay (watched, planning, etc.)
- [x] Search and highlight matching items
- [x] Filter by genre, cluster, or media type
- [x] [Measure 10,000 synthetic points](docs/PROJECT_PLAN.md#84-interactive-map) in the production web build
- [x] [Real catalogue acceptance](docs/PROJECT_PLAN.md#84-interactive-map) at `8a4b8f9` — complete with limitations on density, group coverage, labels and device-specific measurements.

---

## Phase 9 — Testing, Security and Quality Assurance

**Complete with limitations for local use.** Hosted access controls and production performance require separate verification in Phase 10.

**Objective:** Establish comprehensive test coverage, security hardening, and production-readiness checks across the full stack.

**Dependencies:** Phases 1–6 and 8 accepted. Phase 7 remains deferred.

**Completion Criteria:**

- All critical business logic has unit test coverage.
- Key user flows have integration and end-to-end test coverage.
- Python ML pipelines have pytest coverage.
- Review secrets, input validation and access controls. The local owner model assumes a private installation without sign-in.
- Performance targets verified.

---

### 9.1 Backend Testing (Jest + NestJS)

Local verification covered 173 tests in eight focused suites and 53 tests in three PostgreSQL suites on a disposable pgvector database. Discovery ran through Nest validation and a mocked upstream transport. The generation test supplied a synthetic preference vector, ran candidate retrieval and scoring, verified the saved batch and pipeline counters, then rolled back the test history.

- [x] Unit tests for recommendation scoring logic
- [x] Unit tests for import validation and duplicate detection
- [x] Unit tests for statistics aggregation
- [x] Integration tests for TMDB API client (mocked)
- [x] Integration tests for library CRUD operations
- [x] Integration tests for recommendation generation

### 9.2 Frontend Testing (Jest + React Testing Library)

Nine focused suites passed 91 tests, including debounce timing and cleanup, SVG placeholders at Unicode and XML boundaries, library state, recommendation feedback and Universe filters.

- [x] Unit tests for utility functions and hooks
- [x] Component tests for library status updates
- [x] Component tests for recommendation card and feedback
- [x] Component tests for search and filter interactions

### 9.3 End-to-End Testing (Playwright)

All 42 Chromium tests passed locally with retries disabled on a disposable pgvector database. The suite covers movie tracking, local TV search through season and episode details, JSON import with rating and notes verified after reload, and JSON/CSV downloads. For You used fixed test vectors and a rated library entry to exercise Python preference computation, NestJS generation and saved batch retrieval after reload. Only test data was used. Remote trending and popular feeds were stubbed.

- [x] E2E: Add a movie to library and update status
- [x] E2E: Search for a TV show and view details
- [x] E2E: Generate and view recommendations
- [x] E2E: Import a JSON data file and verify library
- [x] E2E: Export library and confirm download

### 9.4 Python ML Testing (Pytest)

51 tests passed across environment, embedding contracts, HDBSCAN and UMAP. These use controlled inputs. Python checks the scoring arithmetic, while the production formula is tested in NestJS.

- [x] Tests for embedding generation output shape and type
- [x] Tests for cosine similarity computation correctness
- [x] Tests for HDBSCAN clustering (non-trivial output on test data)
- [x] Tests for UMAP coordinate generation (2D output, correct count)
- [x] Tests for scoring formula with known inputs

### 9.5 Security Audit

TMDB discovery omits raw searches and bounds response reads. The 9.5 pass removed filenames, configured owner identifiers and raw failure details from selected import, bootstrap, health and database diagnostics. Six isolated suites passed 121 tests. Another 75 tests passed across the TMDB client, recommendations, Taste Profile and Universe suites. See [security boundaries](docs/ARCHITECTURE.md#10-security-boundaries) for the local owner model, hosted restrictions and outbound TMDB controls. Public access controls and inbound rate limits remain outside the local implementation.

Local review at `133dab9` covered 144 reachable commits and 1,162 file blobs. Private-key, common provider token, JWT and long credential-assignment patterns returned only CI, Compose and example settings. No live secret was identified by these checks. Pattern matching cannot prove absence of credentials in other formats.

The API review covered 51 routes in 12 controllers. Request handling uses DTOs, UUID pipes, bounded dashboard limits and upload validation. A TypeScript syntax scan of 92 runtime files found 72 tagged Prisma query/execute calls and three fixed `SET TRANSACTION READ ONLY` calls, with no `Prisma.raw` calls. The logging review covered application diagnostics and added regression checks for rejected E2E URLs, import exceptions and catalogue ingestion. These checks cover the local application scope. They do not certify third-party logging, arbitrary upstream payloads or hosted deployment.

- [x] Check source and reachable Git history for recognizable secret patterns
- [x] Review external request validation and sanitization at the API boundary
- [x] Confirm Prisma query patterns use bound values or fixed SQL
- [x] Review authentication implementation
- [x] Confirm import file validation rejects malformed data
- [x] Review API rate limiting
- [x] Review application logging and test sensitive-data redaction on the identified paths

### 9.6 Performance and Load

A disposable local PostgreSQL/pgvector instance held 2,000 movie fixtures with deterministic 768-dimensional test vectors. A flat JSON import of 1,000 local titles initially exceeded Playwright's 15-second request limit. Batching catalogue and membership reads and flat inserts in groups of up to 500 reduced the measured import to 489 ms. Writes retain one READ COMMITTED transaction. Nested records retain per-entry writes.

The optimized Next.js build displayed the first 20 cards and 1,000-title count in 935, 453 and 297 ms across three navigations. Balanced generation returned 10 items in 2,779 ms with 100 rated titles. Both met the [performance targets](docs/PROJECT_PLAN.md#nfr-02-performance). The earlier dev-server run measured 2.34–3.04 seconds using assertion completion. The optimized run measured browser rendering directly. These are local samples with synthetic vectors and no remote ingestion or inference. They do not measure large nested imports or concurrent users.

Local verification passed 867 API unit tests in 52 suites, 30 import integration tests on a separate disposable database and six web configuration tests. [CI for 133dab9](https://github.com/NilangaAbhisheka/CineSphere/actions/runs/52907173313) failed two assertions expecting raw database errors. Both now require sanitized messages and reject the original details. [CI for 9638c64](https://github.com/NilangaAbhisheka/CineSphere/actions/runs/52910465561) passed the TypeScript, Python and Playwright jobs.

- [x] Movie Universe rendered 10,000 synthetic points at 88–101 fps in short local Chrome checks.
- [x] Recommendation generation completes within acceptable time
- [x] Library page loads with 500+ entries without noticeable delay
- [x] Import of 1,000 items completes without timeout

---

## Phase 10 — Deployment and Portfolio Preparation

**Objective:** Deploy CineSphere as a hosted portfolio demonstration. Anonymize personal data. Enable graceful LLM degradation. Optimize for near-zero hosting cost.

**Planned.** Phases 1–6, 8 and 9 are complete for local scope with documented limitations. Phase 7 stays deferred. See the [delivery plan](docs/PROJECT_PLAN.md#phase-10-delivery-plan). Deployment requires separate owner approval.

**Completion Criteria:**

- Application is publicly accessible.
- Personal watch history is not exposed in the public demo.
- LLM features degrade gracefully (Ollama not available in hosted environment).
- Hosting costs are minimal.
- README describes the hosted demo clearly.

---

### 10.1 Portfolio Data Preparation

The [offline portfolio exporter](ml/README.md#portfolio-fixture) produced 60 movies and 36 shows across 18 genres from the frozen benchmark. It reuses cached vectors and includes five fictional favourites and ten static similar-title examples. All 1,920 ranked neighbours and cosine scores matched a separate matrix calculation. All 96 points were distinct. Eight groups covered 76 titles, with 20 noise points. The exporter, projection and clustering suites passed 33 tests.

- [x] Confirm TD-09 selection and public fields with the owner
- [x] Prepare a curated fixture independent of the personal database
- [x] Reuse precomputed embeddings and compute neighbours, clusters and UMAP coordinates offline
- [x] Export the versioned demo bundle locally
- [x] Verify private data exclusion in the running hosted-mode rehearsal (10.2)

### 10.2 Hosted Configuration

[Phase 10.1 CI](https://github.com/NilangaAbhisheka/CineSphere/actions/runs/52947437741) passed at `1c3fd9b`. The [local hosted rehearsal](README.md#hosted-portfolio-mode) passed two Playwright checks using the approved archive. Three API suites passed 29 tests. The browser exercised search, five fictional favourites, ten similar picks, statistics and the 96-title map with eight groups. Personal pages were unavailable. Direct private reads and mutation requests returned 404. No deployment occurred.

- [x] Select the demo UI at build time with `NEXT_PUBLIC_HOSTED_MODE`
- [x] Serve only the approved display data and Universe reads with `HOSTED_MODE=true`
- [x] Omit local bootstrap, schedulers, database access, generation and writes
- [x] Show static similar-title examples without Ollama or personal scoring

### 10.3 Deployment Infrastructure

- [ ] Choose a near-zero-cost hosting platform for the fixture-only API and web build
- [ ] Confirm the approved archive can be supplied privately without a hosted database
- [ ] Configure deployment pipeline (GitHub Actions or manual)
- [ ] Set up environment variables in hosted environment
- [ ] Configure HTTPS

### 10.4 Portfolio Documentation

- [ ] Update README with live demo URL
- [ ] Add technical writeup or case study for portfolio
- [ ] Add architecture diagram suitable for portfolio
- [ ] Record a demo video or screenshots for portfolio context
- [ ] Add TMDB attribution to the deployed application

### 10.5 Final QA

- [ ] Run full E2E on isolated fixtures and read-only smoke checks against the approved deployment
- [ ] Confirm no console errors in production
- [ ] Confirm no exposed secrets or sensitive data
- [ ] Confirm performance targets in production
- [ ] Review and finalize license selection (see TD-01)

---

## Completed Milestones

| Milestone                                                            | Completed  | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Documentation and architecture initialization                        | 2026-11-05 | All foundation docs created. No implementation yet.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Antigravity setup, Git initialization & environment configuration    | 2026-11-05 | AGENTS.md, Git init (main), .gitignore, .env.example, .env, root configs created.                                                                                                                                                                                                                                                                                                                                                                                                        |
| Monorepo initialization & PostgreSQL + pgvector foundation           | 2026-11-06 | TD-02/TD-04 resolved. Turborepo+pnpm, Next.js, NestJS, Prisma, pgvector verified.                                                                                                                                                                                                                                                                                                                                                                                                        |
| Phase 2 complete (Catalogue, TMDB Ingestion & Discover UI)           | 2026-11-07 | TMDB client, ingestion, discover API, frontend Discover page, 100+ tests passing.                                                                                                                                                                                                                                                                                                                                                                                                        |
| Phase 3 Stages 3.0–3.3 complete (Database Foundation)                | 2026-11-07 | SingleUserBootstrap, 4-model schema + integrity migration, 112 integration tests + 69 unit tests all passing. READ COMMITTED + VOLATILE trigger concurrency verified.                                                                                                                                                                                                                                                                                                                    |
| Phase 3 Stages 3.4–3.8 complete (Library, UI, Hardening)             | 2026-11-09 | Full library tracking (movies/TV), Dashboard with continuation/history, Statistics foundation, Playwright E2E suite (31 tests), CI green.                                                                                                                                                                                                                                                                                                                                                |
| Phase 4 Stages 4.1–4.3 complete (Statistics Backend & Live UI)       | 2026-11-17 | Dedicated StatsModule with 4 endpoints, UTC monthly aggregation, live frontend integration with skeleton/error retry, CI run 44100431302 green (383 unit, 164 int, 31 E2E).                                                                                                                                                                                                                                                                                                              |
| Phase 4 Stage 4.4 complete (Data Import)                             | 2026-11-17 | JSON + CSV import endpoints, atomic transactions, full validation, duplicate skipping, frontend /import page, Workflow G E2E (3/3), 231 unit + 184 int + 34 E2E passing.                                                                                                                                                                                                                                                                                                                 |
| Phase 4 Stage 4.5 complete (Data Export)                             | 2026-11-18 | JSON full-fidelity backup + RFC 4180 CSV export endpoints, REPEATABLE READ snapshot isolation, zero silent data loss, dedicated /export page, Workflow H E2E (5/5).                                                                                                                                                                                                                                                                                                                      |
| Phase 5 Stage 5.0 complete (Candidate Model Evaluation Design)       | 2026-11-23 | Authoritative specification V0.7.8, candidate evaluation protocol, 50-probe fixture foundation, 2,000-record fixture preparation script.                                                                                                                                                                                                                                                                                                                                                 |
| Phase 5 Stage 5.0.1 complete (Fixture Hardening & Rollback)          | 2026-11-24 | Canonical serialization, synthetic-record exclusions, deterministic cast selection, read-only session enforcement, staged artifact publication with atomic rollback.                                                                                                                                                                                                                                                                                                                     |
| Phase 5 Stage 5.0.2 complete (Production Extraction Verification)    | 2026-11-24 | Fixed SQL interpolation in `fetch_full_metadata()`, verified against disposable PostgreSQL tables, regex engine verification, fresh read-only catalogue audit.                                                                                                                                                                                                                                                                                                                           |
| Phase 5 Stage 5.0.3-A complete (Catalogue Seeding Plan)              | 2026-11-24 | Detailed seeding plan, transport-level pacing design, two-stage sourcing architecture, personal library isolation boundaries.                                                                                                                                                                                                                                                                                                                                                            |
| Phase 5 Stage 5.0.3-A.1 complete (Probe Integrity Audit)             | 2026-11-24 | Reconciled master probe inventory from `probes_v1.json`, executed live TMDB audit (46 exact, 1 alias, 3 ID mismatches identified).                                                                                                                                                                                                                                                                                                                                                       |
| Phase 5 Stage 5.0.3-A.2 complete (Probe Identity Hardening)          | 2026-11-24 | Corrected PB-27/PB-40/PB-46 in `probes_v1.json`, added `matches_probe_identity()`, `APPROVED_PROBE_ALIASES`, `ProbeIdentityMismatchError`, 48 tests in `ml/tests/` passing.                                                                                                                                                                                                                                                                                                              |
| Phase 5 Stage 5.0.3-A.3 complete (CI & Documentation Recovery)       | 2026-11-24 | Minimal CI optional dependency group in `pyproject.toml`, fail-closed service loops in `ci.yml`, Prettier format reconciliation, synchronized core documentation.                                                                                                                                                                                                                                                                                                                        |
| Phase 5 Stage 5.0.3-B.1 complete (Seeding Pipeline Implementation)   | 2026-11-24 | Transport pacing in `TmdbHttpClient` (promise-chain queue, 100ms interval), candidate manifest generator, resumable batch runner, atomic checkpointing, plan math corrected, 57 new tests (105 total in `ml/tests/`). CI green.                                                                                                                                                                                                                                                          |
| Phase 5 Stage 5.0.3-B.1.1 & B.1.2 complete (Safety & Gate Hardening) | 2026-11-25 | Fail-closed `ExecutionSummary`, strict `is_executable is True` gate, recomputed language diversity + cross-check, canonical target enforcement, extended SHA-256 digest, adversarial tampering tests (`145/145` in `ml/tests/`). CI green.                                                                                                                                                                                                                                               |
| Phase 5 Stage 5.0.3-B.2-P complete (Pre-Execution Readiness)         | 2026-11-25 | Separate probe-ingestion runner (`run_probe_ingestion.py`), read-only personal-data snapshot (`verify_personal_data_snapshot.py`), API & DB target identity verification, execution-ready manifest validated (`1,408` movies, `555` TV). `169/169` Python tests. CI green.                                                                                                                                                                                                               |
| Phase 5 Stage 5.0.3-B.2-C complete (Fingerprint & Identity)          | 2026-11-25 | SHA-256 content-integrity fingerprints (snapshot v2.0.0), 5-field SQL identity parity (API ↔ Python), adversarial tests. `183/183` Python tests, `525/525` TS unit tests. CI green.                                                                                                                                                                                                                                                                                                      |
| Phase 5 Stage 5.0.3-B.2-D complete (Connection Consistency)          | 2026-11-25 | Single-connection snapshot in `capture_personal_snapshot()`: identity query and all 6 table reads share one connection. `194/194` Python tests. CI green.                                                                                                                                                                                                                                                                                                                                |
| Phase 5 Stage 5.0.3-B.2-E complete (Transaction Semantics)           | 2026-11-25 | Configured `set_session(isolation_level="REPEATABLE READ", readonly=True, autocommit=False)` via `open_snapshot_connection()` and verified effective `repeatable read` / `on`, zero warnings, write rejection, and concurrent-commit isolation against disposable PostgreSQL (`cinesphere_test`). `198/198` Python tests. CI green.                                                                                                                                                      |
| Phase 5 Stage 5.0.3-B.2-G complete (Live Seeding & Fixture Gen)      | 2026-11-25 | Executed authorized live seeding: `50/50` probes (`run_probe_ingestion.py`), `1,408/1,408` candidate movies & `545/555` candidate TV shows (`run_seeding_batch.py`, fixed `server_port` log key). Post-audit: `1,584` eligible movies, `663` eligible TV shows, `50/50` probes. Personal-data SHA-256 fingerprints unchanged across all 6 tables. Generated `catalogue_snapshot_v1.jsonl` (`2,000` records, SHA-256 `042dccd50ee4f01f9d63f56f3a161aa5c3de9d2ea7ed2a9b6cc6162a0d6d6fe9`). |

---

## Deferred Items

| Item                                | Deferred To           | Reason                                                                                                |
| ----------------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------- |
| `docs/api/` API specification stubs | Resolved (Phase 2)    | Superseded by live OpenAPI/Swagger interactive documentation at `/api/docs` alongside implementation. |
| Redis / caching layer               | Deferred indefinitely | No demonstrated performance requirement yet. Revisit if needed.                                       |
| Microservice extraction             | Deferred indefinitely | Monolith is appropriate until specific scaling needs are proven.                                      |
| Multi-user support                  | Deferred indefinitely | Out of scope. Single-user personal app.                                                               |
| CI/CD pipeline                      | Phase 1 (optional)    | Useful but not blocking initial feature development.                                                  |
