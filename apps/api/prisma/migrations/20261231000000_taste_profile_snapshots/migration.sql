BEGIN;

CREATE TABLE taste_profile_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    snapshot_day DATE NOT NULL,
    created_at TIMESTAMPTZ(6) NOT NULL,
    library_count INTEGER NOT NULL CHECK (library_count >= 0),
    profile_data JSONB NOT NULL CHECK (jsonb_typeof(profile_data) = 'object'),
    CHECK (snapshot_day = (created_at AT TIME ZONE 'UTC')::date),
    UNIQUE (user_id, snapshot_day)
);

COMMIT;
