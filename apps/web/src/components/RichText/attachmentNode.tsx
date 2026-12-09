import { Extension, mergeAttributes, Node } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import {
  ATTACHMENT_NODE,
  ATTACHMENT_URL_PREFIX,
} from "@will-be-done/slices/common";
import { type Attachment } from "@will-be-done/slices/space";
import { cn } from "@/lib/utils";
import { InlineAttachment } from "./InlineAttachment";
import { pastedFiles } from "./filePaste";
import { attachAt, pendingInsertsPlugin } from "./pendingInserts";

export type AttachFiles = (files: File[]) => Promise<Attachment[]>;

function AttachmentNodeView({
  node,
  selected,
  editor,
  extension,
  updateAttributes,
}: ReactNodeViewProps) {
  const { compact } = extension.options as AttachmentNodeOptions;
  return (
    <NodeViewWrapper
      as="span"
      className={cn(
        "inline-block max-w-full align-bottom rounded",
        selected && "ring-2 ring-accent",
      )}
    >
      <InlineAttachment
        src={node.attrs.src}
        alt={node.attrs.alt}
        width={node.attrs.width}
        compact={compact}
        {...(editor.isEditable && {
          onResize: (width: number | null) => updateAttributes({ width }),
        })}
      />
    </NodeViewWrapper>
  );
}

type AttachmentNodeOptions = {
  compact: boolean;
};

// Only `wbd-attachment:` sources are files of this space; other images
// pasted as HTML are dropped rather than hotlinked.
export const AttachmentNode = Node.create<AttachmentNodeOptions>({
  name: ATTACHMENT_NODE,
  inline: true,
  group: "inline",
  atom: true,
  draggable: true,
  selectable: true,
  addOptions() {
    return { compact: false };
  },
  addAttributes() {
    // The order matches the converter in apps/slices common/richText.ts.
    return {
      src: { default: null },
      alt: { default: null },
      width: {
        default: null,
        parseHTML: (element) => Number(element.getAttribute("width")) || null,
      },
    };
  },
  parseHTML() {
    return [{ tag: `img[src^="${ATTACHMENT_URL_PREFIX}"]` }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["img", mergeAttributes(HTMLAttributes)];
  },
  addNodeView() {
    return ReactNodeViewRenderer(AttachmentNodeView, { as: "span" });
  },
});

const filesOf = (data: DataTransfer | null) =>
  data ? Array.from(data.files) : [];

// Pasted and dropped files become attachments of the item and appear where
// they were put.
export const AttachmentPaste = Extension.create<{
  attachFiles: AttachFiles | undefined;
}>({
  name: "attachmentPaste",
  priority: 1000,
  addOptions() {
    return { attachFiles: undefined };
  },
  addProseMirrorPlugins() {
    const { attachFiles } = this.options;
    if (!attachFiles) return [];
    return [
      pendingInsertsPlugin,
      new Plugin({
        key: new PluginKey("attachmentPaste"),
        props: {
          handlePaste: (view, event) => {
            const files = pastedFiles(event.clipboardData);
            if (files.length === 0) return false;
            event.preventDefault();
            const { from, to } = view.state.selection;
            attachAt(view, attachFiles, files, { from, to });
            return true;
          },
          handleDrop: (view, event, _slice, moved) => {
            const files = filesOf(event.dataTransfer);
            if (moved || files.length === 0) return false;
            event.preventDefault();
            const pos =
              view.posAtCoords({ left: event.clientX, top: event.clientY })
                ?.pos ?? view.state.selection.from;
            attachAt(view, attachFiles, files, { from: pos, to: pos });
            return true;
          },
        },
      }),
    ];
  },
});
