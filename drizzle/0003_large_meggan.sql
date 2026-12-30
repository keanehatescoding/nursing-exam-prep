-- Reconcile duplicate questions before enforcing uniqueness.
-- Keep one canonical row per (topic_id, md5(stem)): prefer published, then
-- reviewed, then smallest id. Reassign attempt_answers first because
-- questions.id is referenced with ON DELETE RESTRICT.
WITH ranked AS (
  SELECT
    id,
    FIRST_VALUE(id) OVER (
      PARTITION BY topic_id, md5("stem")
      ORDER BY (NOT published), (reviewed_at IS NULL), id
    ) AS canonical_id
  FROM questions
),
dupes AS (
  SELECT id, canonical_id
  FROM ranked
  WHERE id <> canonical_id
)
UPDATE attempt_answers AS aa
SET question_id = d.canonical_id
FROM dupes AS d
WHERE aa.question_id = d.id
  AND NOT EXISTS (
    SELECT 1 FROM attempt_answers existing
    WHERE existing.attempt_id = aa.attempt_id
      AND existing.question_id = d.canonical_id
  );
--> statement-breakpoint
-- Remove duplicate answers that would conflict on (attempt_id, question_id).
WITH ranked AS (
  SELECT
    id,
    FIRST_VALUE(id) OVER (
      PARTITION BY topic_id, md5("stem")
      ORDER BY (NOT published), (reviewed_at IS NULL), id
    ) AS canonical_id
  FROM questions
),
dupes AS (
  SELECT id FROM ranked WHERE id <> canonical_id
)
DELETE FROM attempt_answers AS aa
USING dupes AS d
WHERE aa.question_id = d.id;
--> statement-breakpoint
WITH ranked AS (
  SELECT
    id,
    FIRST_VALUE(id) OVER (
      PARTITION BY topic_id, md5("stem")
      ORDER BY (NOT published), (reviewed_at IS NULL), id
    ) AS canonical_id
  FROM questions
),
dupes AS (
  SELECT id FROM ranked WHERE id <> canonical_id
)
DELETE FROM questions AS q
USING dupes AS d
WHERE q.id = d.id;
--> statement-breakpoint
CREATE UNIQUE INDEX "questions_topic_stem_uidx" ON "questions" USING btree ("topic_id",md5("stem"));