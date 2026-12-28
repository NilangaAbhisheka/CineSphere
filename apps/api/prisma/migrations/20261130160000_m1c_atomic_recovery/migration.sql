-- Preserve existing promotion receipts. Empty recovery state requires no inference
-- from catalogue provenance; subsequent recovery writes this array atomically.
ALTER TABLE "provenance_backfill_chunks"
ADD COLUMN "recovered_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];

ALTER TABLE "provenance_backfill_chunks"
ADD CONSTRAINT "backfill_recovered_ids_subset"
CHECK ("recovered_ids" <@ "candidate_ids");
