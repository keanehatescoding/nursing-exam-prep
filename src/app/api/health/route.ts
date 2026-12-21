import type { PoolClient } from "pg";
import { pool } from "@/db";

// The platform's health check (`.railway/railway.ts` -> healthcheck) calls this.
// It asks Postgres as well, so a bad or unreachable DATABASE_URL fails the
// deploy rather than going live and then 500ing on every request.
export const dynamic = "force-dynamic";

const DEADLINE_MS = 5_000;

// statement_timeout bounds server-side execution, but the client can still
// wait forever for response packets. Bound the whole probe by one deadline:
// connect + SET + select each got a fresh DEADLINE_MS before, so a stalling
// database could hold the handler (and the Docker HEALTHCHECK, whose timeout
// is 5s) for ~15s before it answered 503.
function withDeadline<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  // Swallow a late rejection from an abandoned promise so it cannot surface
  // as an unhandled rejection after the deadline has already answered.
  void promise.catch(() => undefined);
  if (timeoutMs <= 0) {
    return Promise.reject(new Error("health probe timed out"));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("health probe timed out")), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export async function GET() {
  const deadline = Date.now() + DEADLINE_MS;
  const remaining = () => deadline - Date.now();
  let client: PoolClient | undefined;
  try {
    // connectionTimeoutMillis covers connection setup at the pool level, but
    // bound the acquire here too so it shares the probe's total budget.
    const connectPromise = pool.connect();
    try {
      client = await withDeadline(connectPromise, remaining());
    } catch (err) {
      // The deadline fired first, but the pool may still hand us a client
      // afterwards. Discard that late client instead of leaking a pool slot.
      connectPromise.then(
        (lateClient) => lateClient.release(true),
        () => undefined,
      );
      throw err;
    }
    // The statement timeout covers execution on this checked-out session.
    // It does not leak because the client is discarded in finally.
    await withDeadline(client.query("SET statement_timeout = 5000"), remaining());
    await withDeadline(client.query("select 1"), remaining());
    return Response.json({ ok: true });
  } catch (err) {
    // Log the cause but keep the response minimal: the platform only needs to
    // know whether the database answered.
    console.error("Health check failed: the database didn't answer", err);
    return Response.json({ ok: false }, { status: 503 });
  } finally {
    // A timed-out query may still be in flight on the server. Discard this
    // client rather than returning a possibly-stalled session to the pool.
    client?.release(true);
  }
}
