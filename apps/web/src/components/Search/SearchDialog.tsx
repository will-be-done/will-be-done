import {
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import {
  Circle,
  CircleCheck,
  CornerDownLeft,
  MessageSquare,
  Network,
  Repeat,
  Search,
  StickyNote,
} from "lucide-react";
import { v } from "@will-be-done/hyperdb";
import { useAsyncSelector, useDB } from "@will-be-done/hyperdb/react";
import { richTextMarkdownToPlainText } from "@will-be-done/slices/common";
import {
  mindmapsWithTitlesByIds,
  projectsOfProjectSections,
  searchHighlights,
  searchSpace,
  type Project,
  type SearchHit,
} from "@will-be-done/slices/space";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { ProjectIcon } from "@/components/ui/emoji";
import { mindmapTitle } from "@/components/Mindmap/useCreateMindmap";
import { useFocusStore } from "@/store/focusSlice";
import { useOpenItemPage } from "@/components/ItemPage/useOpenItemPage";
import { selector } from "@/store/builders";
import { onSearchIndexed } from "@/store/searchIndexer";
import { isEditingText } from "@/utils/isEditingText";
import { closeSearch, openSearch, useSearchOpen } from "./searchStore";
import { Sensitive } from "@/components/Sensitive/Sensitive";

const resultLimit = 50;

export function SearchDialog() {
  const isOpen = useSearchOpen((s) => s.isOpen);
  const { spaceId } = useParams({ strict: false });

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // By the physical key too: in layouts like Russian it types ".".
      const isSlash =
        event.key === "/" || (event.code === "Slash" && !event.shiftKey);
      if (
        !isSlash ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.repeat ||
        event.defaultPrevented ||
        document.querySelector('[role="dialog"]')
      ) {
        return;
      }
      if (isEditingText(event.target)) return;

      event.preventDefault();
      openSearch();
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, []);

  return (
    <Dialog
      open={isOpen && spaceId !== undefined}
      onOpenChange={(open) => {
        if (!open) closeSearch();
      }}
    >
      {isOpen && spaceId && <SearchPalette spaceId={spaceId} />}
    </Dialog>
  );
}

const plainTitle = (title: string) =>
  richTextMarkdownToPlainText(title, "title").trim();

const hitId = (hit: SearchHit) => {
  switch (hit.type) {
    case "task":
      return hit.task.id;
    case "note":
      return hit.note.id;
    case "template":
      return hit.template.id;
    case "comment":
      return hit.comment.id;
    case "mindmapNode":
      return hit.node.id;
  }
};

const hitMindmapId = (hit: SearchHit) =>
  hit.type === "mindmapNode"
    ? hit.node.mindmapId
    : hit.type === "comment"
      ? hit.parent.mindmapId
      : undefined;

// Index writes bypass selector reactivity (docs/search.md), so the cached run
// would outlive them; each indexed batch gets a new `indexVersion` key instead.
const searchSpaceAt = selector({
  name: "searchSpaceAt",
  args: { query: v.string(), limit: v.number(), indexVersion: v.number() },
  handler: function* searchSpaceAt({ query, limit }) {
    return yield* searchSpace({ query, limit });
  },
});

function SearchPalette({ spaceId }: { spaceId: string }) {
  const navigate = useNavigate();
  const openItemPage = useOpenItemPage();
  const [query, setQuery] = useState("");
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const deferredQuery = useDeferredValue(query);
  const db = useDB();
  const [indexVersion, setIndexVersion] = useState(0);
  useEffect(
    () => onSearchIndexed(db, () => setIndexVersion((version) => version + 1)),
    [db],
  );
  const { data: hits = [], isPlaceholderData } = useAsyncSelector({
    selector: searchSpaceAt,
    args: { query: deferredQuery, limit: resultLimit, indexVersion },
    placeholderData: (previous) => previous ?? [],
  });
  const mindmapIds = [
    ...new Set(
      hits.flatMap((hit) => {
        const mindmapId = hitMindmapId(hit);
        return mindmapId ? [mindmapId] : [];
      }),
    ),
  ];
  const { data: mindmaps = [] } = useAsyncSelector({
    selector: mindmapsWithTitlesByIds,
    args: { ids: mindmapIds },
    placeholderData: (previous) => previous ?? [],
  });
  const mindmapTitles = new Map(
    mindmaps.map(({ mindmap, title }) => [mindmap.id, mindmapTitle(title)]),
  );
  const projectSectionIds = [
    ...new Set(
      hits.flatMap((hit) => {
        const sectionId = hitSectionId(hit);
        return sectionId ? [sectionId] : [];
      }),
    ),
  ];
  const { data: projects = {} } = useAsyncSelector({
    selector: projectsOfProjectSections,
    args: { projectSectionIds },
    placeholderData: (previous) => previous ?? {},
  });
  const isSearching = deferredQuery.trim() !== "";
  const [selectedId, setSelectedId] = useState("");
  const selected = hits.some((hit) => hitId(hit) === selectedId)
    ? selectedId
    : hits[0] && hitId(hits[0]);
  const canSelect =
    query === deferredQuery && !isPlaceholderData && isSearching;
  // While the next query is pending, keep the last verdict instead of blinking.
  const [wasNothingFound, setWasNothingFound] = useState(false);
  const nothingFound =
    isSearching && hits.length === 0 && (canSelect || wasNothingFound);
  if (nothingFound !== wasNothingFound) setWasNothingFound(nothingFound);

  useLayoutEffect(() => {
    listRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  useEffect(() => {
    useFocusStore.getState().disableFocus();
    return () => useFocusStore.getState().enableFocus();
  }, []);

  const open = (hit: SearchHit) => {
    if (!canSelect) return;
    closeSearch();
    const openTopic = (mindmapId: string, nodeId: string) =>
      void navigate({
        to: "/spaces/$spaceId/mindmaps/$mindmapId",
        params: { spaceId, mindmapId },
        search: { projectId: "inbox", itemId: nodeId },
      });
    switch (hit.type) {
      case "mindmapNode":
        return openTopic(hit.node.mindmapId, hit.node.id);
      case "comment": {
        const { parent } = hit;
        if (parent.type !== "mindmapNode")
          return openItemPage({ id: parent.id, type: parent.type });
        if (parent.mindmapId) openTopic(parent.mindmapId, parent.id);
        return;
      }
      case "task":
        return openItemPage(hit.task);
      case "note":
        return openItemPage(hit.note);
      case "template":
        return openItemPage(hit.template);
    }
  };

  return (
    <DialogContent
      // Anchored to the top so typing only moves its bottom edge.
      className="top-[12vh] z-[10000] translate-y-0 gap-0 overflow-hidden rounded-xl border-dialog-border bg-dialog-bg p-0 shadow-[0_32px_90px_rgba(0,0,0,0.8)] sm:max-w-2xl [&>button]:hidden"
      overlayClassName="z-[10000] bg-black/60 backdrop-blur-sm"
      // Focus goes to the opened result, not back to what had it before.
      onCloseAutoFocus={(e) => e.preventDefault()}
    >
      <DialogTitle className="sr-only">Search</DialogTitle>
      <DialogDescription className="sr-only">
        Search tasks, notes, templates, mindmap topics, and comments.
      </DialogDescription>
      <div
        className="min-w-0"
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            const hit = hits.find((hit) => hitId(hit) === selected);
            if (hit) open(hit);
            return;
          }
          if (!canSelect || hits.length === 0) return;
          const down =
            event.key === "ArrowDown" ||
            (event.ctrlKey && ["j", "n"].includes(event.key));
          const up =
            event.key === "ArrowUp" ||
            (event.ctrlKey && ["k", "p"].includes(event.key));
          if (!down && !up && event.key !== "Home" && event.key !== "End")
            return;
          event.preventDefault();
          const at = hits.findIndex((hit) => hitId(hit) === selected);
          const next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? hits.length - 1
                : (at + (down ? 1 : -1) + hits.length) % hits.length;
          setSelectedId(hitId(hits[next]!));
        }}
      >
        <div className="flex items-center gap-3 px-4">
          <Search className="h-4 w-4 shrink-0 text-content-tinted" />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            role="combobox"
            aria-label="Search tasks, notes, topics, and comments"
            aria-autocomplete="list"
            aria-expanded={isSearching}
            aria-controls={listId}
            aria-activedescendant={
              isSearching && selected ? `${listId}-${selected}` : undefined
            }
            autoComplete="off"
            placeholder="Search tasks, notes, topics, and comments..."
            className="h-13 w-full bg-transparent text-[15px] text-content outline-none placeholder:text-content-tinted/60"
          />
        </div>
        {isSearching && (
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label="Search results"
            aria-busy={!canSelect}
            className="max-h-[min(60vh,480px)] scroll-py-1.5 overflow-y-auto overscroll-contain border-t border-white/10 p-1.5"
          >
            {nothingFound && (
              <div className="px-3 py-8 text-center text-sm text-content-tinted">
                Nothing found
              </div>
            )}
            {hits.map((hit) => (
              <div
                key={hitId(hit)}
                id={`${listId}-${hitId(hit)}`}
                role="option"
                aria-selected={hitId(hit) === selected}
                aria-disabled={!canSelect}
                data-selected={hitId(hit) === selected}
                data-search-hit={hit.type}
                onPointerMove={() => {
                  if (canSelect) setSelectedId(hitId(hit));
                }}
                onClick={() => open(hit)}
                className="group flex cursor-pointer items-start gap-3 rounded-lg px-3 py-2 text-sm text-calendar-day data-[selected=true]:bg-panel-tinted data-[selected=true]:text-content"
              >
                <HitRow
                  hit={hit}
                  query={deferredQuery}
                  project={projects[hitSectionId(hit) ?? ""]}
                  mindmapTitle={mindmapTitles.get(hitMindmapId(hit) ?? "")}
                />
              </div>
            ))}
          </div>
        )}
        <div className="hidden items-center gap-4 border-t border-white/10 px-4 py-2 text-[11px] text-content-tinted sm:flex">
          <span className="flex items-center gap-1.5">
            <Keycap>↑</Keycap>
            <Keycap>↓</Keycap>
            navigate
          </span>
          <span className="flex items-center gap-1.5">
            <Keycap>
              <CornerDownLeft className="h-2.5 w-2.5" />
            </Keycap>
            open
          </span>
          <span className="flex items-center gap-1.5">
            <Keycap>esc</Keycap>
            close
          </span>
        </div>
      </div>
    </DialogContent>
  );
}

const hitSectionId = (hit: SearchHit) =>
  hit.type === "task"
    ? hit.task.projectSectionId
    : hit.type === "note"
      ? hit.note.projectSectionId
      : hit.type === "template"
        ? hit.template.projectSectionId
        : undefined;

const hitText = (hit: SearchHit) => {
  switch (hit.type) {
    case "task":
      return plainTitle(hit.task.title);
    case "note":
      return plainTitle(hit.note.title);
    case "template":
      return plainTitle(hit.template.title);
    case "comment":
      return richTextMarkdownToPlainText(hit.comment.content, "content")
        .replace(/\s+/g, " ")
        .trim();
    case "mindmapNode":
      return plainTitle(hit.node.title);
  }
};

const hitSensitive = (hit: SearchHit) => {
  switch (hit.type) {
    case "task":
      return hit.task.sensitive;
    case "note":
      return hit.note.sensitive;
    case "template":
      return hit.template.sensitive;
    case "comment":
      return hit.parent.sensitive;
    case "mindmapNode":
      return hit.node.sensitive;
  }
};

function Keycap({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded border border-white/12 bg-white/[0.055] px-1 font-sans text-[10px] leading-none text-content-tinted">
      {children}
    </kbd>
  );
}

function HitRow({
  hit,
  query,
  project,
  mindmapTitle,
}: {
  hit: SearchHit;
  query: string;
  project: Project | undefined;
  mindmapTitle: string | undefined;
}) {
  const iconClass = "mt-0.5 h-4 w-4 shrink-0 text-content-tinted";
  const done = hit.type === "task" && hit.task.state === "done";
  const icon =
    hit.type === "mindmapNode" ? (
      <Network className={iconClass} />
    ) : hit.type === "comment" ? (
      <MessageSquare className={iconClass} />
    ) : hit.type === "template" ? (
      <Repeat className={iconClass} />
    ) : hit.type === "note" ? (
      <StickyNote className={iconClass} />
    ) : done ? (
      <CircleCheck className={iconClass} />
    ) : (
      <Circle className={iconClass} />
    );

  return (
    <>
      {icon}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <Sensitive
          id={hitId(hit)}
          sensitive={hitSensitive(hit)}
          className="truncate"
        >
          <Title
            text={hitText(hit)}
            query={query}
            fallback={
              hit.type === "mindmapNode" ? "Untitled topic" : "Untitled"
            }
            done={done}
          />
        </Sensitive>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-content-tinted">
          {hit.type === "comment" ? (
            <span className="truncate">
              on{" "}
              {hit.parent.sensitive
                ? "a private item"
                : plainTitle(hit.parent.title) || "Untitled"}
              {mindmapTitle && ` · ${mindmapTitle}`}
            </span>
          ) : hit.type === "mindmapNode" ? (
            <>
              <Network className="h-3 w-3 shrink-0" />
              <span className="truncate">{mindmapTitle}</span>
            </>
          ) : (
            project && (
              <>
                <span className="shrink-0 text-[11px] leading-none">
                  <ProjectIcon icon={project.icon} />
                </span>
                <span className="truncate">{project.title}</span>
              </>
            )
          )}
        </span>
      </div>
    </>
  );
}

function Title({
  text,
  query,
  fallback,
  done,
}: {
  text: string;
  query: string;
  fallback: string;
  done: boolean;
}) {
  let offset = 0;
  const segments = searchHighlights(text, query).map((segment) => {
    const start = offset;
    offset += segment.text.length;
    return { ...segment, start };
  });
  return (
    <span
      className={
        done
          ? "truncate text-content-tinted line-through decoration-content-tinted/60"
          : "truncate"
      }
    >
      {text
        ? segments.map((segment) =>
            segment.match ? (
              <strong
                key={segment.start}
                className="font-semibold text-content"
              >
                {segment.text}
              </strong>
            ) : (
              segment.text
            ),
          )
        : fallback}
    </span>
  );
}
