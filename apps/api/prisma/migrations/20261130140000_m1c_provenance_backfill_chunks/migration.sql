CREATE TABLE "provenance_backfill_chunks" (
    "run_id" UUID NOT NULL,
    "chunk_id" INTEGER NOT NULL,
    "plan_digest" VARCHAR(64) NOT NULL,
    "candidate_ids" UUID[] NOT NULL,
    "committed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provenance_backfill_chunks_pkey" PRIMARY KEY ("run_id","chunk_id")
);
