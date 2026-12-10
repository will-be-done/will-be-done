import { useEffect, useState, type RefObject } from "react";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import {
  draggable,
  dropTargetForElements,
  type ElementDropTargetEventBasePayload,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { setCustomNativeDragPreview } from "@atlaskit/pragmatic-drag-and-drop/element/set-custom-native-drag-preview";
import { preserveOffsetOnSource } from "@atlaskit/pragmatic-drag-and-drop/element/preserve-offset-on-source";
import { attachClosestEdge } from "@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge";
import type { ProjectTreePlacement } from "@will-be-done/slices/space";
import {
  canDropModelData,
  isActiveDropTarget,
  type DndModelData,
} from "@/lib/dnd/models";

export type TreeDrop = "before" | "inside" | "after";

// Deliberately not model data, so list drop targets ignore sidebar drags.
type TreeDragData = { projectTreeNodeId: string };
type TreeTargetData = { projectTreeNodeId: string; treeDrop: TreeDrop };

export const isTreeDragData = (data: unknown): data is TreeDragData =>
  typeof data === "object" &&
  data !== null &&
  "projectTreeNodeId" in data &&
  typeof data.projectTreeNodeId === "string";

const isTreeTargetData = (data: unknown): data is TreeTargetData =>
  isTreeDragData(data) && "treeDrop" in data;

/** Top and bottom quarters place next to a row; the middle half nests. */
const treeDropAt = (clientY: number, element: Element): TreeDrop => {
  const rect = element.getBoundingClientRect();
  const offset = (clientY - rect.top) / rect.height;
  return offset < 0.25 ? "before" : offset > 0.75 ? "after" : "inside";
};

export const treePlacementOf = (
  target: unknown,
): ProjectTreePlacement | undefined => {
  if (!isTreeTargetData(target)) return undefined;
  return target.treeDrop === "inside"
    ? { parentId: target.projectTreeNodeId, position: "last" }
    : { siblingId: target.projectTreeNodeId, edge: target.treeDrop };
};

export type TreeRowDndState =
  | { type: "idle" }
  | { type: "preview"; container: HTMLElement; rect: DOMRect }
  | { type: "dragging" };

/**
 * A sidebar row that drags within the tree and takes tree drops. A project
 * row also takes tasks and notes, through the model drop data.
 */
export function useTreeRowDnd({
  ref,
  id,
  ancestorIds,
  modelData,
}: {
  ref: RefObject<HTMLElement | null>;
  id: string;
  // The row and every row above it; none of them can be dropped here.
  ancestorIds: readonly string[];
  modelData?: DndModelData;
}) {
  const [treeDrop, setTreeDrop] = useState<TreeDrop | null>(null);
  const [isModelOver, setIsModelOver] = useState(false);
  const [dndState, setDndState] = useState<TreeRowDndState>({ type: "idle" });
  const ancestorKey = ancestorIds.join("/");

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const ancestors = new Set(ancestorKey.split("/"));

    const update = (args: ElementDropTargetEventBasePayload) => {
      if (isTreeDragData(args.source.data)) {
        const target = args.location.current.dropTargets[0];
        setTreeDrop(
          target?.element === element && isTreeTargetData(target.data)
            ? target.data.treeDrop
            : null,
        );
        setIsModelOver(false);
      } else {
        setTreeDrop(null);
        setIsModelOver(isActiveDropTarget(args));
      }
    };
    const clear = () => {
      setTreeDrop(null);
      setIsModelOver(false);
    };

    return combine(
      draggable({
        element,
        getInitialData: (): TreeDragData => ({ projectTreeNodeId: id }),
        onGenerateDragPreview: ({ location, source, nativeSetDragImage }) => {
          const rect = source.element.getBoundingClientRect();
          setCustomNativeDragPreview({
            nativeSetDragImage,
            getOffset: preserveOffsetOnSource({
              element,
              input: location.current.input,
            }),
            render({ container }) {
              setDndState({ type: "preview", container, rect });
              return () => setDndState({ type: "dragging" });
            },
          });
        },
        onDragStart: () => setDndState({ type: "dragging" }),
        onDrop: () => setDndState({ type: "idle" }),
      }),
      dropTargetForElements({
        element,
        canDrop: ({ source }) =>
          isTreeDragData(source.data)
            ? !ancestors.has(source.data.projectTreeNodeId)
            : !!modelData && canDropModelData(source.data, modelData),
        getIsSticky: () => true,
        getData: ({ input, source }) => {
          if (!isTreeDragData(source.data)) {
            return modelData
              ? attachClosestEdge(modelData, {
                  input,
                  element,
                  allowedEdges: ["top", "bottom"],
                })
              : {};
          }
          const treeDrop = treeDropAt(input.clientY, element);
          return { projectTreeNodeId: id, treeDrop } satisfies TreeTargetData;
        },
        onDragEnter: update,
        onDrag: update,
        onDropTargetChange: update,
        onDragLeave: clear,
        onDrop: clear,
      }),
    );
  }, [ref, id, ancestorKey, modelData]);

  return { treeDrop, isModelOver, dndState };
}
