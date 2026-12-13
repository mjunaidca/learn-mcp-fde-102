import { DatabaseSync } from "node:sqlite";
import { createAuth } from "./auth";

// Used only by `npm run auth:generate`, never by the Worker. Better Auth's CLI
// can't open D1, so it plans the tables against an empty in-memory SQLite.
export const auth = createAuth({
  db: undefined as unknown as D1Database, // never queried while generating
  baseURL: "http://localhost:5173",
  secret: "only-used-to-generate-the-tables-never-deployed",
  schemaDatabase: new DatabaseSync(":memory:"),
});
