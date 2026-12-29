BEGIN;

CREATE TYPE "FeedbackType" AS ENUM (
    'interested', 'not_interested', 'already_watched', 'not_my_type',
    'watched_and_loved', 'watched_and_disappointed'
);

CREATE TABLE recommendation_feedback (
    id UUID PRIMARY KEY,
    recommendation_id UUID NOT NULL REFERENCES recommendation_records(id)
        ON DELETE RESTRICT ON UPDATE CASCADE,
    feedback_type "FeedbackType" NOT NULL,
    submitted_at TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX feedback_record_time_idx
    ON recommendation_feedback (recommendation_id, submitted_at DESC, id DESC);

CREATE TRIGGER immutable_recommendation_feedback BEFORE UPDATE OR DELETE ON recommendation_feedback
    FOR EACH ROW EXECUTE FUNCTION reject_recommendation_mutation();

COMMIT;
