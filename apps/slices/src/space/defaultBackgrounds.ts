import { v } from "@will-be-done/hyperdb";
import { action } from "../builders";
import {
  background,
  dailyBackgroundAttachmentId,
  projectBackgroundParentId,
  setBackground,
  timelineBackgroundParentId,
} from "./attachments";
import { presetBackgroundAttachmentId } from "./presetBackgrounds";
import { inboxProjectId } from "./projects";

const timelinePreset = presetBackgroundAttachmentId("mmcSaJrRuCM");
const inboxPreset = presetBackgroundAttachmentId("vYc1k5x_f7I");

// A new space's backgrounds, on the surfaces that still have none.
// timelineDaily: the server offers the photo of the day.
export const setDefaultBackgrounds = action({
  name: "setDefaultBackgrounds",
  args: { timelineDaily: v.boolean() },
  handler: function* setDefaultBackgrounds({ timelineDaily }) {
    const defaults = [
      {
        parentId: timelineBackgroundParentId,
        attachmentId: timelineDaily
          ? dailyBackgroundAttachmentId
          : timelinePreset,
      },
      {
        parentId: projectBackgroundParentId(yield* inboxProjectId({})),
        attachmentId: inboxPreset,
      },
    ];
    for (const { parentId, attachmentId } of defaults) {
      if (yield* background({ parentId })) continue;
      yield* setBackground({ parentId, attachmentId });
    }
  },
});
