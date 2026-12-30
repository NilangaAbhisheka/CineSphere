BEGIN;

CREATE TABLE cluster_versions (
    run_id uuid PRIMARY KEY REFERENCES pipeline_runs(id) ON DELETE RESTRICT,
    published_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
    input_sha256 char(64) NOT NULL CHECK (input_sha256 ~ '^[0-9a-f]{64}$'),
    recipe text NOT NULL,
    config jsonb NOT NULL,
    item_count integer NOT NULL CHECK (item_count BETWEEN 1 AND 10000),
    group_count integer NOT NULL CHECK (group_count >= 0),
    noise_count integer NOT NULL CHECK (noise_count BETWEEN 0 AND item_count),
    CHECK (group_count <= item_count - noise_count),
    CONSTRAINT cluster_versions_input_sha256_recipe_key UNIQUE (input_sha256, recipe)
);

CREATE TABLE clusters (
    run_id uuid NOT NULL REFERENCES cluster_versions(run_id) ON DELETE RESTRICT,
    number integer NOT NULL CHECK (number > 0),
    label text NOT NULL CHECK (btrim(label) <> ''),
    description text NOT NULL CHECK (btrim(description) <> ''),
    size integer NOT NULL CHECK (size >= 2),
    representative_ids uuid[] NOT NULL CHECK (cardinality(representative_ids) = least(5, size)),
    PRIMARY KEY (run_id, number)
);

CREATE TABLE cluster_assignments (
    run_id uuid NOT NULL REFERENCES cluster_versions(run_id) ON DELETE RESTRICT,
    embedding_id uuid NOT NULL,
    media_type "MediaType" NOT NULL,
    media_id uuid NOT NULL,
    metadata_revision integer NOT NULL CHECK (metadata_revision >= 0),
    content_hash char(64) NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
    cluster_number integer,
    strength double precision NOT NULL CHECK (strength BETWEEN 0 AND 1),
    CHECK (cluster_number IS NOT NULL OR strength = 0),
    PRIMARY KEY (run_id, embedding_id),
    CONSTRAINT cluster_assignments_run_id_media_type_media_id_key UNIQUE (run_id, media_type, media_id),
    FOREIGN KEY (run_id, cluster_number) REFERENCES clusters(run_id, number) ON DELETE RESTRICT
);

CREATE INDEX cluster_assignments_run_id_cluster_number_idx ON cluster_assignments(run_id, cluster_number);

COMMIT;
