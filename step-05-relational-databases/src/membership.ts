// The guest book lookup: is this user in this company right now, and as what?
// Always read fresh from D1, so removing someone takes effect straight away.

export const ROLES = ["admin", "member"] as const;
export type Role = (typeof ROLES)[number];

export async function findRole(db: D1Database, userId: string, orgId: string): Promise<Role | null> {
  const row = await db
    .prepare('SELECT role FROM "member" WHERE "userId" = ? AND "organizationId" = ?')
    .bind(userId, orgId)
    .first<{ role: string }>();
  // An unknown role gets no access, rather than being treated as a member.
  return ROLES.find((role) => role === row?.role) ?? null;
}

export type Member = { name: string; email: string; role: Role; joinedAt: string };

// One page of a company's people. The caller must already be known to be an admin.
export async function listMembers(
  db: D1Database,
  orgId: string,
  limit: number,
  offset: number,
): Promise<{ members: Member[]; nextOffset: number | null }> {
  const { results } = await db
    .prepare(
      `SELECT u."name", u."email", m."role", m."createdAt" AS "joinedAt"
       FROM "member" m JOIN "user" u ON u."id" = m."userId"
       WHERE m."organizationId" = ?
       ORDER BY m."createdAt", m."id"
       LIMIT ? OFFSET ?`,
    )
    // One extra row tells us whether there is another page.
    .bind(orgId, limit + 1, offset)
    .all<Member>();
  return { members: results.slice(0, limit), nextOffset: results.length > limit ? offset + limit : null };
}
