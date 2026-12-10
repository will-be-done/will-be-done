import {
  flattenProjectTree,
  projectTreeNodeOf,
  type ProjectTreeNode,
} from "@will-be-done/slices/space";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.tsx";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ProjectIcon } from "@/components/ui/emoji";

/** Picks a new parent for a folder or project: the top level or any node outside it. */
export const ProjectTreeMoveDialog = ({
  node,
  roots,
  onClose,
  onMove,
}: {
  node: ProjectTreeNode;
  roots: readonly ProjectTreeNode[];
  onClose: () => void;
  onMove: (placement: { parentId: string | null; position: "last" }) => void;
}) => {
  // Sync can move rows while the dialog is open, so read the node's subtree
  // from the current tree rather than the node it was opened with.
  const movingId = projectTreeNodeOf(node).id;
  const current =
    flattenProjectTree(roots).find(
      ({ node: row }) => projectTreeNodeOf(row).id === movingId,
    )?.node ?? node;
  const excluded = new Set(
    flattenProjectTree([current]).map(
      ({ node: inside }) => projectTreeNodeOf(inside).id,
    ),
  );
  const targets = flattenProjectTree(roots).filter(
    ({ node: target }) => !excluded.has(projectTreeNodeOf(target).id),
  );

  const move = (parentId: string | null) => {
    onMove({ parentId, position: "last" });
    onClose();
  };

  const optionClass =
    "flex w-full cursor-pointer items-center gap-2 rounded-lg py-2 pr-3 text-left text-sm text-content-tinted hover:bg-panel-tinted hover:text-content";

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="gap-3 rounded-xl border-none bg-popover ring-1 ring-dialog-border sm:max-w-sm [&>button]:text-content-tinted">
        <DialogHeader>
          <DialogTitle className="text-[15px] font-semibold text-content">
            Move “{projectTreeNodeOf(node).title}” to
          </DialogTitle>
        </DialogHeader>
        <ScrollArea rootClassName="max-h-[60vh]" className="flex flex-col">
          <button
            type="button"
            className={optionClass}
            style={{ paddingLeft: 12 }}
            onClick={() => move(null)}
          >
            Top level
          </button>
          {targets.map(({ node: target, depth }) => {
            const row = projectTreeNodeOf(target);
            return (
              <button
                key={row.id}
                type="button"
                className={optionClass}
                style={{ paddingLeft: 12 + (depth + 1) * 14 }}
                onClick={() => move(row.id)}
              >
                {target.kind === "folder" ? (
                  <span className="flex-shrink-0">
                    <ProjectIcon icon="📁" />
                  </span>
                ) : (
                  <span className="flex-shrink-0">
                    <ProjectIcon icon={target.project.icon} />
                  </span>
                )}
                <span className="truncate">{row.title}</span>
              </button>
            );
          })}
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
};
