import { defineTable, type ExtractSchema, v } from "@will-be-done/hyperdb";

export const spacesTableType = "space";

// NOTE: add "orderToken" support
export const spacesTable = defineTable("spaces", {
  id: v.string(),
  type: v.literal(spacesTableType),
  name: v.string(),
  // Absent on spaces created before sharing, which their creator owns. The
  // server writes it; the client only reads it to adapt the UI.
  role: v.optional(
    v.union(
      v.literal("owner"),
      v.literal("admin"),
      v.literal("editor"),
      v.literal("viewer"),
    ),
  ),
  createdAt: v.string(),
  updatedAt: v.string(),
}).index("byIds", ["id"]);

export type Space = ExtractSchema<typeof spacesTable>;

export type SpaceRole = NonNullable<Space["role"]>;
export const spaceRoleOf = (space: Pick<Space, "role">): SpaceRole =>
  space.role ?? "owner";
export const canWrite = (role: SpaceRole) => role !== "viewer";
export const canManage = (role: SpaceRole) =>
  role === "owner" || role === "admin";
