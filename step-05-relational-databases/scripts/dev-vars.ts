// Reads one value from .dev.vars (or the environment), so the scripts use the
// same git-ignored file as `npm run dev` and no connection string lives in code.
import { existsSync, readFileSync } from "node:fs";

export function devVar(name: string): string {
  const fromEnv = process.env[name];
  if (fromEnv) return fromEnv;
  if (existsSync(".dev.vars")) {
    for (const line of readFileSync(".dev.vars", "utf8").split("\n")) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (match?.[1] === name && match[2]) return match[2].replace(/^["']|["']$/g, "");
    }
  }
  throw new Error(`${name} is not set. Put it in .dev.vars (never in git).`);
}
