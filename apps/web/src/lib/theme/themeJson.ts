import { isHexColor } from "./color";
import type { ThemeDefinition } from "./presets";
import type { ThemeVariant } from "./tokens";

export type ThemeDraft = Pick<
  ThemeDefinition,
  "name" | "light" | "dark" | "css"
>;

export const exportThemeJson = (theme: ThemeDraft) =>
  JSON.stringify(
    { name: theme.name, light: theme.light, dark: theme.dark, css: theme.css },
    null,
    2,
  );

const parseVariant = (value: unknown): ThemeVariant => {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" && isHexColor(entry[1]),
    ),
  );
};

/** A theme from pasted JSON, or null when it is not one. */
export function parseThemeJson(text: string): ThemeDraft | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const { name, light, dark, css } = data as Record<string, unknown>;
  const theme = {
    name: typeof name === "string" && name.trim() ? name.trim() : "Imported",
    light: parseVariant(light),
    dark: parseVariant(dark),
    css: typeof css === "string" ? css : "",
  };
  if (!Object.keys(theme.light).length && !Object.keys(theme.dark).length) {
    return null;
  }
  return theme;
}
