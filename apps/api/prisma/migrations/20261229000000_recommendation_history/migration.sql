BEGIN;

-- CreateTable
CREATE TABLE "recommendation_batches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "generated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "algorithm_version" VARCHAR(50) NOT NULL,
    "weights" JSONB NOT NULL,
    "mood" VARCHAR(32),
    "status" VARCHAR(32) NOT NULL,
    "diversity_mode" VARCHAR(20) NOT NULL DEFAULT 'balanced',
    "source" VARCHAR(100) NOT NULL DEFAULT 'content_based',
    CONSTRAINT "recommendation_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recommendation_records" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "batch_id" UUID NOT NULL,
    "movie_id" UUID,
    "tv_show_id" UUID,
    "rank" INTEGER NOT NULL,
    "title" VARCHAR(500) NOT NULL,
    "poster_path" VARCHAR(255),
    "reason" TEXT NOT NULL,
    "score_s" DOUBLE PRECISION NOT NULL,
    "score_p" DOUBLE PRECISION NOT NULL,
    "score_m" DOUBLE PRECISION NOT NULL,
    "score_q" DOUBLE PRECISION NOT NULL,
    "score_n" DOUBLE PRECISION NOT NULL,
    "total_score" DOUBLE PRECISION NOT NULL,
    CONSTRAINT "recommendation_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recommendation_impressions" (
    "id" UUID NOT NULL,
    "recommendation_id" UUID NOT NULL,
    "shown_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "position" INTEGER NOT NULL,
    CONSTRAINT "recommendation_impressions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "recommendation_batches_user_id_generated_at_id_idx" ON "recommendation_batches"("user_id", "generated_at" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "recommendation_records_batch_id_rank_key" ON "recommendation_records"("batch_id", "rank");

-- CreateIndex
CREATE UNIQUE INDEX "recommendation_records_batch_id_movie_id_key" ON "recommendation_records"("batch_id", "movie_id");

-- CreateIndex
CREATE UNIQUE INDEX "recommendation_records_batch_id_tv_show_id_key" ON "recommendation_records"("batch_id", "tv_show_id");

-- CreateIndex
CREATE INDEX "recommendation_impressions_recommendation_id_shown_at_idx" ON "recommendation_impressions"("recommendation_id", "shown_at");

-- AddForeignKey
ALTER TABLE "recommendation_batches" ADD CONSTRAINT "recommendation_batches_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recommendation_records" ADD CONSTRAINT "recommendation_records_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "recommendation_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recommendation_records" ADD CONSTRAINT "recommendation_records_movie_id_fkey" FOREIGN KEY ("movie_id") REFERENCES "movies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recommendation_records" ADD CONSTRAINT "recommendation_records_tv_show_id_fkey" FOREIGN KEY ("tv_show_id") REFERENCES "tv_shows"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recommendation_impressions" ADD CONSTRAINT "recommendation_impressions_recommendation_id_fkey" FOREIGN KEY ("recommendation_id") REFERENCES "recommendation_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE recommendation_batches ADD CONSTRAINT recommendation_status
    CHECK (status IN ('READY', 'NO_POSITIVE_PROFILE'));
ALTER TABLE recommendation_records
    ADD CONSTRAINT recommendation_owner CHECK (num_nonnulls(movie_id, tv_show_id) = 1),
    ADD CONSTRAINT recommendation_rank CHECK (rank > 0),
    ADD CONSTRAINT recommendation_scores CHECK (
        score_s BETWEEN 0 AND 1 AND score_p BETWEEN 0 AND 1 AND score_m BETWEEN 0 AND 1
        AND score_q BETWEEN 0 AND 1 AND score_n BETWEEN 0 AND 1 AND total_score BETWEEN 0 AND 1
    );
ALTER TABLE recommendation_impressions ADD CONSTRAINT impression_position CHECK (position > 0);

CREATE FUNCTION reject_recommendation_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Recommendation history is append-only' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER immutable_recommendation_batch BEFORE UPDATE OR DELETE ON recommendation_batches
    FOR EACH ROW EXECUTE FUNCTION reject_recommendation_mutation();
CREATE TRIGGER immutable_recommendation_record BEFORE UPDATE OR DELETE ON recommendation_records
    FOR EACH ROW EXECUTE FUNCTION reject_recommendation_mutation();
CREATE TRIGGER immutable_recommendation_impression BEFORE UPDATE OR DELETE ON recommendation_impressions
    FOR EACH ROW EXECUTE FUNCTION reject_recommendation_mutation();

COMMIT;
