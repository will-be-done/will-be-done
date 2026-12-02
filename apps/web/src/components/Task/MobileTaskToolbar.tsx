import { useAsyncDispatch, useSelectAsync } from "@will-be-done/hyperdb/react";
import { Trash2, Info } from "lucide-react";
import { useFocusStore, parseColumnKey } from "@/store/focusSlice.ts";
import { getDOMSiblings } from "@/components/Focus/domNavigation.ts";
import {
  appDeleteModel,
  dailyEntryDateOfTask,
  dailyEntryType,
  isTask,
  itemByListItemId,
  type ListItemType,
  stashEntryType,
  taskTemplateType,
  noteType,
  taskType,
} from "@will-be-done/slices/space";
import { useIsMobile } from "@/hooks/use-mobile.ts";
import { cn } from "@/lib/utils";
import { useOpenItemPage } from "@/components/ItemPage/useOpenItemPage.ts";
import { captureWebAnalytics } from "@/lib/analytics";
import { differenceInCalendarDays } from "date-fns";
import { isMindmapItemFocusKey } from "@/components/Mindmap/focusKeys.ts";
import { useUndoToast } from "@/store/undo";

const isListItemType = (type: string): type is ListItemType =>
  type === taskType ||
  type === taskTemplateType ||
  type === noteType ||
  type === dailyEntryType ||
  type === stashEntryType;

export const MobileTaskToolbar = () => {
  const isMobile = useIsMobile();
  const dispatch = useAsyncDispatch();
  const deleteWithUndo = useUndoToast();
  const select = useSelectAsync();
  const openItemPage = useOpenItemPage();
  const focusKey = useFocusStore((s) => s.focusItemKey);

  const parsed = focusKey ? parseColumnKey(focusKey) : null;
  // Map nodes have their own toolbar.
  const isItemFocused =
    !!focusKey &&
    !isMindmapItemFocusKey(focusKey) &&
    parsed != null &&
    isListItemType(parsed.type);
  const visible = isMobile && isItemFocused;

  const handleDelete = () => {
    if (!focusKey || !parsed) return;
    if (!isListItemType(parsed.type)) return;
    const { id, type: modelType } = parsed;
    const [upKey, downKey] = getDOMSiblings(focusKey as string);
    void (async () => {
      const item = await select({
        selector: itemByListItemId,
        args: { id, modelType },
      });
      const scheduleDate =
        modelType === dailyEntryType && item && isTask(item)
          ? await select({
              selector: dailyEntryDateOfTask,
              args: { taskId: item.id },
            })
          : undefined;

      await deleteWithUndo(() => dispatch(appDeleteModel({ id, modelType })));
      if (modelType === taskType && item && isTask(item)) {
        captureWebAnalytics({
          name: "task_deleted",
          properties: {
            age_hours: Math.max(
              0,
              Math.round(((Date.now() - item.createdAt) / 3_600_000) * 10) / 10,
            ),
            deletion_method: "web",
            previous_state: item.state,
          },
        });
      } else if (modelType === dailyEntryType && scheduleDate) {
        captureWebAnalytics({
          name: "task_unscheduled",
          properties: {
            previous_days_ahead: differenceInCalendarDays(
              scheduleDate,
              new Date(),
            ),
            unscheduling_method: "delete_daily_entry",
          },
        });
      }
    })();
    if (downKey) {
      useFocusStore.getState().focusByKey(downKey);
    } else if (upKey) {
      useFocusStore.getState().focusByKey(upKey);
    } else {
      useFocusStore.getState().resetFocus();
    }
  };

  const handleDetails = () => {
    if (!parsed) return;

    void (async () => {
      if (!isListItemType(parsed.type)) return;

      const item = await select({
        selector: itemByListItemId,
        args: { id: parsed.id, modelType: parsed.type },
      });
      if (!item) return;

      openItemPage(item);
    })();
  };

  return (
    <MobileToolbar visible={visible}>
      <ToolbarButton
        icon={<Trash2 size={18} />}
        label="Delete"
        onPress={handleDelete}
        destructive
      />
      <Divider />
      <ToolbarButton
        icon={<Info size={18} />}
        label="Task details"
        onPress={handleDetails}
      />
    </MobileToolbar>
  );
};

/** A bar of large buttons along the bottom of the screen. */
export const MobileToolbar = ({
  visible,
  children,
}: {
  visible: boolean;
  children: React.ReactNode;
}) => (
  <div
    className={cn(
      "fixed bottom-0 inset-x-0 z-[1060] transition-transform duration-200 ease-out",
      visible ? "translate-y-0" : "translate-y-full",
      // It sits above floating buttons, so it would also cover any dialog,
      // such as the phone sidebar; it gives way while one is open.
      "[body:has([role=dialog][data-state=open])_&]:translate-y-full",
    )}
  >
    {/* Hairline top border */}
    <div
      style={{
        height: "1px",
        background:
          "linear-gradient(90deg, transparent 0%, color-mix(in oklab, var(--color-ink) 12%, transparent) 20%, color-mix(in oklab, var(--color-ink) 12%, transparent) 80%, transparent 100%)",
      }}
    />

    {/* Toolbar body */}
    <div
      className="flex items-center"
      style={{
        background:
          "color-mix(in oklab, var(--color-task-dropdown) 96%, transparent)",
        backdropFilter: "blur(24px) saturate(1.4)",
        WebkitBackdropFilter: "blur(24px) saturate(1.4)",
        paddingBottom: "max(8px, env(safe-area-inset-bottom))",
      }}
    >
      {children}
    </div>
  </div>
);

export const Divider = () => (
  <div
    style={{
      width: "1px",
      height: "24px",
      background: "color-mix(in oklab, var(--color-ink) 8%, transparent)",
      flexShrink: 0,
    }}
  />
);

export const ToolbarButton = ({
  icon,
  label,
  onPress,
  destructive = false,
}: {
  icon: React.ReactNode;
  label: string;
  onPress: () => void;
  destructive?: boolean;
}) => (
  <button
    type="button"
    onPointerDown={(e) => e.preventDefault()}
    // On click, not pointerdown: the iOS home-bar swipe starts on this bar,
    // and the system cancels that touch before any click fires.
    onClick={onPress}
    className={cn(
      "group flex flex-1 flex-col items-center justify-center gap-1 py-2 cursor-pointer",
      "transition-colors duration-100 active:bg-ink/5",
    )}
    style={{ color: "var(--color-content)" }}
  >
    <span
      className={cn(
        "transition-colors duration-100",
        destructive ? "group-active:text-danger" : "group-active:text-accent",
      )}
    >
      {icon}
    </span>
    <span
      className={cn(
        "text-[11px] font-medium tracking-wide transition-colors duration-100",
        destructive ? "group-active:text-danger" : "group-active:text-accent",
      )}
      style={{ letterSpacing: "0.03em" }}
    >
      {label}
    </span>
  </button>
);
