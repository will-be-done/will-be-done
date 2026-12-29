import { useAsyncDispatch } from "@will-be-done/hyperdb/react";
import {
  type MindmapNode,
  mindmapNodeType,
  setListItemsSensitive,
  type Note,
  type Task,
  type TaskTemplate,
  updateMindmapNode,
} from "@will-be-done/slices/space";
import { Eye, EyeOff } from "lucide-react";
import { Sensitive } from "@/components/Sensitive/Sensitive";
import { useDetailsVariant } from "./detailsVariant";

export function ItemDetailsLayout({
  item,
  title: titleNode,
  properties,
  checklist: checklistNode,
  description: descriptionNode,
  attachments: attachmentsNode,
  comments,
  actions: actionsNode,
  children,
}: {
  // An item that can be marked sensitive; its content blurs until clicked.
  item?: Task | TaskTemplate | Note | MindmapNode;
  title: React.ReactNode;
  properties: React.ReactNode;
  checklist?: React.ReactNode;
  description: React.ReactNode;
  attachments?: React.ReactNode;
  comments?: React.ReactNode;
  actions: React.ReactNode;
  children?: React.ReactNode;
}) {
  const variant = useDetailsVariant();
  const dispatch = useAsyncDispatch();
  const conceal = (node: React.ReactNode) =>
    item && node ? (
      <Sensitive id={item.id} sensitive={item.sensitive}>
        {node}
      </Sensitive>
    ) : (
      node
    );
  const title = conceal(titleNode);
  const checklist = conceal(checklistNode);
  const description = conceal(descriptionNode);
  const attachments = conceal(attachmentsNode);
  const actions = item ? (
    <>
      {actionsNode}
      <DetailsAction
        icon={
          item.sensitive ? (
            <Eye className="h-3 w-3" />
          ) : (
            <EyeOff className="h-3 w-3" />
          )
        }
        onClick={() => {
          const sensitive = !item.sensitive;
          if (item.type === mindmapNodeType) {
            void dispatch(
              updateMindmapNode({ id: item.id, node: { sensitive } }),
            );
          } else {
            void dispatch(
              setListItemsSensitive({
                listItems: [{ id: item.id, modelType: item.type }],
                sensitive,
              }),
            );
          }
        }}
      >
        {item.sensitive ? "Unmark sensitive" : "Mark sensitive"}
      </DetailsAction>
    </>
  ) : (
    actionsNode
  );

  if (variant === "panel") {
    return (
      <div className="px-3 py-3 space-y-3">
        {title}
        <div className="space-y-2 text-xs">
          {properties}
          {checklist}
          <div className="pt-1">{description}</div>
          {attachments}
          {comments && <div className="pt-1">{comments}</div>}
        </div>
        {actions}
        {children}
      </div>
    );
  }

  // Over a background the content sits on panels for contrast: one card under
  // the main column (and, on phones, under the properties too) is a grid item
  // of its own, so the cells keep their order across breakpoints, and the
  // properties get their own card beside it on wide screens.
  return (
    <div className="grid min-h-full grid-cols-1 lg:grid-cols-[minmax(0,1fr)_19rem] lg:grid-rows-[auto_1fr] in-data-backdrop:isolate in-data-backdrop:min-h-0 in-data-backdrop:p-3 sm:in-data-backdrop:p-4 lg:in-data-backdrop:gap-x-4">
      <div
        aria-hidden
        className="relative -z-10 hidden rounded-xl bg-column-panel shadow-lg col-start-1 row-[1/4] lg:row-[1/3] in-data-backdrop:block"
      />
      <div className="px-5 pt-8 sm:px-10 col-start-1 row-start-1 lg:row-start-1 lg:pt-10">
        <div className="mx-auto w-full max-w-3xl">{title}</div>
      </div>
      <aside className="relative isolate mt-6 border-y border-task-panel-divider px-5 py-5 sm:px-10 col-start-1 row-start-2 lg:col-start-2 lg:row-[1/3] lg:mt-0 lg:border-y-0 lg:border-l lg:px-5 lg:py-6 lg:in-data-backdrop:self-start lg:in-data-backdrop:border-0">
        <div
          aria-hidden
          className="absolute inset-0 -z-10 hidden rounded-xl bg-column-panel shadow-lg lg:in-data-backdrop:block"
        />
        <div className="space-y-0.5 text-[13px]">{properties}</div>
        <div className="mt-4 space-y-0.5 border-t border-task-panel-divider pt-4">
          {actions}
        </div>
      </aside>
      <div className="px-5 pb-16 pt-5 sm:px-10 col-start-1 row-start-3 lg:row-start-2 in-data-backdrop:pb-10">
        <div className="mx-auto w-full max-w-3xl space-y-8">
          {description}
          {checklist && (
            <section>
              <h2 className="mb-1.5 text-xs font-medium text-content-tinted">
                Checklist
              </h2>
              <div className="text-sm">{checklist}</div>
            </section>
          )}
          {attachments && <div className="text-[13px]">{attachments}</div>}
          {comments && (
            <section>
              <h2 className="mb-1.5 text-xs font-medium text-content-tinted">
                Comments
              </h2>
              {comments}
            </section>
          )}
        </div>
      </div>
      {children}
    </div>
  );
}

const actionClass = {
  panel:
    "w-full flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium text-content-tinted border border-border hover:bg-task-panel-hover hover:text-content transition-colors cursor-pointer",
  page: "w-full flex items-center gap-2 rounded-md px-2 py-1.5 -mx-2 text-[13px] text-content-tinted hover:bg-task-panel-hover hover:text-content transition-colors cursor-pointer [&_svg]:h-3.5 [&_svg]:w-3.5",
};

export function DetailsAction({
  icon,
  children,
  onClick,
}: {
  icon: React.ReactNode;
  children: React.ReactNode;
  onClick: () => void;
}) {
  const variant = useDetailsVariant();
  return (
    <button type="button" onClick={onClick} className={actionClass[variant]}>
      {icon}
      {children}
    </button>
  );
}
