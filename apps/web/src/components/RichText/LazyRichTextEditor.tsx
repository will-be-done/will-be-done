import {
  lazy,
  Suspense,
  useCallback,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { loadedRichTextEditor, loadRichTextEditor } from "./loadRichTextEditor";
import type { RichTextEditorHandle } from "./RichTextEditor";
import { RichTextView } from "./RichTextView";

export type { RichTextEditorHandle, RichTextExitKey } from "./RichTextEditor";

const Editor = lazy(() =>
  loadRichTextEditor().then(({ RichTextEditor }) => ({
    default: RichTextEditor,
  })),
);

export function RichTextEditor({
  ref,
  autoFocus,
  ...props
}: ComponentProps<typeof Editor>) {
  const editor = useRef<RichTextEditorHandle | null>(null);
  // Fixed per mount: switching component types would remount the editor.
  const [Component] = useState(() => loadedRichTextEditor() ?? Editor);
  // A focus request made before the editor code arrives is kept and applied
  // through autoFocus once it mounts.
  const [focusRequested, setFocusRequested] = useState(false);
  useImperativeHandle(
    ref,
    () => ({
      focusEnd: () =>
        editor.current ? editor.current.focusEnd() : setFocusRequested(true),
      flush: () => editor.current?.flush(),
      insertText: (text) => editor.current?.insertText(text),
      pickFiles: () => editor.current?.pickFiles(),
      filesInserted: () => editor.current?.filesInserted() ?? Promise.resolve(),
      blur: () => {
        setFocusRequested(false);
        editor.current?.blur();
      },
    }),
    [],
  );
  const wantsFocus = !!autoFocus || focusRequested;
  // role="textbox" keeps global shortcuts from treating keys typed during the
  // load as commands.
  const focusPlaceholder = useCallback((node: HTMLElement | null) => {
    node?.focus({ preventScroll: true });
  }, []);
  const view =
    props.kind === "title" ? (
      <RichTextView text={props.text} className={props.className} />
    ) : null;

  return (
    <Suspense
      fallback={
        wantsFocus ? (
          <span
            ref={focusPlaceholder}
            role="textbox"
            aria-readonly
            tabIndex={-1}
            className="outline-none"
          >
            {view}
          </span>
        ) : (
          view
        )
      }
    >
      <Component {...props} ref={editor} autoFocus={wantsFocus} />
    </Suspense>
  );
}
