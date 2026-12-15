import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("pg", async () => {
  const { EventEmitter: MockEmitter } = await import("node:events");
  class MockPool extends MockEmitter {
    options: unknown;
    constructor(options: unknown) {
      super();
      this.options = options;
    }
    connect = vi.fn();
    end = vi.fn();
  }
  return { Pool: MockPool };
});

vi.mock("drizzle-orm/node-postgres", () => ({
  drizzle: vi.fn(() => ({})),
}));

const { pool } = await import("../src/db/index");

describe("database pool", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps the bounded pool configuration", () => {
    const fakePool = pool as unknown as EventEmitter & { options: Record<string, unknown> };
    expect(fakePool.options).toMatchObject({ max: 10, connectionTimeoutMillis: 5_000 });
  });

  it("logs idle-client errors instead of crashing on an unhandled 'error' event", () => {
    const fakePool = pool as unknown as EventEmitter;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(fakePool.listenerCount("error")).toBeGreaterThan(0);

    const err = new Error("connection terminated while idle");
    // pg-pool emits 'error' on the pool for idle clients; EventEmitter
    // throws when emitting 'error' with no listener, which would crash
    // the long-lived server process on a transient DB disconnect.
    expect(() => fakePool.emit("error", err)).not.toThrow();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0]?.[1]).toBe(err);
  });
});
