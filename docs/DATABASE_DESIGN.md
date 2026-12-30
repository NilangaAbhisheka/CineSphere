# CineSphere — Database Design

**Status:** Development through Stage 6.7. The last recorded deployment verified 19 migration checksums on 2026-12-30. Stage 6.7 reads existing tables.

**Last Updated:** 2026-12-30

**Version:** 1.6

> This document defines the CineSphere database architecture. Phase 1 foundation tables, Phase 2 catalogue tables, Phase 3 personal library tables and integrity triggers, and Phase 4 nullable episode progress watched_at migration are fully implemented and verified with PostgreSQL/Prisma migrations. Higher-phase tables remain design specifications.

---

## 1. Design Principles

1. **Separate catalogue data from personal data.** The catalogue (movies, TV shows, seasons, episodes, genres, etc.) is shared reference data fetched from TMDB. Personal data (library entries, viewing events, episode progress, season ratings, recommendation history) belongs exclusively to the user. This separation makes hosted demo anonymization straightforward.

2. **Never overwrite personal history.** Viewing events, ratings, library entries, recommendation records, and feedback are append-friendly. Historical records survive algorithm changes or re-imports.

3. **Vector columns are isolated.** pgvector `vector` columns are stored in a dedicated table (`MediaEmbedding`) rather than embedded in the main media tables. This keeps the schema clean and allows Prisma to manage non-vector columns while raw SQL handles vector operations.

4. **Database-enforced integrity over application assumptions.** Multi-table invariants, XOR media exclusivity, and rating bounds are strictly enforced via PostgreSQL CHECK constraints, partial unique indexes, locking helper functions, and `VOLATILE` triggers.

5. **Avoid premature normalization.** Tables exist to serve documented use cases. Do not create a table unless there is a clear reason for it.

6. **Indexing is planned at design time.** Performance-relevant columns and partial unique constraints are implemented directly in tracked database migrations.

---

## 2. Entity Overview

| Entity                     | Purpose                                                                                               | Status                  |
| -------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------- |
| `User`                     | Single application user. Anchored by deterministic UUID (`CINESPHERE_SINGLE_USER_ID`).                | Implemented (Phase 1/3) |
| `Movie`                    | Movie-specific catalogue metadata (runtime, release date, TMDB ID, budget, etc.).                     | Implemented (Phase 2)   |
| `TvShow`                   | TV-show-specific catalogue metadata (first/last air date, status, seasons count, etc.).               | Implemented (Phase 2)   |
| `Season`                   | A season within a TV show (supporting season 0 specials).                                             | Implemented (Phase 2)   |
| `Episode`                  | A single episode within a season.                                                                     | Implemented (Phase 2)   |
| `Genre`                    | Reference table for TMDB genres. Implicit M2M with Movie and TvShow.                                  | Implemented (Phase 2)   |
| `Keyword`                  | Reference table for TMDB keywords. Implicit M2M with Movie and TvShow.                                | Implemented (Phase 2)   |
| `Person`                   | Cast and crew members from TMDB.                                                                      | Implemented (Phase 2)   |
| `PersonCredit`             | Combined junction: person ↔ movie / TV show with XOR check (`id`, `personId`, `movieId`, `tvShowId`). | Implemented (Phase 2)   |
| `UserLibraryEntry`         | Core tracking record: status, personal rating (1.0–10.0 half-step), notes, XOR check.                 | Implemented (Phase 3)   |
| `ViewingEvent`             | Append-only watch history: watchedAt timestamp, rating, notes.                                        | Implemented (Phase 3)   |
| `EpisodeProgress`          | Composite PK (libraryEntryId, episodeId): existence denotes watched status; nullable watchedAt.       | Implemented (Phase 3/4) |
| `SeasonRating`             | Per-season rating: unique (libraryEntryId, seasonId), rating (1.0–10.0 half-step).                    | Implemented (Phase 3)   |
| `PipelineRun`              | Operational execution history for batch pipelines & imports (`pipeline_runs`).                        | Implemented (Pre-5.1)   |
| `MediaEmbedding`           | Semantic embedding vector for a media item (pgvector).                                                | Implemented (Phase 5)   |
| `MediaSimilarity`          | Precomputed cosine similarity neighbours.                                                             | Deployed (Stage 5.3)    |
| `ClusterVersion`           | Published HDBSCAN input, configuration and counts.                                                    | Deployed (8.1)          |
| `ClusterAssignment`        | Versioned memberships, including explicit noise.                                                      | Deployed (8.1)          |
| `Cluster`                  | Version-local number, label, description and representatives.                                         | Deployed (8.1)          |
| `UniverseProjection`       | Versioned UMAP settings and pipeline run.                                                             | Deployed in development |
| `UniversePoint`            | Display coordinates and anchor flag.                                                                  | Deployed in development |
| `RecommendationBatch`      | One generated list with owner, algorithm and scoring configuration.                                   | Implemented             |
| `RecommendationRecord`     | One immutable ranked title snapshot with reason and score breakdown.                                  | Implemented             |
| `RecommendationImpression` | One confirmed display event.                                                                          | Implemented             |
| `RecommendationFeedback`   | User feedback on a recommendation.                                                                    | Implemented (Stage 6.2) |
| `TasteProfile`             | Current structured taste profile.                                                                     | Computed on request     |
| `TasteProfileSnapshot`     | Historical snapshots of the taste profile.                                                            | Implemented locally     |
| `UserPreference`           | Application and recommendation settings.                                                              | Stored in SystemConfig  |

---

## 3. Entity Specifications

### 3.1 User

**Purpose:** Represents the single application user. Exists primarily as a foreign key anchor for all personal data. In local mode, one row is created on first run.

| Field | Type | Notes |

| ------------- | -------------- | --------------------- |

| `id` | `UUID` PK | |

| `displayName` | `VARCHAR(100)` | Optional display name |

| `createdAt` | `TIMESTAMPTZ` | |

| `updatedAt` | `TIMESTAMPTZ` | |

**Notes:** Multi-user support is not planned. This table simplifies the data model for a possible future extension and keeps personal data clearly separated from catalogue data.

---

### 3.2 Catalogue Schema Overview (Phase 2A Implemented)

The catalogue database uses a direct, maintainable relational structure without unnecessary polymorphic abstractions:

- **`Movie`** and **`TvShow`** are first-class relational tables with internal UUIDs and unique TMDB IDs.

- **`Season`** and **`Episode`** model episodic television hierarchies with cascading deletes.

- **`Genre`** and **`Keyword`** are reusable reference tables shared between movies and TV shows via Prisma implicit many-to-many join tables (`_GenreToMovie`, `_GenreToTvShow`, `_KeywordToMovie`, `_KeywordToTvShow`).

- **`Person`** models actors and actresses with a minimal profile (`id`, `tmdbId`, `name`).

- **`PersonCredit`** is a single combined table for both movie and TV show cast appearances, with an explicit database-level `CHECK` constraint ensuring each credit belongs to exactly one media item.

---

### 3.3 Movie

**Purpose:** Movie catalogue metadata and local cache.

| Field | Type | Notes |

| ------------------ | ------------------------ | --------------------------------------------- |

| `id` | `UUID` PK | Internal ID (UUID v4) |

| `tmdbId` | `INTEGER` UNIQUE | TMDB movie ID |

| `title` | `VARCHAR(500)` | Display title |

| `originalTitle` | `VARCHAR(500)` | Original title (nullable) |

| `overview` | `TEXT` | Synopsis (nullable) |

| `releaseDate` | `DATE` | Release date (nullable) |

| `runtime` | `INTEGER` | Runtime in minutes (nullable) |

| `originalLanguage` | `VARCHAR(10)` | Language code (nullable) |

| `popularity` | `DOUBLE PRECISION` | TMDB popularity metric (nullable) |

| `voteAverage` | `DOUBLE PRECISION` | TMDB rating (nullable) |

| `voteCount` | `INTEGER` | Vote count (nullable) |

| `posterPath` | `VARCHAR(255)` | TMDB poster asset path (nullable) |

| `backdropPath` | `VARCHAR(255)` | TMDB backdrop asset path (nullable) |

| `adult` | `BOOLEAN` | Adult content flag (default false) |

| `createdAt` | `TIMESTAMPTZ(6)` | Record creation timestamp |

| `updatedAt` | `TIMESTAMPTZ(6)` | Record update timestamp |

| `syncedAt` | `TIMESTAMPTZ(6)` | Last sync timestamp with TMDB API (nullable) |

**Indexes:**

- `movies_tmdbId_key` (UNIQUE)
- `movies_popularity_idx`

---

### 3.4 TvShow

**Purpose:** TV show catalogue metadata and local cache.

| Field | Type | Notes |

| ------------------ | ------------------------ | --------------------------------------------- |

| `id` | `UUID` PK | Internal ID (UUID v4) |

| `tmdbId` | `INTEGER` UNIQUE | TMDB TV show ID |

| `name` | `VARCHAR(500)` | Show name |

| `originalName` | `VARCHAR(500)` | Original show name (nullable) |

| `overview` | `TEXT` | Synopsis (nullable) |

| `firstAirDate` | `DATE` | First air date (nullable) |

| `lastAirDate` | `DATE` | Last air date (nullable) |

| `originalLanguage` | `VARCHAR(10)` | Language code (nullable) |

| `popularity` | `DOUBLE PRECISION` | TMDB popularity metric (nullable) |

| `voteAverage` | `DOUBLE PRECISION` | TMDB rating (nullable) |

| `voteCount` | `INTEGER` | Vote count (nullable) |

| `posterPath` | `VARCHAR(255)` | TMDB poster asset path (nullable) |

| `backdropPath` | `VARCHAR(255)` | TMDB backdrop asset path (nullable) |

| `status` | `VARCHAR(50)` | Release status (e.g. Returning, Ended) |

| `numberOfSeasons` | `INTEGER` | Season count (nullable) |

| `numberOfEpisodes` | `INTEGER` | Total episode count (nullable) |

| `createdAt` | `TIMESTAMPTZ(6)` | Record creation timestamp |

| `updatedAt` | `TIMESTAMPTZ(6)` | Record update timestamp |

| `syncedAt` | `TIMESTAMPTZ(6)` | Last sync timestamp with TMDB API (nullable) |

**Indexes:**

- `tv_shows_tmdbId_key` (UNIQUE)
- `tv_shows_popularity_idx`

---

### 3.5 Season

**Purpose:** A season within a TV show.

| Field | Type | Notes |

| -------------- | ----------------------- | --------------------------------------------- |

| `id` | `UUID` PK | Internal ID |

| `tmdbId` | `INTEGER` | TMDB season ID (nullable) |

| `seasonNumber` | `INTEGER` | Season 0 = Specials (supports zero/negatives) |

| `name` | `VARCHAR(255)` | Season name (nullable) |

| `overview` | `TEXT` | Synopsis (nullable) |

| `posterPath` | `VARCHAR(255)` | Poster image path (nullable) |

| `airDate` | `DATE` | First air date (nullable) |

| `tvShowId` | `UUID` FK → `tv_shows` | Cascade delete on parent TV show removal |

**Constraints & Indexes:**

- `seasons_tmdbId_key` (UNIQUE, nullable)
- `UNIQUE(tvShowId, seasonNumber)` — prevents duplicate season numbers in a TV show.
- `seasons_tvShowId_idx`

---

### 3.6 Episode

**Purpose:** An episode within a season.

| Field | Type | Notes |

| --------------- | ----------------------- | --------------------------------------------- |

| `id` | `UUID` PK | Internal ID |

| `tmdbId` | `INTEGER` | TMDB episode ID (nullable) |

| `episodeNumber` | `INTEGER` | Episode order within season |

| `name` | `VARCHAR(255)` | Episode title (nullable) |

| `overview` | `TEXT` | Synopsis (nullable) |

| `airDate` | `DATE` | Air date (nullable) |

| `runtime` | `INTEGER` | Runtime in minutes (nullable) |

| `seasonId` | `UUID` FK → `seasons` | Cascade delete on parent season removal |

**Constraints & Indexes:**

- `episodes_tmdbId_key` (UNIQUE, nullable)
- `UNIQUE(seasonId, episodeNumber)` — prevents duplicate episode numbers in a season.
- `episodes_seasonId_idx`

---

### 3.7 Genre and Keyword Reference Tables

**`genres`**

- `tmdbId` (`INTEGER` PK)

- `name` (`VARCHAR(100)`)

**`keywords`**

- `tmdbId` (`INTEGER` PK)

- `name` (`VARCHAR(255)`)

Both models share many-to-many relationships with movies and TV shows via Prisma implicit join tables:

- `_GenreToMovie` (`A` = genre tmdbId, `B` = movie UUID)

- `_GenreToTvShow` (`A` = genre tmdbId, `B` = tv_show UUID)

- `_KeywordToMovie` (`A` = keyword tmdbId, `B` = movie UUID)

- `_KeywordToTvShow` (`A` = keyword tmdbId, `B` = tv_show UUID)

---

### 3.8 Person

**Purpose:** Actors and actresses appearing in movies or TV shows. Intentionally simplified (no biographies, social links, or crew departments).

| Field | Type | Notes |

| ----------- | ------------------------ | ------------------------- |

| `id` | `UUID` PK | Internal ID |

| `tmdbId` | `INTEGER` UNIQUE | TMDB person ID |

| `name` | `VARCHAR(255)` | Full name |

| `createdAt` | `TIMESTAMPTZ(6)` | Record creation timestamp |

| `updatedAt` | `TIMESTAMPTZ(6)` | Record update timestamp |

**Indexes:**

- `persons_tmdbId_key` (UNIQUE)

---

### 3.9 Combined PersonCredit Architecture

**Purpose:** A single, unified junction table tracking person appearances across both movies and TV shows. Eliminates the complexity of separate `MovieCast` and `TvShowCast` models.

| Field | Type | Notes |

| ----------- | ------------------------ | --------------------------------------------- |

| `id` | `UUID` PK | Internal ID |

| `personId` | `UUID` FK → `persons` | Cascade delete on person deletion |

| `movieId` | `UUID` FK → `movies` | Cascade delete on movie deletion (nullable) |

| `tvShowId` | `UUID` FK → `tv_shows` | Cascade delete on show deletion (nullable) |

**Database Integrity CHECK Constraint:**

```sql

CONSTRAINT "person_credits_exactly_one_media" CHECK (

    ("movieId" IS NOT NULL AND "tvShowId" IS NULL) OR

    ("movieId" IS NULL AND "tvShowId" IS NOT NULL)

)

```

**Uniqueness & Partial Indexes:**

To prevent duplicate person-to-movie or person-to-TV-show credits without conflicting on `NULL` columns:

- `CREATE UNIQUE INDEX "person_credits_person_movie_uniq" ON "person_credits" ("personId", "movieId") WHERE ("movieId" IS NOT NULL);`

- `CREATE UNIQUE INDEX "person_credits_person_tvshow_uniq" ON "person_credits" ("personId", "tvShowId") WHERE ("tvShowId" IS NOT NULL);`

- `CREATE INDEX "person_credits_personId_idx" ON "person_credits" ("personId");`

**Supported Query Workflows:**

- Viewing a movie or TV show retrieves cast in a single query by `movieId` or `tvShowId`.

- Viewing a person retrieves all movie and TV appearances together in one query by `personId`, powering a unified filmography.

---

### 3.10 Architectural Trade-offs & Decisions (Phase 2A)

1. **Direct `Movie` and `TvShow` tables vs. Polymorphic `Media` base table:**

   - _Trade-off:_ Avoids polymorphic table joins and complex multi-table inheritance queries in Prisma while retaining type-safe foreign keys. Media items are queried by their specific domain (`movies` vs `tv_shows`).

2. **Single Combined `PersonCredit` vs. Separate `MovieCast` / `TvShowCast`:**

   - _Trade-off:_ Allows retrieving an actor's entire filmography across movies and TV in a single query (`WHERE personId = $1`) without SQL `UNION` operations across disparate tables. Database integrity is preserved via PostgreSQL `CHECK` constraint ensuring mutually exclusive media associations.

3. **Implicit vs. Explicit Many-to-Many for Genres and Keywords:**

   - _Trade-off:_ Prisma implicit M2M tables (`_GenreToMovie`, etc.) reduce boilerplate and provide clean `connect` / `disconnect` syntax in API handlers without requiring separate join model files.

---

### 3.11 UserLibraryEntry

**Purpose:** Core tracking record representing the user's relationship with a movie or TV show.

| Field            | Type                                                        | Notes                                               |
| ---------------- | ----------------------------------------------------------- | --------------------------------------------------- |
| `id`             | `UUID` PK                                                   | Primary key generated via `gen_random_uuid()`       |
| `userId`         | `UUID` FK → `users.id`                                      | Single user anchor (`onDelete: Cascade`)            |
| `mediaType`      | `ENUM('MOVIE', 'TV')`                                       | Denotes whether the entry tracks a movie or TV show |
| `movieId`        | `UUID` FK → `movies.id` (nullable)                          | Referenced movie (`onDelete: Restrict`)             |
| `tvShowId`       | `UUID` FK → `tv_shows.id` (nullable)                        | Referenced TV show (`onDelete: Restrict`)           |
| `status`         | `ENUM('PLAN_TO_WATCH', 'WATCHING', 'COMPLETED', 'DROPPED')` | Current tracking status                             |
| `personalRating` | `DECIMAL(4,2)` (nullable)                                   | Rating 1.00–10.00 in 0.5 increments                 |
| `notes`          | `TEXT` (nullable)                                           | Personal notes / review text                        |
| `createdAt`      | `TIMESTAMPTZ(6)`                                            | Record creation timestamp                           |
| `updatedAt`      | `TIMESTAMPTZ(6)`                                            | Record update timestamp                             |

Migration `20261230010000_watchlist_additions` records the first observed entry into `PLAN_TO_WATCH` on insert or status transition. The `watchlist_additions` table stores `library_entry_id` (primary key, cascading FK) and `added_at` (server timestamp). Later transitions preserve the first timestamp. Deleting the entry removes its marker. No historical dates are inferred. The evaluation report reads these observations without changing recommendation history.

**Integrity Constraints & Partial Unique Indexes:**

- **Media XOR Constraint:**
  ```sql
  CONSTRAINT "chk_library_entry_media_xor" CHECK (
    ("mediaType" = 'MOVIE' AND "movieId" IS NOT NULL AND "tvShowId" IS NULL) OR
    ("mediaType" = 'TV' AND "movieId" IS NULL AND "tvShowId" IS NOT NULL)
  )
  ```
- **Rating Check Constraint:**
  ```sql
  CONSTRAINT "chk_library_entry_rating_valid" CHECK (
    "personalRating" IS NULL OR (
      "personalRating" >= 1.00 AND "personalRating" <= 10.00 AND
      ("personalRating" * 2) = ROUND("personalRating" * 2)
    )
  )
  ```
- **Partial Unique Indexes:**
  ```sql
  CREATE UNIQUE INDEX "idx_user_library_entry_user_movie_unique"
    ON "user_library_entries" ("userId", "movieId") WHERE "movieId" IS NOT NULL;

  CREATE UNIQUE INDEX "idx_user_library_entry_user_tv_unique"
    ON "user_library_entries" ("userId", "tvShowId") WHERE "tvShowId" IS NOT NULL;
  ```

---

### 3.12 ViewingEvent

**Purpose:** Immutable, append-only watch history log for movies and rewatch tracking.

| Field            | Type                                  | Notes                                                         |
| ---------------- | ------------------------------------- | ------------------------------------------------------------- |
| `id`             | `UUID` PK                             | Primary key generated via `gen_random_uuid()`                 |
| `libraryEntryId` | `UUID` FK → `user_library_entries.id` | Parent library entry (`onDelete: Cascade`)                    |
| `watchedAt`      | `TIMESTAMPTZ(6)`                      | Date and time the title was watched (defaults to `now()`)     |
| `rating`         | `DECIMAL(4,2)` (nullable)             | Specific rating for this viewing (1.00–10.00, 0.5 increments) |
| `notes`          | `TEXT` (nullable)                     | Optional notes for this viewing event                         |
| `createdAt`      | `TIMESTAMPTZ(6)`                      | Log entry creation timestamp                                  |

**Rating Check Constraint:**

```sql
CONSTRAINT "chk_viewing_event_rating_valid" CHECK (
  "rating" IS NULL OR (
    "rating" >= 1.00 AND "rating" <= 10.00 AND
    ("rating" * 2) = ROUND("rating" * 2)
  )
)
```

---

### 3.13 EpisodeProgress

**Purpose:** Episode-level tracking for TV shows. Record existence denotes "watched"; record deletion denotes "unwatched".

| Field            | Type                                  | Notes                                               |
| ---------------- | ------------------------------------- | --------------------------------------------------- |
| `libraryEntryId` | `UUID` FK → `user_library_entries.id` | Parent library entry (`onDelete: Cascade`)          |
| `episodeId`      | `UUID` FK → `episodes.id`             | Target episode (`onDelete: Restrict`)               |
| `watchedAt`      | `TIMESTAMPTZ(6)`                      | Timestamp when marked watched (defaults to `now()`) |

**Primary Key:** Composite `(libraryEntryId, episodeId)`.

---

### 3.14 SeasonRating

**Purpose:** Stores season-level user ratings for TV shows.

| Field            | Type                                  | Notes                                         |
| ---------------- | ------------------------------------- | --------------------------------------------- |
| `id`             | `UUID` PK                             | Primary key generated via `gen_random_uuid()` |
| `libraryEntryId` | `UUID` FK → `user_library_entries.id` | Parent library entry (`onDelete: Cascade`)    |
| `seasonId`       | `UUID` FK → `seasons.id`              | Target season (`onDelete: Restrict`)          |
| `rating`         | `DECIMAL(4,2)`                        | Season rating (1.00–10.00, 0.5 increments)    |
| `createdAt`      | `TIMESTAMPTZ(6)`                      | Timestamp when rated                          |
| `updatedAt`      | `TIMESTAMPTZ(6)`                      | Timestamp when updated                        |

**Constraints:**

- `UNIQUE(libraryEntryId, seasonId)` — at most one rating per season per library entry.
- **Rating Check Constraint:**
  ```sql
  CONSTRAINT "chk_season_rating_valid" CHECK (
    "rating" >= 1.00 AND "rating" <= 10.00 AND
    ("rating" * 2) = ROUND("rating" * 2)
  )
  ```

---

### 3.15 Database Integrity Invariants, Locks & Triggers

To prevent race conditions, orphan child records, and invalid cross-show episode/season associations:

1. **Transaction Isolation Level Requirement:**
   - **READ COMMITTED is mandatory** for all transactions creating or modifying library entries, episode progress, and season ratings.
   - REPEATABLE READ and SERIALIZABLE must not be used for parent updates, as snapshot isolation predates unblocking concurrent inserts.

2. **Deadlock-Free Locking Order:**
   - `EpisodeProgress` validation trigger: Locks `UserLibraryEntry` (`FOR SHARE`) $\to$ `Episode` (`FOR SHARE`) $\to$ `Season` (`FOR SHARE`). Locks are acquired before checking ownership to prevent stale-read races.
   - `SeasonRating` validation trigger: Locks `UserLibraryEntry` (`FOR SHARE`) $\to$ `Season` (`FOR SHARE`).

3. **Parent Protection Triggers (`VOLATILE`):**
   - `trg_protect_ule_tv_show_id`: Prevents updating `tvShowId` on a library entry if episode progress or season ratings exist.
   - `trg_protect_episode_season_id`: Prevents updating `seasonId` on an episode if episode progress exists.
   - `trg_protect_season_tv_show_id`: Prevents updating `tvShowId` on a season if season ratings or episode progress exist.
   - All trigger functions are declared `VOLATILE` so `SELECT EXISTS` evaluates against fresh committed data.

---

### 3.15b PipelineRun (`pipeline_runs`) [Implemented — Pre-Stage 5.1]

**Purpose:** Durable operational execution history for batch pipelines, imports, and future Stage 5 ML/sync workflows. Intentionally decoupled from personal library and catalogue tables (zero foreign keys).

| Field              | Type                                                                     | Notes                                                               |
| ------------------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| `id`               | `UUID` PK                                                                | `gen_random_uuid()`                                                 |
| `pipeline_name`    | `VARCHAR(80)` NOT NULL                                                   | e.g., `import_json`, `import_csv`, future `ml_embedding_generation` |
| `trigger_type`     | `ENUM('MANUAL', 'SCHEDULED', 'SYSTEM', 'CLI')`                           | Invocation source                                                   |
| `status`           | `ENUM('RUNNING', 'SUCCEEDED', 'PARTIAL_SUCCESS', 'FAILED', 'TIMED_OUT')` | Current/terminal lifecycle status                                   |
| `started_at`       | `TIMESTAMPTZ(6)` NOT NULL                                                | Assigned via PostgreSQL `clock_timestamp()`                         |
| `completed_at`     | `TIMESTAMPTZ(6)` (nullable)                                              | Assigned via PostgreSQL `clock_timestamp()` on terminal transition  |
| `heartbeat_at`     | `TIMESTAMPTZ(6)` (nullable)                                              | Updated periodically for long-running jobs                          |
| `records_read`     | `INTEGER` NOT NULL DEFAULT 0                                             | Non-negative input count                                            |
| `records_inserted` | `INTEGER` NOT NULL DEFAULT 0                                             | Non-negative inserted count                                         |
| `records_updated`  | `INTEGER` NOT NULL DEFAULT 0                                             | Non-negative updated count                                          |
| `records_skipped`  | `INTEGER` NOT NULL DEFAULT 0                                             | Non-negative skipped count                                          |
| `records_rejected` | `INTEGER` NOT NULL DEFAULT 0                                             | Distinct rejected input records                                     |
| `error_code`       | `VARCHAR(80)` (nullable)                                                 | Stable machine-readable category                                    |
| `error_summary`    | `TEXT` (nullable)                                                        | Authored/sanitized summary (<= 1,000 chars)                         |
| `metadata`         | `JSONB` (nullable)                                                       | Allowlisted operational metadata only (<= 8,192 bytes)              |
| `updated_at`       | `TIMESTAMPTZ(6)` NOT NULL                                                | Updated via PostgreSQL `clock_timestamp()`                          |

**Constraints & Indexes:**

- `chk_pipeline_runs_counters_non_negative`: all 5 record counters `>= 0`.
- `chk_pipeline_runs_completed_after_started`: `completed_at IS NULL OR completed_at >= started_at`.
- `chk_pipeline_runs_lifecycle_consistency`: `(status = 'RUNNING' AND completed_at IS NULL) OR (status <> 'RUNNING' AND completed_at IS NOT NULL)`.
- `idx_pipeline_runs_name_started`: `(pipeline_name, started_at DESC)`.
- `idx_pipeline_runs_status_started`: `(status, started_at DESC)`.
- `idx_pipeline_runs_active_heartbeat`: partial index on `(heartbeat_at, started_at) WHERE status = 'RUNNING'`.

**Privacy & Future Reporting:** Never stores `userId`, private filenames, personal ratings, notes, watch history, or credentials. Future read-only `reporting` schema views (Power BI Import mode via `cinesphere_bi_ro`) remain **Planned** for post-Stage 5.4 and are not implemented yet.

---

### 3.15c ProvenanceBackfillChunk (`provenance_backfill_chunks`) [M1-C development migrations applied]

This operational receipt has primary key `(run_id UUID, chunk_id INTEGER)`, plus `plan_digest VARCHAR(64)`, `candidate_ids UUID[]`, and `committed_at TIMESTAMPTZ`. The M1-C service inserts one receipt in the **same transaction** as a successful 50-row maximum chunk. A committed receipt proves which candidate IDs the chunk changed even if the local journal update was interrupted. Resume and recovery compare its plan digest and exact candidate IDs against the approved plan; they never infer ownership from a row being `TMDB`. It contains no personal library data or credentials. Gate F.2 applied both reviewed receipt/recovery migrations to `cinesphere` on 2026-12-03 after explicit owner approval. The non-null `recovered_ids UUID[]` defaults to an empty array and is constrained to a subset of `candidate_ids`. Selective recovery and its marker update share a transaction under a receipt row lock. Gate G verified the table was empty before execution. Gate H subsequently completed the separately owner-approved development backfill: 40 receipts reconcile exactly with 1,999 approved promotions and the completed journal. All recovery arrays remain empty; no compensation occurred. Personal data and embedding vectors are unchanged.

---

### 3.16 MediaEmbedding, EmbeddingCoordination & JobLeases [M1-A Implemented — Stage 5.1]

**M1-D corrective migration — deployed to development (2026-12-27):** `20261204090000_m1d_taxonomy_rename_integrity` (SHA-256 `ef1db4858d7130b942002c7b416cafba44c1fa074b4f57a27e9c739e36ac2296`) adds two functions and eight triggers. Genre/keyword name changes previously bypassed the scalar/junction revision paths. `trg_fn_bump_taxonomy_media_revision` now handles actual row-level `OLD.name IS DISTINCT FROM NEW.name` changes, locks the taxonomy row FOR UPDATE, discovers linked movies/TV after any wait, locks all affected parents in UUID order, and increments each revision once per rename. Existing scalar revision and ACTIVE/STAGED staleness triggers remain unchanged; vectors and HISTORICAL rows are retained. Separate taxonomy renames each increment; a taxonomy primary-key cascade retains its existing additional junction increment.

`trg_fn_lock_taxonomy_for_media_move` acquires taxonomy FOR KEY SHARE before a junction changes its media key B. This covers PostgreSQL's skipped FK recheck when taxonomy key A is unchanged. Both taxonomy tables reuse the existing BEFORE-statement coordination lock. No-op names, unreferenced renames and unrelated self-updates do not invalidate media. Actual renames at REPEATABLE READ/SERIALIZABLE fail closed; READ COMMITTED and PostgreSQL's equivalent READ UNCOMMITTED are supported. Per-rename deterministic locking does not eliminate every multi-statement deadlock: PostgreSQL atomically aborts a participant and callers must retry the whole transaction.

Thirty-four PostgreSQL tests passed on both a full-data restore and a fresh migration chain, including observed lock waits, relationship insertion/move races, rollback and forced deadlock/retry. Full-data post-test hashes match the post-migration baseline. That rehearsal preceded both development deployments.

**M1-D lifecycle attribution — deployed to development (2026-12-27):** `20261209090000_m1d_generation_attribution` (SHA-256 `75680c844f1b53790245effc6823213ff87b3b543008218ae7cce9669cf78c98`) adds nullable UUID `media_embeddings.generation_run_id`, with `media_embeddings_generation_run_fkey` referencing `pipeline_runs.id` and ON DELETE RESTRICT. It does not rewrite existing vectors. New generation requires a matching RUNNING embedding pipeline row and persists its UUID in the same READ COMMITTED transaction as archival, staging and promotion. Historical vectors retain their payload and attribution. Currentness also requires live provenance, revision, hash and accepted model checks; attribution alone does not establish currentness.

The bounded cohort correction adds no schema migration. Existing `pipeline_runs.metadata` stores model-scoped `selectionCursor`, decimal-string `selectionLeaseToken`, `selectedCount`, `deferredAtSelection`, `maxCandidates` and `completionScope`. The fenced selection transaction commits before input preparation, including attempts that later fail. Numeric token order, rather than start/completion timestamps, identifies the latest continuation point. This metadata controls attempt order only; it is not a second eligibility/currentness ledger. Retaining selection telemetry preserves fair rotation across failures.

The 33 lifecycle and 34 taxonomy PostgreSQL cases passed on two separately verified disposable targets. Five hard worker interruptions verified rollback or durable per-record commit, fenced restart and idempotent recovery. A fresh fourteen-migration synthetic rehearsal, no-op redeploy and native backup/restore produced matching fingerprints. The subsequent development campaign reconciled 1,999 active embeddings with 63 generation runs. The 14-migration schema and 20 application tables outside generation, leases and telemetry remained unchanged during generation.

**Purpose:** Stores 768-dimensional semantic embedding vectors (`sentence-transformers/all-mpnet-base-v2`, rev `9a3225965996d404b775526de6dbfe85d3368642`) separately from `movies` and `tv_shows` so Prisma manages standard relational tables while `VectorRepository` executes parameterized `pgvector` SQL (`V0.7.8` + `V0.7.9`).

**`media_embeddings` (Planned Stage 5.1):**

| Field               | Type                      | Notes                                                                     |
| ------------------- | ------------------------- | ------------------------------------------------------------------------- |
| `id`                | `UUID` PK                 | `gen_random_uuid()`                                                       |
| `movie_id`          | `UUID` FK → `movies.id`   | Nullable; XOR with `tv_show_id` (`ON DELETE CASCADE`)                     |
| `tv_show_id`        | `UUID` FK → `tv_shows.id` | Nullable; XOR with `movie_id` (`ON DELETE CASCADE`)                       |
| `embedding`         | `vector(768)`             | L2-normalized unit vector (`-(embedding <#> embedding) ∈ [0.998, 1.002]`) |
| `model_name`        | `VARCHAR(100)` NOT NULL   | e.g., `sentence-transformers/all-mpnet-base-v2`                           |
| `model_version`     | `VARCHAR(100)` NOT NULL   | Pinned Hugging Face commit SHA (`9a322596...`)                            |
| `dimensions`        | `INTEGER` NOT NULL        | `768` (`vector_dims(embedding) = dimensions`)                             |
| `content_hash`      | `CHAR(64)` NOT NULL       | SHA-256 of canonical embedding text                                       |
| `metadata_revision` | `INTEGER` NOT NULL        | Matches parent `movies.metadata_revision` / `tv_shows.metadata_revision`  |
| `lifecycle_stage`   | `VARCHAR(20)` NOT NULL    | `STAGED`, `ACTIVE`, `HISTORICAL`, `STALE`                                 |
| `embedding_stale`   | `BOOLEAN` NOT NULL        | Set `true` on metadata revision bump                                      |
| `status`            | `VARCHAR(20)` NOT NULL    | `PENDING`, `PROCESSING`, `COMPLETED`, `FAILED`                            |
| `error_message`     | `TEXT` (nullable)         | Safe per-item inference failure diagnostic                                |
| `generated_at`      | `TIMESTAMPTZ(6)`          | Immutable inference timestamp                                             |
| `promoted_at`       | `TIMESTAMPTZ(6)`          | Assigned on `STAGED → ACTIVE` promotion                                   |
| `archived_at`       | `TIMESTAMPTZ(6)`          | Assigned on `ACTIVE → HISTORICAL` cutover                                 |
| `updated_at`        | `TIMESTAMPTZ(6)` NOT NULL | Updated via `clock_timestamp()`                                           |

**Supporting Stage 5.1 Coordination Tables (Planned):**

- **`embedding_coordination`:** Singleton (`id = 1`) tracking `active_model_name`, `active_model_version`, `active_dimensions` (seeded with TD-08 `all-mpnet-base-v2` / `9a3225965996d404b775526de6dbfe85d3368642` / `768`), plus `pending_*` and `cutover_in_progress` fields.
- **`job_leases`:** Persistent lease rows (`model_cutover`, `embedding_generation`, `sync_catalogue`) seeded once as `'AVAILABLE'` with monotonic `fencing_token` and `status IN ('AVAILABLE', 'ACQUIRED', 'MAINTENANCE')` (`V0.7.9` Section 4). Catalogue sync renews its 120-second lease inside each title and checkpoint transaction.
- **Daily sync checkpoints:** `system_configs` holds `sync_watermark_movie` and `sync_watermark_tv` as JSON with the next UTC day and page. Both start on the previous complete UTC day. Their progress commits alongside the `sync_catalogue_pending_v1` media IDs. Interrupted runs replay the saved IDs. A failed release page keeps its position. These keys are initialized on demand under the lease, so no schema migration is required.
- **Prerequisites on `movies` & `tv_shows`:** Stage 5.1 M1 adds `CatalogueProvenance` (`'TMDB'`, `'SYNTHETIC'`, `'UNKNOWN'`, `DEFAULT 'UNKNOWN'`), `metadata_revision INTEGER NOT NULL DEFAULT 0`, and `tagline TEXT` to both tables, and `status VARCHAR(50)` to `movies` (already present on `tv_shows`), followed by a controlled provenance audit & backfill before enabling embedding generation (`Eligible = (provenance = 'TMDB') AND hasUsableTitle AND hasUsableOverview AND lifecycle conditions`; see `V0.7.9` Section 6). Note: `person_credits` currently contains only `(id, personId, movieId, tvShowId)` without role/job/character columns.

**pgvector index:** Partial HNSW index `CREATE INDEX idx_media_embeddings_active_hnsw ON "media_embeddings" USING hnsw ("embedding" vector_cosine_ops) WHERE "lifecycle_stage" = 'ACTIVE'`.

---

### 3.17 MediaSimilarity

**Development verification (2026-12-29).** Migration `20261228000000_media_similarities` and one initial refresh produced 39,980 directed edges across 1,444 films and 555 shows. Exhaustive pgvector and independent double-precision rankings agreed on every neighbour and rank. The Prisma parameter round trip reproduced all 6,805 one-ULP score differences (maximum absolute difference `5.551115123125783e-17`). No stored neighbour fell outside the exact top 20.

**Implemented computation:** `VectorRepository.computeSimilarityBatch` uses exact pgvector cosine distance in a read-only, repeatable-read transaction. Both endpoints must have a completed, active, non-stale embedding for the accepted model, matching the TMDB parent's revision and canonical input hash. Results identify each endpoint by media type, media UUID and embedding UUID. Ties use stable movie then TV UUID ordering. Each batch revalidates the catalogue, so the continuation cursor alone does not guarantee a single snapshot across a refresh.

Each directed pair uses the two embedding UUIDs as its primary key. Both reference `media_embeddings.id` with cascading deletion. The target index supports reverse lookups. Self-links are prohibited. Each source has unique ranks 1–20 and each edge stores signed cosine similarity in [−1, 1] and a computation timestamp.

`VectorRepository.refreshSimilarities()` takes a non-waiting writer lock on the cache and publishes one repeatable-read snapshot atomically. It removes obsolete endpoints and refills incomplete lists from the eligible pool. Since generation replaces vectors with new UUIDs, intact lists need only compare their retained neighbours with new arrivals. The refresh ranks up to 128 sources per query and rewrites only changed lists. Failure rolls back the entire refresh.

The cache describes the last committed refresh. Readers must check both endpoints for current eligibility before use. Changes after the snapshot require another refresh for exact coverage.

---

### 3.18 ClusterAssignment

Migration `20270101000000_universe_clusters` adds three empty tables. Applied on development on 2026-12-30. Each `cluster_assignments` row identifies one embedding and a unique typed title within one run. It snapshots the UUIDs, metadata revision and content hash without restricting deletion or replacement of live vectors. Match these values against current eligible media before reusing historical membership. Strength is in [0, 1]. Noise has a null cluster number and zero strength.

### 3.19 Cluster

`cluster_versions` uses the successful pipeline run UUID as its primary key and records publication time, input SHA-256, configuration (including model revision, worker libraries and label policy), recipe digest and inventory, group and noise counts. The input and recipe digest pair is unique. Read the latest committed version by descending publication time then run ID.

`clusters` stores numbered groups within a version with size, label, description and ordered representative embedding UUIDs. A composite foreign key prevents cross-version membership. Projection coordinates use the same version and embedding UUID.

---

### 3.20 RecommendationRecord

Migration `20261229000000_recommendation_history` adds three append-only tables. The existing catalogue and embeddings are unchanged.

- `recommendation_batches` stores a UUID, restricted user FK, generation timestamp, algorithm version, weights, mood, diversity mode, source and status. The latest batch is selected by owner, descending timestamp and descending UUID. The accepted `baseline-v1` batch remains immutable. New `diversity-v1` batches store the chosen mode and effective weights. Categorized `discovery-v1` batches also record the category in `source`. Other batches retain `content_based`. Read records by rank because post-scoring diversification can change their order. Empty batches distinguish a missing positive profile from an exhausted candidate pool.
- `recommendation_records` stores a UUID, restricted batch FK, exactly one restricted movie or TV FK, one-based rank, title and poster snapshots, immutable reason, five component scores and total. Scores must be in [0, 1]. Rank and each typed title are unique per batch.
- Generation commits records and successful pipeline counters together. The service rejects overlapping requests in one process and rechecks candidate eligibility and library exclusion at the publication snapshot. Concurrent changes after that snapshot are reflected by later generation.

### 3.21 RecommendationImpression

`recommendation_impressions` stores a client-generated UUID per display, a restricted recommendation FK, server timestamp and positive position. Reusing an event ID with the same recommendation and position is idempotent. A different payload conflicts. The API scopes access through the batch owner.

Update and delete triggers protect all three tables. Feedback lives outside the original score snapshot.

---

### 3.22 RecommendationFeedback

Migration `20261230000000_recommendation_feedback` adds `recommendation_feedback`. Each decision has a client UUID primary key, a restricted recommendation FK, a six-value enum and a server timestamp. The immutable batch determines ownership. A trigger rejects updates and deletes. Descending submission time and then UUID determine the latest decision. Replaying the same event never advances that order.

**Important:** `already_watched` is not a negative signal. The recommendation engine must handle this feedback type correctly — it means the item should be removed from future recommendation candidates, but no negative preference adjustment should occur.

---

### 3.23 TasteProfile

Stage 6.5 computes the live profile on request from existing library entries, recommendation feedback and TMDB genres and keywords. It returns aggregate signals without titles, notes or user identifiers. No live profile table, snapshot or migration is required beyond Stage 6.2. The stored model below and its ER diagram are design proposals for future persistence.

| Field | Type | Notes |

| -------------------------- | ---------------------------- | ----------------------------------------------------------------------- |

| `id` | `UUID` PK | |

| `userId` | `UUID` FK → `User.id` UNIQUE | One profile per user |

| `preferredGenres` | `JSONB` | `[{genre: string, weight: float}]` |

| `avoidedGenres` | `JSONB` | `[{genre: string, weight: float}]` |

| `preferredThemes` | `JSONB` | `[{theme: string, weight: float}]` |

| `preferredTones` | `JSONB` | `[{tone: string, weight: float}]` |

| `preferredNarrativeStyles` | `JSONB` | `[{style: string, weight: float}]` |

| `preferredCharacterTypes` | `JSONB` | `[{type: string, weight: float}]` |

| `positiveSignals` | `JSONB` | Structured positive preference signals |

| `negativeSignals` | `JSONB` | Structured negative preference signals |

| `confidenceScore` | `FLOAT` | 0–1: how confident the system is in this profile (based on data volume) |

| `narrativeDescription` | `TEXT` | Optional LLM-generated prose description |

| `generatedAt` | `TIMESTAMPTZ` | |

| `algorithmVersion` | `VARCHAR(50)` | |

---

### 3.24 TasteProfileSnapshot

Stage 6.6 adds `taste_profile_snapshots` in `20261231000000_taste_profile_snapshots`. This is private personal data. Development deployment passed on 2026-12-30. The December 31 prefix orders this migration after the two December 30 entries.

| Column        | Constraint                                              |
| ------------- | ------------------------------------------------------- |
| id            | UUID primary key                                        |
| user_id       | UUID referencing users, restricted delete               |
| snapshot_day  | UTC date of created_at, unique with user_id             |
| created_at    | Capture timestamp with time zone                        |
| library_count | Nonnegative library size at capture                     |
| profile_data  | JSONB object containing the versioned aggregate profile |

Daily capture only inserts. The limit of 90 snapshots per response does not delete earlier records.

---

### 3.25 UserPreference

Stage 6.1 stores the local owner's diversity mode in `system_configs` under `recommendation_diversity:<user UUID>`. A missing key means Balanced. Updating this key leaves batch history unchanged. The broader settings model below is planned.

| Field | Type | Notes |

| ----------------------------- | ------------------------------------------ | -------------------------------------- |

| `id` | `UUID` PK | |

| `userId` | `UUID` FK → `User.id` UNIQUE | |

| `recommendationDiversityMode` | `ENUM('safe', 'balanced', 'experimental')` | Default: `balanced` |

| `defaultMediaType` | `ENUM('movie', 'tv', 'both')` | Filter preference |

| `ollamaEnabled` | `BOOLEAN` | Whether the user has enabled local LLM |

| `ollamaModel` | `VARCHAR(100)` | Selected Ollama model |

| `ollamaBaseUrl` | `VARCHAR(300)` | Ollama API URL |

| `theme` | `ENUM('light', 'dark', 'system')` | UI theme |

| `updatedAt` | `TIMESTAMPTZ` | |

---

## 4. Entity-Relationship Diagram

```mermaid

erDiagram

    User {

        uuid id PK

        string displayName

        timestamp createdAt

    }



    Media {

        uuid id PK

        int tmdbId

        enum mediaType

        string title

        string overview

        float popularity

        float voteAverage

    }



    Movie {

        uuid id PK_FK

        date releaseDate

        int runtime

    }



    TvShow {

        uuid id PK_FK

        date firstAirDate

        int numberOfSeasons

        string status

    }



    Season {

        uuid id PK

        uuid tvShowId FK

        int seasonNumber

        int episodeCount

    }



    Episode {

        uuid id PK

        uuid seasonId FK

        int episodeNumber

        string name

    }



    Genre {

        int id PK

        string name

    }



    Keyword {

        int id PK

        string name

    }



    Person {

        uuid id PK

        int tmdbId

        string name

    }



    MediaGenre {

        uuid mediaId FK

        int genreId FK

    }



    MediaKeyword {

        uuid mediaId FK

        int keywordId FK

    }



    MediaCast {

        uuid mediaId FK

        uuid personId FK

        string character

        int order

    }



    UserLibraryEntry {

        uuid id PK

        uuid userId FK

        uuid mediaId FK

        enum status

        timestamp addedAt

        timestamp completedAt

    }



    WatchProgress {

        uuid id PK

        uuid libraryEntryId FK

        int currentSeasonNumber

        int currentEpisodeNumber

    }



    PersonalRating {

        uuid id PK

        uuid userId FK

        uuid mediaId FK

        decimal rating

        timestamp ratedAt

    }



    Review {

        uuid id PK

        uuid libraryEntryId FK

        text content

    }



    RewatchRecord {

        uuid id PK

        uuid libraryEntryId FK

        date watchedAt

    }



    MediaEmbedding {

        uuid id PK

        uuid mediaId FK

        vector embedding

        string modelId

        timestamp generatedAt

    }



    MediaSimilarity {

        uuid id PK

        uuid sourceMediaId FK

        uuid targetMediaId FK

        float cosineSimilarity

        int rank

    }



    ClusterVersion {
        uuid runId PK, FK
        string inputSha256
        json config
    }
    ClusterAssignment {
        uuid runId PK, FK
        uuid embeddingId PK
        uuid mediaId
        int clusterNumber FK
        float strength
    }
    Cluster {
        uuid runId PK, FK
        int number PK
        string label
    }
    RecommendationBatch {
        uuid id PK
        uuid userId FK
        timestamp generatedAt
        string algorithmVersion
    }

    RecommendationRecord {
        uuid id PK
        uuid batchId FK
        uuid movieId FK
        uuid tvShowId FK
        int rank
        float totalScore
        string reason
    }



    RecommendationFeedback {

        uuid id PK

        uuid recommendationId FK

        enum feedbackType

        timestamp submittedAt

    }



    RecommendationImpression {

        uuid id PK

        uuid recommendationId FK

        timestamp shownAt

        int position

    }



    TasteProfile {

        uuid id PK

        uuid userId FK

        jsonb preferredGenres

        jsonb negativeSignals

        float confidenceScore

        timestamp generatedAt

    }



    TasteProfileSnapshot {

        date snapshotDay

        int libraryCount

        uuid id PK

        uuid userId FK

        jsonb profileData

        timestamp createdAt

    }



    UserPreference {

        uuid id PK

        uuid userId FK

        enum recommendationDiversityMode

        bool ollamaEnabled

    }



    User ||--o{ UserLibraryEntry : "has"

    User ||--o| UserPreference : "configures"

    User ||--o| TasteProfile : "has"

    User ||--o{ TasteProfileSnapshot : "generates"

    User ||--o{ RecommendationBatch : "receives"
    RecommendationBatch ||--o{ RecommendationRecord : "contains"
    Movie |o--o{ RecommendationRecord : "movie"
    TvShow |o--o{ RecommendationRecord : "show"

    User ||--o{ PersonalRating : "gives"



    Media ||--o| Movie : "is a"

    Media ||--o| TvShow : "is a"

    Media ||--o{ MediaGenre : "tagged with"

    Media ||--o{ MediaKeyword : "tagged with"

    Media ||--o{ MediaCast : "features"

    Media ||--o| MediaEmbedding : "has"

    Media ||--o{ MediaSimilarity : "source of"

    PipelineRun ||--o| ClusterVersion : "publishes"
    ClusterVersion ||--o{ Cluster : "defines"
    ClusterVersion ||--o{ ClusterAssignment : "records"



    TvShow ||--o{ Season : "has"

    Season ||--o{ Episode : "contains"



    Genre ||--o{ MediaGenre : "applied to"

    Keyword ||--o{ MediaKeyword : "applied to"

    Person ||--o{ MediaCast : "appears in"



    UserLibraryEntry ||--o| WatchProgress : "tracks TV"

    UserLibraryEntry ||--o{ RewatchRecord : "records rewatches"

    UserLibraryEntry ||--o| Review : "has"



    RecommendationRecord ||--o{ RecommendationImpression : "shown as"

    RecommendationRecord ||--o{ RecommendationFeedback : "receives"



    ClusterAssignment }o--o| Cluster : "belongs to"

    MediaSimilarity }o--|| Media : "target"

```

---

## 5. pgvector Considerations

### 5.1 Prisma + pgvector Integration (TD-04 Resolved)

Prisma does not natively support the `vector` type. The adopted and verified architecture:

1. **Extension Lifecycle:** The `vector` extension is installed via initial Prisma SQL migration (`CREATE EXTENSION IF NOT EXISTS vector;`).

2. **Encapsulated Vector Repository:** A dedicated `VectorRepository` (`apps/api/src/database/vector.repository.ts`) encapsulates all vector distance and similarity operations using parameterized `$queryRaw` statements. Raw SQL is strictly banned from controllers and business services.

3. **Model Management:** Standard relational tables are managed via Prisma models. In Phase 5, `MediaEmbedding` will map the vector column via `Unsupported("vector(768)")` per TD-08 (`all-mpnet-base-v2`).

4. **Injection Safety:** All vector inputs and thresholds are passed as parameterized arguments to `$queryRaw`.

### 5.2 Embedding Dimension (TD-08 Accepted — N = 768)

The embedding dimension `N` depends on the chosen Sentence Transformers model (TD-08):

| Model | Dimension | Notes |

| ------------------- | --------- | ------------------------------------------ |

| `all-MiniLM-L6-v2` | 384 | Fast, smaller model. Good for prototyping. |

| `all-mpnet-base-v2` | 768 | Higher quality. Slower to generate. |

| `all-MiniLM-L12-v2` | 384 | Balance between MiniLM-L6 and mpnet. |

The dimension must be fixed before generating the first embedding. Changing it later requires re-generating all embeddings and recreating the vector column.

### 5.3 Vector Index

```sql

-- Enable approximate nearest neighbour search (optional, add if needed for performance)

CREATE INDEX media_embedding_hnsw_idx

ON "MediaEmbedding"

USING hnsw (embedding vector_cosine_ops)

WITH (m = 16, ef_construction = 64);

```

For typical catalogue sizes (< 50,000 items), exact nearest neighbour search via pgvector is likely sufficient. Add the HNSW index only after measuring query latency.

---

## 6. Open Database Decisions

| ID | Decision | Status | Impact |

| ---------------------------- | ---------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------ |

| TD-04 | Prisma + pgvector interaction pattern | **Resolved** | Resolved via `VectorRepository` and parameterized `$queryRaw`. |

| TD-08 | Sentence Transformers model (embedding dimension) | **Accepted** | `sentence-transformers/all-mpnet-base-v2` (`9a3225965996d404b775526de6dbfe85d3368642`), `N = 768`, `max_seq_length = 384`. |

| Rating scale | 1–10 integer vs. 1–10 with 0.5 increments | **Open** | Affects `PersonalRating.rating` type and UI |

| Episode tracking granularity | Whether to track per-episode watch timestamps or only current position | **Open** | Affects `WatchProgress` schema |

| Season ratings | Optional. Decide before implementing library tracking. | **Open** | May add complexity to `PersonalRating` |

---

## 7. Data Integrity Rules

1. **Catalogue data is append-safe.** Existing catalogue records may be updated when re-synced from TMDB, but internal `id` values never change.

2. **Personal records are never deleted without explicit user action.** Library entries, ratings, and reviews must survive re-imports and algorithm changes.

3. **Recommendation history is immutable.** Later outcomes must preserve the original batch, scores, reasons and impressions.

4. **Import transactions are atomic.** An import that fails partway through must be fully rolled back. No partial state is permitted.

5. **Referential integrity is enforced at the database level.** Foreign key constraints are enabled. Cascade deletes are used only where semantically appropriate (e.g., deleting a library entry cascades to its watch progress and review).

---

## 8. Operational Observability & Power BI Reporting Model (Proposed)

Operational telemetry and BI reporting are strictly isolated from personal library data (`users`, `user_library_entries`, `viewing_events`, `episode_progress`, `season_ratings`).

### 8.1 Supporting Tables Evaluation

| Component                   | Type & Schema                                 | Status                        | Purpose, Retention & Update Cadence                                                                                                                                                                                                             | First Release?              |
| --------------------------- | --------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `pipeline_runs`             | Physical table (`public`)                     | **Implemented (Pre-5.1)**     | Per-run execution history (`started_at`, `completed_at`, `heartbeat_at`, counters, safe `error_code`/`error_summary`, allowlisted `metadata`). Retain indefinitely (KB-scale). Updated per batch/import run.                                    | **Yes (Dashboards 1 & 3)**  |
| `data_quality_results`      | Physical table (`public`)                     | **Proposed (Stages 5.3–5.4)** | Aggregated DQ check outcomes (`check_id`, `dataset_name`, `category`, `status`, `severity`, `evaluated_count`, `failed_count`, `failure_pct`, `pipeline_run_id` nullable, bounded `diagnostics` JSONB). No row-level PII. Updated per DQ sweep. | **Yes for Dashboard 2**     |
| `database_metric_snapshots` | Physical table (`public`)                     | **Proposed (Post-5.1)**       | Periodic lightweight snapshots (`captured_at`, `db_size_bytes`, `table_name`, `table_bytes`, `index_bytes`, `row_estimate`, `dead_tuples`, `last_vacuum`, `idx_scan`). Captured daily/on-demand (never high-frequency).                         | **Deferred (Dashboard 4)**  |
| Static Lineage Metadata     | Seeded lookup table or SQL view (`reporting`) | **Proposed (Post-5.4)**       | Dataset-level edges (`source_dataset`, `transformation_name`, `pipeline_name`, `target_dataset`, `consumer`). Static/migration-managed; zero runtime overhead.                                                                                  | **Deferred (Dashboard 5)**  |
| `reporting.vw_*`            | Standard SQL Views (`reporting`)              | **Proposed (Post-5.4)**       | Stable BI contract decoupling Power BI from `public` tables. Standard views first (zero refresh lag); materialized views only if measured query latency requires them.                                                                          | **Yes (Power BI boundary)** |
| `cinesphere_bi_ro`          | PostgreSQL Role                               | **Proposed (Post-5.4)**       | `LOGIN`, `USAGE ON SCHEMA reporting`, `SELECT` on `reporting.vw_*` only; **zero** grants on `public` personal or application tables.                                                                                                            | **Yes (Security boundary)** |

### 8.2 Proposed `reporting` Views Contract

- **`reporting.vw_pipeline_run_summary`** (grain: 1 row/run): `run_id`, `pipeline_name`, `trigger_type`, `status`, `started_at`, `completed_at`, `duration_seconds`, `records_read`, `records_inserted`, `records_updated`, `records_skipped`, `records_rejected`, `error_code`.
- **`reporting.vw_pipeline_daily_metrics`** (grain: 1 row/day/pipeline): `run_date`, `pipeline_name`, `total_runs`, `succeeded_runs`, `failed_runs`, `partial_runs`, `timed_out_runs`, `avg_duration_seconds`, `p95_duration_seconds`, `total_records_read`.
- **`reporting.vw_data_quality_summary`** (grain: 1 row/check execution): `check_id`, `dataset_name`, `category`, `executed_at`, `status`, `severity`, `evaluated_count`, `failed_count`, `failure_pct`, `pipeline_run_id`.
- **`reporting.vw_catalogue_health`** (grain: 1 row/media_type): `media_type` (`MOVIE` | `TV`), `total_titles`, `titles_with_overview`, `titles_missing_overview`, `titles_with_genres`, `latest_synced_at` (aggregate counts only; no personal library joins).
- **`reporting.vw_embedding_coverage`** (grain: 1 row/media_type/model): `media_type`, `model_name`, `model_version`, `dimensions`, `eligible_titles`, `active_embeddings`, `stale_embeddings`, `failed_embeddings`, `coverage_pct`.
- **`reporting.vw_database_storage_summary`** (grain: 1 row/snapshot/table): `captured_at`, `table_name`, `table_bytes`, `index_bytes`, `total_bytes`, `row_estimate`, `dead_tuples`.
- **`reporting.vw_dataset_lineage`** (grain: 1 row/edge): `source_dataset`, `transformation`, `pipeline_name`, `target_dataset`, `downstream_consumer`.

## Phase 8 persistence boundary

Versioned clustering is defined in sections 3.18 and 3.19. The deployed 8.2 migration `20270101010000_universe_projections` adds `universe_projections` (one per cluster version with a unique pipeline run, optional parent and JSON configuration) and `universe_points` (one integer x/y pair in millionths and an anchor flag per version and embedding). A composite foreign key binds each point to an assignment, including noise. The initial layout contains 1,999 anchors. The read-only API uses existing tables. Keep projection coordinates separate from semantic vectors. See the [handover](HANDOVER.md).
