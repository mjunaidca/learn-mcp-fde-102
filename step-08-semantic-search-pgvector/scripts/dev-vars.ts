// Reads one value from .dev.vars (or the environment), so the scripts use the
// same git-ignored file as `npm run dev` and no connection string lives in code.
import { existsSync, readFileSync } from "node:fs";

// Cloudflare's own name for "the database the HYPERDRIVE binding uses locally".
export const LOCAL_HYPERDRIVE_VARIABLE = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";

export function devVar(name: string): string {
  const value = optionalDevVar(name);
  if (value === undefined) throw new Error(`${name} is not set. Put it in .dev.vars (never in git).`);
  return value;
}

export function optionalDevVar(name: string): string | undefined {
  const fromEnv = process.env[name];
  if (fromEnv) return fromEnv;
  if (existsSync(".dev.vars")) {
    for (const line of readFileSync(".dev.vars", "utf8").split("\n")) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (match?.[1] === name && match[2]) return match[2].replace(/^["']|["']$/g, "");
    }
  }
  return undefined;
}
