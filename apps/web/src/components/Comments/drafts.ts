import {
  richTextDocToMarkdown,
  seedRichTextDoc,
} from "@will-be-done/slices/common";

const textOf = (doc: string | null) =>
  doc ? richTextDocToMarkdown(doc, "content").trim() : "";

// A comment that failed to post returns to its box, ahead of anything typed
// there since, so neither is lost.
export const draftAfterFailedPost = (failed: string, typed: string | null) => {
  const since = textOf(typed);
  if (!since) return failed;
  return seedRichTextDoc(`${textOf(failed)}\n\n${since}`, "content");
};
