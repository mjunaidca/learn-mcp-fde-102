// The one place the Worker opens a connection to Neon.
//
// A Worker keeps nothing between requests (book lesson 17.4), so each tool call
// opens its own connection, uses it, and closes it. Step 06 puts Hyperdrive in
// front of Neon so these connections become cheap; the code here stays the same.
import { Client } from "pg";

export type Db = Pick<Client, "query">;

export async function withDb<T>(connectionString: string, work: (db: Db) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString });
  // Without a listener, a connection that drops mid-request is an unhandled
  // 'error' event and crashes the whole request. With one, it is just logged and
  // the query that was waiting fails with a normal error we can report.
  // Closing the socket ourselves can fire one last 'error'; that one is expected.
  let closing = false;
  client.on("error", (error) => {
    if (!closing) console.error("Neon connection error:", error.message);
  });
  await client.connect();
  try {
    return await work(client);
  } finally {
    closing = true;
    await client.end();
  }
}
