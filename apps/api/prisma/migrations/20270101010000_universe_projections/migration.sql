BEGIN;

CREATE TABLE universe_projections (
    cluster_run_id uuid PRIMARY KEY REFERENCES cluster_versions(run_id) ON DELETE RESTRICT,
    pipeline_id uuid NOT NULL UNIQUE REFERENCES pipeline_runs(id) ON DELETE RESTRICT,
    parent_id uuid REFERENCES universe_projections(cluster_run_id) ON DELETE RESTRICT,
    config jsonb NOT NULL,
    CHECK (parent_id IS DISTINCT FROM cluster_run_id)
);

CREATE TABLE universe_points (
    cluster_run_id uuid NOT NULL REFERENCES universe_projections(cluster_run_id) ON DELETE RESTRICT,
    embedding_id uuid NOT NULL,
    x_micros integer NOT NULL,
    y_micros integer NOT NULL,
    anchor boolean NOT NULL,
    PRIMARY KEY (cluster_run_id, embedding_id),
    FOREIGN KEY (cluster_run_id, embedding_id)
        REFERENCES cluster_assignments(run_id, embedding_id) ON DELETE RESTRICT
);

COMMIT;
