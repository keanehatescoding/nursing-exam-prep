-- Reconcile duplicate questions before enforcing uniqueness.
-- Keep one canonical row per (topic_id, md5(stem)): prefer published, then
-- reviewed, then smallest id. Reassign attempt_answers first because
-- questions.id is referenced with ON DELETE RESTRICT.
--> statement-breakpoint
-- Abort if any duplicate question referenced by attempt_answers has an
-- incompatible kind or a selected choice that cannot be mapped to an
-- equivalent canonical choice (same label, body, and correctness). This
-- preserves historical selections for explicit reconciliation instead of
-- corrupting or deleting referenced data.
DO $$
DECLARE
  incompatible_kind_count integer;
  unreconcilable_choice_count integer;
BEGIN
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
    SELECT id, canonical_id FROM ranked WHERE id <> canonical_id
  )
  SELECT
    COUNT(DISTINCT aa.id) FILTER (WHERE dq.kind IS DISTINCT FROM cq.kind),
    COUNT(*) FILTER (
      WHERE dc.id IS NOT NULL
        AND (
          cc.id IS NULL
          OR cc.body IS DISTINCT FROM dc.body
          OR cc.correct IS DISTINCT FROM dc.correct
        )
    )
  INTO incompatible_kind_count, unreconcilable_choice_count
  FROM attempt_answers aa
  JOIN dupes d ON d.id = aa.question_id
  JOIN questions dq ON dq.id = d.id
  JOIN questions cq ON cq.id = d.canonical_id
  LEFT JOIN LATERAL unnest(aa.chosen_choice_ids) AS chosen(choice_id) ON TRUE
  LEFT JOIN choices dc ON dc.id = chosen.choice_id AND dc.question_id = aa.question_id
  LEFT JOIN choices cc ON cc.question_id = d.canonical_id AND cc.label = dc.label;

  IF incompatible_kind_count > 0 THEN
    RAISE EXCEPTION
      'Migration 0003: cannot reconcile % attempt answer(s) because duplicate and canonical questions have incompatible kinds; manual reconciliation required',
      incompatible_kind_count;
  END IF;

  IF unreconcilable_choice_count > 0 THEN
    RAISE EXCEPTION
      'Migration 0003: cannot reconcile % selected choice(s) from duplicate questions to equivalent canonical choices; manual reconciliation required',
      unreconcilable_choice_count;
  END IF;
END $$;
--> statement-breakpoint
-- Map selected choice IDs from duplicate questions to equivalent canonical
-- choices (matched by label, body, and correctness) before answers are
-- repointed or duplicates deleted.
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
  SELECT id, canonical_id FROM ranked WHERE id <> canonical_id
)
UPDATE attempt_answers AS aa
SET chosen_choice_ids = (
  SELECT COALESCE(array_agg(mapped.mapped_id ORDER BY mapped.ordinality), '{}'::uuid[])
  FROM (
    SELECT
      chosen.ordinality,
      CASE
        WHEN dc.id IS NOT NULL THEN cc.id
        ELSE chosen.choice_id
      END AS mapped_id
    FROM unnest(aa.chosen_choice_ids) WITH ORDINALITY AS chosen(choice_id, ordinality)
    LEFT JOIN choices dc
      ON dc.id = chosen.choice_id AND dc.question_id = aa.question_id
    LEFT JOIN choices cc
      ON cc.question_id = d.canonical_id
     AND cc.label = dc.label
     AND cc.body = dc.body
     AND cc.correct = dc.correct
  ) AS mapped
)
FROM dupes AS d
JOIN questions dq ON dq.id = d.id
JOIN questions cq ON cq.id = d.canonical_id
WHERE aa.question_id = d.id
  AND dq.kind = cq.kind
  AND EXISTS (
    SELECT 1
    FROM unnest(aa.chosen_choice_ids) AS chosen(choice_id)
    JOIN choices dc ON dc.id = chosen.choice_id AND dc.question_id = aa.question_id
  );
--> statement-breakpoint
-- Resolve conflicts before repointing: keep at most one answer per
-- (attempt_id, canonical_id), preserving an existing canonical answer.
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
  SELECT id, canonical_id FROM ranked WHERE id <> canonical_id
),
candidate_answers AS (
  SELECT aa.id, aa.attempt_id, aa.question_id AS canonical_id, TRUE AS is_canonical
  FROM attempt_answers aa
  JOIN ranked r ON r.id = aa.question_id AND r.id = r.canonical_id
  WHERE EXISTS (
    SELECT 1 FROM dupes d WHERE d.canonical_id = aa.question_id
  )
  UNION ALL
  SELECT aa.id, aa.attempt_id, d.canonical_id, FALSE AS is_canonical
  FROM attempt_answers aa
  JOIN dupes d ON d.id = aa.question_id
),
ranked_answers AS (
  SELECT
    ca.id,
    ROW_NUMBER() OVER (
      PARTITION BY ca.attempt_id, ca.canonical_id
      ORDER BY ca.is_canonical DESC, aa.answered_at ASC, ca.id ASC
    ) AS rn
  FROM candidate_answers ca
  JOIN attempt_answers aa ON aa.id = ca.id
),
losers AS (
  SELECT id FROM ranked_answers WHERE rn > 1
)
DELETE FROM attempt_answers aa
USING losers l
WHERE aa.id = l.id;
--> statement-breakpoint
-- Repoint remaining duplicate-question answers to the canonical question.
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
  SELECT id, canonical_id FROM ranked WHERE id <> canonical_id
)
UPDATE attempt_answers AS aa
SET question_id = d.canonical_id
FROM dupes AS d
WHERE aa.question_id = d.id;
--> statement-breakpoint
-- Remove duplicate question rows now that no answers reference them.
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
