import { useEffect, useState } from "react";
import { toast } from "sonner";
import { execAsync } from "@will-be-done/hyperdb";
import {
  useAsyncDispatch,
  useAsyncSelector,
  useDB,
} from "@will-be-done/hyperdb/react";
import {
  createTasksFromSharedItems,
  dailyWidgetSummary,
  getDMY,
} from "@will-be-done/slices/space";
import { useCanEditSpace } from "@/components/spaceRoleContext";

// One drain at a time, even while a space switch remounts the effect, so a
// shared item never becomes a task in two spaces.
let draining = false;

// Connects an open space to the iOS app: it turns items shared into the app
// into inbox tasks and keeps the Today widget current.
export function SpaceShellBridge({ spaceId }: { spaceId: string }) {
  if (!window.mobileShell) return null;
  return <Bridge spaceId={spaceId} />;
}

function Bridge({ spaceId }: { spaceId: string }) {
  const shell = window.mobileShell!;
  const canEdit = useCanEditSpace();
  const db = useDB();
  const dispatch = useAsyncDispatch();
  const [today, setToday] = useState(() => getDMY(new Date()));

  const { data: summary } = useAsyncSelector({
    selector: dailyWidgetSummary,
    args: { date: today },
  });

  useEffect(() => {
    const refresh = () => setToday(getDMY(new Date()));
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    // Timers pause while the app is suspended; the visibility check covers that.
    const timer = setTimeout(refresh, midnight.getTime() - Date.now());
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [today]);

  useEffect(() => {
    if (!canEdit) return;
    const drain = async () => {
      if (draining) return;
      draining = true;
      try {
        const items = await shell.takeSharedItems();
        if (items.length === 0) return;
        await dispatch(createTasksFromSharedItems({ items }));
        // The queue is the only copy until the tasks reach storage.
        await execAsync(db.waitForPersistence());
        await shell.ackSharedItems(items.map((item) => item.id));
        toast.success(
          items.length === 1
            ? "Added a shared item to Inbox"
            : `Added ${items.length} shared items to Inbox`,
        );
      } catch (error) {
        console.error("Shared items were not added", error);
      } finally {
        draining = false;
      }
    };
    void drain();
    const onVisible = () => {
      if (document.visibilityState === "visible") void drain();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [canEdit, db, dispatch, shell]);

  useEffect(() => {
    if (!summary) return;
    void shell
      .publishWidget({ ...summary, spaceId, updatedAt: Date.now() })
      .catch((error: unknown) =>
        console.error("The widget was not updated", error),
      );
  }, [shell, spaceId, summary]);

  return null;
}
