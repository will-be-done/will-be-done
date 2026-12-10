import { Settings, ArrowLeftRight } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { Route } from "@/routes/spaces.$spaceId.tsx";
import { authUtils } from "@/lib/auth";
import { isDemoMode } from "@/lib/demoMode";
import { SyncIndicator } from "./SyncIndicator";

export function SpaceBlock() {
  const { spaceId } = Route.useParams();
  const { guest } = Route.useLoaderData();
  const signedIn = authUtils.isAuthenticated();

  const spaceName = isDemoMode()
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

      {/* Switch space */}
      {!guest || signedIn ? (
        <Link
          to="/spaces"
          aria-label="Your spaces"
          className="flex-shrink-0 text-content-tinted/40 hover:text-accent transition-colors cursor-pointer"
        >
          <ArrowLeftRight className="h-3.5 w-3.5" />
        </Link>
      ) : (
        <Link
          to="/login"
          className="flex-shrink-0 cursor-pointer text-[12px] text-content-tinted/60 hover:text-accent transition-colors"
        >
          Sign in
        </Link>
      )}

      {/* Settings */}
      {!guest && (
        <Link
          to="/spaces/$spaceId/settings/general"
          params={{ spaceId }}
          aria-label="Space settings"
          className="flex-shrink-0 cursor-pointer text-content-tinted/40 hover:text-accent transition-colors"
        >
          <Settings className="h-3.5 w-3.5" />
        </Link>
      )}
    </div>
  );
}
