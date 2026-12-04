import { defineTable, type ExtractSchema, v } from "@will-be-done/hyperdb";

export const spacesTableType = "space";

// NOTE: add "orderToken" support
export const spacesTable = defineTable("spaces", {
  id: v.string(),
  type: v.literal(spacesTableType),
  name: v.string(),
  createdAt: v.string(),
  updatedAt: v.string(),
}).index("byIds", ["id"]);

export type Space = ExtractSchema<typeof spacesTable>;

export const themeType = "theme";

// A custom theme. Each variant is a JSON object of theme color key -> hex
// (synced rows hold primitives only); a missing key is derived from the
// variant's background and accent, so keys added later never break old rows.
export const themesTable = defineTable("themes", {
  id: v.string(),
  type: v.literal(themeType),
  name: v.string(),
  light: v.string(),
  dark: v.string(),
  css: v.string(),
  createdAt: v.string(),
}).index("byIds", ["id"]);

export type Theme = ExtractSchema<typeof themesTable>;
export type ThemeColors = Record<string, string>;

export const appearanceType = "appearance";
export const appearanceId = "appearance";

// One row per user. Plain strings so a value added later reads as the
// default on older clients instead of failing validation.
export const appearanceTable = defineTable("appearance", {
  id: v.string(),
  type: v.literal(appearanceType),
  colorScheme: v.string(),
  themeId: v.string(),
}).index("byIds", ["id"]);

export type Appearance = ExtractSchema<typeof appearanceTable>;
