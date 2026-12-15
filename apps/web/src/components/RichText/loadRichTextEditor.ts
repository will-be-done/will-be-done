// The editor bundles tiptap and ProseMirror, which no page needs to show
// itself, so it loads after startup instead of with the first page.
let loading: Promise<typeof import("./RichTextEditor")> | undefined;

// One promise, so React's `use` can wait on it; a failed load retries.
export const loadRichTextEditor = () =>
  (loading ??= import("./RichTextEditor").catch((error: unknown) => {
    loading = undefined;
    throw error;
  }));

export const preloadRichTextEditor = () => {
  void loadRichTextEditor();
};
