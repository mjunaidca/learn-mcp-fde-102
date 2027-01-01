// Saving policies and product descriptions with their embeddings, and searching them
// by meaning. Every function runs inside a transaction that already has the company
// set (forTenant in the Worker), and still filters on org_id itself.
import type { Db } from "./db.ts";
import { type Embedder, toVector } from "./embeddings.ts";
import type { Passage } from "./policy-text.ts";

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

export type PolicyDocument = { document: string; title: string; passages: Passage[] };

// Saves a document and replaces the version it had before. Returns whether there was
// one. The vectors come in ready-made, so no transaction waits for the model.
export async function savePolicy(
  db: Db,
  orgId: string,
  { document, title, passages }: PolicyDocument,
  vectors: number[][],
  model: string,
): Promise<{ replaced: boolean }> {
  // Writing the document's row first also locks it, so two people replacing the same
  // document take turns instead of mixing their rules.
  await db.query(
    `INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)
     ON CONFLICT (org_id, document_id) DO UPDATE SET title = excluded.title, updated_at = now()`,
    [orgId, document, title],
  );
  const old = await db.query("DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2", [orgId, document]);
  await db.query(
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     SELECT $1, $2, p.line, p.content, p.embedding::vector, $3
     FROM unnest($4::int[], $5::text[], $6::text[]) AS p(line, content, embedding)`,
    [orgId, document, model, passages.map((p) => p.line), passages.map((p) => p.content), vectors.map(toVector)],
  );
  return { replaced: (old.rowCount ?? 0) > 0 };
}

// Embeds the descriptions of all the company's products.
export async function embedProducts(db: Db, orgId: string, embedder: Embedder): Promise<number> {
  const { rows } = await db.query<{ id: string; description: string }>(
    "SELECT product_id AS id, description FROM products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id",
    [orgId],
  );
  const vectors = await embedder.embed(rows.map((r) => r.description));
  await db.query(
    `UPDATE products p SET description_embedding = v.embedding::vector, embedding_model = $2
     FROM unnest($3::bigint[], $4::text[]) AS v(id, embedding)
     WHERE p.org_id = $1 AND p.product_id = v.id`,
    [orgId, embedder.model, rows.map((r) => r.id), vectors.map(toVector)],
  );
  return rows.length;
}

// ---------------------------------------------------------------------------
// Searching
// ---------------------------------------------------------------------------

export type Match = { document: string; title: string; line: number; content: string; similarity: number };
export type ProductMatch = { id: number; name: string; category: string; listPrice: number; description: string; similarity: number };

// With an HNSW index, Postgres first takes the nearest rows of ALL companies and then
// drops the ones that aren't ours, which can leave too few. This makes it keep
// looking until it has enough. It does nothing while the index isn't used.
const keepLooking = (db: Db) => db.query("SELECT set_config('hnsw.iterative_scan', 'strict_order', true)");

// `<=>` is cosine distance: 0 means the same direction. People find "higher is
// closer" easier to read, so the results carry similarity, which is 1 - distance.
//
// Returns the nearest passages however far away they are. Whether they are near
// ENOUGH is a separate decision: see closeEnough.
export async function nearestPassages(db: Db, orgId: string, vector: number[], model: string, limit = 3): Promise<Match[]> {
  await keepLooking(db);
  const { rows } = await db.query<Match>(
    `WITH nearest AS (
       SELECT org_id, document_id, line, content, embedding <=> $2::vector AS distance
       FROM policy_passages WHERE org_id = $1 AND embedding_model = $3
       ORDER BY embedding <=> $2::vector LIMIT $4)
     SELECT n.document_id AS document, d.title, n.line, n.content, round((1 - n.distance)::numeric, 3)::float8 AS similarity
     FROM nearest n JOIN policy_documents d ON d.org_id = n.org_id AND d.document_id = n.document_id
     ORDER BY n.distance, n.document_id, n.line`,
    [orgId, toVector(vector), model, limit],
  );
  return rows;
}

export async function nearestProducts(db: Db, orgId: string, vector: number[], model: string, limit: number): Promise<ProductMatch[]> {
  await keepLooking(db);
  const { rows } = await db.query<ProductMatch>(
    `WITH nearest AS (
       SELECT org_id, product_id, category_id, name, list_price, description, description_embedding <=> $2::vector AS distance
       FROM products WHERE org_id = $1 AND embedding_model = $3
       ORDER BY description_embedding <=> $2::vector LIMIT $4)
     SELECT n.product_id::float8 AS id, n.name, c.name AS category, n.list_price::float8 AS "listPrice", n.description,
            round((1 - n.distance)::numeric, 3)::float8 AS similarity
     FROM nearest n JOIN categories c ON c.org_id = n.org_id AND c.category_id = n.category_id
     ORDER BY n.distance, n.product_id`,
    [orgId, toVector(vector), model, limit],
  );
  return rows;
}

// The nearest passage is not always a relevant one. Dropping everything below the
// threshold is what lets a search abstain.
export const closeEnough = <T extends { similarity: number }>(matches: T[], threshold: number): T[] =>
  matches.filter((match) => match.similarity >= threshold);
