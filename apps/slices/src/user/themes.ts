import {
  deleteRows,
  insert,
  selectFrom,
  upsert,
  v,
} from "@will-be-done/hyperdb";
import { uuidv7 } from "uuidv7";
import { action, selector } from "../builders";
import { registerUserSyncableTable } from "./syncMap";
import {
  appearanceId,
  appearanceTable,
  appearanceType,
  themesTable,
  themeType,
  type Appearance,
  type Theme,
  type ThemeColors,
} from "./tables";

export const colorSchemes = ["system", "light", "dark"] as const;
export type ColorScheme = (typeof colorSchemes)[number];
export const isColorScheme = (value: unknown): value is ColorScheme =>
  colorSchemes.includes(value as ColorScheme);

export const defaultThemeId = "default";

// The app was dark-only before themes, so nobody changes look until they opt in.
export const defaultAppearance: Appearance = {
  id: appearanceId,
  type: appearanceType,
  colorScheme: "dark",
  themeId: defaultThemeId,
};

const HEX_RE = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

const cleanColors = (colors: unknown): ThemeColors =>
  colors && typeof colors === "object"
    ? Object.fromEntries(
        Object.entries(colors).filter(
          (entry): entry is [string, string] =>
            typeof entry[1] === "string" && HEX_RE.test(entry[1]),
        ),
      )
    : {};

const encodeColors = (colors: ThemeColors) =>
  JSON.stringify(cleanColors(colors));

/** A stored variant's colors; anything malformed reads as no overrides. */
export function themeColors(json: string): ThemeColors {
  try {
    return cleanColors(JSON.parse(json));
  } catch {
    return {};
  }
}

const themeInput = {
  name: v.string(),
  light: v.record(v.string(), v.string()),
  dark: v.record(v.string(), v.string()),
  css: v.string(),
};

export const getAppearance = selector({
  name: "getAppearance",
  args: {},
  handler: function* getAppearance() {
    const row = yield* selectFrom(appearanceTable, "byId")
      .where((q) => q.eq("id", appearanceId))
      .first();
    return (row ?? defaultAppearance) as Appearance;
  },
});

// Themes are a small per-user collection, read whole.
export const listThemes = selector({
  name: "listThemes",
  args: {},
  handler: function* listThemes() {
    const themes = yield* selectFrom(themesTable, "byIds");
    return [...themes].sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    ) as Theme[];
  },
});

export const getThemeById = selector({
  name: "getThemeById",
  args: { id: v.string() },
  handler: function* getThemeById({ id }) {
    const theme = yield* selectFrom(themesTable, "byId")
      .where((q) => q.eq("id", id))
      .first();
    return theme as Theme | undefined;
  },
});

export const updateAppearance = action({
  name: "updateAppearance",
  args: {
    colorScheme: v.optional(v.string()),
    themeId: v.optional(v.string()),
  },
  handler: function* updateAppearance({ colorScheme, themeId }) {
    const current = yield* getAppearance({});
    const next: Appearance = {
      ...current,
      ...(colorScheme !== undefined && isColorScheme(colorScheme)
        ? { colorScheme }
        : {}),
      ...(themeId !== undefined ? { themeId } : {}),
    };
    yield* upsert(appearanceTable, [next]);
    return next;
  },
});

export const createTheme = action({
  name: "createTheme",
  args: themeInput,
  handler: function* createTheme({ name, light, dark, css }) {
    const theme: Theme = {
      id: uuidv7(),
      type: themeType,
      name,
      light: encodeColors(light),
      dark: encodeColors(dark),
      css,
      createdAt: new Date().toISOString(),
    };
    yield* insert(themesTable, [theme]);
    return theme;
  },
});

export const updateTheme = action({
  name: "updateTheme",
  args: { id: v.string(), ...themeInput },
  handler: function* updateTheme({ id, name, light, dark, css }) {
    const theme = yield* getThemeById({ id });
    if (!theme) return null as Theme | null;
    const next: Theme = {
      ...theme,
      name,
      light: encodeColors(light),
      dark: encodeColors(dark),
      css,
    };
    yield* upsert(themesTable, [next]);
    return next as Theme | null;
  },
});

export const deleteTheme = action({
  name: "deleteTheme",
  args: { id: v.string() },
  handler: function* deleteTheme({ id }) {
    const theme = yield* getThemeById({ id });
    if (!theme) return false;
    yield* deleteRows(themesTable, [id]);
    const appearance = yield* getAppearance({});
    if (appearance.themeId === id) {
      yield* upsert(appearanceTable, [
        { ...appearance, themeId: defaultThemeId },
      ]);
    }
    return true;
  },
});

registerUserSyncableTable(themesTable, themeType);
registerUserSyncableTable(appearanceTable, appearanceType);
