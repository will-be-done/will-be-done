import {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { format } from "date-fns";
import { Pencil, Reply, Trash2 } from "lucide-react";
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
import { useStorageReadsAllowed } from "@/components/ItemDetails/storageReads";
import { useCreatorLabel } from "@/components/ItemDetails/useCreatorLabel";
import { useCanEditSpace } from "@/components/spaceRoleContext";

const textClass = {
  panel: "text-xs leading-5 text-content",
  page: "text-[15px] leading-7 text-content",
};

const boxClass = {
  panel:
    "w-full cursor-text rounded-md border border-task-panel-ring/30 bg-task-panel-hover/40 px-2 py-1.5 text-xs leading-5 text-content focus-within:ring-1 focus-within:ring-accent",
  page: "w-full cursor-text rounded-md border border-task-panel-divider px-3 py-2 text-[15px] leading-7 text-content focus-within:ring-1 focus-within:ring-accent",
};

const dateFormat = "MMM d, yyyy, h:mm a";

const isBlank = (doc: string) => !richTextDocToMarkdown(doc, "content").trim();

type Item = { parentType: CommentParentType; parentId: string };

function CommentAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className="cursor-pointer rounded p-0.5 text-content-tinted opacity-0 transition-opacity hover:bg-task-panel-hover hover:text-content focus-visible:opacity-100 group-hover/comment:opacity-100 [@media(hover:none)]:opacity-100"
    >
      {children}
    </button>
  );
}

function CommentRow({
  comment,
  canEdit,
  onReply,
}: {
  comment: Comment;
  canEdit: boolean;
  onReply: () => void;
}) {
  const dispatch = useAsyncDispatch();
  const withUndo = useUndoToast();
  const variant = useDetailsVariant();
  const editorRef = useRef<RichTextEditorHandle | null>(null);
  const author = useCreatorLabel(comment.createdBy);
  const [isEditing, setIsEditing] = useState(false);
  const emptiedRef = useRef(false);
  const { id } = comment;
  const remove = () =>
    void withUndo(() => dispatch(deleteComments({ ids: [id] })));
  // An emptied comment is never saved; leaving it empty deletes it.
  const save = useCallback(
    (contentDoc: string) => {
      emptiedRef.current = isBlank(contentDoc);
      if (emptiedRef.current) return;
      return dispatch(updateComment({ id, comment: { contentDoc } })).then(
        () => undefined,
      );
    },
    [dispatch, id],
  );

  // The editor becomes editable in the same commit; focus it once it is.
  useEffect(() => {
    if (isEditing) editorRef.current?.focusEnd();
  }, [isEditing]);

  return (
    <li data-testid="item-comment" className="group/comment">
      <div className="flex items-start justify-between gap-2 pl-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-[11px] text-content-tinted">
          {author && (
            <span
              data-testid="item-comment-author"
              className="max-w-full truncate font-medium text-content"
            >
              {author}
            </span>
          )}
          <time
            dateTime={new Date(comment.createdAt).toISOString()}
            className="shrink-0"
          >
            {format(comment.createdAt, dateFormat)}
          </time>
          {comment.editedAt !== undefined && (
            <span
              data-testid="item-comment-edited"
              title={`Edited ${format(comment.editedAt, dateFormat)}`}
              className="shrink-0"
            >
              edited
            </span>
          )}
        </div>
        {canEdit && (
          <div className="flex shrink-0 items-center gap-0.5">
            <CommentAction label="Reply to comment" onClick={onReply}>
              <Reply className="h-3 w-3" />
            </CommentAction>
            <CommentAction
              label="Edit comment"
              onClick={() => setIsEditing(true)}
            >
              <Pencil className="h-3 w-3" />
            </CommentAction>
            <CommentAction label="Delete comment" onClick={remove}>
              <Trash2 className="h-3 w-3" />
            </CommentAction>
          </div>
        )}
      </div>
      <div
        data-testid="item-comment-text"
        className={cn(
          "pl-1",
          isEditing && "rounded-md ring-1 ring-accent",
          textClass[variant],
        )}
      >
        <RichTextEditor
          ref={editorRef}
          kind="content"
          doc={comment.contentDoc}
          text={comment.content}
          onSave={save}
          onExit={() => editorRef.current?.blur()}
          onBlur={() => {
            setIsEditing(false);
            if (emptiedRef.current) remove();
          }}
          editable={isEditing}
          ariaLabel="Comment text"
        />
      </div>
    </li>
  );
}

function CommentComposer({
  parentType,
  parentId,
  replyToId,
  onClose,
}: Item & { replyToId?: string; onClose?: () => void }) {
  const dispatch = useAsyncDispatch();
  const variant = useDetailsVariant();
  const editorRef = useRef<RichTextEditorHandle | null>(null);
  const draftRef = useRef<string | null>(null);
  const [isEmpty, setIsEmpty] = useState(true);
  // A new key mounts a fresh editor: empty once a comment is posted, or with
  // the draft put back if posting failed.
  const [draft, setDraft] = useState<{ key: number; doc?: string }>({
    key: 0,
  });
  const isReply = replyToId !== undefined;

  const saveDraft = useCallback((doc: string) => {
    draftRef.current = doc;
    setIsEmpty(isBlank(doc));
  }, []);

  const resetTo = (doc: string | null) => {
    draftRef.current = doc;
    setIsEmpty(!doc);
    setDraft(({ key }) => ({ key: key + 1, ...(doc ? { doc } : {}) }));
  };

  const post = () => {
    editorRef.current?.flush();
    const contentDoc = draftRef.current;
    if (!contentDoc || isBlank(contentDoc)) return;
    resetTo(null);
    onClose?.();
    dispatch(
      createComment({
        parentType,
        parentId,
        contentDoc,
        ...(isReply ? { replyToId } : {}),
      }),
    ).catch((error: unknown) => {
      console.error("Failed to post comment", error);
      resetTo(contentDoc);
    });
  };

  return (
    <div className="space-y-1.5">
      <div
        className={boxClass[variant]}
        onClick={() => editorRef.current?.focusEnd()}
      >
        <RichTextEditor
          key={draft.key}
          ref={editorRef}
          kind="content"
          doc={draft.doc}
          text=""
          onSave={saveDraft}
          onExit={(key) => {
            if (key === "Enter") post();
            else if (isReply && isEmpty) onClose?.();
            else editorRef.current?.blur();
          }}
          autoFocus={isReply}
          placeholder={isReply ? "Reply" : "Add a comment"}
          ariaLabel={isReply ? "New reply" : "New comment"}
          className="min-h-[1.5rem]"
        />
      </div>
      <div className="flex items-center justify-end gap-2">
        <span className="text-[10px] text-content-tinted">Shift+Enter</span>
        {isReply && (
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-md px-2 py-0.5 text-xs text-content-tinted transition-colors hover:bg-task-panel-hover hover:text-content"
          >
            Cancel
          </button>
        )}
        <button
          type="button"
          onClick={post}
          className={cn(
            "cursor-pointer rounded-md border border-border px-2 py-0.5 text-xs font-medium text-content-tinted transition-colors hover:bg-task-panel-hover hover:text-content",
            isEmpty && "opacity-50",
          )}
        >
          {isReply ? "Reply" : "Comment"}
        </button>
      </div>
    </div>
  );
}

function CommentThread({
  comment,
  replies,
  canEdit,
  item,
}: {
  comment: Comment;
  replies: Comment[];
  canEdit: boolean;
  item: Item;
}) {
  const [isReplying, setIsReplying] = useState(false);
  const reply = () => setIsReplying(true);

  return (
    <li data-testid="item-comment-thread" className="space-y-2">
      <ol>
        <CommentRow comment={comment} canEdit={canEdit} onReply={reply} />
      </ol>
      {(replies.length > 0 || isReplying) && (
        <div className="ml-2 space-y-2 border-l border-task-panel-divider pl-3">
          {replies.length > 0 && (
            <ol className="space-y-2">
              {replies.map((replyComment) => (
                <CommentRow
                  key={replyComment.id}
                  comment={replyComment}
                  canEdit={canEdit}
                  onReply={reply}
                />
              ))}
            </ol>
          )}
          {isReplying && (
            <CommentComposer
              {...item}
              replyToId={comment.id}
              onClose={() => setIsReplying(false)}
            />
          )}
        </div>
      )}
    </li>
  );
}

function CommentList({ canEdit, ...item }: Item & { canEdit: boolean }) {
  const comments = useSuspenseSelector({
    selector: itemComments,
    args: item,
  });
  if (comments.length === 0) return null;
  const repliesOf = new Map<string, Comment[]>();
  for (const comment of comments) {
    if (comment.replyToId === undefined) continue;
    const replies = repliesOf.get(comment.replyToId) ?? [];
    replies.push(comment);
    repliesOf.set(comment.replyToId, replies);
  }

  return (
    <ol className="space-y-3">
      {comments
        .filter((comment) => comment.replyToId === undefined)
        .map((comment) => (
          <CommentThread
            key={comment.id}
            comment={comment}
            replies={repliesOf.get(comment.id) ?? []}
            canEdit={canEdit}
            item={item}
          />
        ))}
    </ol>
  );
}

export function ItemComments({ parentType, parentId }: Item) {
  const canEdit = useCanEditSpace();
  // Comments are read from storage, so they load on their own and never hold
  // up the rest of the details.
  const canRead = useStorageReadsAllowed(parentId);

  return (
    <div data-testid="item-comments" className="space-y-3">
      {canRead && (
        <Suspense fallback={null}>
          <CommentList
            parentType={parentType}
            parentId={parentId}
            canEdit={canEdit}
          />
        </Suspense>
      )}
      {canEdit && (
        <CommentComposer
          key={`${parentType}:${parentId}`}
          parentType={parentType}
          parentId={parentId}
        />
      )}
    </div>
  );
}
