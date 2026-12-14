import { useState } from "react";
import {
  ArrowLeftRight,
  MessageCircleWarning,
  MoreHorizontal,
  Settings,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Route } from "@/routes/spaces.$spaceId.tsx";
import { authUtils } from "@/lib/auth";
import { isDemoMode } from "@/lib/demoMode";
import { useTRPC } from "@/lib/trpc";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SyncIndicator } from "./SyncIndicator";
import { FeedbackDialog } from "./FeedbackDialog";

export function SpaceBlock() {
  const { spaceId } = Route.useParams();
  const { guest } = Route.useLoaderData();
  const signedIn = authUtils.isAuthenticated();
  const demo = isDemoMode();
  const trpc = useTRPC();
  const authConfig = useQuery(
    trpc.getAuthConfig.queryOptions(undefined, { enabled: !demo }),
  );
  const [feedbackOpen, setFeedbackOpen] = useState(false);

  const spaceName = demo
    ? "Demo Space"
    : (authUtils.getSpaceName(spaceId) ?? spaceId);

  return (
    <div className="group/space w-full flex items-center gap-3 px-4 py-3 border-t border-ring/40 bg-white/[0.02]">
      {/* Space avatar */}
      <div className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md bg-accent/15 ring-1 ring-accent/20">
        <span className="text-[10px] font-bold text-accent leading-none select-none">
          {spaceName.slice(0, 2).toUpperCase()}
        </span>
      </div>

      {/* Name */}
      <span className="flex-1 truncate text-left text-[12px] font-medium text-content-tinted">
        {spaceName}
      </span>

      <SyncIndicator />

      {guest && !signedIn && (
        <Link
          to="/login"
          className="flex-shrink-0 cursor-pointer text-[12px] text-content-tinted/60 hover:text-accent transition-colors"
        >
          Sign in
        </Link>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label="Space menu"
          className="flex-shrink-0 cursor-pointer text-content-tinted/40 hover:text-accent data-[state=open]:text-accent transition-colors outline-none"
        >
          <MoreHorizontal className="h-4 w-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end" className="min-w-52">
          {(!guest || signedIn) && (
            <DropdownMenuItem asChild>
              <Link to="/spaces">
                <ArrowLeftRight />
                Change space
              </Link>
            </DropdownMenuItem>
          )}
          {!guest && (
            <DropdownMenuItem asChild>
              <Link to="/spaces/$spaceId/settings/general" params={{ spaceId }}>
                <Settings />
                Settings
              </Link>
            </DropdownMenuItem>
          )}
          {(!guest || signedIn) && <DropdownMenuSeparator />}
          <DropdownMenuItem onSelect={() => setFeedbackOpen(true)}>
            <MessageCircleWarning />
            Something missing?
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <FeedbackDialog
        open={feedbackOpen}
        onOpenChange={setFeedbackOpen}
        spaceId={spaceId}
        canSend={!demo && signedIn && authConfig.data?.feedbackEnabled === true}
      />
    </div>
  );
}
