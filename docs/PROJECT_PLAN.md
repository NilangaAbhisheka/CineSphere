# CineSphere — Project Plan

**Status:** Phase 5 accepted with documented limitations. Phase 6 complete with limitations. Phase 7 deferred. Phase 8 complete with limitations. Phase 9 local QA complete with limitations. Phase 10 planned.<br>
**Last Updated:** 2026-12-30<br>
**Version:** 2.6

---

## 1. Project Vision

CineSphere is a personal movie and television tracking, discovery, recommendation, and analytics platform built for a single user.

Its purpose is to give that user a deep, structured, and personalized understanding of their own viewing history and to surface genuinely relevant content through a recommendation engine grounded in semantic similarity and personal preference signals — not in what everyone else is watching.

CineSphere is also a portfolio engineering project. It demonstrates full-stack software engineering, applied machine learning, and thoughtful system design across a realistically complex, production-quality codebase.

---

## 2. Objectives

1. Build a unified personal library that tracks movies and TV shows with meaningful detail — statuses, ratings, episode progress, notes, and history.
2. Build a hybrid recommendation engine that uses content-based semantic embeddings and personal preference signals. It must not depend on an LLM or on collaborative filtering.
3. Generate a structured, evolving model of the user's taste that can be compared over time.
4. Render an interactive 2D semantic map of the film landscape powered by real high-dimensional embeddings and PixiJS.
5. Provide personal analytics derived entirely from tracked data — no external analytics platform.
6. Support full data import and export for portability.
7. Operate completely locally without paid AI APIs or cloud services.
8. Deploy as a hosted portfolio demonstration at near-zero cost.

---

## 3. Scope

### In Scope

- Single-user personal movie and TV tracking application.
- Content-based recommendation engine using semantic embeddings and personal preference signals.
- Hybrid scoring model: semantic similarity, preference match, mood match, quality signal, novelty.
- Taste Profile: a structured description of the user's viewing preferences.
- Taste Evolution: snapshots of how preferences change over time.
- Movie Universe: interactive 2D semantic visualization of catalogue items using PixiJS.
- Personal statistics: viewing history, genre distribution, activity charts, rating analysis.
- Data import and export (JSON and CSV).
- Optional local LLM integration via Ollama for conversational discovery.
- Local development via Docker Compose.
- Hosted portfolio deployment with anonymized data and disabled LLM features.
- TMDB API integration for catalogue metadata.

### Out of Scope

The following are explicitly outside the scope of this project and should not be built:

- Multi-user accounts, registration, or access control for multiple users.
- Subscription or billing systems.
- Commercial SaaS infrastructure.
- Collaborative filtering (requires a user population).
- Syncing with streaming service accounts or screen time tracking.
- Mobile applications (may be a future consideration).
- Real-time streaming or WebSocket infrastructure.
- Redis, Kafka, Kubernetes, Spark, or other complex infrastructure not justified by an actual requirement.
- Paid AI API dependencies (OpenAI, Anthropic, etc.).
- A permanently running ML microservice (Python ML runs as a stateless JSONL inference CLI orchestrated by NestJS for Stage 5.1+, or offline benchmark/clustering/UMAP scripts).
- Processing the entire TMDB catalogue upfront.
- A separate personal analytics platform or enterprise data warehouse (personal statistics derive from application data; operational BI uses Power BI Import mode over PostgreSQL `reporting` views).

---

## 4. Functional Requirements

### FR-01: Dashboard

- Display a personal activity overview on application load.
- Show a "Continue Watching" section for in-progress TV shows.
- Show recently watched titles.
- Show a quick recommendation strip (top 5–10 recommendations).
- Show summary statistics (total watched, current streak, etc.).

### FR-02: My Library

- Track movies and TV shows with a status: Watching, Completed, Plan to Watch, Dropped.
- For movies: watch status, personal rating, watched date, rewatch records, optional notes.
- For TV shows: overall status, current season, current episode, per-season completion flags, optional per-season ratings, optional notes.
- Support a view of all library entries, filterable by status and media type.
- Allow inline status and rating updates.

### FR-03: Discover

- Search movies and TV shows via TMDB.
- Browse trending and popular content.
- Mood-based discovery with predefined moods and optional LLM-enhanced interpretation.
- Advanced filters: genre, year range, rating range, runtime, media type (movie/TV).
- Discovery modes: Familiar (similar to known preferences) versus Adventurous (broader exploration).
- Hidden gems: lesser-known titles with high content quality signals.

### FR-04: Recommendation System ("For You")

- Generate personalized recommendations independent of LLM availability.
- Use a hybrid scoring model: `Score = 0.35·S + 0.25·P + 0.20·M + 0.10·Q + 0.10·N`
  - S: semantic similarity to user preference profile
  - P: personal preference match (genre, theme, style signals)
  - M: mood match
  - Q: quality/popularity signal
  - N: novelty (penalizes overly similar or repeated suggestions)
- Maintain positive and negative preference signals separately.
- Collect structured user feedback on each recommendation.
- Store recommendation impressions, scores, and reasons for evaluation.
- Support diversity modes: Safe / Balanced / Experimental.
- Support recommendation categories: Similar to Favourites, Hidden Gems, Unexpected Discoveries.
- Provide explainable recommendation reasons derived from scoring signals.

### FR-05: Taste Profile

- Generate a structured profile of user preferences: genres, themes, storytelling style, tone, character types, narrative preferences, positive and negative signals, confidence levels.
- Update the profile as library data changes.
- Optionally enhance the profile narrative with Ollama when available.

### FR-06: Taste Evolution

- Take periodic snapshots of the taste profile.
- Store snapshots with timestamps.
- Display preference changes over time.
- Distinguish genuine preference changes from early-data noise.

### FR-07: Recommendation History

- Store every recommendation shown with: title, score breakdown, reason, timestamp, source.
- Track whether the recommendation was clicked, added to library, eventually watched, and rated.
- Display full recommendation history to the user.
- Never overwrite historical records when the recommendation algorithm changes.

Stage 6.7 exposes saved history with recorded impressions and retained library outcomes. Click tracking remains a separate FR-07 gap because the current event model has no click event.

Phase 6 functional acceptance passed with limitations. Two approved batches demonstrated different diversity settings and reconciled all 20 scores. Familiar returned 10 TV shows with mean score 0.591 and novelty 0.184. Experimental returned 4 movies and 6 TV shows with mean score 0.532 and novelty 0.441. Both pipelines succeeded and the batches had zero title overlap. Sequential generation can affect novelty comparisons. Subjective quality and media mix remain unguaranteed. Sparse feedback limits evaluation confidence. Live Taste Evolution comparison awaits two distinct UTC snapshot days.

### FR-08: Movie Universe

- Render an interactive 2D semantic map of movies and TV shows using PixiJS.
- Use genuine high-dimensional embeddings for similarity and clustering.
- Use UMAP exclusively for 2D visualization coordinates.
- Use HDBSCAN for clustering.
- Support cluster colour representation, labels, and descriptions.
- Support search, filters, hover previews, and detail panels.
- Overlay personal library status on the shared catalogue map.
- Handle at minimum 10,000 catalogue items without unacceptable frame drops.

### FR-09: Statistics

- Total movies watched, completed TV shows, seasons watched, episodes watched.
- Genre distribution by count.
- Average personal rating overall and by genre.
- Rating distribution histogram.
- Monthly and yearly viewing activity.
- Library status distribution (Watching / Completed / Planned / Dropped).
- Highest-rated genres.
- All statistics derived from library data — no external platform.

### FR-10: Data Import and Export

- JSON import/export: full nested format including TV progress, ratings, and watch history.
- CSV import/export: flat spreadsheet-friendly format.
- Import validation with detailed error reporting.
- Duplicate detection during import.
- Atomic import transactions — no partial imports that leave data corrupt.
- Never silently discard invalid import records.
- Export all personal data on demand.

### FR-11: Settings

- Personal preferences.
- Recommendation diversity mode setting.
- Data import and export controls.
- Application configuration (display preferences, etc.).
- Local AI configuration (Ollama endpoint and model) where applicable.

---

## 5. Non-Functional Requirements

### NFR-01: Correctness

- Recommendation scores must be derived from documented, verifiable calculations.
- Statistics must accurately reflect library data.
- Import transactions must be atomic — a failed import must not corrupt existing data.
- Historical recommendation records must never be overwritten by algorithm changes.

### NFR-02: Performance

- Library page with 500+ entries: load within 2 seconds.
- Recommendation generation: complete within 10 seconds for a typical library.
- Movie Universe PixiJS map: render 10,000+ items without sustained frame drops below 30 fps.
- TMDB API calls: handled with appropriate rate limiting and caching.

### NFR-03: Reliability

- Application must handle TMDB API failures gracefully (cached data, error messages).
- Ollama unavailability must not affect non-LLM features.
- Failed imports must roll back cleanly.
- Embedding generation failures must be reported without corrupting existing data.

### NFR-04: Security

- No secrets, API keys, or credentials in source code or git history.
- All external inputs validated and sanitized.
- Parameterized database queries via Prisma (no raw string interpolation in queries).
- Import file contents validated before processing.
- Sensitive data not exposed in logs.

### NFR-05: Maintainability

- TypeScript strict mode in all TypeScript code.
- Python type hints used throughout ML code.
- Clear separation of concerns between frontend, backend, and ML.
- Consistent code formatting enforced by tooling.
- Documentation updated when behaviour changes.

### NFR-06: Portability and Data Sovereignty

- All data stored locally by default.
- Full import and export of personal data.
- No dependency on cloud-only services for core functionality.

### NFR-07: Hosting Cost

- Hosted portfolio mode must operate at near-zero cost.
- No persistent paid services that charge per hour (prefer serverless or free tiers).

---

## 6. User Workflows

### Workflow 1: Adding a Title to the Library

1. User searches for a movie or TV show in Discover.
2. User views the detail page.
3. User clicks "Add to Library" and selects a status.
4. For TV shows, user optionally sets the current episode.
5. The entry appears in My Library.

### Workflow 2: Updating Progress

1. User opens My Library and finds an in-progress TV show.
2. User updates the current episode or marks a season complete.
3. The dashboard "Continue Watching" section reflects the update.

### Workflow 3: Getting Recommendations

1. User opens the For You page.
2. User optionally selects a diversity mode (Safe / Balanced / Experimental).
3. Recommendations are displayed with explanations.
4. User clicks a recommendation to view details.
5. User provides feedback (Interested / Not Interested / Already Watched / etc.).
6. Feedback is recorded and influences future recommendations.

### Workflow 4: Exploring the Movie Universe

1. User opens the Movie Universe page.
2. The PixiJS map renders catalogue items as coloured points grouped by semantic cluster.
3. User pans and zooms to explore.
4. User hovers over a point to see a preview.
5. User clicks to open a detail panel.
6. User can toggle their library overlay to see which items they have watched.

### Workflow 5: Importing Watch History

1. User prepares a JSON or CSV file of watch history.
2. User navigates to Settings → Import.
3. User uploads the file.
4. The application validates the file and reports errors (if any).
5. User confirms the import.
6. Valid records are imported atomically.

---

## 7. Implementation Phases

| Phase | Title                            | Key Deliverables                                                                                         | Status                    |
| ----- | -------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------- |
| 1     | Project Foundation               | Monorepo, tooling, Docker, database baseline, documentation, CI with pgvector                            | **Complete**              |
| 2     | Catalogue and TMDB Integration   | TMDB client, catalogue schema, search and discover API and UI                                            | **Complete**              |
| 3     | Personal Library and Tracking    | Library schema, CRUD API, frontend My Library & detail modal, Dashboard (/ route), Statistics Foundation | **Complete**              |
| 4     | Statistics and Import/Export     | Statistics API and live UI (4.1–4.3 ✓), JSON/CSV data import (4.4 ✓), JSON/CSV data export (4.5 ✓)       | **Complete**              |
| 5.0   | Stage 5.0 Benchmark & TD-08      | Live seeding (5.0.3), two-model benchmark (5.0.4), TD-08 accepted (`all-mpnet-base-v2`, 768d)            | **Complete**              |
| 5.0.5 | Observability Foundation (Opt C) | `pipeline_runs` schema/migration, `ObservabilityModule`, `ImportService` tracking, V0.7.9 amendment      | **Complete**              |
| 5     | Recommendation Engine Foundation | First personalized batch verified and accepted with limitations.                                         | Complete                  |
| 6     | Recommendation Intelligence      | Diversity modes, feedback, evaluation, Taste Profile, Taste Evolution                                    | Complete with limitations |
| 7     | Local LLM Integration            | Ollama client, conversational discovery, LLM-enhanced taste profile                                      | Deferred                  |
| 8     | Movie Universe                   | HDBSCAN clustering, UMAP coordinates, PixiJS visualization                                               | Complete with limitations |
| 9     | Testing, Security and QA         | Local tests, security review and isolated load measurements                                              | Complete with limitations |
| 10    | Deployment and Portfolio Prep    | Anonymization, hosted deployment, portfolio documentation                                                | Planned                   |

> See [`tasks.md`](../tasks.md) for detailed per-phase task lists with completion status.

Stage 5.1 M1-A/M1-B and the approved TMDB-only M1-C scope are complete. Gate H executed and independently verified 1,999 promotions in 40 chunks on 2026-12-03 after exact-package owner approval. The remaining 3,636 catalogue rows are UNKNOWN; synthetic provenance work is deferred. M1-D and M2–M6 are complete for this scope. See the Gate H section of the [M1-C runbook](STAGE_5_1_M1_C_FEASIBILITY_AND_RUNBOOK.md) for execution, independent verification and accepted limitations.

---

### 8.1 Clustering evaluation

Unit 2 compared six scikit-learn 1.9.1 HDBSCAN fits on the same read-only snapshot of 1,999 current embeddings (1,444 movies and 555 shows). Each fit reconciled every embedding ID and reported the same input digest. The offline worker used Euclidean distance on 768-dimensional unit vectors and excess of mass selection. The last two columns average pairwise cosine similarity among assigned titles only.

| Minimum size | Samples | Groups | Assigned |  Noise | Size range | Within | Between |
| -----------: | ------: | -----: | -------: | -----: | ---------: | -----: | ------: |
|           10 |       5 |     16 |      311 | 84.44% |      10–55 |  0.496 |   0.277 |
|           10 |      10 |      7 |      139 | 93.05% |      11–43 |  0.494 |   0.279 |
|           20 |       5 |      2 |      614 | 69.28% |     21–593 |  0.287 |   0.276 |
|           20 |      10 |      2 |       68 | 96.60% |      25–43 |  0.469 |   0.252 |
|           30 |       5 |      3 |      261 | 86.94% |     48–126 |  0.371 |   0.260 |
|           30 |      10 |      0 |        0 |   100% |          — |      — |       — |

The 10/5 fit separated recognizable franchise groups and mixed movies and shows in 13 groups. Two groups shared a label and some labels emphasized an obscure or overly specific term. The 20/5 fit assigned more titles but concentrated 593 in one broad group. The next comparison retained 10/5 as its baseline.

#### Smaller density thresholds

The refinement run repeated A on the same inventory digest and reproduced the group sizes, representative titles and aggregate cosine results. All eight fits used the same 1,999 embeddings. Settings are minimum cluster size / minimum samples (scikit-learn counts the point itself).

| Fit | Settings | Groups | Assigned | Coverage | Size range | Within | Between |
| --- | -------- | -----: | -------: | -------: | ---------: | -----: | ------: |
| A   | 10/5     |     16 |      311 |   15.56% |      10–55 |  0.496 |   0.277 |
| G   | 5/2      |     80 |      744 |   37.22% |       5–32 |  0.552 |   0.259 |
| H   | 5/3      |     52 |      601 |   30.07% |       5–95 |  0.460 |   0.262 |
| I   | 5/5      |      3 |     1202 |   60.13% |     5–1192 |  0.276 |   0.190 |
| J   | 8/2      |     39 |      686 |   34.32% |      8–134 |  0.416 |   0.262 |
| K   | 8/3      |     32 |      552 |   27.61% |       8–95 |  0.452 |   0.268 |
| L   | 10/2     |     32 |      679 |   33.97% |     10–134 |  0.414 |   0.264 |
| M   | 10/3     |     23 |      497 |   24.86% |      10–95 |  0.438 |   0.269 |

G was approved for the first versioned result. It covered 433 more titles than A and had the largest within-minus-between cosine gap. Its median group contained eight titles, and 49 groups included both movies and TV. Configuration I concentrated 1,192 of 1,202 assigned titles in one group. G still leaves 1,255 noise points. Retain them explicitly without forced membership.

All 80 G display labels were distinct after qualification. Representative checks found recognizable Spider-Man and Bourne groups, but the Wall Street label also covered Psycho and Bates Motel. Small groups can reflect franchises or title wording. Pairwise metrics exclude noise and cannot establish the quality of every label. On 2026-12-30, commit `7c60441` deployed the clustering migration and published G once. All 1,999 memberships and strengths, 80 group descriptions, labels, sizes and representative lists matched the independent preflight. The pipeline succeeded. Fingerprints of all 31 original tables matched after excluding the new migration and pipeline records.

### 8.2 Projection preview

The read-only preview placed all 1,999 titles at distinct positions. Small, compact groups were visible alongside overlapping regions and scattered noise. Of 744 assigned titles, 434 (58.33%) had a nearest map point in the same group. Of 19,990 directed semantic top-ten links, 6,493 (32.48%) also appeared among the closest ten map points. These are layout diagnostics on one inventory. Use the original vectors and similarity cache for semantic neighbours. Development publication `9c29402b-20b7-4732-8450-d59326a18026` succeeded. Read-only reconciliation matched every embedding ID, coordinate pair and anchor flag to the preview. All 34 pre-existing table fingerprints matched after excluding the new migration and projection run.

### 8.3 Movie Universe API

The [three read-only routes](ARCHITECTURE.md#movie-universe-api) returned 1,999 unique items over four pages, 80 clusters and 1,255 unassigned points. A single-point viewport and one source's 20 neighbour ranks passed local HTTP checks. The map client consumes these routes.

### 8.4 Interactive map

The production web build rendered a synthetic 100 × 100 grid in headless Chrome at 1366 × 850 on Intel UHD Graphics. The test intercepted the API, loaded 20 pages of 500 points and issued a pan movement per animation frame. Two short samples recorded 100 WebGL draw calls each, with average animation-frame rates of 101 and 88 fps and 95th-percentile intervals of 14.0 and 14.1 ms after warm-up. The completed browser check also exercised hover, point selection, neighbour display, zoom controls, search and layout width at 390 px.

**Phase 8 accepted with limitations at `8a4b8f9`.** Read-only acceptance matched 1,999 plotted titles (1,444 movies and 555 shows), 80 groups, 14 library overlays and 39,980 cached relationships. Four sampled neighbour lists matched the cache. Chrome verified hover, posters, selection, displayed ranks and scores, search, filters, overlay toggling, zoom, fit and mobile detail navigation. The real map recorded 600 draws at 144 fps with a 7.1 ms p95 frame interval on the test machine. These short runs cannot guarantee long-session performance on other hardware.

At overview scale, 1,182 titles had another centre within four pixels. Zoom or search helps select crowded points. Configuration G leaves 1,255 titles unassigned and some labels oversimplify mixed groups. The map preserves noise explicitly and uses cached cosine similarity for the detail panel.

### Phase 10 delivery plan

1. **10.1 Public data.** Resolve TD-09 by reviewing a curated fixture proposal with the owner. Use public catalogue fields and invented demo activity. Exclude personal exports, identifiers, notes, ratings, feedback and viewing history. Check referential integrity and coverage of precomputed vectors, neighbours, clusters, coordinates and sample recommendations in isolation.
2. **10.2 Read-only rehearsal.** Run the existing web and API builds locally against only the demo fixtures with a read-only runtime role. Allow only reviewed public reads. Skip owner upserts, catalogue sync, snapshots, impression writes and live generation. Hide unavailable controls. Test direct API requests for blocked writes and private reads, check that startup and browsing leave data unchanged, and verify discovery and Universe without Ollama.
3. **10.3 Hosting decision.** Compare near-zero-cost options for Next.js, NestJS and PostgreSQL with pgvector. Present costs, resource limits, secret handling, allowed origins, HTTPS, request limits and a rollback to the previous build and fixture version. Obtain explicit approval before provisioning or deploying.
4. **10.4–10.5 Release.** After approval, publish the reviewed build and fixture version with TMDB attribution. Smoke-test public routes, privacy, performance and browser errors with read-only checks. Keep mutating E2E workflows isolated. Withdraw the demo on privacy or write-access failures. Add the verified URL and portfolio materials after validation.

## 8. Dependencies Between Phases

```
Phase 1 (Foundation)
  └── Phase 2 (Catalogue)
        └── Phase 3 (Library)
              ├── Phase 4 (Statistics / Import)
              ├── Phase 5 (Recommendation Foundation)
              │     └── Phase 6 (Recommendation Intelligence)
              │           └── Phase 7 (LLM Integration)
              └── Phase 8 (Movie Universe) ← also depends on Phase 5
Phase 9 (QA) ← Phases 1–6 and 8 accepted, Phase 7 deferred
Phase 10 (Deployment) ← depends on Phase 9
```

---

## 9. Milestones and Deliverables

| Milestone | Description                                                          | Phase | Status                           |
| --------- | -------------------------------------------------------------------- | ----- | -------------------------------- |
| M1        | Documentation initialization complete                                | 1     | **Complete**                     |
| M2        | Local development environment running end-to-end                     | 1     | **Complete**                     |
| M3        | TMDB search and catalogue browsing working                           | 2     | **Complete**                     |
| M4        | Library tracking working for movies and TV                           | 3     | **Complete**                     |
| M4.5      | Personal viewing statistics and data import/export live              | 4     | **Complete**                     |
| M5.0      | Candidate embedding model benchmark pipeline & TD-08                 | 5     | **Complete**                     |
| M5.0.5    | Observability Foundation (Option C, OBS-1–OBS-4)                     | 5     | **Complete**                     |
| M5.1      | Stage 5.1 embedding pipeline (`all-mpnet-base-v2`, 768d, V0.7.9)     | 5     | In Progress (M1-A/M1-B complete) |
| M5.2      | Daily TMDB new-release discovery (`CatalogueSyncService`)            | 5     | Implemented                      |
| M5.3–5.4  | Similarity precomputation, preference signals and quality checks     | 5     | Signals verified, DQ pending     |
| M5.5      | Power BI operational dashboards (Import mode over `reporting` views) | Obs   | Planned                          |
| M6        | Movie Universe renders with real embedding data                      | 8     | Planned                          |
| M7        | Local QA and CI passing                                              | 9     | Complete with limitations        |
| M8        | Hosted portfolio deployment live                                     | 10    | Planned                          |

---

## 10. Acceptance Criteria

| Feature          | Criteria                                                                                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Library tracking | Movie and TV entries persist correctly with all fields. TV episode progress is tracked accurately.                                                          |
| Recommendations  | Recommendations differ meaningfully by diversity mode. Scores are explainable from documented components. Feedback is stored and influences future results. |
| Movie Universe   | Clusters are semantically coherent. UMAP layout is visually meaningful. Library overlay is correct. Performance target met.                                 |
| Statistics       | All statistics match raw library data. No external service required.                                                                                        |
| Import/Export    | Re-imported exports match the original data. Invalid records are reported, not silently dropped.                                                            |
| LLM degradation  | All non-LLM features work correctly when Ollama is unavailable or disabled.                                                                                 |
| Hosted mode      | No personal data exposed. LLM features disabled. Core functionality available from precomputed data.                                                        |

---

## 11. Risk Assessment

| Risk                                                   | Likelihood | Impact | Mitigation                                                                                      |
| ------------------------------------------------------ | ---------- | ------ | ----------------------------------------------------------------------------------------------- |
| Embedding quality insufficient for meaningful clusters | Medium     | High   | Evaluate on real data early. Try multiple Sentence Transformers models. See TD-08.              |
| UMAP layout not visually meaningful with small dataset | Medium     | Medium | Tune UMAP parameters. Minimum viable dataset of ~1,000 items before Movie Universe is useful.   |
| Prisma + pgvector friction                             | Medium     | Medium | Document and implement the raw SQL pattern early. Encapsulate in a reusable utility. See TD-04. |
| TMDB rate limiting causing poor UX                     | Low        | Medium | Implement retry logic, cache aggressively, fetch on-demand rather than upfront.                 |
| Recommendation quality poor initially                  | High       | Medium | Expected. Treat as a baseline and iterate. Document evaluation metrics. See Phase 6.            |
| Hosting costs exceed near-zero target                  | Low        | Medium | Evaluate providers before deployment. Prefer serverless PostgreSQL (Neon, Supabase free tier).  |
| Monorepo tooling overhead                              | Low        | Low    | Start simple. Turborepo adds minimal overhead. See TD-02.                                       |

---

## 12. Future Improvements (Out of Current Scope)

The following are not in scope but are worth documenting as plausible extensions:

- **Mobile application** — a companion iOS or Android app for quick library updates.
- **Multi-service integration** — Trakt, Letterboxd, or Plex import support.
- **Social features** — sharing recommendations or taste profiles (would require multi-user support).
- **Watch party planning** — finding common recommendations for a group.
- **Extended media types** — anime, documentaries, short films as distinct types.
- **Automatic episode tracking** — integration with streaming APIs where available.
- **Poster image caching** — local caching of TMDB poster images for offline use.

None of these should be built or designed around during the current implementation.

---

## 13. Consolidated Workstream Roadmap (Stage 5.1 & Observability)

| Workstream                                  | Scope & Deliverables                                                                                                                                                                                                                                                                                                | Dependencies                  | Acceptance Criteria & Testing                                                                                                              | Key Risks & Complexity                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| **1. Baseline Stabilisation**               | Repo audit, CI fixes (`format:check`, CI-safe `pytest`), doc sync, `.env.example` TD-08 alignment                                                                                                                                                                                                                   | Phases 1–4, 5.0.4, OBS-1–4    | All CI jobs green; zero doc/schema contradictions                                                                                          | Low complexity; drift risk if docs lag                                                                 |
| **2. Observability & BI Foundation**        | `pipeline_runs` (done), `data_quality_results` (Stages 5.3–5.4), `reporting.vw_*`, `cinesphere_bi_ro` role                                                                                                                                                                                                          | Workstream 1                  | Zero PII in telemetry; read-only role verified against PG                                                                                  | Low–Medium; avoid high-frequency polling                                                               |
| **3. Stage 5.1 Embedding Pipeline (M1–M6)** | M1 schema (`CatalogueProvenance` + manifest/checkpoint audit/backfill, triggers, cutover SQL), M2 TS/Python canonical serializer, M3 stateless Python JSONL CLI (`all-mpnet-base-v2`, 768d), M4 `VectorRepository` leases/cutover, M5 `EmbeddingBatchService` + `ml_embedding_generation` tracking, M6 verification | Workstream 1, TD-08, Option A | Deterministic hash parity; Option A lease fencing; 10 cutover assertions; `TMDB AND title/name AND overview` eligibility; CPU resumability | High complexity; CPU ~60m full run (~1.55 rec/s); `UNKNOWN` records require manual review if ambiguous |
| **4. Power BI Dashboards (Incremental)**    | Release 1: Dashboards 1–3 (Pipeline Ops, DQ, Catalogue Health). Release 2: Dashboards 4–5 (DB Storage via `database_metric_snapshots`, Static Lineage)                                                                                                                                                              | Workstreams 2 & 3             | Power BI Import refresh succeeds via `cinesphere_bi_ro` with zero app impact                                                               | Low–Medium; defer Dashboards 4–5 from Release 1                                                        |
| **5. Recommendation & Movie Map**           | Similarity retrieval, preference signals, hybrid scoring (`0.35S+0.25P+0.20M+0.10Q+0.10N`), diversity/feedback (Phase 6), HDBSCAN + UMAP + PixiJS Movie Map (Phase 8)                                                                                                                                               | Workstream 3                  | Unit + PG integration + E2E; UMAP strictly visualization-only                                                                              | Medium–High; keep Movie Map separate from scoring                                                      |

## Stage 5.1 completion

On 2026-12-27, development migrations A (taxonomy integrity) and B (generation attribution) brought the verified history to 14 migrations. The owner-approved first 16 embeddings were followed by 61 cohorts of 32 and one of 31. A low-memory stop occurred before cohort 56 consumed a request. Execution resumed at that checkpoint after memory recovered.

At 2026-12-27 21:03:36 UTC (December 28 in Sri Lanka), independent database reconciliation recorded 1,999 active, current, attributed 768-dimensional embeddings for 1,444 movies and 555 TV shows. All 3,636 UNKNOWN records stayed excluded. The final lease was available. On December 28 the local receipt, journal and checkpoint review matched all 63 runs to unique media and the approved selections. This is a dated result. No new database access is needed to check those records.

M2 and M3 share UTF-8 canonical fixtures and SHA-256 hashes. The pinned offline CPU model uses 384 tokens, right truncation and L2 normalization. M5 enforces a 30-minute inference limit per invocation, a four-record Python batch by default, a 16-candidate default and a 32-candidate maximum. NestJS owns the database, transient JSONL files, selection cursor, fencing and telemetry.

M4 uses the existing database function for eligibility, ranking and the ten post-promotion assertions. The repository checks the exact model-cutover lease, pending configuration and canonical hashes of the SQL winners before commit. A hash mismatch rolls back both promotion and coordination. This wrapper accepts verified disposable capabilities only. No development model change was authorized or performed.

M6 local verification passed 176 focused API tests, 17 Python tests and 43 lifecycle integration tests on an isolated PostgreSQL 16 pgvector instance with all 14 migrations. The integration tests used synthetic workers and covered cutover rollback and success. Live generation used the earlier approved runner. No remote CI, recommendation quality assessment or development cutover is claimed. Stage 5.2 catalogue sync remains separate.

The following historical rehearsal predates development deployment.

### M1-D taxonomy corrective migration — verified 2026-12-05

**PASS WITH LIMITATIONS for the corrective scope. Development migration: NOT APPLIED. Development embedding generation: NOT AUTHORIZED / NOT RUN.** This result supersedes the earlier taxonomy-blocked preparation status; overall M1-D remains incomplete.

The root cause is `CatalogueRepository.upsertGenres`/`upsertKeywords` updating taxonomy names used by canonical embedding text, while M1-A revision triggers covered scalar media fields, taxonomy relationships and person names only. Migration `20261204090000_m1d_taxonomy_rename_integrity` adds two functions and eight triggers; SHA-256: `ef1db4858d7130b942002c7b416cafba44c1fa074b4f57a27e9c739e36ac2296`. Existing migration files, schema models, provenance and staleness definitions are unchanged. One actual rename increments each affected movie/TV revision once and reuses existing ACTIVE/STAGED invalidation; HISTORICAL rows and vector payloads are preserved. Distinct renames produce separate increments. Name no-ops and unreferenced renames do not change media. Existing primary-key cascades retain their separate junction increments.

Concurrency verification reproduced and fixed two gaps: a rename must wait for a new junction's taxonomy FK lock, and B-only relationship moves need an explicit taxonomy KEY SHARE lock because PostgreSQL can skip the unchanged-A FK recheck. Actual renames use READ COMMITTED visibility (READ UNCOMMITTED is equivalent); REPEATABLE READ and SERIALIZABLE are refused atomically. Sorted parent locking is per rename; a forced multi-statement deadlock test verifies victim rollback and complete transaction retry. No broad table locks or automatic retry claims are introduced.

Verification: 34 taxonomy PostgreSQL tests passed on each of a faithful full-data restore and a fresh migration-chain database; 17 existing M1-A/M1-C PostgreSQL regressions passed. The original defect failed two rename cases before the migration, and the relationship-move defect failed all four movie/TV × genre/keyword cases before its correction. Canonical Prisma deploy and no-op redeploy passed on both final targets; all twelve previous migration checksums and existing schema objects match (four equivalent restore cast renderings normalized by the established helper). Full-data application hashes were unchanged by deployment and restored exactly after test fixture cleanup. Fixed unit-vector test fixtures were used; no model inference or generation workflow ran in this corrective task.

API unit tests: `pnpm --filter @cinesphere/api test --runInBand` — 381 passed / 30 suites. ML: `python -m pytest ml/tests -q --tb=short` — 275 passed, 10 skipped. API typecheck, lint, build, Ruff lint/format, scoped Prettier and `git diff --check` passed; one pre-existing unused-import lint warning remains. The identity-bound private runner invokes Jest with `--runInBand --testTimeout=60000 --runTestsByPath src/database/taxonomy-rename.integration.spec.ts`; existing regressions use `stage5-1-m1a.integration.spec.ts` and `provenance-backfill.integration.spec.ts`. CI now binds the taxonomy suite to its independently queried disposable service identity.

Private evidence: `CineSphere-M1D-Corrective-2026-12-04T141450766Z`. Verified retained backup SHA-256: `834f67562cd7d896e290ff10f592def6b0b0a146d0b5bef94d0887067b7c33b5`. Final disposable OIDs: restored 150875 and fresh 151674, on system `7704763478273589286`; draft targets were discarded rather than rewriting applied migration history. All task-created databases were removed after identity checks. Development `cinesphere` (OID 16384) retains twelve migrations, zero embeddings and fingerprint `d141892fb589a3149e934830cfb3ae2218890efb7d633c18a4c30bbac56b92e5`.
