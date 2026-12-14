import { useEffect, useRef, useState, type RefObject } from "react";
import { useMutation } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { Mail, MessagesSquare, Send } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useDB } from "@will-be-done/hyperdb/react";
import { authUtils } from "@/lib/auth";
import { useTRPC } from "@/lib/trpc";
import { phaseLabels, syncByDB, type SyncStatus } from "@/store/syncStatus";
import { useFocusStore } from "@/store/focusSlice";

const ISSUES_URL = "https://github.com/will-be-done/will-be-done/issues/new";
const MAILTO = import.meta.env.VITE_FEEDBACK_EMAIL?.trim();
const SUBJECT = "Something missing?";

function diagnostics(pathname: string, spaceId: string, sync?: SyncStatus) {
  const lines = [
    "--",
    `Page: ${pathname}`,
    `Browser: ${navigator.userAgent}`,
    `User ID: ${authUtils.getUserId() ?? "signed out"}`,
    `Space ID: ${spaceId}`,
  ];
  if (sync)
    lines.push(
      `Synced: ${sync.phase === "synced" ? "yes" : `no (${phaseLabels[sync.phase]})`}`,
      `Last synced: ${sync.lastSyncedAt ? new Date(sync.lastSyncedAt).toISOString() : "not this session"}`,
    );
  return lines.join("\n");
}

const query = (params: Record<string, string>) =>
  new URLSearchParams(params).toString().replaceAll("+", "%20");

const buttonClass =
  "inline-flex cursor-pointer items-center gap-2 rounded-md px-3.5 py-1.5 text-[13px] font-medium transition-colors disabled:cursor-default disabled:opacity-50";
const secondaryClass = `${buttonClass} text-content-tinted ring-1 ring-ring hover:text-content hover:bg-white/[0.05]`;
const primaryClass = `${buttonClass} bg-accent font-semibold text-white hover:bg-accent/85`;

// `canSend` is true on servers that email feedback to the maintainer; others
// hand the message to GitHub or the user's mail app.
export function FeedbackDialog({
  open,
  onOpenChange,
  canSend,
  spaceId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canSend: boolean;
  spaceId: string;
}) {
  const fieldRef = useRef<HTMLTextAreaElement>(null);

  // Keeps Escape from also clearing the selection behind the dialog.
  useEffect(() => {
    if (!open) return;
    useFocusStore.getState().disableFocus();
    return () => useFocusStore.getState().enableFocus();
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="z-[10002] bg-popover rounded-xl ring-1 ring-dialog-border border-none sm:max-w-lg gap-4 [&>button]:text-content-tinted"
        overlayClassName="z-[10002]"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          fieldRef.current?.focus();
          fieldRef.current?.setSelectionRange(0, 0);
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-[15px] font-semibold text-content">
            {SUBJECT}
          </DialogTitle>
          <DialogDescription className="text-[13px] text-content-tinted">
            Missing a feature or hit a bug? Let us know.
          </DialogDescription>
        </DialogHeader>
        <FeedbackForm
          fieldRef={fieldRef}
          canSend={canSend}
          spaceId={spaceId}
          close={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

// Mounts with the dialog, so each opening starts from fresh diagnostics.
function FeedbackForm({
  fieldRef,
  canSend,
  spaceId,
  close,
}: {
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  canSend: boolean;
  spaceId: string;
  close: () => void;
}) {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const db = useDB();
  const [message, setMessage] = useState(
    () =>
      "\n\n" + diagnostics(pathname, spaceId, syncByDB.get(db)?.status.get()),
  );
  const trpc = useTRPC();
  const send = useMutation(trpc.sendFeedback.mutationOptions());
  const empty = message.split("\n--\n")[0]!.trim() === "";

  return (
    <>
      <textarea
        ref={fieldRef}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        rows={10}
        className="w-full resize-y rounded-md border border-ring bg-surface px-3 py-2 text-sm text-content outline-none transition-shadow focus:ring-2 focus:ring-accent/40 focus:border-accent/60"
      />

      {send.error && (
        <p className="text-[13px] text-red-400">
          {send.error.message || "Couldn't send. Try again."}
        </p>
      )}

      <DialogFooter>
        <button type="button" onClick={close} className={secondaryClass}>
          Cancel
        </button>
        {canSend ? (
          <button
            type="button"
            disabled={empty || send.isPending}
            className={primaryClass}
            onClick={() =>
              send.mutate(
                { message },
                {
                  onSuccess: () => {
                    toast.success("Thanks! Your message was sent.");
                    close();
                  },
                },
              )
            }
          >
            <Send className="h-4 w-4" />
            {send.isPending ? "Sending…" : "Send"}
          </button>
        ) : (
          <>
            {MAILTO && (
              <a
                href={`mailto:${MAILTO}?${query({ subject: SUBJECT, body: message })}`}
                onClick={close}
                className={secondaryClass}
              >
                <Mail className="h-4 w-4" />
                Send by email
              </a>
            )}
            <a
              href={`${ISSUES_URL}?${query({ body: message })}`}
              target="_blank"
              rel="noreferrer"
              onClick={close}
              className={primaryClass}
            >
              <MessagesSquare className="h-4 w-4" />
              Open on GitHub
            </a>
          </>
        )}
      </DialogFooter>
    </>
  );
}
