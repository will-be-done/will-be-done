import type { ColorScheme } from "@will-be-done/slices/user";
import type { ThemeDefinition } from "./presets";
import { resolveTokens, themeCssVars, type Scheme } from "./tokens";

// index.html reads this key and these element ids before the app loads.
const CACHE_KEY = "theme-cache";
const VARS_ID = "theme-vars";
const CSS_ID = "theme-css";

type ThemeCache = {
  scheme: ColorScheme;
  light: string;
  dark: string;
  css: string;
};

export function themeVarsCss(theme: ThemeDefinition, scheme: Scheme) {
  const vars = themeCssVars(resolveTokens(theme[scheme], scheme), scheme);
  const body = Object.entries(vars)
    .map(([name, value]) => `${name}:${value}`)
    .join(";");
  return { css: `:root{${body}}`, background: vars["--color-surface"] };
}

const allowedValue = (value: string) => {
  const lower = value.toLowerCase();
  if (/(^|[^\w-])(-webkit-)?image-set\(|(^|[^\w-])src\(/.test(lower)) {
    return false;
  }
  for (const match of lower.matchAll(/url\(\s*(["']?)(.*?)\1\s*\)/g)) {
    if (!match[2].startsWith("data:")) return false;
  }
  return true;
};

type RuleNode = {
  style?: CSSStyleDeclaration;
  cssRules?: CSSRuleList;
};

function stripRemoteLoads(rules: CSSRuleList) {
  for (const rule of Array.from(rules) as (CSSRule & RuleNode)[]) {
    const style = rule.style;
    if (style) {
      for (let i = style.length - 1; i >= 0; i--) {
        const property = style[i];
        if (!allowedValue(style.getPropertyValue(property))) {
          style.removeProperty(property);
        }
      }
    }
    if (rule.cssRules) stripRemoteLoads(rule.cssRules);
  }
}

/**
 * Custom CSS with every rule that could load a remote file removed. The
 * browser parses it, so escapes and odd spellings normalize before the check;
 * `replaceSync` already drops `@import`.
 */
export function sanitizeCustomCss(css: string): string {
  if (!css.trim() || typeof CSSStyleSheet === "undefined") return "";
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    stripRemoteLoads(sheet.cssRules);
    return Array.from(sheet.cssRules)
      .map((rule) => rule.cssText)
      .join("\n");
  } catch {
    return "";
  }
}

function setStyleElement(id: string, text: string) {
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement("style");
    el.id = id;
    document.head.appendChild(el);
  }
  if (el.textContent !== text) el.textContent = text;
}

const listeners = new Set<() => void>();
const currentScheme = (): Scheme =>
  document.documentElement.classList.contains("light") ? "light" : "dark";

export const appliedSchemeStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  getSnapshot: currentScheme,
};

export function applyTheme(theme: ThemeDefinition, scheme: Scheme) {
  const { css, background } = themeVarsCss(theme, scheme);
  setStyleElement(VARS_ID, css);
  setStyleElement(CSS_ID, sanitizeCustomCss(theme.css));

  const changed = currentScheme() !== scheme;
  const root = document.documentElement;
  root.classList.toggle("dark", scheme === "dark");
  root.classList.toggle("light", scheme === "light");
  root.style.colorScheme = scheme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", background.slice(0, 7));

  if (changed) listeners.forEach((listener) => listener());
}

export function cacheTheme(theme: ThemeDefinition, colorScheme: ColorScheme) {
  const cache: ThemeCache = {
    scheme: colorScheme,
    light: themeVarsCss(theme, "light").css,
    dark: themeVarsCss(theme, "dark").css,
    css: sanitizeCustomCss(theme.css),
  };
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Storage can be full or blocked; the next load just starts from defaults.
  }
}

export const systemSchemeQuery = "(prefers-color-scheme: dark)";

export const resolveScheme = (
  colorScheme: ColorScheme,
  systemDark: boolean,
): Scheme =>
  colorScheme === "system" ? (systemDark ? "dark" : "light") : colorScheme;
