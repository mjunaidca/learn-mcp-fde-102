// Works out which Postgres database the tests use. Runs in Node (vitest.config.ts
// and the global setup), not in the Worker.
//
// The tests own one database, learn_mcp_step08_test, on the server named in
// TEST_DATABASE_URL (or DEV_DATABASE_URL when that is empty). They drop and
// recreate it on every run, so they always start from the migrations alone,
// and they never touch the database the URL itself points at.
import { randomBytes } from "node:crypto";
import { devVar } from "../scripts/dev-vars.ts";

export const TEST_DATABASE_NAME = "learn_mcp_step08_test";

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

export const testOwnerUrl = () => onDatabase(TEST_DATABASE_NAME);

// The tests must act as the connector role, but nobody in a test run knows its
// password (and changing it would lock out your dev server). So each run makes a
// login of its own, with a throwaway password, that becomes stockroom_app the moment
// it connects. See test/global-setup.ts.
export const TEST_LOGIN = "learn_mcp_step08_test_login";
// Kept in the environment, because the config and the setup load this file separately.
export const testLoginPassword = () => (process.env.STEP08_TEST_LOGIN_PASSWORD ??= randomBytes(24).toString("hex"));

export function testConnectorUrl(): string {
  const url = new URL(testOwnerUrl());
  url.username = TEST_LOGIN;
  url.password = testLoginPassword();
  return url.toString();
}

// Any database other than the test one, to run DROP/CREATE DATABASE from
// (Postgres can't drop the database you are connected to).
export const adminDatabaseUrl = () => onDatabase("postgres");
