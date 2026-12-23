import { useEffect, useSyncExternalStore } from "react";
import { toast } from "sonner";
import {
  getSyncUpdateRequired,
  subscribeSyncUpdateRequired,
} from "@/store/syncCompatibility";

const REQUIRED_UPDATE_TOAST_ID = "shell-required-update";

// Inside the iOS app the shell, not a service worker, holds the web build, so
// a required update asks it for the server's newest build before reloading.
export function ShellUpdateController() {
  const updateRequired = useSyncExternalStore(
    subscribeSyncUpdateRequired,
    getSyncUpdateRequired,
    getSyncUpdateRequired,
  );

  useEffect(() => {
    const shell = window.mobileShell;
    if (!updateRequired || !shell) return;
    const update = async () => {
      try {
        await shell.updateWebApp();
        window.location.reload();
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : "The update failed.",
          { id: "shell-update-failed" },
        );
      }
    };
    toast("Update required", {
      id: REQUIRED_UPDATE_TOAST_ID,
      description: "Update Will Be Done to resume synchronization.",
      duration: Infinity,
      dismissible: false,
      action: { label: "Update", onClick: () => void update() },
    });
    return () => {
      toast.dismiss(REQUIRED_UPDATE_TOAST_ID);
    };
  }, [updateRequired]);

  return null;
}
