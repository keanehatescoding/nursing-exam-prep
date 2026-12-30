import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, DatabaseError, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Applies the checked-in migrations to a throwaway database and checks that
// Postgres itself rejects impossible scores, durations and prices. Needs a
// server that lets this role CREATE DATABASE; skipped when none is configured.
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)("database CHECK constraints", () => {
  const dbName = `nep_test_${randomUUID().replaceAll("-", "")}`;
  let pool: Pool;
  let userId: string;
  let subjectId: string;
  let topicId: string;

  async function admin(sql: string) {
    const client = new Client({ connectionString: adminUrl });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  }

  async function expectCheckViolation(promise: Promise<unknown>, constraint: string) {
    const err = await promise.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(DatabaseError);
    expect((err as DatabaseError).code).toBe("23514");
    expect((err as DatabaseError).constraint).toBe(constraint);
  }

  async function expectUniqueViolation(promise: Promise<unknown>, constraint: string) {
    const err = await promise.then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(DatabaseError);
    expect((err as DatabaseError).code).toBe("23505");
    expect((err as DatabaseError).constraint).toBe(constraint);
  }

  function insertAttempt(fields: {
    mode?: string;
    totalQuestions: number;
    correctCount?: number;
    timeLimitSeconds?: number | null;
  }) {
    return pool.query(
      `INSERT INTO attempts (user_id, mode, total_questions, correct_count, time_limit_seconds)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [
        userId,
        fields.mode ?? "practice",
        fields.totalQuestions,
        fields.correctCount ?? 0,
        fields.timeLimitSeconds ?? null,
      ],
    );
  }

  beforeAll(async () => {
    await admin(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    pool = new Pool({ connectionString: url.toString(), max: 2 });
    await migrate(drizzle(pool), { migrationsFolder: "./drizzle" });

    ({
      rows: [{ id: userId }],
    } = await pool.query<{ id: string }>(
      `INSERT INTO users (email, name, password_hash) VALUES ('a@example.com', 'A', 'x') RETURNING id`,
    ));
    const {
      rows: [{ id: councilId }],
    } = await pool.query<{ id: string }>(
      `INSERT INTO councils (code, name, country) VALUES ('NCK', 'NCK', 'Kenya') RETURNING id`,
    );
    ({
      rows: [{ id: subjectId }],
    } = await pool.query<{ id: string }>(
      `INSERT INTO subjects (council_id, name, weight_bps) VALUES ($1, 'MCH', 2500) RETURNING id`,
      [councilId],
    ));
    ({
      rows: [{ id: topicId }],
    } = await pool.query<{ id: string }>(
      `INSERT INTO topics (subject_id, name) VALUES ($1, 'ANC') RETURNING id`,
      [subjectId],
    ));
  });

  afterAll(async () => {
    await pool?.end();
    await admin(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  });

  it("accepts a well-formed attempt, answer and subscription", async () => {
    const {
      rows: [{ id: attemptId }],
    } = await insertAttempt({ mode: "timed_mock", totalQuestions: 10, correctCount: 10, timeLimitSeconds: 600 });
    const {
      rows: [{ id: questionId }],
    } = await pool.query<{ id: string }>(
      `INSERT INTO questions (topic_id, stem, explanation) VALUES ($1, 'Q', 'E') RETURNING id`,
      [topicId],
    );
    await pool.query(
      `INSERT INTO attempt_answers (attempt_id, question_id, correct, seconds_spent) VALUES ($1, $2, true, 0)`,
      [attemptId, questionId],
    );
    await pool.query(
      `INSERT INTO subscriptions (user_id, tier, access_until, price_kes) VALUES ($1, 'free', now(), 0)`,
      [userId],
    );
  });

  it("rejects a correct count above the number of questions", async () => {
    await expectCheckViolation(
      insertAttempt({ totalQuestions: 5, correctCount: 6 }),
      "attempts_correct_count_range",
    );
  });

  it("rejects a negative correct count", async () => {
    await expectCheckViolation(
      insertAttempt({ totalQuestions: 5, correctCount: -1 }),
      "attempts_correct_count_range",
    );
  });

  it("rejects an attempt with no questions", async () => {
    await expectCheckViolation(insertAttempt({ totalQuestions: 0 }), "attempts_total_questions_positive");
  });

  it("rejects a non-positive time limit", async () => {
    await expectCheckViolation(
      insertAttempt({ totalQuestions: 5, timeLimitSeconds: 0 }),
      "attempts_time_limit_positive",
    );
  });

  it("rejects a timed mock without a time limit", async () => {
    await expectCheckViolation(
      insertAttempt({ mode: "timed_mock", totalQuestions: 5 }),
      "attempts_timed_mock_has_limit",
    );
  });

  it("rejects a correct count raised past the total by a later update", async () => {
    const {
      rows: [{ id }],
    } = await insertAttempt({ totalQuestions: 3 });
    await expectCheckViolation(
      pool.query(`UPDATE attempts SET correct_count = correct_count + 4 WHERE id = $1`, [id]),
      "attempts_correct_count_range",
    );
  });

  it("rejects negative time spent on an answer", async () => {
    const {
      rows: [{ id: attemptId }],
    } = await insertAttempt({ totalQuestions: 1 });
    const {
      rows: [{ id: questionId }],
    } = await pool.query<{ id: string }>(
      `INSERT INTO questions (topic_id, stem, explanation) VALUES ($1, 'Q2', 'E') RETURNING id`,
      [topicId],
    );
    await expectCheckViolation(
      pool.query(
        `INSERT INTO attempt_answers (attempt_id, question_id, correct, seconds_spent) VALUES ($1, $2, false, -5)`,
        [attemptId, questionId],
      ),
      "attempt_answers_seconds_spent_nonnegative",
    );
  });

  it("rejects a negative subscription price", async () => {
    await expectCheckViolation(
      pool.query(
        `INSERT INTO subscriptions (user_id, tier, access_until, price_kes) VALUES ($1, 'monthly', now(), -200)`,
        [userId],
      ),
      "subscriptions_price_kes_nonnegative",
    );
  });

  it("rejects a subject weight outside 0–10000 basis points", async () => {
    await expectCheckViolation(
      pool.query(`UPDATE subjects SET weight_bps = 10001 WHERE id = $1`, [subjectId]),
      "subjects_weight_bps_range",
    );
    await expectCheckViolation(
      pool.query(`UPDATE subjects SET weight_bps = -1 WHERE id = $1`, [subjectId]),
      "subjects_weight_bps_range",
    );
  });

  it("rejects duplicate question stems within the same topic", async () => {
    await pool.query(
      `INSERT INTO questions (topic_id, stem, explanation) VALUES ($1, $2, 'E')`,
      [topicId, "Duplicate stem"],
    );
    await expectUniqueViolation(
      pool.query(
        `INSERT INTO questions (topic_id, stem, explanation) VALUES ($1, $2, 'E2')`,
        [topicId, "Duplicate stem"],
      ),
      "questions_topic_stem_uidx",
    );
  });
});
