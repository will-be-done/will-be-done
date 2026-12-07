import { defineTable, v, type ExtractSchema } from "@will-be-done/hyperdb";

// The server's one photo of the day, shared by every user. Main DB only.
export const dailyBackgroundTable = defineTable("daily_background", {
  id: v.string(),
  photoId: v.string(),
  // Unsplash `urls.raw`; clients add size params and must keep its `ixid`.
  imageUrl: v.string(),
  color: v.string(),
  authorName: v.string(),
  authorUrl: v.string(),
  photoUrl: v.string(),
  fetchedAt: v.number(),
});

export type DailyBackground = ExtractSchema<typeof dailyBackgroundTable>;
