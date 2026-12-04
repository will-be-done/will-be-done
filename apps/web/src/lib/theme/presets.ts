import { defaultThemeId } from "@will-be-done/slices/user";
import type { ThemeVariant } from "./tokens";

export type ThemeDefinition = {
  id: string;
  name: string;
  light: ThemeVariant;
  dark: ThemeVariant;
  css: string;
  builtIn: boolean;
};

const preset = (
  id: string,
  name: string,
  light: ThemeVariant,
  dark: ThemeVariant,
): ThemeDefinition => ({ id, name, light, dark, css: "", builtIn: true });

// Preset ids are stored in the synced appearance row; never rename them.
export const presetThemes: ThemeDefinition[] = [
  preset(
    defaultThemeId,
    "Will Be Done",
    {
      background: "#f4f6fa",
      text: "#0f172b",
      mutedText: "#45556c",
      border: "#0f172b26",
      input: "#ffffff",
      card: "#ffffff",
      cardMuted: "#e8edf5",
      doneCard: "#eceef1",
      menu: "#ffffff",
      popover: "#ffffffbf",
      dialog: "#ffffff",
      sidebar: "#edf0f6",
      accent: "#155dfc",
      accentText: "#ffffff",
      details: "#fff4ed",
      detailsAccent: "#f54900",
    },
    {
      background: "#0a0a0f",
      text: "#f1f5f9",
      mutedText: "#cad5e2",
      border: "#ffffff2e",
      input: "#040406",
      card: "#314158cc",
      cardMuted: "#1c293dcc",
      doneCard: "#27272acc",
      menu: "#0b1423",
      popover: "#1e293b0d",
      dialog: "#030711",
      sidebar: "#0a0a0f",
      accent: "#2b7fff",
      accentText: "#ffffff",
      details: "#441306",
      detailsAccent: "#ff630b",
    },
  ),
  preset(
    "graphite",
    "Graphite",
    { background: "#fafafa", accent: "#18181b" },
    { background: "#111113", accent: "#d4d4d8" },
  ),
  preset(
    "forest",
    "Forest",
    { background: "#f4f8f4", accent: "#15803d" },
    { background: "#0b120e", accent: "#34c77b" },
  ),
  preset(
    "lagoon",
    "Lagoon",
    { background: "#f1f8fb", accent: "#0e7490" },
    { background: "#08121a", accent: "#22b8cf" },
  ),
  preset(
    "sunset",
    "Sunset",
    { background: "#fdf6f1", accent: "#e2531e" },
    { background: "#140c0a", accent: "#ff7a45" },
  ),
  preset(
    "lavender",
    "Lavender",
    { background: "#f7f5fc", accent: "#7c3aed" },
    { background: "#0e0b16", accent: "#a78bfa" },
  ),
];

export const defaultTheme = presetThemes[0];
