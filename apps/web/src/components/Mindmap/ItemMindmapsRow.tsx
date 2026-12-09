import { createContext, Suspense, useContext } from "react";
import { Link } from "@tanstack/react-router";
import { useSuspenseSelector } from "@will-be-done/hyperdb/react";
import { mindmapsOfItem } from "@will-be-done/slices/space";
import { Network } from "lucide-react";
import { DetailRow } from "@/components/ItemDetails/shared.tsx";
import { Route } from "@/routes/spaces.$spaceId.tsx";
import { mindmapTitle } from "./useCreateMindmap.ts";

// Mindmap nodes live only in storage, and a storage read holds HybridDB's
// write lock. The side panel names the item the pointer or focus has reached;
// other items skip the read, so focusing a task and adding one stays instant.
const MindmapsRowItemId = createContext<string | null | undefined>(undefined);
export const MindmapsRowItemIdProvider = MindmapsRowItemId.Provider;

// The mindmaps a task or note appears on.
export function ItemMindmapsRow({ itemId }: { itemId: string }) {
  const loadedItemId = useContext(MindmapsRowItemId);
  if (loadedItemId !== undefined && loadedItemId !== itemId) return null;

  return (
    <Suspense fallback={null}>
      <MindmapsRow itemId={itemId} />
    </Suspense>
  );
}

function MindmapsRow({ itemId }: { itemId: string }) {
  const { spaceId } = Route.useParams();
  const mindmaps = useSuspenseSelector({
    selector: mindmapsOfItem,
    args: { id: itemId },
  });
  if (mindmaps.length === 0) return null;

  return (
    <DetailRow icon={<Network className="h-3 w-3 shrink-0" />} label="Mindmaps">
      <span className="flex flex-wrap gap-x-2">
        {mindmaps.map(({ mindmap, title }) => (
          <Link
            key={mindmap.id}
            to="/spaces/$spaceId/mindmaps/$mindmapId"
            params={{ spaceId, mindmapId: mindmap.id }}
            search={{ projectId: "inbox", itemId }}
            className="truncate hover:underline"
          >
            {mindmapTitle(title)}
          </Link>
        ))}
      </span>
    </DetailRow>
  );
}
