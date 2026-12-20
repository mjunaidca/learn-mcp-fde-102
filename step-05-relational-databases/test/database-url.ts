// Works out which Postgres database the tests use. Runs in Node (vitest.config.ts
// and the global setup), not in the Worker.
//
// The tests own one database, learn_mcp_step05_test, on the server named in
// TEST_DATABASE_URL (or DEV_DATABASE_URL when that is empty). They drop and
// recreate it on every run, so they always start from the migrations alone,
// and they never touch the database the URL itself points at.
import { devVar } from "../scripts/dev-vars.ts";

export const TEST_DATABASE_NAME = "learn_mcp_step05_test";

function serverUrl(): string {
  try {
    return devVar("TEST_DATABASE_URL");
  } catch {
    return devVar("DEV_DATABASE_URL");
  }
}

// The same server, but the database to log in to is swapped.
function onDatabase(name: string): string {
  const url = new URL(serverUrl());
  url.pathname = `/${name}`;
  return url.toString();
}

export const testDatabaseUrl = () => onDatabase(TEST_DATABASE_NAME);
// Any database other than the test one, to run DROP/CREATE DATABASE from
// (Postgres can't drop the database you are connected to).
export const adminDatabaseUrl = () => onDatabase("postgres");
