/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/react" />

import type { InstalledDesktopAPI } from "@will-be-done/slices/desktop";
import type { MobileShellAPI } from "@will-be-done/slices/mobile";

declare global {
  interface ImportMetaEnv {
    readonly VITE_SENTRY_DSN?: string;
    readonly VITE_SENTRY_RELEASE?: string;
    readonly VITE_POSTHOG_KEY?: string;
    readonly VITE_POSTHOG_HOST?: string;
    readonly VITE_POSTHOG_UI_HOST?: string;
    readonly VITE_DEMO_MODE?: string;
    readonly VITE_FEEDBACK_EMAIL?: string;
  }

  interface ImportMeta {
    readonly env: ImportMetaEnv;
  }

  interface Window {
    api?: InstalledDesktopAPI;
    desktopApi?: InstalledDesktopAPI;
    mobileShell?: MobileShellAPI;
  }
}
