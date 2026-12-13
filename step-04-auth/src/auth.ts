import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { adminAc, memberAc } from "better-auth/plugins/organization/access";
import { fetchClientMetadata } from "./client-metadata-fetch";
import { findRole } from "./membership";

// The name of the company field inside the token (the key card).
export const COMPANY_CLAIM = "org_id";

type AuthSettings = {
  db: D1Database;
  baseURL: string; // where this Worker lives, for example http://localhost:5173
  secret: string; // signs cookies and encrypts the token-signing keys
  // Only auth.cli.ts sets this, to generate the tables without Cloudflare.
  schemaDatabase?: BetterAuthOptions["database"];
};

// The front desk. Built for each request, because a D1 connection belongs to the
// request that opened it.
export function createAuth({ db, baseURL, secret, schemaDatabase }: AuthSettings) {
  return betterAuth({
    appName: "Stockroom Notes",
    baseURL,
    secret,
    database: schemaDatabase ?? db,

    // We have no email sending yet, so addresses are not verified. Nothing may
    // treat an email address as proof of who someone is.
    emailAndPassword: { enabled: true, minPasswordLength: 12 },

    // Slows down password guessing. Counted in D1, because a Worker's memory is
    // not shared between its copies.
    rateLimit: { enabled: true, storage: "database" },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },

    // The jwt plugin's own token route. Tokens must only come from the OAuth flow.
    disabledPaths: ["/token"],

    databaseHooks: {
      session: {
        create: {
          // Runs at every sign-in: make sure the user has a company, and start
          // the session in it. Doing it here (not at sign-up) means a half-failed
          // sign-up repairs itself at the next sign-in.
          before: async (session, ctx) => {
            if (!ctx) throw new Error("A session can only be created by a request");
            const { adapter } = ctx.context;
            const existing = await adapter.findOne<{ organizationId: string }>({
              model: "member",
              where: [{ field: "userId", value: session.userId }],
            });
            if (existing) return { data: { ...session, activeOrganizationId: existing.organizationId } };

            const createdAt = new Date();
            const company = await adapter.create<{ id: string }>({
              model: "organization",
              data: { name: "Personal company", slug: `personal-${session.userId}`, createdAt },
            });
            await adapter.create({
              model: "member",
              data: { organizationId: company.id, userId: session.userId, role: "admin", createdAt },
            });
            return { data: { ...session, activeOrganizationId: company.id } };
          },
        },
      },
    },

    plugins: [
      // Companies, members and roles. Only two roles exist: admin and member.
      organization({
        creatorRole: "admin",
        roles: { admin: adminAc, member: memberAc },
        organizationLimit: 5,
        requireEmailVerificationOnInvitation: true,
      }),

      // Makes the token a signed JWT, and publishes the public key to check it.
      jwt({ disableSettingJwtHeader: true }),

      // The OAuth sign-in server that Claude and ChatGPT talk to.
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        // Tokens are made for this one address and are useless anywhere else.
        resource: `${baseURL}/mcp`,
        postLogin: {
          // The company is picked on the consent page itself, so there is no
          // separate page to send people to.
          page: "/consent",
          shouldRedirect: () => false,
          // Ties the user's "Allow" (and the token) to the company they picked.
          consentReferenceId: async ({ user, session }) => {
            const orgId = session.activeOrganizationId;
            if (typeof orgId !== "string" || !(await findRole(db, user.id, orgId))) {
              throw new APIError("FORBIDDEN", { message: "Choose a company you belong to." });
            }
            return orgId;
          },
        },
        // Runs for every new token, including refreshes: someone who has left the
        // company can't get a fresh one.
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user || !referenceId || !(await findRole(db, user.id, referenceId))) {
            throw new APIError("BAD_REQUEST", {
              error: "invalid_grant",
              error_description: "You are no longer a member of this company.",
            });
          }
          return { [COMPANY_CLAIM]: referenceId };
        },
        // Fallback only, for older apps without a client ID document.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
      }),

      // The preferred way for an app to say who it is: a web address that
      // describes it (a Client ID Metadata Document).
      cimd({ fetchClientMetadataResource: fetchClientMetadata, metadataProfile: "mcp-2026-07-28" }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

// The front desk for the running Worker, with its settings from Cloudflare.
export function authFor(env: Env): Auth {
  return createAuth({ db: env.AUTH_DB, baseURL: env.BETTER_AUTH_URL, secret: env.BETTER_AUTH_SECRET });
}
