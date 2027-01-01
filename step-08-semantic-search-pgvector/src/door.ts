import { requireMcpAuth } from "@better-auth/mcp";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { COMPANY_CLAIM, authFor } from "./auth";
import { ROLES, findRole } from "./membership";

// Who is calling, as decided by this server. Tools take the user, company and
// role from here only, never from anything the model sends.
// The company ID is what the database's row-level security compares every row with.
const idSchema = z.string().regex(/^[A-Za-z0-9_-]+$/);
const callerSchema = z.object({
  userId: idSchema,
  orgId: idSchema,
  role: z.enum(ROLES),
});
export type Caller = z.infer<typeof callerSchema>;

// What we rely on inside a key card (token) that has already been checked.
const claimsSchema = z.object({
  sub: z.string().min(1), // the user
  [COMPANY_CLAIM]: z.string().min(1), // the company picked on the Allow page
  azp: z.string().min(1), // the app, for example Claude
  exp: z.number(),
});

function refuse(message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32003, message } }, { status: 403 });
}

// The door in front of /mcp. `open` runs only after all three checks pass.
export function guardMcp(
  request: Request,
  env: Env,
  open: (request: Request, authInfo: AuthInfo) => Promise<Response>,
): Promise<Response> {
  const resource = `${env.BETTER_AUTH_URL}/mcp`;

  // Checks 1 and 2: a card is present, our front desk signed it, it was made for
  // this server and it hasn't expired. If not, Better Auth answers 401 and says
  // where to sign in, which is what makes Claude open the sign-in page.
  const guarded = requireMcpAuth(
    authFor(env),
    async (checkedRequest, rawClaims) => {
      const claims = claimsSchema.safeParse(rawClaims);
      if (!claims.success) return refuse("This sign-in has no company. Disconnect and connect again.");
      const { sub: userId, [COMPANY_CLAIM]: orgId, azp: clientId, exp: expiresAt } = claims.data;

      // Check 3: still in the guest book? Read on every call, so removing someone
      // or changing their role counts from their very next call.
      const role = await findRole(env.AUTH_DB, userId, orgId);
      if (!role) return refuse("You are not a member of this company any more. Ask its admin, or connect again and choose another company.");

      const caller: Caller = { userId, orgId, role };
      const token = checkedRequest.headers.get("authorization")!.replace(/^\S+\s+/, "");
      return open(checkedRequest, { token, clientId, scopes: [], expiresAt, resource: new URL(resource), extra: { caller } });
    },
    { resource },
  );
  return guarded(request);
}

// Reads the caller back inside the MCP server. It throws when there is none, so a
// mistake in the routing stops the call instead of letting a stranger in.
export function callerFrom(authInfo: AuthInfo | undefined): Caller {
  return callerSchema.parse(authInfo?.extra?.caller);
}
