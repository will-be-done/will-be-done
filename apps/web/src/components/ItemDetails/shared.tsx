import { useLayoutEffect, useRef, useState } from "react";
import { format } from "date-fns";
import {
  ArrowUpRight,
  CalendarDays,
  Clock,
  Folder,
  Hash,
  Hourglass,
  UserRound,
} from "lucide-react";
import { authUtils } from "@/lib/auth";
import { useAsyncSelector } from "@will-be-done/hyperdb/react";
import { memberProfiles } from "@will-be-done/slices/space";
import { cn } from "@/lib/utils";
import { DurationInput, TimeInput } from "@/components/Task/TaskTimeInputs";
import { ProjectIcon } from "@/components/ui/emoji";
import {
  RichTextEditor,
  type RichTextEditorHandle,
} from "@/components/RichText/LazyRichTextEditor";
import { RichTextView } from "@/components/RichText/RichTextView";
import { viewTextOffset } from "@/components/RichText/caret";
import { useSavedRichText } from "@/components/RichText/useSavedRichText";
import { useDetailsVariant } from "./detailsVariant";
import { useAttachFiles } from "@/components/Attachments/attachmentFiles";
import type { AttachmentParentType } from "@will-be-done/slices/space";

const titleTextClass = {
  panel: "text-sm font-medium leading-snug",
  page: "text-2xl font-semibold leading-tight tracking-tight",
};

// Editable title

export function EditableTitle({
  icon,
  isEditing,
  title,
  titleDoc,
  titleClassName,
  onSave,
  setIsEditingTitle,
  attachmentParent,
}: {
  icon: React.ReactNode;
  isEditing: boolean;
  title: string;
  titleDoc: string | undefined;
  titleClassName?: string;
  onSave: (titleDoc: string) => void;
  setIsEditingTitle: (v: boolean) => void;
  attachmentParent: { parentType: AttachmentParentType; parentId: string };
}) {
  const attachFiles = useAttachFiles(
    attachmentParent.parentType,
    attachmentParent.parentId,
  );
  const { text, doc, saveDoc } = useSavedRichText(
    title,
    titleDoc,
    "title",
    onSave,
  );
  const [caretOffset, setCaretOffset] = useState<number>();
  const variant = useDetailsVariant();
  return (
    <div
      className={
        variant === "page" ? "flex items-start gap-3" : "flex items-start gap-2"
      }
    >
      <div className={variant === "page" ? "mt-2 shrink-0" : "shrink-0"}>
        {icon}
      </div>
      {isEditing ? (
        <RichTextEditor
          kind="title"
          doc={doc}
          text={text}
          onSave={saveDoc}
          onExit={() => setIsEditingTitle(false)}
          onFocus={() => setCaretOffset(undefined)}
          onBlur={() => setIsEditingTitle(false)}
          required
          autoFocus
          caretOffset={caretOffset}
          placeholder="Untitled"
          ariaLabel="Edit task title"
          attachFiles={attachFiles}
          className={cn(
            titleTextClass[variant],
            titleClassName ?? "text-content",
          )}
        />
      ) : (
        <div
          data-testid="task-title"
          data-disable-task-shortcuts
          className={cn(
            "min-h-5 flex-1 cursor-text rounded-sm focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent",
            titleTextClass[variant],
            titleClassName ?? "text-content",
          )}
          tabIndex={0}
          onClick={(event) => {
            setCaretOffset(viewTextOffset(event));
            setIsEditingTitle(true);
          }}
          onKeyDown={(event) => {
            if (
              event.target === event.currentTarget &&
              (event.key === "Enter" || event.key === " ")
            ) {
              event.preventDefault();
              setIsEditingTitle(true);
            }
          }}
        >
          {text ? (
            <RichTextView text={text} />
          ) : (
            <span className="italic text-content-tinted">Untitled</span>
          )}
        </div>
      )}
    </div>
  );
}

// ─── DetailRow ────────────────────────────────────────────────────────────────

// An editable value fills its column, and its text lines up with plain values.
export const detailValueClass =
  "-mx-1.5 flex w-[calc(100%+0.75rem)] min-w-0 cursor-pointer items-center rounded px-1.5 text-left transition-colors hover:bg-task-panel-hover";

export function DetailRow({
  icon,
  label,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  children: React.ReactNode;
}) {
  const variant = useDetailsVariant();
  if (variant === "page") {
    return (
      <div className="flex min-h-8 items-center gap-2">
        <span className="flex w-[5.5rem] shrink-0 items-center gap-2 text-content-tinted">
          {icon}
          {label}
        </span>
        <div className="min-w-0 flex-1 text-content">{children}</div>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-2">
      <span className="text-content-tinted mt-0.5">{icon}</span>
      <div className="flex-1 min-w-0 flex">
        <span className="text-content-tinted mr-1 shrink-0">{label}: </span>
        <div className="min-w-0 flex-1 text-content">{children}</div>
      </div>
    </div>
  );
}

// Always an editor, so its text, links, and remote edits are live.
export function EditableDescription({
  isEditing,
  content,
  contentDoc,
  onSave,
  setIsEditingDescription,
  attachmentParent,
}: {
  isEditing: boolean;
  content: string;
  contentDoc: string | undefined;
  onSave: (contentDoc: string) => void;
  setIsEditingDescription: (v: boolean) => void;
  attachmentParent: { parentType: AttachmentParentType; parentId: string };
}) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const attachFiles = useAttachFiles(
    attachmentParent.parentType,
    attachmentParent.parentId,
  );
  const editorRef = useRef<RichTextEditorHandle | null>(null);
  const variant = useDetailsVariant();

  // The `e` shortcut asks to edit the description.
  useLayoutEffect(() => {
    if (isEditing && !boxRef.current?.contains(document.activeElement)) {
      editorRef.current?.focusEnd();
    }
  }, [isEditing]);

  return (
    <div
      ref={boxRef}
      data-testid="task-description"
      className={
        variant === "page"
          ? "min-h-24 w-full cursor-text text-[15px] leading-7 text-content [&_[role=toolbar]]:opacity-0 [&_[role=toolbar]]:transition-opacity hover:[&_[role=toolbar]]:opacity-100 focus-within:[&_[role=toolbar]]:opacity-100 [@media(hover:none)]:[&_[role=toolbar]]:opacity-100"
          : "min-h-[94px] w-full cursor-text rounded-md border border-task-panel-ring/30 bg-task-panel-hover/40 px-2 py-1.5 text-xs leading-5 text-content focus-within:ring-1 focus-within:ring-accent"
      }
      onClick={() => editorRef.current?.focusEnd()}
    >
      <RichTextEditor
        ref={editorRef}
        kind="content"
        doc={contentDoc}
        text={content}
        onSave={onSave}
        onFocus={() => setIsEditingDescription(true)}
        onExit={() => {
          setIsEditingDescription(false);
          editorRef.current?.blur();
        }}
        onBlur={() => setIsEditingDescription(false)}
        toolbar
        placeholder="Add a description"
        ariaLabel="Edit task description"
        className="min-h-[56px]"
        attachFiles={attachFiles}
      />
    </div>
  );
}

// ─── CreatedDetailRows ────────────────────────────────────────────────────────

// Profiles sync with the space, so this works offline. Guests never receive
// them, so an empty list hides other members from a public link.
function useCreatorLabel(createdBy: string | undefined) {
  const { data: profiles } = useAsyncSelector({
    selector: memberProfiles,
    args: {},
    defaultValue: [],
  });
  if (!createdBy) return null;
  if (createdBy === authUtils.getUserId()) return "You";
  if (profiles.length === 0) return null;
  return (
    profiles.find((profile) => profile.id === createdBy)?.email ??
    "Unknown member"
  );
}

export function CreatedDetailRows({
  createdAt,
  createdBy,
}: {
  createdAt: number;
  createdBy: string | undefined;
}) {
  const creator = useCreatorLabel(createdBy);
  return (
    <>
      <DetailRow
        icon={<CalendarDays className="h-3 w-3 shrink-0" />}
        label="Created"
      >
        {format(new Date(createdAt), "MMM d, yyyy, h:mm a")}
      </DetailRow>
      {creator && (
        <DetailRow
          icon={<UserRound className="h-3 w-3 shrink-0" />}
          label="Created by"
        >
          <span className="block truncate">{creator}</span>
        </DetailRow>
      )}
    </>
  );
}

// ─── ProjectDetailRow ─────────────────────────────────────────────────────────

export function ProjectDetailRow({
  project,
  onChangeClick,
  onShowClick,
}: {
  project: { id: string; icon: string; title: string };
  onChangeClick: () => void;
  onShowClick: () => void;
}) {
  return (
    <DetailRow icon={<Folder className="h-3 w-3 shrink-0" />} label="Project">
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          title="Change project"
          className={cn(detailValueClass, "mr-0 w-auto")}
          onClick={onChangeClick}
        >
          <span className="truncate">
            <ProjectIcon icon={project.icon} /> {project.title}
          </span>
        </button>
        <button
          type="button"
          title="Show in project"
          aria-label="Show in project"
          className="-my-0.5 shrink-0 cursor-pointer rounded p-0.5 text-content-tinted transition-colors hover:bg-task-panel-hover hover:text-content"
          onClick={onShowClick}
        >
          <ArrowUpRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </DetailRow>
  );
}

// ─── SectionDetailRow ────────────────────────────────────────────────────────

export function SectionDetailRow({
  projectSectionId,
  projectSections,
  onChange,
}: {
  projectSectionId: string;
  projectSections: { id: string; title: string }[];
  onChange: (projectSectionId: string) => void;
}) {
  return (
    <DetailRow icon={<Hash className="h-3 w-3 shrink-0" />} label="Section">
      <select
        value={projectSectionId}
        onChange={(e) => onChange(e.target.value)}
        className={cn(
          detailValueClass,
          "appearance-none bg-transparent text-content [font-size:inherit] focus:outline-none",
        )}
      >
        {projectSections.map((section) => (
          <option
            key={section.id}
            value={section.id}
            className="bg-panel text-content"
          >
            {section.title}
          </option>
        ))}
      </select>
    </DetailRow>
  );
}

// ─── TimeDetailRow ───────────────────────────────────────────────────────────

const pickerValueClass = cn(detailValueClass, "text-[length:inherit]");

export function TimeDetailRow({
  time,
  onChange,
}: {
  time: string | null;
  onChange: (time: string | null) => void;
}) {
  return (
    <DetailRow icon={<Clock className="h-3 w-3 shrink-0" />} label="Time">
      <TimeInput
        time={time}
        onChange={onChange}
        pickOnClick
        className={pickerValueClass}
      />
    </DetailRow>
  );
}

// ─── DurationDetailRow ───────────────────────────────────────────────────────

export function DurationDetailRow({
  durationMinutes,
  onChange,
}: {
  durationMinutes: number | null;
  onChange: (durationMinutes: number | null) => void;
}) {
  return (
    <DetailRow
      icon={<Hourglass className="h-3 w-3 shrink-0" />}
      label="Duration"
    >
      <DurationInput
        durationMinutes={durationMinutes}
        onChange={onChange}
        pickOnClick
        className={pickerValueClass}
      />
    </DetailRow>
  );
}
