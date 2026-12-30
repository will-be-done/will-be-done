import { useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { isApple } from "@/components/RichText/keys";

// Chromium's Navigation API, which Electron has; TypeScript's DOM lib lacks it.
type NavigationHistory = EventTarget & {
  canGoBack: boolean;
  canGoForward: boolean;
};

const navigationHistory = () =>
  (window as Window & { navigation?: NavigationHistory }).navigation;

const subscribe = (onChange: () => void) => {
  const navigation = navigationHistory();
  navigation?.addEventListener("currententrychange", onChange);
  return () => navigation?.removeEventListener("currententrychange", onChange);
};

const canGo = (direction: "back" | "forward") => () => {
  const navigation = navigationHistory();
  return direction === "back"
    ? (navigation?.canGoBack ?? true)
    : (navigation?.canGoForward ?? true);
};
const canGoBack = canGo("back");
const canGoForward = canGo("forward");

const buttonClass =
  "flex size-6 cursor-pointer items-center justify-center rounded text-content-tinted/55 transition-colors hover:bg-white/[0.05] hover:text-content/80 disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent";

// The desktop app has no browser toolbar, so it gets its own back and forward.
export const DesktopHistoryButtons = () => {
  const back = useSyncExternalStore(subscribe, canGoBack);
  const forward = useSyncExternalStore(subscribe, canGoForward);

  const backKeys = isApple ? "⌘[" : "Alt+←";
  const forwardKeys = isApple ? "⌘]" : "Alt+→";

  return (
    <div className="mt-2 flex h-8 items-center gap-0.5 rounded-lg bg-panel-tinted px-1 ring-1 ring-ring [app-region:no-drag]">
      <button
        type="button"
        aria-label="Back"
        title={`Back (${backKeys})`}
        disabled={!back}
        onClick={() => window.history.back()}
        className={buttonClass}
      >
        <ChevronLeft className="size-4" />
      </button>
      <button
        type="button"
        aria-label="Forward"
        title={`Forward (${forwardKeys})`}
        disabled={!forward}
        onClick={() => window.history.forward()}
        className={buttonClass}
      >
        <ChevronRight className="size-4" />
      </button>
    </div>
  );
};
