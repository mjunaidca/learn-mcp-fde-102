import { z } from "zod";

// Everything about how notes are kept in Workers KV lives in this one file,
// so the tools in index.ts never build a KV key themselves.

// The kinds of note a sales rep writes. An enum means the model can only send
// one of these words, never "phone call" or "Call" or something made up.
export const NOTE_KINDS = ["call", "meeting", "email", "other"] as const;

// One schema per shape: it gives the TypeScript type, the runtime check and the
// JSON Schema the model sees (as the tools' outputSchema).
export const noteSchema = z.object({
  id: z.string(),
  customer: z.string(),
  kind: z.enum(NOTE_KINDS),
  text: z.string(),
  followUpOn: z.string().nullable(),
  createdAt: z.string(),
});
export type Note = z.infer<typeof noteSchema>;

// The short version used by list_notes. It is stored as KV *metadata* on each
// key, so listing reads one page of keys instead of every note's full value.
export const noteSummarySchema = noteSchema.pick({
  id: true,
  customer: true,
  kind: true,
  followUpOn: true,
  createdAt: true,
});
export type NoteSummary = z.infer<typeof noteSummarySchema>;

const KEY_PREFIX = "note:";

// IDs look like "n-8e2c1f3a4b5d-1a2b3c4d". KV lists keys in alphabetical order,
// so the first part counts DOWN as time goes on: newer notes sort first.
export const NOTE_ID_PATTERN = /^n-[0-9a-z]{12}-[0-9a-f]{8}$/;
const MAX_TIME = 36 ** 12 - 1; // the largest 12-character base-36 number

export function newNoteId(now: Date): string {
  const countdown = (MAX_TIME - now.getTime()).toString(36).padStart(12, "0");
  const random = crypto.randomUUID().slice(0, 8);
  return `n-${countdown}-${random}`;
}

export async function saveNote(kv: KVNamespace, note: Note): Promise<void> {
  const { text: _text, ...summary } = note;
  await kv.put(KEY_PREFIX + note.id, JSON.stringify(note), { metadata: summary });
}

// Returns null when there is no such note; the tool decides what to tell the model.
export async function readNote(kv: KVNamespace, id: string): Promise<Note | null> {
  const raw = await kv.get(KEY_PREFIX + id);
  return raw === null ? null : noteSchema.parse(JSON.parse(raw));
}

export async function removeNote(kv: KVNamespace, id: string): Promise<boolean> {
  // KV has no "delete if it exists", so check first to report "not found" honestly.
  if ((await kv.get(KEY_PREFIX + id)) === null) return false;
  await kv.delete(KEY_PREFIX + id);
  return true;
}

export async function listNoteSummaries(
  kv: KVNamespace,
  limit: number,
  cursor: string | undefined,
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const page = await kv.list<NoteSummary>({ prefix: KEY_PREFIX, limit, cursor });
  const notes = page.keys
    .map((key) => noteSummarySchema.safeParse(key.metadata))
    .filter((result) => result.success)
    .map((result) => result.data);
  return { notes, nextCursor: page.list_complete ? null : page.cursor };
}
