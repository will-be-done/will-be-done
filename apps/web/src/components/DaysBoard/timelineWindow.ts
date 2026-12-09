import { addDays } from "date-fns";
import { getDMY } from "@will-be-done/slices/space";
import { type RenderedDays } from "./useInfiniteDays.ts";
import { externalEventsRange } from "../ExternalEvents/useExternalEvents.ts";

export const OVERSCAN_DAYS = 10;
// Data is queried for whole chunks of days around the rendered ones, so
// scrolling only changes the queries when it crosses a chunk boundary.
export const DATA_CHUNK_DAYS = 7;

// The dates queried for the rendered days. The route loader preloads the same
// dates, so the selectors it warms are the ones the timeline reads.
export const dataWindowDates = (
  startDate: Date,
  rendered: Pick<RenderedDays, "from" | "to">,
) => {
  const chunkStart = Math.floor(rendered.from / DATA_CHUNK_DAYS);
  const chunkEnd = Math.ceil((rendered.to + 1) / DATA_CHUNK_DAYS);
  return Array.from(
    { length: (chunkEnd - chunkStart) * DATA_CHUNK_DAYS },
    (_, i) => addDays(startDate, chunkStart * DATA_CHUNK_DAYS + i),
  );
};

// Day counts decide which days open before their tasks load. They are tiny,
// so they reach further than the data window and are ready when scrolled to.
const COUNTS_MARGIN_DAYS = 28;

// External events load well past the data window, further into the past,
// so days scrolled to already show theirs.
const EVENTS_PAST_DAYS = 120;
const EVENTS_FUTURE_DAYS = 30;

export const eventsRange = (windowDates: Date[]) =>
  externalEventsRange([
    addDays(windowDates[0]!, -EVENTS_PAST_DAYS),
    addDays(windowDates[windowDates.length - 1]!, EVENTS_FUTURE_DAYS),
  ]);

export const countsWindow = (windowDates: Date[]) => ({
  from: getDMY(addDays(windowDates[0]!, -COUNTS_MARGIN_DAYS)),
  to: getDMY(addDays(windowDates[windowDates.length - 1]!, COUNTS_MARGIN_DAYS)),
});
