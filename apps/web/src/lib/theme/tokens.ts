import { lightness, mix, opaque, withAlpha } from "./color";

export type Scheme = "light" | "dark";

export const themeTokenGroups = [
  {
    label: "Foundation",
    tokens: [
      { key: "background", label: "Background" },
      { key: "text", label: "Text" },
      { key: "mutedText", label: "Muted text" },
      { key: "border", label: "Border" },
      { key: "input", label: "Input" },
    ],
  },
  {
    label: "Surfaces",
    tokens: [
      { key: "card", label: "Card" },
      { key: "cardMuted", label: "Card footer" },
      { key: "doneCard", label: "Done card" },
      { key: "menu", label: "Menu" },
      { key: "popover", label: "Popover" },
      { key: "dialog", label: "Dialog" },
      { key: "sidebar", label: "Sidebar" },
    ],
  },
  {
    label: "Brand",
    tokens: [
      { key: "accent", label: "Accent" },
      { key: "accentText", label: "Text on accent" },
      { key: "details", label: "Details panel" },
      { key: "detailsAccent", label: "Details accent" },
    ],
  },
  {
    label: "Status",
    tokens: [
      { key: "danger", label: "Danger" },
      { key: "warning", label: "Warning" },
      { key: "success", label: "Success" },
    ],
  },
] as const;

export type ThemeTokenKey =
  (typeof themeTokenGroups)[number]["tokens"][number]["key"];
export type ThemeTokens = Record<ThemeTokenKey, string>;

export const themeTokenKeys = themeTokenGroups.flatMap((group) =>
  group.tokens.map((token) => token.key),
) as ThemeTokenKey[];

const WHITE = "#ffffff";
const BLACK = "#000000";

export const fallbackBase = {
  light: { background: "#f4f6fa", accent: "#155dfc" },
  dark: { background: "#0a0a0f", accent: "#2b7fff" },
} as const;

const textOn = (color: string) =>
  lightness(opaque(color)) > 0.72 ? "#0a0a0a" : WHITE;

/** Every token from just a background and an accent: the "simple" editor. */
export function deriveTokens(
  background: string,
  accent: string,
  scheme: Scheme,
): ThemeTokens {
  if (scheme === "dark") {
    const text = mix(background, WHITE, 0.94);
    const detailsAccent = "#ff630b";
    return {
      background,
      text,
      mutedText: mix(text, background, 0.18),
      border: withAlpha(text, 0.18),
      input: mix(background, BLACK, 0.6),
      card: withAlpha(mix(mix(background, WHITE, 0.2), accent, 0.12), 0.8),
      cardMuted: withAlpha(mix(mix(background, WHITE, 0.11), accent, 0.1), 0.8),
      doneCard: withAlpha(mix(background, WHITE, 0.14), 0.8),
      menu: mix(mix(background, WHITE, 0.05), accent, 0.06),
      popover: withAlpha(mix(background, WHITE, 0.15), 0.05),
      dialog: mix(mix(background, BLACK, 0.4), accent, 0.04),
      sidebar: background,
      accent,
      accentText: textOn(accent),
      details: mix(mix(background, WHITE, 0.04), detailsAccent, 0.22),
      detailsAccent,
      danger: "#ff6467",
      warning: "#ffb900",
      success: "#00d492",
    };
  }

  const text = mix(background, BLACK, 0.88);
  const detailsAccent = "#f54900";
  const raised = mix(background, WHITE, 0.85);
  return {
    background,
    text,
    mutedText: mix(text, background, 0.35),
    border: withAlpha(text, 0.14),
    input: raised,
    card: mix(raised, accent, 0.02),
    cardMuted: mix(mix(background, BLACK, 0.04), accent, 0.06),
    doneCard: mix(background, BLACK, 0.05),
    menu: raised,
    popover: withAlpha(raised, 0.75),
    dialog: raised,
    sidebar: mix(background, BLACK, 0.025),
    accent,
    accentText: textOn(accent),
    details: mix(mix(background, WHITE, 0.6), detailsAccent, 0.08),
    detailsAccent,
    danger: "#e7000b",
    warning: "#e17100",
    success: "#009966",
  };
}

/** A stored variant: background and accent plus any advanced overrides. */
export type ThemeVariant = Record<string, string>;

export function resolveTokens(
  variant: Partial<ThemeVariant>,
  scheme: Scheme,
): ThemeTokens {
  const base = deriveTokens(
    variant.background ?? fallbackBase[scheme].background,
    variant.accent ?? fallbackBase[scheme].accent,
    scheme,
  );
  for (const key of themeTokenKeys) {
    const value = variant[key];
    if (value) base[key] = value;
  }
  return base;
}

/** The app's CSS custom properties, all computed from the theme tokens. */
export function themeCssVars(t: ThemeTokens, scheme: Scheme) {
  const dark = scheme === "dark";
  const primary = mix(t.text, dark ? WHITE : BLACK, 0.7);
  const accentHover = mix(t.accent, t.text, 0.2);
  const contentSecondary = mix(t.mutedText, t.background, 0.23);
  const natureRed = dark
    ? withAlpha(mix(t.background, mix(t.danger, t.mutedText, 0.5), 0.25), 0.8)
    : mix(t.background, t.danger, 0.1);
  const natureGreen = dark
    ? withAlpha(mix(t.background, mix(t.success, t.mutedText, 0.5), 0.25), 0.8)
    : mix(t.background, t.success, 0.1);

  return {
    "--color-surface": t.background,
    "--color-surface-elevated": withAlpha(primary, 0.03),
    "--color-ring-focus": withAlpha(t.accent, 0.5),
    "--color-panel": t.card,
    "--color-panel-tinted": t.cardMuted,
    "--color-panel-tinted-opaque": opaque(t.cardMuted),
    "--color-panel-hover": mix(t.card, t.text, 0.02),
    "--color-done-panel": t.doneCard,
    "--color-done-panel-tinted": mix(t.doneCard, t.background, 0.35),
    "--color-done-panel-selected": mix(opaque(t.doneCard), t.text, 0.25),
    "--color-done-content": contentSecondary,
    "--color-focused-panel": withAlpha(t.accent, 0.15),
    "--color-focused-panel-selected": accentHover,
    "--color-focused-panel-tinted": withAlpha(t.accent, 0.1),
    "--color-panel-2": withAlpha(primary, 0.04),
    "--color-input": t.input,
    "--color-input-checked": t.accent,
    "--color-input-bg": dark ? mix(t.text, t.background, 0.12) : t.input,
    "--color-primary": primary,
    "--color-primary-foreground": t.background,
    "--color-ink": primary,
    "--color-accent": t.accent,
    "--color-accent-hover": accentHover,
    "--color-accent-foreground": t.accentText,
    "--color-content": t.text,
    "--color-content-tinted": t.mutedText,
    "--color-content-tinted-2": mix(t.mutedText, t.background, 0.58),
    "--color-content-secondary": contentSecondary,
    "--color-subheader": t.mutedText,
    "--color-notice": t.warning,
    "--color-danger": t.danger,
    "--color-warning": t.warning,
    "--color-success": t.success,
    "--color-popover": t.popover,
    "--color-popover-foreground": t.text,
    "--color-popover-calendar": t.popover,
    "--color-task-dropdown": t.menu,
    "--color-calendar-header": mix(t.text, t.mutedText, 0.5),
    "--color-calendar-weekday": contentSecondary,
    "--color-calendar-day": t.mutedText,
    "--color-calendar-border": withAlpha(primary, 0.1),
    "--color-orb-blue": withAlpha(t.accent, dark ? 0.08 : 0.06),
    "--color-orb-indigo": withAlpha(mix(t.accent, "#8b5cf6", 0.4), 0.06),
    "--color-task-panel": t.details,
    "--color-task-panel-ring": withAlpha(t.detailsAccent, 0.3),
    "--color-task-panel-divider": withAlpha(t.detailsAccent, 0.2),
    "--color-task-panel-hover": withAlpha(t.detailsAccent, 0.15),
    "--color-dialog-bg": t.dialog,
    "--color-dialog-sidebar": dark
      ? mix(t.dialog, BLACK, 0.25)
      : mix(t.dialog, t.text, 0.03),
    "--color-dialog-border": withAlpha(primary, 0.07),
    "--color-dialog-item-active": mix(t.dialog, t.accent, 0.2),
    "--color-border": t.border,
    "--color-nature-red": natureRed,
    "--color-nature-red-content": mix(t.danger, t.mutedText, 0.6),
    "--color-nature-green": natureGreen,
    "--color-nature-green-content": mix(t.success, t.mutedText, 0.6),
    "--color-update-toast-surface": withAlpha(t.menu, 0.94),
    "--color-update-toast-border": withAlpha(primary, 0.08),
    "--color-update-toast-title": withAlpha(t.text, 0.92),
    "--color-update-toast-description": withAlpha(t.text, 0.6),
    "--color-update-toast-action": t.accent,
    "--color-update-toast-action-content": t.accentText,
    "--color-update-toast-action-hover": accentHover,
    "--color-update-toast-cancel": withAlpha(primary, 0.05),
    "--color-update-toast-cancel-hover": withAlpha(primary, 0.09),
    "--color-update-toast-action-glow": withAlpha(t.accent, 0.35),
    "--sidebar": t.sidebar,
    "--sidebar-foreground": t.text,
    "--sidebar-primary": t.accent,
    "--sidebar-primary-foreground": t.accentText,
    "--sidebar-accent": withAlpha(primary, 0.06),
    "--sidebar-accent-foreground": t.text,
    "--sidebar-border": withAlpha(primary, 0.08),
    "--sidebar-ring": t.accent,
  };
}

export type ThemeCssVars = ReturnType<typeof themeCssVars>;
