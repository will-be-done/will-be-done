import { lazy, Suspense, type ComponentProps } from "react";
import { loadRichTextEditor } from "./loadRichTextEditor";
import { RichTextView } from "./RichTextView";

export type { RichTextEditorHandle, RichTextExitKey } from "./RichTextEditor";

const Editor = lazy(() =>
  loadRichTextEditor().then(({ RichTextEditor }) => ({
    default: RichTextEditor,
  })),
);

export function RichTextEditor(props: ComponentProps<typeof Editor>) {
  return (
    <Suspense
      fallback={
        props.kind === "title" ? (
          <RichTextView text={props.text} className={props.className} />
        ) : null
      }
    >
      <Editor {...props} />
    </Suspense>
  );
}
