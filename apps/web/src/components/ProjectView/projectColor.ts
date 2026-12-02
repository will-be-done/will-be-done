import type { CSSProperties } from "react";
import { isProjectColor, type ProjectColor } from "@will-be-done/slices/space";

export const projectColorHex: Record<ProjectColor, string> = {
  red: "#f87171",
  orange: "#fb923c",
  yellow: "#facc15",
  green: "#4ade80",
  teal: "#2dd4bf",
  blue: "#60a5fa",
  purple: "#a78bfa",
  pink: "#f472b6",
};

// Feeds the bg-project-tint utilities; undefined when the project has no
// color, so callers keep their usual background.
export const projectTintStyle = (
  color: string | null | undefined,
): CSSProperties | undefined =>
  isProjectColor(color)
    ? ({ "--project-tint": projectColorHex[color] } as CSSProperties)
    : undefined;

export const projectColorSwatch = (color: string | null | undefined) =>
  isProjectColor(color) ? projectColorHex[color] : undefined;
