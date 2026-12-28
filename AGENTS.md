# CineSphere Agent Instructions

These repository-wide instructions apply to AI coding agents and human contributors. More specific instructions in a nested `AGENTS.md` override this file for that subtree.

## Project Identity

CineSphere is a single-user, portfolio-quality movie and television tracking, discovery, recommendation, and analytics platform. Its primary mode is local and may optionally use Ollama. A future hosted portfolio mode must remain read-only for visitors, use curated/anonymized data, and work without paid AI services.

Core capabilities include a TMDB-backed catalogue, personal library and viewing history, statistics, import/export, content-based recommendations, taste profiling, feedback/history, and a 2D Movie Universe. Some are planned rather than implemented; use `tasks.md` as the progress source of truth.

Do not introduce multi-tenant SaaS, registration, billing, subscriptions, or social-network features. Do not add Redis, Kafka, RabbitMQ, Celery, Spark, Kubernetes, Elasticsearch, GraphQL, another database, or a persistent Python service without an approved, evidence-backed architecture change.

## Current Baseline

- Phases 1–4 are complete.
- Stage 5.0.4 and TD-08 are complete. The accepted embedding model is `sentence-transformers/all-mpnet-base-v2`, revision `9a3225965996d404b775526de6dbfe85d3368642`, 768 dimensions, `max_seq_length=384`, right truncation, and L2 normalization.
- The pre-Stage 5.1 observability foundation is complete.
- Stage 5.1 M1-A/M1-B and the approved TMDB-only M1-C scope are complete. Gate H executed and independently verified 1,999 promotions in 40 chunks on 2026-12-03 after exact-package owner approval. The remaining 3,636 catalogue rows are UNKNOWN; synthetic provenance work is deferred. Stage 5.1 is complete locally for this scope. Stage 5.2 remains pending. Fourteen development migrations were checksum-matched. Execution is disabled by default; further mutation requires separate authorization. Gate H retains the four owner-accepted Gate G limitations in the M1-C runbook.
- M1-D taxonomy rename correction is committed in `6366d01`; lifecycle readiness is verified on disposable PostgreSQL (2026-12-10). Migration `20261204090000_m1d_taxonomy_rename_integrity` adds coordination, revision/staleness propagation and relationship-move fencing; `20261209090000_m1d_generation_attribution` binds new vectors to pipeline runs. Both development deployments passed on 2026-12-27. The approved campaign and first cohort reconciled 1,999 active embeddings. All generation requests were consumed. Empty and non-empty runs share fencing; persistence is atomic per record, and restart reconciles committed vectors. Actual taxonomy renames require READ COMMITTED (READ UNCOMMITTED is equivalent); higher-isolation attempts fail closed. Multi-rename deadlocks require whole-transaction retry. Disposable and development generation use separate capabilities. The cutover wrapper accepts only verified disposable targets. The local bounded correction enforces default 16 / maximum 32 candidates per invocation, separate from default-four Python batches; cohort success is not full-catalogue completion. Correction tests, independent reconciliation and task-disposable cleanup are verified; development preflight must be repeated separately. See `docs/PROJECT_PLAN.md` for evidence and the separate future authorization boundary.
- Do not infer completion from a proposal. Confirm status in `tasks.md`, the implementation, tests, and Git history.

## Approved Stack and Ownership

| Area              | Approved technology and responsibility                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`        | Next.js 14+ App Router, TypeScript, Tailwind CSS; presentation, client state, and NestJS REST consumption only                |
| `apps/api`        | NestJS and TypeScript; REST, domain logic, TMDB integration, orchestration, Prisma, pgvector access, leases, and telemetry    |
| `packages/shared` | Shared TypeScript contracts and types                                                                                         |
| `packages/config` | Shared TypeScript, ESLint, and formatting configuration                                                                       |
| `ml`              | Python 3.11+ stateless JSONL inference and offline/on-demand ML scripts; never a persistent service or runtime database owner |
| Data              | PostgreSQL 16+ with pgvector; Prisma for relational access and tracked SQL migrations for pgvector/database features          |
| Testing           | Jest, React Testing Library, Playwright, and Pytest                                                                           |
| Infrastructure    | Docker Compose for local development                                                                                          |

The production embedding path is `NestJS -> JSONL -> Python -> JSONL -> NestJS -> PostgreSQL`. NestJS owns runtime database access, lease fencing, validation, staging/promotion, persistence, and `PipelineTrackingService` telemetry. Python must not acquire runtime leases or write production vectors.

## Architectural Invariants

- The frontend never accesses PostgreSQL, TMDB secrets, or ML code directly.
- Use Prisma for ordinary relational work. Keep parameterized pgvector/raw SQL inside `VectorRepository` or an established repository abstraction; never interpolate user input into SQL.
- Recommendation scoring is mathematical and LLM-independent. The baseline formula is `0.35S + 0.25P + 0.20M + 0.10Q + 0.10N`; keep its experimental weights configurable rather than hardcoded in business logic. Preserve separate positive and negative preference signals, distinguish all documented feedback outcomes, and never treat `already_watched` as negative. Historical recommendation records are immutable apart from explicitly designed outcome fields.
- High-dimensional embeddings are semantic ground truth. HDBSCAN and similarity/ranking use them; UMAP coordinates are visualization-only.
- Ollama is optional. LLM features must health-check and degrade to a typed `LLM_UNAVAILABLE` result without breaking core features.
- Catalogue provenance is explicit: `TMDB`, `SYNTHETIC`, or `UNKNOWN`. Never infer it from ID ranges, names, timestamps, popularity, or missing fields. Embedding eligibility requires verified `TMDB` provenance plus a usable title/name and overview.
- Personal library/history data is separate from operational pipeline telemetry and future BI reporting. Public/hosted views must not expose private ratings, notes, library entries, or watch history.
- Reuse `ObservabilityModule` and `PipelineTrackingService`; do not create parallel run-tracking systems.
- Imports validate every record, report diagnostics, and use atomic transactions. Never silently discard invalid data.

## Database and Integrity Rules

- The Phase 3 library models are `UserLibraryEntry`, immutable `ViewingEvent`, `EpisodeProgress`, and `SeasonRating`. Preserve XOR media ownership, unique-entry rules, rating checks, foreign-key restrictions, and documented cascades.
- Library-entry, episode-progress, and season-rating mutations use `READ COMMITTED`. Do not use `REPEATABLE READ` or `SERIALIZABLE` for these parent/child update flows.
- Preserve trigger lock order: library entry -> episode -> season for episode progress; library entry -> season for season ratings. Parent protection uses `FOR NO KEY UPDATE`; validation uses `FOR SHARE`.
- Prisma owns relational schema definitions. Use tracked migrations for schema changes and explicit SQL for pgvector, indexes, triggers, checks, and functions Prisma cannot express.
- Multi-step writes use interactive Prisma transactions. Migrations must be reviewable, deterministic, and tested against PostgreSQL/pgvector.
- Consult `docs/DATABASE_DESIGN.md` and the Phase 3 integration tests before changing library constraints, triggers, isolation, or error mapping.

## Engineering Standards

- TypeScript stays strict. Exported functions, controller actions, and service methods use explicit return types. Avoid `any`; narrow `unknown`. Put cross-layer contracts in `packages/shared` where appropriate.
- NestJS controllers delegate to services. Validate request data with DTOs and the global `ValidationPipe` (`whitelist: true`, `forbidNonWhitelisted: true`). Return sanitized errors.
- Next.js uses the App Router and Server Components by default; add `'use client'` only when needed.
- Python supports 3.11+, uses type hints and structured models/dataclasses, Ruff formatting/linting, deterministic inputs, batching, and non-zero exits on failure.
- Never expose credentials, tokens, database URLs, private viewing data, or internal stack traces. Use `.env` locally and keep `.env.example` secret-free.
- Follow existing patterns before adding abstractions or dependencies. Prefer focused, reversible changes and Conventional Commit naming when a commit is authorized.

Detailed coding guidance lives in `docs/AI_DEVELOPMENT_GUIDE.md`; do not duplicate it into task-specific plans.

## Task Workflow

1. Establish a read-only baseline: repository root, branch, HEAD, status, relevant history, and existing user/untracked changes.
2. Read only the documents relevant to the task: always consult `tasks.md`; use `README.md` for product context, `docs/ARCHITECTURE.md` for boundaries, `docs/DATABASE_DESIGN.md` for data work, and `docs/PROJECT_PLAN.md` or the relevant Stage 5 specification for scope.
3. Trace material documentation claims into implementation and tests. Search for an existing abstraction before creating one.
4. For non-trivial work, state the authorized scope, non-goals, affected files, risks, and a small verification plan before editing.
5. Preserve unrelated edits and every pre-existing untracked file. Never reset, clean, stash, or overwrite user work.
6. Implement the smallest coherent change. Preserve public contracts and architecture unless change is explicitly authorized.
7. Add or update meaningful unit, integration, E2E, or ML tests in proportion to the risk. Do not weaken tests to make a change pass.
8. Run the relevant repository scripts. Typical checks are `pnpm prisma:generate`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, targeted integration/E2E tests, `python -m ruff check ml`, `python -m ruff format --check ml`, and `python -m pytest ml/tests -v`. Never run database-mutating checks against the personal development database.
9. Review the complete diff for scope, security, data integrity, dead code, and accidental generated artifacts. Run `git diff --check`.
10. Update `tasks.md` or architecture/database docs only when verified evidence supports the new status. Report exact commands and results, skipped checks, limitations, and the next pending item. Stop at the authorized boundary.

## Approval Boundaries

Obtain explicit user approval before:

- database backfills, bulk data changes, ingestion, or destructive/irreversible migrations;
- changing major architecture, accepted scoring/model decisions, data ownership, or security/integrity invariants;
- introducing substantial dependencies, infrastructure, services, or external paid APIs;
- committing, pushing, merging, deploying, opening/modifying remote pull requests, or otherwise changing remote state;
- progressing from one independently scoped milestone to the next.

Ordinary reversible implementation details within an approved task do not require additional approval. If evidence is insufficient or a technical decision remains open, report the uncertainty instead of guessing.

## Documentation Ownership

- `tasks.md`: authoritative implementation progress, pending work, blockers, and technical-decision status.
- `README.md`: product overview, setup, operating modes, and high-level current status.
- `docs/ARCHITECTURE.md`: component boundaries, data flow, and accepted architectural decisions.
- `docs/DATABASE_DESIGN.md`: schema, constraints, triggers, and reporting/data boundaries.
- `docs/PROJECT_PLAN.md`: roadmap, requirements, phases, and milestone intent.
- Stage/phase proposals and amendments: scoped specifications and historical rationale; they are not proof of implementation.
- `docs/AI_DEVELOPMENT_GUIDE.md`: detailed engineering and testing practices.
- `PROMPTS.md`: reusable task prompts; it does not own project status.
