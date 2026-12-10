import { v } from "@will-be-done/hyperdb";
import { action } from "../builders";
import {
  background,
  dailyBackgroundAttachmentId,
  setBackground,
  timelineBackgroundParentId,
} from "./attachments";
import { presetBackgroundAttachmentId } from "./presetBackgrounds";

// A new space's timeline background, unless it already has one.
// timelineDaily: the server offers the photo of the day.
export const setDefaultBackgrounds = action({
  name: "setDefaultBackgrounds",
  args: { timelineDaily: v.boolean() },
  handler: function* setDefaultBackgrounds({ timelineDaily }) {
    const parentId = timelineBackgroundParentId;
    if (yield* background({ parentId })) return;
    yield* setBackground({
      parentId,
      attachmentId: timelineDaily
        ? dailyBackgroundAttachmentId
        : presetBackgroundAttachmentId("mmcSaJrRuCM"),
    });
  },
});
