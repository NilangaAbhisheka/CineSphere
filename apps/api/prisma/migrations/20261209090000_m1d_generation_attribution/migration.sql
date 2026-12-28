-- Durable attribution survives a worker exit between vector commit and journal append.
-- Existing embeddings remain valid without retroactively inventing their run identity.
BEGIN;

ALTER TABLE "media_embeddings" ADD COLUMN "generation_run_id" UUID;
ALTER TABLE "media_embeddings" ADD CONSTRAINT "media_embeddings_generation_run_fkey"
    FOREIGN KEY ("generation_run_id") REFERENCES "pipeline_runs"("id") ON DELETE RESTRICT;

COMMIT;
