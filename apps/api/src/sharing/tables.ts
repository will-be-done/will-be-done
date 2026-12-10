import { defineTable, v, type ExtractSchema } from "@will-be-done/hyperdb";

export const spaceRole = v.union(
  v.literal("owner"),
  v.literal("admin"),
  v.literal("editor"),
  v.literal("viewer"),
);
export type SpaceRole = "owner" | "admin" | "editor" | "viewer";
export type InviteRole = Exclude<SpaceRole, "owner">;

export const spaceMembersTable = defineTable("space_members", {
  // `${spaceId}:${userId}`
  id: v.string(),
  spaceId: v.string(),
  userId: v.string(),
  role: spaceRole,
  createdAt: v.number(),
})
  .index("bySpaceId", ["spaceId", "createdAt"])
  .index("byUserId", ["userId"]);
export type SpaceMember = ExtractSchema<typeof spaceMembersTable>;

export const spaceInvitesTable = defineTable("space_invites", {
  id: v.string(),
  spaceId: v.string(),
  // Normalized; the token, not the address, authorizes joining.
  email: v.string(),
  role: v.union(v.literal("admin"), v.literal("editor"), v.literal("viewer")),
  tokenHash: v.string(),
  // Lets managers copy the link again. Session tokens are stored as-is too,
  // so this exposes nothing a database reader couldn't already reach.
  token: v.optional(v.string()),
  invitedBy: v.string(),
  createdAt: v.number(),
  expiresAt: v.number(),
  // Claimed by the joining user until their space list is updated, so a
  // failed join can be retried with the same invite.
  acceptedBy: v.optional(v.string()),
})
  .index("byTokenHash", ["tokenHash"], { type: "uniqhash" })
  .index("bySpaceEmail", ["spaceId", "email"])
  .index("byEmail", ["email"]);
export type SpaceInvite = ExtractSchema<typeof spaceInvitesTable>;

// One per space, keyed by its ID. Anyone holding the token can view the space
// without an account; turning the link off deletes the row.
export const spacePublicLinksTable = defineTable("space_public_links", {
  id: v.string(),
  tokenHash: v.string(),
  // Kept so managers can copy the link again, as with invites.
  token: v.string(),
  createdBy: v.string(),
  createdAt: v.number(),
}).index("byTokenHash", ["tokenHash"], { type: "uniqhash" });
export type SpacePublicLink = ExtractSchema<typeof spacePublicLinksTable>;

export const sharingTables = [
  spaceMembersTable,
  spaceInvitesTable,
  spacePublicLinksTable,
];
