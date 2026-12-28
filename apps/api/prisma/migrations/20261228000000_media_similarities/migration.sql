-- Directed, derived cache. Replacing a vector creates a new embedding identity.
CREATE TABLE media_similarities (
    source_id UUID NOT NULL REFERENCES media_embeddings(id) ON DELETE CASCADE,
    target_id UUID NOT NULL REFERENCES media_embeddings(id) ON DELETE CASCADE,
    rank INTEGER NOT NULL CHECK (rank BETWEEN 1 AND 20),
    cosine_similarity DOUBLE PRECISION NOT NULL CHECK (cosine_similarity BETWEEN -1 AND 1),
    computed_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (source_id, target_id),
    CONSTRAINT media_similarities_source_id_rank_key UNIQUE (source_id, rank),
    CHECK (source_id <> target_id)
);

CREATE INDEX media_similarities_target_id_idx ON media_similarities(target_id);
