import type { PoolClient } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockConnect } = vi.hoisted(() => ({ mockConnect: vi.fn() }));

vi.mock("@/db", () => ({ pool: { connect: mockConnect } }));

const { GET } = await import("../src/app/api/health/route");

function makeClient(query: PoolClient["query"]) {
  const release = vi.fn();
  const client = { query, release } as unknown as PoolClient;
  return { client, release };
}

function resolvesAfter(ms: number) {
  return () =>
    new Promise((resolve) => {
      setTimeout(() => resolve({ rows: [] }), ms);
    });
}

describe("GET /api/health", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mockConnect.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("returns 200 and destroys the checked-out client when Postgres answers", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ "?column?": 1 }] });
    const { client, release } = makeClient(query as PoolClient["query"]);
    mockConnect.mockResolvedValue(client);

    const res = await GET();

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ ok: true });
    expect(query).toHaveBeenCalledWith("SET statement_timeout = 5000");
    expect(query).toHaveBeenCalledWith("select 1");
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(true);
  });

  it("returns 503 when acquiring a client fails", async () => {
    mockConnect.mockRejectedValue(new Error("connection refused"));

    const res = await GET();

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ ok: false });
  });

  it("returns 503 and destroys the client when a query fails", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new Error("terminating connection"));
    const { client, release } = makeClient(query as PoolClient["query"]);
    mockConnect.mockResolvedValue(client);

    const res = await GET();

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ ok: false });
    expect(release).toHaveBeenCalledWith(true);
  });

  it("bounds the whole probe by one deadline, not one per query", async () => {
    vi.useFakeTimers();
    // Each query answers in 3s: a per-query deadline would let both finish
    // (6s, 200 OK); the probe's single 5s budget must cut the second off.
    const query = vi.fn(resolvesAfter(3_000));
    const { client, release } = makeClient(query as PoolClient["query"]);
    mockConnect.mockResolvedValue(client);

    const probe = GET();
    await vi.advanceTimersByTimeAsync(5_000);
    const res = await probe;

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ ok: false });
    expect(release).toHaveBeenCalledWith(true);
  });

  it("destroys a client that arrives after the acquisition deadline instead of leaking it", async () => {
    vi.useFakeTimers();
    const { client, release } = makeClient(vi.fn().mockResolvedValue({ rows: [] }) as PoolClient["query"]);
    mockConnect.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(client), 7_000);
        }),
    );

    const probe = GET();
    await vi.advanceTimersByTimeAsync(5_000);
    const res = await probe;

    expect(res.status).toBe(503);
    expect(release).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2_000);

    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(true);
  });

  it("swallows a late rejection from a query that loses the deadline race", async () => {
    vi.useFakeTimers();
    let rejectQuery!: (err: Error) => void;
    const query = vi.fn(
      () =>
        new Promise((_, reject) => {
          rejectQuery = reject as (err: Error) => void;
        }),
    );
    const { client, release } = makeClient(query as PoolClient["query"]);
    mockConnect.mockResolvedValue(client);

    const probe = GET();
    await vi.advanceTimersByTimeAsync(5_000);
    const res = await probe;

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({ ok: false });
    expect(release).toHaveBeenCalledWith(true);

    // The abandoned query rejects after the probe already answered; this must
    // not surface as an unhandled rejection.
    rejectQuery(new Error("connection reset"));
    await vi.advanceTimersByTimeAsync(0);
  });
});
