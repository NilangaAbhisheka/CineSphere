-- Taxonomy names are canonical embedding inputs. Reuse M1-A coordination,
-- revision increments and ACTIVE/STAGED invalidation without rewriting vectors.
BEGIN;

CREATE TRIGGER trg_genres_acquire_coord_lock
BEFORE UPDATE ON "genres"
FOR EACH STATEMENT EXECUTE FUNCTION trg_fn_acquire_coordination_share_lock();

CREATE TRIGGER trg_keywords_acquire_coord_lock
BEFORE UPDATE ON "keywords"
FOR EACH STATEMENT EXECUTE FUNCTION trg_fn_acquire_coordination_share_lock();

CREATE FUNCTION trg_fn_bump_taxonomy_media_revision()
RETURNS TRIGGER AS $$
DECLARE
    v_movie_ids UUID[];
    v_tv_ids UUID[];
BEGIN
    -- Fresh dependency reads after a concurrent FK insert commits are essential.
    -- PostgreSQL READ UNCOMMITTED has READ COMMITTED visibility semantics.
    IF current_setting('transaction_isolation') NOT IN ('read committed', 'read uncommitted') THEN
        RAISE EXCEPTION 'TAXONOMY_RENAME_REQUIRES_READ_COMMITTED';
    END IF;

    -- NO KEY UPDATE (the default for a name UPDATE) permits concurrent FK KEY
    -- SHARE holders. Upgrade the renamed row before reading its dependants.
    -- Row OLD/NEW pairing also remains correct when tmdbId changes with name;
    -- FK cascades retain their existing, separate junction revision increment.
    IF TG_TABLE_NAME = 'genres' THEN
        PERFORM "tmdbId" FROM "genres" WHERE "tmdbId" = NEW."tmdbId" FOR UPDATE;
        SELECT ARRAY(SELECT DISTINCT "B" FROM "_GenreToMovie"
                     WHERE "A" = NEW."tmdbId" ORDER BY "B") INTO v_movie_ids;
        SELECT ARRAY(SELECT DISTINCT "B" FROM "_GenreToTvShow"
                     WHERE "A" = NEW."tmdbId" ORDER BY "B") INTO v_tv_ids;
    ELSIF TG_TABLE_NAME = 'keywords' THEN
        PERFORM "tmdbId" FROM "keywords" WHERE "tmdbId" = NEW."tmdbId" FOR UPDATE;
        SELECT ARRAY(SELECT DISTINCT "B" FROM "_KeywordToMovie"
                     WHERE "A" = NEW."tmdbId" ORDER BY "B") INTO v_movie_ids;
        SELECT ARRAY(SELECT DISTINCT "B" FROM "_KeywordToTvShow"
                     WHERE "A" = NEW."tmdbId" ORDER BY "B") INTO v_tv_ids;
    ELSE
        RAISE EXCEPTION 'UNSUPPORTED_TAXONOMY_TABLE';
    END IF;

    -- Per rename: coordination -> taxonomy -> sorted movies -> sorted TV ->
    -- embeddings. Lock every affected parent before any invalidation UPDATE.
    -- Multi-rename transactions can still deadlock with arbitrary writer order;
    -- PostgreSQL aborts a participant atomically, requiring whole-transaction retry.
    PERFORM "id" FROM "movies" WHERE "id" = ANY(v_movie_ids)
    ORDER BY "id" FOR NO KEY UPDATE;
    PERFORM "id" FROM "tv_shows" WHERE "id" = ANY(v_tv_ids)
    ORDER BY "id" FOR NO KEY UPDATE;

    UPDATE "movies"
    SET "metadata_revision" = "metadata_revision" + 1, "updatedAt" = clock_timestamp()
    WHERE "id" = ANY(v_movie_ids);
    UPDATE "tv_shows"
    SET "metadata_revision" = "metadata_revision" + 1, "updatedAt" = clock_timestamp()
    WHERE "id" = ANY(v_tv_ids);
    RETURN NEW;
END;
$$ LANGUAGE plpgsql VOLATILE;

CREATE TRIGGER trg_genre_name_revision
AFTER UPDATE OF "name" ON "genres"
FOR EACH ROW WHEN (OLD."name" IS DISTINCT FROM NEW."name")
EXECUTE FUNCTION trg_fn_bump_taxonomy_media_revision();

CREATE TRIGGER trg_keyword_name_revision
AFTER UPDATE OF "name" ON "keywords"
FOR EACH ROW WHEN (OLD."name" IS DISTINCT FROM NEW."name")
EXECUTE FUNCTION trg_fn_bump_taxonomy_media_revision();

-- PostgreSQL may skip the taxonomy FK check when only a junction's media key B
-- changes. Explicitly retain the same KEY SHARE fence used by a new FK insert.
-- Existing junction statement triggers already acquire the L2 coordination lock;
-- this BEFORE ROW lock precedes their AFTER ROW parent revision updates.
CREATE FUNCTION trg_fn_lock_taxonomy_for_media_move()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_TABLE_NAME IN ('_GenreToMovie', '_GenreToTvShow') THEN
        PERFORM "tmdbId" FROM "genres" WHERE "tmdbId" = NEW."A" FOR KEY SHARE;
    ELSIF TG_TABLE_NAME IN ('_KeywordToMovie', '_KeywordToTvShow') THEN
        PERFORM "tmdbId" FROM "keywords" WHERE "tmdbId" = NEW."A" FOR KEY SHARE;
    ELSE
        RAISE EXCEPTION 'UNSUPPORTED_TAXONOMY_JUNCTION';
    END IF;
    -- A nonexistent taxonomy remains the responsibility of the existing FK.
    RETURN NEW;
END;
$$ LANGUAGE plpgsql VOLATILE;

CREATE TRIGGER trg_genre_movie_move_taxonomy_lock
BEFORE UPDATE OF "B" ON "_GenreToMovie"
FOR EACH ROW WHEN (OLD."B" IS DISTINCT FROM NEW."B")
EXECUTE FUNCTION trg_fn_lock_taxonomy_for_media_move();

CREATE TRIGGER trg_genre_tv_move_taxonomy_lock
BEFORE UPDATE OF "B" ON "_GenreToTvShow"
FOR EACH ROW WHEN (OLD."B" IS DISTINCT FROM NEW."B")
EXECUTE FUNCTION trg_fn_lock_taxonomy_for_media_move();

CREATE TRIGGER trg_keyword_movie_move_taxonomy_lock
BEFORE UPDATE OF "B" ON "_KeywordToMovie"
FOR EACH ROW WHEN (OLD."B" IS DISTINCT FROM NEW."B")
EXECUTE FUNCTION trg_fn_lock_taxonomy_for_media_move();

CREATE TRIGGER trg_keyword_tv_move_taxonomy_lock
BEFORE UPDATE OF "B" ON "_KeywordToTvShow"
FOR EACH ROW WHEN (OLD."B" IS DISTINCT FROM NEW."B")
EXECUTE FUNCTION trg_fn_lock_taxonomy_for_media_move();

COMMIT;
