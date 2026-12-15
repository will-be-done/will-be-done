import type { RichTextEditor } from "./RichTextEditor";

// The editor bundles tiptap and ProseMirror, which no page needs to show
// itself, so it loads after startup instead of with the first page.
let loading: Promise<typeof import("./RichTextEditor")> | undefined;
let loaded: typeof RichTextEditor | undefined;

// One promise, so React's `use` can wait on it; a failed load retries.
export const loadRichTextEditor = () =>
  (loading ??= import("./RichTextEditor").then(
    (module) => {
      loaded = module.RichTextEditor;
      return module;
    },
    (error: unknown) => {
      loading = undefined;
      throw error;
    },
  ));

// Set once the code has arrived, so a new editor can mount without suspending.
export const loadedRichTextEditor = () => loaded;

export const preloadRichTextEditor = () => {
  void loadRichTextEditor();
};
