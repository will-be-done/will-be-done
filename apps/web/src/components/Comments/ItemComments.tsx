import { useCallback, useRef, useState } from "react";
import { format } from "date-fns";
import { Trash2 } from "lucide-react";
import {
  useAsyncDispatch,
  useSuspenseSelector,
} from "@will-be-done/hyperdb/react";
import { richTextDocToMarkdown } from "@will-be-done/slices/common";
import {
  type Comment,
  type CommentParentType,
  createComment,
  deleteComments,
  itemComments,
  updateComment,
} from "@will-be-done/slices/space";
import { cn } from "@/lib/utils";
import { useUndoToast } from "@/store/undo";
import {
  RichTextEditor,
  type RichTextEditorHandle,
} from "@/components/RichText/LazyRichTextEditor";
import { useDetailsVariant } from "@/components/ItemDetails/detailsVariant";
import { useCreatorLabel } from "@/components/ItemDetails/useCreatorLabel";

const textClass = {
  panel: "text-xs leading-5 text-content",
  page: "text-[15px] leading-7 text-content",
};

const boxClass = {
  panel:
    "w-full cursor-text rounded-md border border-task-panel-ring/30 bg-task-panel-hover/40 px-2 py-1.5 text-xs leading-5 text-content focus-within:ring-1 focus-within:ring-accent",
  page: "w-full cursor-text rounded-md border border-task-panel-divider px-3 py-2 text-[15px] leading-7 text-content focus-within:ring-1 focus-within:ring-accent",
};

function CommentRow({ comment }: { comment: Comment }) {
  const dispatch = useAsyncDispatch();
  const withUndo = useUndoToast();
  const variant = useDetailsVariant();
  const editorRef = useRef<RichTextEditorHandle | null>(null);
  const author = useCreatorLabel(comment.createdBy);
  const { id } = comment;
  const save = useCallback(
    (contentDoc: string) =>
      void dispatch(updateComment({ id, comment: { contentDoc } })),
    [dispatch, id],
  );

  return (
    <li data-testid="item-comment" className="group">
      <div className="flex items-center justify-between gap-2 pl-1">
        <div className="flex min-w-0 items-baseline gap-1.5 text-[11px] text-content-tinted">
          {author && (
            <span
              data-testid="item-comment-author"
              className="truncate font-medium text-content"
            >
              {author}
            </span>
          )}
          <time
            dateTime={new Date(comment.createdAt).toISOString()}
            className="shrink-0"
          >
            {format(comment.createdAt, "MMM d, yyyy, h:mm a")}
          </time>
        </div>
        <button
          type="button"
          title="Delete comment"
          aria-label="Delete comment"
          onClick={() =>
            void withUndo(() => dispatch(deleteComments({ ids: [id] })))
          }
          className="cursor-pointer rounded p-0.5 text-content-tinted opacity-0 transition-opacity hover:bg-task-panel-hover hover:text-content focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <Trash2 className="h-3 w-3" />
        </button>
      </div>
      <div
        className={cn("cursor-text pl-1", textClass[variant])}
        onClick={() => editorRef.current?.focusEnd()}
      >
        <RichTextEditor
          ref={editorRef}
          kind="content"
          doc={comment.contentDoc}
          text={comment.content}
          onSave={save}
          onExit={() => editorRef.current?.blur()}
          required
          ariaLabel="Edit comment"
        />
      </div>
    </li>
  );
}

function CommentComposer({
  parentType,
  parentId,
}: {
  parentType: CommentParentType;
  parentId: string;
}) {
  const dispatch = useAsyncDispatch();
  const variant = useDetailsVariant();
  const editorRef = useRef<RichTextEditorHandle | null>(null);
  const draftRef = useRef<string | null>(null);
  const [isEmpty, setIsEmpty] = useState(true);
  // A new key mounts a fresh, empty editor once a comment is posted.
  const [draftKey, setDraftKey] = useState(0);

  const saveDraft = useCallback((doc: string) => {
    draftRef.current = doc;
    setIsEmpty(!richTextDocToMarkdown(doc, "content").trim());
  }, []);

  const post = () => {
    editorRef.current?.flush();
    const contentDoc = draftRef.current;
    if (!contentDoc || !richTextDocToMarkdown(contentDoc, "content").trim()) {
      return;
    }
    void dispatch(createComment({ parentType, parentId, contentDoc }));
    draftRef.current = null;
    setIsEmpty(true);
    setDraftKey((key) => key + 1);
  };

  return (
    <div className="space-y-1.5">
      <div
        className={boxClass[variant]}
        onClick={() => editorRef.current?.focusEnd()}
      >
        <RichTextEditor
          key={draftKey}
          ref={editorRef}
          kind="content"
          doc={undefined}
          text=""
          onSave={saveDraft}
          onExit={(key) => {
            if (key === "Enter") post();
            else editorRef.current?.blur();
          }}
          placeholder="Add a comment"
          ariaLabel="New comment"
          className="min-h-[1.5rem]"
        />
      </div>
      <div className="flex items-center justify-end gap-2">
        <span className="text-[10px] text-content-tinted">Shift+Enter</span>
        <button
          type="button"
          onClick={post}
          className={cn(
            "cursor-pointer rounded-md border border-border px-2 py-0.5 text-xs font-medium text-content-tinted transition-colors hover:bg-task-panel-hover hover:text-content",
            isEmpty && "opacity-50",
          )}
        >
          Comment
        </button>
      </div>
    </div>
  );
}

export function ItemComments({
  parentType,
  parentId,
}: {
  parentType: CommentParentType;
  parentId: string;
}) {
  const comments = useSuspenseSelector({
    selector: itemComments,
    args: { parentType, parentId },
  });

  return (
    <div data-testid="item-comments" className="space-y-3">
      {comments.length > 0 && (
        <ol className="space-y-3">
          {comments.map((comment) => (
            <CommentRow key={comment.id} comment={comment} />
          ))}
        </ol>
      )}
      <CommentComposer
        key={`${parentType}:${parentId}`}
        parentType={parentType}
        parentId={parentId}
      />
    </div>
  );
}
