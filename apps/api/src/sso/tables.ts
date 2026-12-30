import { createHash } from "node:crypto";
import { defineTable, v, type ExtractSchema } from "@will-be-done/hyperdb";

export const signInFlowsTable = defineTable("sign_in_flows", {
  id: v.string(),
  providerId: v.string(),
  appUrl: v.string(),
  secretHash: v.string(),
  launchHash: v.optional(v.string()),
  initiatorHash: v.optional(v.string()),
  loopbackPort: v.optional(v.number()),
  completionHash: v.optional(v.string()),
  cookieHash: v.optional(v.string()),
  nonce: v.optional(v.string()),
  pkceVerifier: v.optional(v.string()),
  intent: v.union(v.literal("signin"), v.literal("link")),
  userId: v.optional(v.string()),
  tokenId: v.optional(v.string()),
  status: v.union(
    v.literal("pending"),
    v.literal("launched"),
    v.literal("exchanging"),
    v.literal("ready"),
    v.literal("error"),
  ),
  subject: v.optional(v.string()),
  email: v.optional(v.string()),
  emailAuthoritative: v.optional(v.boolean()),
  error: v.optional(v.string()),
  expiresAt: v.number(),
}).index("byExpiresAt", ["expiresAt", "id"]);

export type SignInFlow = ExtractSchema<typeof signInFlowsTable>;

// The ID is derived from (issuer, subject), so an insert race gives an
// identity exactly one owner.
export const userIdentitiesTable = defineTable("user_identities", {
  id: v.string(),
  userId: v.string(),
  issuer: v.string(),
  subject: v.string(),
  email: v.string(),
  createdAt: v.string(),
}).index("byUserIssuer", ["userId", "issuer"]);

export type UserIdentity = ExtractSchema<typeof userIdentitiesTable>;

export const identityId = (issuer: string, subject: string) =>
  createHash("sha256").update(`${issuer}\n${subject}`).digest("hex");

export const googleIssuer = "https://accounts.google.com";

export interface SignInProfile {
  subject: string;
  email: string;
  // The IdP vouches for the address: it can verify a new account's email and
  // link an existing account by email.
  emailAuthoritative: boolean;
}
