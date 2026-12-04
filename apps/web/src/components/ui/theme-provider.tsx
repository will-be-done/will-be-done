import { useEffect } from "react";
import type { SubscribableDB } from "@will-be-done/hyperdb";
import { DBProvider } from "@will-be-done/hyperdb/react";
import { applyTheme, cacheTheme } from "@/lib/theme/runtime";
import { UserDBContext } from "@/lib/theme/userDb";
import { useAppearance, useThemePreview } from "@/lib/theme/useThemes";

function ThemeSync() {
  const { loaded, colorScheme, scheme, activeTheme } = useAppearance();
  const draft = useThemePreview((state) => state.draft);

  useEffect(() => {
    if (!loaded) return;
    if (draft) {
      applyTheme(draft.theme, draft.scheme);
      return;
    }
    applyTheme(activeTheme, scheme);
    cacheTheme(activeTheme, colorScheme);
  }, [loaded, draft, activeTheme, scheme, colorScheme]);

  return null;
}

export function ThemeProvider({
  userDb,
  children,
}: {
  userDb: SubscribableDB;
  children: React.ReactNode;
}) {
  return (
    <UserDBContext value={userDb}>
      <DBProvider value={userDb}>
        <ThemeSync />
      </DBProvider>
      {children}
    </UserDBContext>
  );
}
