# CineSphere handover

## Start here

CineSphere is a single-user, local-first movie and television tracking and recommendation portfolio application. The user owns their library and viewing history. The catalogue, personal tracking, statistics, import/export, content-based recommendations and taste views are implemented. Movie Universe has a published layout and read-only API. Its interactive frontend shipped in `8a4b8f9` and Phase 8 was accepted with limitations. The read-only portfolio build uses isolated demo data. Multi-tenant accounts, billing and social features are outside scope.

Read [AGENTS.md](../AGENTS.md) and [tasks.md](../tasks.md) first. Use [PROJECT_PLAN.md](PROJECT_PLAN.md) for requirements, [ARCHITECTURE.md](ARCHITECTURE.md) for boundaries, [DATABASE_DESIGN.md](DATABASE_DESIGN.md) for constraints and [AI_DEVELOPMENT_GUIDE.md](AI_DEVELOPMENT_GUIDE.md) for engineering conventions. Historical proposals and readiness reports describe earlier decisions and are not current authorization.

## Baseline and evidence

The handover was prepared from `main` at `7f478f629b419efa3d7946943b2b73ba70081851`. The fetched `origin/main` matched at the start. This documentation publication follows that baseline. Check `git status -sb`, `git log -8 --oneline`, `git fetch origin` and `git rev-list --left-right --count HEAD...origin/main` in the new session. Local uncommitted work existed at handover and was deliberately excluded from publication. Do not overwrite, stash or clean it. The public branch does not contain that work.

Phase 6 is **COMPLETE WITH LIMITATIONS**. This is the accepted functional result, not a claim of perfect recommendation quality. The following are previously recorded acceptance observations, not new database measurements.

| Area                            | Result                |
| ------------------------------- | --------------------- |
| Batch presentation              | PASS                  |
| Feedback integration            | PASS                  |
| Taste Evolution live comparison | NOT VERIFIED          |
| Diversity                       | PASS WITH LIMITATIONS |

| Metric          |  Familiar | Experimental |
| --------------- | --------: | -----------: |
| Candidate limit |        50 |          200 |
| MMR relevance   |       95% |          65% |
| Movies / TV     |    0 / 10 |        4 / 6 |
| Mean score      |     0.591 |        0.532 |
| Mean novelty    |     0.184 |        0.441 |
| Pipeline        | SUCCEEDED |    SUCCEEDED |

All 20 scores and ranks reconciled, exclusions passed, and the batches shared no titles. The batches ran sequentially, so recent recommendations may affect novelty. Media balance is not guaranteed, and subjective quality still needs user judgment. Sparse judgments limit evaluation confidence. Explicit click tracking is absent. Live Taste Evolution needs two real UTC snapshot dates. Capture is opt-in. Do not create snapshots or generate batches just to fill this evidence gap.

## Architecture and repository map

- `apps/web` is the Next.js App Router UI. It consumes the NestJS REST API through the typed client. Pages include dashboard, Discover, Library, Statistics, import/export, For You, history and taste profile.
- `apps/api` owns domain logic, Prisma access, TMDB integration, scheduling, pipeline tracking and pgvector operations. `src/library` contains candidate generation, scoring and diversity. `src/recommendations` contains saved batches, feedback, evaluation, explanations and taste services. `src/database` contains persistence and vector repositories.
- `packages/shared` holds cross-layer contracts and embedding input definitions. `packages/config` holds shared tooling configuration.
- `ml` holds stateless/offline Python computation, tests and benchmark tools. NestJS sends JSONL to Python and receives JSONL back. Python does not own runtime database writes or leases.
- `apps/api/prisma/schema.prisma` and `migrations` define the relational schema and database-specific constraints. `infrastructure` and `docker-compose.yml` support local PostgreSQL/pgvector. `docs` contains design and historical verification records.
- `PipelineTrackingService` records operational runs separately from personal viewing analytics. Leases and fencing protect coordinated work. The frontend never connects directly to PostgreSQL or Python.

## Data and computation

The catalogue contains movies and TV shows with genres, keywords and credits, plus seasons and episodes. Provenance is explicit (`TMDB`, `SYNTHETIC`, `UNKNOWN`). Only verified TMDB entries with usable title/name and overview qualify for embedding generation. Never infer provenance from IDs or names. Personal data includes the single user, library entries, viewing events, episode progress, season ratings and watchlist additions. Preserve the database constraints and lock ordering documented in the database design.

`media_embeddings` stores 768-dimensional pgvector vectors with model identity, content hash, revision, lifecycle, staleness and generation-run attribution. The accepted model is `sentence-transformers/all-mpnet-base-v2` at revision `9a3225965996d404b775526de6dbfe85d3368642`, with maximum length 384, right truncation and L2 normalization. Generation uses bounded cohorts, fenced persistence and durable rotation. The 30-minute inference deadline and default-four Python batch size are separate from the default-16, maximum-32 cohort limit. Never treat one cohort as catalogue completion.

`media_similarities` stores ranked source/target embedding relationships and cosine scores, with unique source/rank and source/target keys. Historical accepted coverage was 1,999 embeddings and 39,980 top-20 relationships. This is prior evidence, not a live count. Embeddings are semantic ground truth. UMAP coordinates must remain visualization-only.

The database also stores recommendation batches, ranked records with score components and saved weights, impressions and append-only feedback events. Taste Profile is computed on demand from current ratings, feedback and catalogue tags. Taste Evolution stores opt-in daily UTC `taste_profile_snapshots`; the comparison requires two dates with sufficient evidence. Recommendation diversity preference uses `system_config`. `pipeline_runs`, `job_leases` and embedding coordination support operational work. See the Prisma schema and ordered SQL migrations for exact columns, checks and triggers. The last recorded deployment verified 19 migrations through `20261231000000_taste_profile_snapshots`; verify live state separately before any operational action.

## Recommendation behavior

Positive and negative preference signals are derived separately. Candidate selection uses current semantic vectors and excludes library titles and suppressed feedback. With no positive profile the service returns `NO_POSITIVE_PROFILE`. Unrated drops remain neutral. Baseline score is `0.35S + 0.25P + 0.20M + 0.10Q + 0.10N` with configurable weights. S is semantic similarity, P attribute preference match, M mood match, Q quality and N novelty. The actual saved weights and score components explain historical results.

MMR greedily reranks the requested prefix using vector redundancy. The API calls Familiar `safe` internally. Familiar uses 50 candidates and 95% relevance, Balanced 100 and 80%, Experimental 200 and 65%. Balanced is the default. Mode-specific semantic and novelty weights are normalized. MMR does not guarantee a movie/TV ratio. Discovery categories use explicit thresholds in `discovery-category.ts`: hidden gems take precedence, then similar to favourites, then unexpected discoveries. Sparse data can leave categories empty.

Feedback types are `interested`, `not_interested`, `already_watched`, `not_my_type`, `watched_and_loved` and `watched_and_disappointed`. Latest feedback per title controls suppression. All except `interested` suppress repeat recommendation; `already_watched` is never negative. Loved, disappointed and not-my-type feedback contribute 10, 1 and 4 respectively when a personal rating is absent. Ratings take precedence. Event IDs allow identical retries without duplicating decisions.

Evaluation reports judged counts, precision and nDCG at 10 where supported, acceptance, watchlist conversion and rating summaries. Unjudged items are not negative evidence. Conversion attribution is limited to existing impressions and library evidence. No click event exists. Taste dimensions use explicit genre/keyword mappings and a volume heuristic `n / (n + 5)` for confidence. Positive and negative evidence remain separate. Snapshot comparison needs enough supporting titles on both dates.

For You loads saved results without generating. Generation, preference saving and feedback are explicit actions. History preserves original scores, ranks and configuration alongside current library evidence. Repeated titles remain separate historical records. The local-only profile and recommendation endpoints return private, no-store responses. Ollama is not required for any of this.

## Milestones and verification

Phases 1–4 delivered the monorepo, TMDB catalogue and discovery, personal library and tracking, dashboard, statistics, and JSON/CSV import/export. Database integration tests use isolated databases. Phase 5 delivered the embedding benchmark and accepted TD-08 model, provenance controls, bounded generation, daily catalogue synchronization, top-20 similarity cache, preference signals, candidate generation, scoring and recommendation persistence. The approved TMDB scope covered 1,999 vectors. Remaining UNKNOWN provenance was deliberately excluded. Similarity rank verification found floating-point-only differences after identity and rank reconciliation. Semantic assessment passed with limitations.

Phase 6.1 added diversity modes and discovery categories (`4259b85`, `1c6b45b`). Stage 6.2 added structured feedback (`2bfa5d7`), 6.3 evaluation (`977ff3d`), 6.4 score explanations (`79efacb`), 6.5 Taste Profile (`e35074b`), 6.6 daily snapshots (`916823b`), 6.7 history (`3604c87`), and For You controls (`a754972`). `7f478f6` recorded the functional acceptance results above. Tests live beside services and UI components, with separate PostgreSQL integration tests and Playwright E2E. Acceptance used read-only checks and headless browser presentation. No new generation or database changes were performed during closure.

## Local development

Use Node and pnpm versions in `.nvmrc` and `package.json`, Python 3.11+ and Docker Compose. Copy `.env.example` to a local ignored `.env` and supply your own TMDB token and database configuration privately. Do not commit secrets. For a fresh local setup, review the migration target and obtain the owner's approval before applying migrations to an existing database.

```powershell
pnpm install
pnpm prisma:generate
docker compose up -d
# Only for an approved database target after reviewing pending migrations
pnpm --filter @cinesphere/api prisma:deploy
pnpm dev
```

Open `http://localhost:3000`; API documentation is at `http://localhost:4000/api/docs`. Python setup and optional environment settings are in the [README](../README.md). The preference derivation path invokes `python`, so use the intended Python environment when starting the API.

Use focused Jest tests for changed services, `pnpm typecheck`, `pnpm lint` and `pnpm format:check` as appropriate. `pnpm test` runs unit suites. `pnpm test:integration` loads database configuration and can write, so use a dedicated isolated test database. Playwright requires `CINESPHERE_E2E_DATABASE_URL` targeting an isolated test/e2e database. Python checks use `python -m pytest ml/tests`, `python -m ruff check ml` and `python -m ruff format --check ml` from the configured environment. Do not run database-mutating checks against the personal development database.

## Roadmap and next task

Phases 1–5 are complete for the approved scope. Phase 6 is complete with the limitations above. **Phase 7 is deferred**, not cancelled or implemented. It covers an optional Ollama client with health checks, conversational discovery, enhanced taste descriptions and LLM-assisted mood discovery. Core recommendations must work without Ollama, and hosted mode must not call it.

**Phase 8.1 is complete.** The [read-only operator](ARCHITECTURE.md#movie-universe-clustering) evaluated 13 distinct settings over 1,999 eligible embeddings. See [catalogue results](PROJECT_PLAN.md#81-clustering-evaluation) for the recommendation and limitations.

1. **8.1 Clustering** — G (5/2) was published and reconciled on development. Reuse version `c9e77d05-0a58-4c23-a351-b9813238c01b` if still current. It includes 744 grouped titles and 1,255 noise points.
2. **8.2 Projection** — The [UMAP operator](ARCHITECTURE.md#universe-projection) supports previews and append-only extensions. Development migration and first publication are complete. All 1,999 points matched the approved preview. Coordinates never affect recommendation scores.
3. **8.3 API** — use the [read-only routes](ARCHITECTURE.md#movie-universe-api) `GET /api/universe/items`, `GET /api/universe/clusters` and `GET /api/universe/item/:id/neighbours` with bounded filtering or viewport/pagination and local library overlays.
4. **8.4 Visualization** — Open `/universe` for the [PixiJS map](ARCHITECTURE.md#movie-universe-visualization). See the [accepted measurements and limitations](PROJECT_PLAN.md#84-interactive-map) for map density, label accuracy and device-specific performance.

Phase 9 closed with limitations for local use at `9638c64`. See [QA evidence](../tasks.md#phase-9--testing-security-and-quality-assurance) for coverage and isolated performance measurements. The owner accepted the 96-title fixture at `1c3fd9b`. [Phase 10.2](../README.md#hosted-portfolio-mode) passed local rehearsal without database access. Deployment is pending. Avoid introducing new infrastructure or changing the accepted embedding and scoring architecture.

## Instructions for the next account

Start with the current Git baseline and `tasks.md`, then trace the relevant source and tests. Preserve existing user changes. Do not repeat completed embedding campaigns, migrations or acceptance runs to establish context. Treat historical counts as observations. Ask for explicit approval before database mutations, backfills, ingestion, migrations, recommendation generation, feedback writes, snapshot creation, commits or pushes. Never reveal credentials. Separate isolated test work from personal development data.

Next is the [Phase 10.3 hosting decision](PROJECT_PLAN.md#phase-10-delivery-plan). Keep the personal installation private and obtain explicit approval before deployment. Keep Phase 7 deferred. Do not repeat clustering or projection deployment. No database change is authorized by this handover.
