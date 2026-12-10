// The editor bundles tiptap and ProseMirror, which no page needs to show
// itself, so it loads after startup instead of with the first page.
export const loadRichTextEditor = () => import("./RichTextEditor");

export const preloadRichTextEditor = () => {
  void loadRichTextEditor();
};
