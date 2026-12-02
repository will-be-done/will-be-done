import { useMemo, useSyncExternalStore } from "react";
import { create } from "zustand";
import { useAsyncSelector } from "@will-be-done/hyperdb/react";
import {
  getAppearance,
  isColorScheme,
  listThemes,
  themeColors,
  type Theme,
} from "@will-be-done/slices/user";
import { defaultTheme, presetThemes, type ThemeDefinition } from "./presets";
import { resolveScheme, systemSchemeQuery } from "./runtime";
import type { Scheme } from "./tokens";

export const toThemeDefinition = (theme: Theme): ThemeDefinition => ({
  id: theme.id,
  name: theme.name,
  light: themeColors(theme.light),
  dark: themeColors(theme.dark),
  css: theme.css,
  builtIn: false,
});

/** A theme being edited, shown live in place of the saved one. */
export const useThemePreview = create<{
  draft: { theme: ThemeDefinition; scheme: Scheme } | null;
  setDraft: (draft: { theme: ThemeDefinition; scheme: Scheme } | null) => void;
}>((set) => ({
  draft: null,
  setDraft: (draft) => set({ draft }),
}));

const subscribeSystemScheme = (onChange: () => void) => {
  const query = window.matchMedia(systemSchemeQuery);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

export const useSystemDark = () =>
  useSyncExternalStore(
    subscribeSystemScheme,
    () => window.matchMedia(systemSchemeQuery).matches,
  );

/** Reads the user DB from the nearest DBProvider. */
export function useAppearance() {
  const appearance = useAsyncSelector({ selector: getAppearance, args: {} });
  const custom = useAsyncSelector({ selector: listThemes, args: {} });
  const systemDark = useSystemDark();

  const customThemes = custom.data;
  const themes = useMemo(
    () => [...presetThemes, ...(customThemes ?? []).map(toThemeDefinition)],
    [customThemes],
  );

  const colorScheme =
    appearance.data && isColorScheme(appearance.data.colorScheme)
      ? appearance.data.colorScheme
      : "dark";
  const themeId = appearance.data?.themeId;

  return {
    loaded: appearance.isSuccess && custom.isSuccess,
    colorScheme,
    scheme: resolveScheme(colorScheme, systemDark),
    themes,
    activeTheme: themes.find((theme) => theme.id === themeId) ?? defaultTheme,
  };
}
