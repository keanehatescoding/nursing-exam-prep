-- Reconcile duplicate topics before enforcing uniqueness.
-- Keep one canonical row per (subject_id, name): prefer a row with a syllabus_code, then smallest id.
-- Reassign questions first because questions.topic_id uses ON DELETE RESTRICT.
WITH ranked AS (
  SELECT
    id,
    FIRST_VALUE(id) OVER (
      PARTITION BY subject_id, name
      ORDER BY (syllabus_code IS NULL), id
    ) AS canonical_id
  FROM topics
),
dupes AS (
  SELECT id, canonical_id
  FROM ranked
  WHERE id <> canonical_id
)
UPDATE questions AS q
SET topic_id = d.canonical_id
FROM dupes AS d
WHERE q.topic_id = d.id;
--> statement-breakpoint
WITH ranked AS (
  SELECT
    id,
    FIRST_VALUE(id) OVER (
      PARTITION BY subject_id, name
      ORDER BY (syllabus_code IS NULL), id
    ) AS canonical_id
  FROM topics
),
dupes AS (
  SELECT id
  FROM ranked
  WHERE id <> canonical_id
)
DELETE FROM topics AS t
USING dupes AS d
WHERE t.id = d.id;
--> statement-breakpoint
CREATE UNIQUE INDEX "topics_subject_name_idx" ON "topics" USING btree ("subject_id","name");