import type { CSSProperties } from "react";
import {
  isProjectColor,
  isProjectColorPreset,
  type ProjectColorPreset,
} from "@will-be-done/slices/space";

export const projectColorHex: Record<ProjectColorPreset, string> = {
  red: "#f87171",
  orange: "#fb923c",
  yellow: "#facc15",
  green: "#4ade80",
  teal: "#2dd4bf",
  blue: "#60a5fa",
  purple: "#a78bfa",
  pink: "#f472b6",
};

// The color's hex, preset or custom; undefined when the project has none.
export const projectColorSwatch = (color: string | null | undefined) =>
  isProjectColorPreset(color)
    ? projectColorHex[color]
    : isProjectColor(color)
      ? color
      : undefined;

// Feeds the bg-project-tint utilities; undefined when the project has no
// color, so callers keep their usual background.
export const projectTintStyle = (
  color: string | null | undefined,
): CSSProperties | undefined => {
  const hex = projectColorSwatch(color);
  return hex ? ({ "--project-tint": hex } as CSSProperties) : undefined;
};
