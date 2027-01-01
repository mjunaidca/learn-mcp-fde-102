// The one place the Worker opens a connection to Neon, and the one place the
// company is set. Every tool goes through forTenant; nothing else is exported.
import { Client } from "pg";
import type { Caller } from "./door";

export type Db = Pick<Client, "query">;

// Runs one tool's queries in one transaction, as one company (book lesson 19.9).
//
// The company comes from the caller the door checked, never from tool input. The
// `true` in set_config means "this transaction only": a pooled connection goes
// back to Hyperdrive at COMMIT or ROLLBACK, and the next call to use it must not
// find our company still set.
export async function forTenant<T>(
  env: Pick<Env, "HYPERDRIVE">,
  caller: Pick<Caller, "orgId">,
  work: (db: Db) => Promise<T>,
): Promise<T> {
  // A new client per call is right with Hyperdrive: it keeps the real connections
  // to Neon open, so this one only has to reach the pool next door.
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  // Without a listener, a connection that drops mid-request is an unhandled
  // 'error' event and crashes the whole request. Closing the socket ourselves can
  // fire one last 'error'; that one is expected.
  let closing = false;
  client.on("error", (error) => {
    if (!closing) logDatabaseError(error);
  });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [caller.orgId]);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    // If the connection itself is gone, ROLLBACK fails too. Postgres has already
    // undone the work then, and the first error is the one worth reporting.
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    closing = true;
    await client.end();
  }
}

// Postgres puts row values in an error's message and detail ("Failing row contains
// (...)"), so we log only what kind of error it was and where (book lesson 19.10).
export function logDatabaseError(error: unknown): void {
  const { code, table, constraint } = (error ?? {}) as { code?: string; table?: string; constraint?: string };
  console.error("Database error", { code: code ?? "unknown", table, constraint });
}
