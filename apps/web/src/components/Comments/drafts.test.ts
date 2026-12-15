import { describe, expect, test } from "vitest";
import {
  richTextDocToMarkdown,
  seedRichTextDoc,
} from "@will-be-done/slices/common";
import { draftAfterFailedPost } from "./drafts";

const doc = (text: string) => seedRichTextDoc(text, "content");
const text = (draft: string) => richTextDocToMarkdown(draft, "content");

describe("draftAfterFailedPost", () => {
  test("puts the failed draft back in an empty box", () => {
    expect(text(draftAfterFailedPost(doc("failed"), null))).toBe("failed");
    expect(text(draftAfterFailedPost(doc("failed"), doc("  ")))).toBe("failed");
  });

  test("keeps text typed since, after the failed draft", () => {
    expect(
      text(draftAfterFailedPost(doc("failed **one**"), doc("typed since"))),
    ).toBe("failed **one**\n\ntyped since");
  });
});
