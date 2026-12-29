BEGIN;

-- Preserve the first observed transition, without guessing past dates.
CREATE TABLE watchlist_additions (
    library_entry_id UUID PRIMARY KEY REFERENCES user_library_entries(id)
        ON DELETE CASCADE ON UPDATE CASCADE,
    added_at TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION remember_watchlist_addition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
        INSERT INTO watchlist_additions (library_entry_id) VALUES (NEW.id)
        ON CONFLICT (library_entry_id) DO NOTHING;
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER first_watchlist_addition
    AFTER INSERT OR UPDATE OF status ON user_library_entries
    FOR EACH ROW WHEN (NEW.status = 'PLAN_TO_WATCH')
    EXECUTE FUNCTION remember_watchlist_addition();

COMMIT;
