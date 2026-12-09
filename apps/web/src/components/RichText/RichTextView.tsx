import { Fragment, type ReactNode } from "react";
import {
  ATTACHMENT_NODE,
  markdownToRichTextNodes,
  type RichTextNode,
} from "@will-be-done/slices/common";
import { cn } from "@/lib/utils";
import { InlineAttachment } from "./InlineAttachment";
import { linkHref } from "./linkHref";

const stopPropagation = (event: React.SyntheticEvent) =>
  event.stopPropagation();

function renderNode(node: RichTextNode, key: number): ReactNode {
  if (node.type === ATTACHMENT_NODE) {
    // Opening a file must not also select, open, or edit the item.
    return (
      <span key={key} onClick={stopPropagation} onDoubleClick={stopPropagation}>
        <InlineAttachment
          src={node.attrs?.src}
          alt={node.attrs?.alt}
          width={node.attrs?.width}
          compact
        />
      </span>
    );
  }
  let content: ReactNode = node.text;
  for (const mark of node.marks ?? []) {
    if (mark.type === "code") content = <code>{content}</code>;
    else if (mark.type === "italic") content = <em>{content}</em>;
    else if (mark.type === "bold") content = <strong>{content}</strong>;
    else if (mark.type === "strike") content = <s>{content}</s>;
  }
  const link = node.marks?.find((mark) => mark.type === "link");
  const href = link?.attrs?.href && linkHref(link.attrs.href, node.text);
  if (href) {
    content = (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={stopPropagation}
        onDoubleClick={stopPropagation}
      >
        {content}
      </a>
    );
  }
  return <Fragment key={key}>{content}</Fragment>;
}

// Parsing is the costly part of mounting a title, and lists remount the same
// titles as they scroll, so parses are kept, up to a bound.
const MAX_CACHED_TITLES = 2000;
const titleNodesCache = new Map<string, RichTextNode[]>();

const titleNodes = (text: string) => {
  let nodes = titleNodesCache.get(text);
  if (nodes) return nodes;
  nodes = markdownToRichTextNodes(text, "title").flatMap(
    (node) => node.content ?? [],
  );
  if (titleNodesCache.size >= MAX_CACHED_TITLES) {
    titleNodesCache.delete(titleNodesCache.keys().next().value!);
  }
  titleNodesCache.set(text, nodes);
  return nodes;
};

// Renders a single-line rich text field: a title or a checklist item. Lists
// hold many of them, so an editor mounts only while one is being edited.
export function RichTextView({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const nodes = titleNodes(text);
  return (
    <span data-rich-text-view className={cn("rich-text", className)}>
      {nodes.map(renderNode)}
    </span>
  );
}
