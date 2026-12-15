import { Suspense } from "react";
import { Link } from "@tanstack/react-router";
import { useSuspenseSelector } from "@will-be-done/hyperdb/react";
import { mindmapsOfItem } from "@will-be-done/slices/space";
import { Network } from "lucide-react";
import { DetailRow } from "@/components/ItemDetails/shared.tsx";
import { useStorageReadsAllowed } from "@/components/ItemDetails/storageReads.ts";
import { Route } from "@/routes/spaces.$spaceId.tsx";
import { mindmapTitle } from "./useCreateMindmap.ts";

// The mindmaps a task or note appears on.
export function ItemMindmapsRow({ itemId }: { itemId: string }) {
  if (!useStorageReadsAllowed(itemId)) return null;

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
