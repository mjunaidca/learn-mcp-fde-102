// Reads one company's policies from policies/<folder>/*.md. The file's name is the
// document's name in citations, and its first line is the title.
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { PolicyDocument } from "../src/policies.ts";
import { splitPolicy } from "../src/policy-text.ts";

export const POLICIES_DIR = "policies";

export function readPolicies(folder: string): PolicyDocument[] {
  const files = readdirSync(join(POLICIES_DIR, folder)).filter((f) => f.endsWith(".md")).sort();
  return files.map((file) => {
    const text = readFileSync(join(POLICIES_DIR, folder, file), "utf8");
    const title = /^# (.+)/.exec(text)?.[1]?.trim();
    if (!title) throw new Error(`${folder}/${file} must start with a title, for example "# Returns policy".`);
    return { document: basename(file, ".md"), title, passages: splitPolicy(text) };
  });
}
