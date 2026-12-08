import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { addDays, differenceInCalendarDays, format } from "date-fns";
import { getDMY, parseDMY } from "@will-be-done/slices/space";
import { cn } from "@/lib/utils.ts";
import { wheelPixels } from "@/lib/wheel.ts";
import { useCurrentDMY } from "./hooks.tsx";
import { useDayTaskCounts, type DayTaskCounts } from "./useDayTaskCounts.ts";

// A scrollbar over the days around today: a tick per day, as tall as the
// tasks scheduled on it, and a thumb framing the days on screen. The timeline
// itself has no ends: scrolled past the track, the thumb waits at its edge, and
// holding the thumb past an edge keeps scrolling.

const TICK_WIDTH = 2;
const TICK_GAP = 3;
// Track pixels per day: as many days fit as the width allows.
const PITCH = TICK_WIDTH + TICK_GAP;
// Few tasks are planned far ahead, so most of the track is the past.
const FUTURE_SHARE = 1 / 4;
const MAX_TICK_HEIGHT = 20;
// Days with this many tasks or more reach the full height.
const FULL_DAY_TASKS = 10;
const MIN_THUMB_WIDTH = 8;
const CARD_HALF_WIDTH = 96;
// Holding past an edge scrolls this many pixels per frame for each pixel of
// overshoot, within the bounds below.
const HOLD_SPEED = 0.5;
const MIN_HOLD_SPEED = 6;
const MAX_HOLD_SPEED = 80;
const SCROLL_TIMEOUT = 500;
// Peaks, still see-through, behind the ticks and eases out to nothing both
// ways: down to the timeline's bottom edge, which clips anything past it, and
// up into the days.
const SHADE = `linear-gradient(to top, ${(
  [
    [0, 0],
    [20, 10],
    [50, 20],
    [65, 32],
    [55, 45],
    [30, 62],
    [10, 80],
    [0, 100],
  ] as const
)
  .map(
    ([alpha, at]) =>
      `color-mix(in oklab, var(--color-panel-tinted) ${alpha}%, transparent) ${at}%`,
  )
  .join(", ")})`;

type Drag = {
  pointerId: number;
  grabX: number;
  overshoot: number;
  frame: number | null;
};

const noCounts: DayTaskCounts = { todo: 0, done: 0 };

export const TimelineMinimap = ({
  areaRef,
  scrollerRef,
  scrollBy,
  scrollToDay,
  startDate,
  firstVisible,
  lastVisible,
  onJump,
  coveredWidth,
}: {
  // Hovering anywhere in here shows the thumb.
  areaRef: RefObject<HTMLElement | null>;
  scrollerRef: RefObject<HTMLElement | null>;
  scrollBy: (pixels: number) => void;
  scrollToDay: (day: number) => void;
  // Days are offsets from this date.
  startDate: Date;
  firstVisible: number;
  lastVisible: number;
  onJump: (day: number) => void;
  // Scroller pixels hidden under floating panels.
  coveredWidth: number;
}) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [width, setWidth] = useState(0);
  const [hoveredDay, setHoveredDay] = useState<number | null>(null);
  const today = useCurrentDMY();

  const fitDays = Math.max(1, Math.floor(width / PITCH));
  const futureDays = Math.floor((fitDays - 1) * FUTURE_SHARE);
  const pastDays = fitDays - 1 - futureDays;
  const trackDays = pastDays + 1 + futureDays;
  const trackStart =
    differenceInCalendarDays(parseDMY(today), startDate) - pastDays;
  const railWidth = trackDays * PITCH;
  // The rail is centered in the track.
  const inset = (width - railWidth) / 2;
  // Set with the thumb's place, from the days on screen.
  const thumbWidth = useRef(MIN_THUMB_WIDTH);
  const maxThumbLeft = () => Math.max(0, railWidth - thumbWidth.current);

  const dmys = useMemo(
    () =>
      Array.from({ length: trackDays }, (_, i) =>
        getDMY(addDays(parseDMY(today), i - pastDays)),
      ),
    [today, trackDays, pastDays],
  );
  const counts = useDayTaskCounts(dmys[0]!, dmys[dmys.length - 1]!);

  // The screen's edges in fractional days, read from the layout: days differ
  // in width (folded, hidden, opening a week), and the thumb follows every
  // frame rather than every day.
  const view = useRef(() => ({ start: firstVisible, end: lastVisible + 1 }));
  const placeThumb = useRef(() => {});
  // Placing reads the layout, so it waits for the frame: in a commit it would
  // force a layout of every new day, and scroll events come many per frame.
  const placeFrame = useRef<number | null>(null);
  const schedulePlace = useRef(() => {
    if (placeFrame.current !== null) return;
    placeFrame.current = requestAnimationFrame(() => {
      placeFrame.current = null;
      placeThumb.current();
    });
  });
  useEffect(
    () => () => {
      if (placeFrame.current === null) return;
      cancelAnimationFrame(placeFrame.current);
      placeFrame.current = null;
    },
    [],
  );
  useLayoutEffect(() => {
    const dayAtPixel = (row: Element, x: number) => {
      for (const child of row.children) {
        if (!(child instanceof HTMLElement) || !child.dataset.day) continue;
        const end = child.offsetLeft + child.offsetWidth;
        if (x >= end) continue;
        const day = Number(child.dataset.day);
        return x <= child.offsetLeft
          ? day
          : day + (x - child.offsetLeft) / child.offsetWidth;
      }
      return null;
    };
    view.current = () => {
      const scroller = scrollerRef.current;
      const row = scroller?.firstElementChild;
      // Day offsets are from the row, which starts after the left inset's
      // padding, so scrollLeft is already where the uncovered days begin.
      const left = scroller?.scrollLeft ?? 0;
      const right = left + (scroller?.clientWidth ?? 0) - coveredWidth;
      return {
        start: (row && dayAtPixel(row, left)) ?? firstVisible,
        end: (row && dayAtPixel(row, right)) ?? lastVisible + 1,
      };
    };
    placeThumb.current = () => {
      const thumb = thumbRef.current;
      if (!thumb) return;
      const { start, end } = view.current();
      thumbWidth.current = Math.min(
        railWidth,
        Math.max(MIN_THUMB_WIDTH, (end - start) * PITCH),
      );
      const left = (start - trackStart) * PITCH;
      thumb.style.width = `${thumbWidth.current}px`;
      thumb.style.transform = `translateX(${inset + Math.max(0, Math.min(maxThumbLeft(), left))}px)`;
    };
    schedulePlace.current();
  });

  useEffect(() => {
    const area = areaRef.current;
    const scroller = scrollerRef.current;
    const track = trackRef.current;
    if (!area || !scroller || !track) return;

    let timeout: number | undefined;
    const onScroll = () => {
      schedulePlace.current();
      track.setAttribute("data-scrolling", "");
      window.clearTimeout(timeout);
      timeout = window.setTimeout(
        () => track.removeAttribute("data-scrolling"),
        SCROLL_TIMEOUT,
      );
    };
    // A drag fires no pointer events, and a bar left taking the pointer would
    // hide the days under it from drop targeting.
    const setHovering = (hovering: boolean) => {
      track.toggleAttribute("data-hovering", hovering);
      if (!hovering) setHoveredDay(null);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== "touch") setHovering(true);
    };
    const onPointerLeave = () => setHovering(false);
    const onDragStart = () => setHovering(false);
    // The bar lies over the days, which would otherwise not get the wheel.
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      event.preventDefault();
      const [deltaX, deltaY] = wheelPixels(event, scroller);
      scrollBy(deltaX);
      const below = document
        .elementsFromPoint(event.clientX, event.clientY)
        .find((element) => !track.contains(element));
      const list = below?.closest<HTMLElement>(
        '[data-slot="scroll-area-viewport"]',
      );
      if (list && scroller.contains(list)) list.scrollTop += deltaY;
    };
    const resizeObserver = new ResizeObserver(() => {
      setWidth(track.clientWidth);
      schedulePlace.current();
    });

    scroller.addEventListener("scroll", onScroll, { passive: true });
    area.addEventListener("pointermove", onPointerMove);
    area.addEventListener("pointerleave", onPointerLeave);
    window.addEventListener("dragstart", onDragStart, true);
    track.addEventListener("wheel", onWheel, { passive: false });
    // Chrome moves a tap onto a nearby element that handles clicks, and
    // React's listeners live on the root, so the track needs one of its own.
    const onClick = () => {};
    track.addEventListener("click", onClick);
    resizeObserver.observe(track);
    resizeObserver.observe(scroller);
    // A day opening or folding resizes the row without scrolling.
    if (scroller.firstElementChild) {
      resizeObserver.observe(scroller.firstElementChild);
    }
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      area.removeEventListener("pointermove", onPointerMove);
      area.removeEventListener("pointerleave", onPointerLeave);
      window.removeEventListener("dragstart", onDragStart, true);
      track.removeEventListener("wheel", onWheel);
      track.removeEventListener("click", onClick);
      resizeObserver.disconnect();
      window.clearTimeout(timeout);
    };
  }, [areaRef, scrollerRef, scrollBy]);

  // Pointer x from the rail's start.
  const railX = (clientX: number) =>
    clientX - trackRef.current!.getBoundingClientRect().left - inset;
  const indexAt = (x: number) =>
    Math.max(0, Math.min(trackDays - 1, Math.floor(x / PITCH)));

  const hold = () => {
    const drag = dragRef.current;
    // Unmounted mid-hold: no pointer event will end it.
    if (!drag || drag.overshoot === 0 || !trackRef.current) {
      if (drag) drag.frame = null;
      return;
    }

    const speed = Math.min(
      MAX_HOLD_SPEED,
      Math.max(MIN_HOLD_SPEED, Math.abs(drag.overshoot) * HOLD_SPEED),
    );
    scrollBy(Math.sign(drag.overshoot) * speed);
    drag.frame = requestAnimationFrame(hold);
  };

  const endDrag = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (drag?.frame != null) cancelAnimationFrame(drag.frame);
    dragRef.current = null;
    setIsDragging(false);
    // A finger shows the day only while it presses.
    if (e.pointerType === "touch") setHoveredDay(null);
  };

  const startDrag = (pointerId: number, grabX: number) => {
    thumbRef.current?.setPointerCapture(pointerId);
    dragRef.current = { pointerId, grabX, overshoot: 0, frame: null };
    setIsDragging(true);
  };

  const handleThumbPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    startDrag(
      e.pointerId,
      e.clientX - e.currentTarget.getBoundingClientRect().left,
    );
  };

  // Brings fractional day `target` to the screen's start.
  const scrollToPosition = (target: number) => {
    const scroller = scrollerRef.current;
    const day = Math.floor(target);
    const element = scroller?.querySelector<HTMLElement>(`[data-day="${day}"]`);
    if (!scroller || !element) return scrollToDay(day);
    scrollBy(
      element.offsetLeft +
        (target - day) * element.offsetWidth -
        scroller.scrollLeft,
    );
  };

  const handleThumbPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !width) return;

    const left = railX(e.clientX) - drag.grabX;
    const clamped = Math.max(0, Math.min(maxThumbLeft(), left));
    drag.overshoot = left - clamped;

    // Past an edge the hold scrolls on, beyond the track; the thumb only
    // brings the days back once it returns inside.
    const { start, end } = view.current();
    const isPastTrack = start < trackStart || end > trackStart + trackDays;
    if (drag.overshoot === 0 || !isPastTrack) {
      scrollToPosition(trackStart + clamped / PITCH);
    }
    if (drag.overshoot !== 0 && drag.frame === null) {
      drag.frame = requestAnimationFrame(hold);
    }
  };

  // Jumps to the day and takes hold of the thumb there, so the press can
  // drag on.
  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !width) return;
    e.preventDefault();
    const x = railX(e.clientX);
    const index = indexAt(x);
    onJump(trackStart + index);
    setHoveredDay(trackStart + index);
    startDrag(e.pointerId, x - Math.min(maxThumbLeft(), index * PITCH));
  };

  const ticks = useMemo(() => {
    if (!width) return [];
    return dmys.map((dmy, i) => {
      const day = trackStart + i;
      const { todo, done } = counts.get(dmy) ?? noCounts;
      const total = todo + done;
      const height =
        total === 0
          ? 2
          : Math.max(
              4,
              Math.round(
                (Math.min(total, FULL_DAY_TASKS) / FULL_DAY_TASKS) *
                  MAX_TICK_HEIGHT,
              ),
            );
      const isVisible = day >= firstVisible && day <= lastVisible;
      const isToday = dmy === today;

      return (
        <div
          key={dmy}
          data-testid="timeline-minimap-tick"
          data-date={dmy}
          className={cn(
            "absolute bottom-0.5 flex flex-col overflow-hidden rounded-full",
            total === 0 &&
              (isToday
                ? "bg-accent"
                : isVisible
                  ? "bg-content/50"
                  : "bg-content/30"),
          )}
          style={{
            left: inset + i * PITCH + 1,
            width: TICK_WIDTH,
            height,
          }}
        >
          {total > 0 && (
            <>
              <div
                className={cn(
                  "flex-1",
                  isToday
                    ? "bg-accent/50"
                    : isVisible
                      ? "bg-content/45"
                      : "bg-content/30",
                )}
              />
              <div
                className={cn(
                  isToday
                    ? "bg-accent"
                    : isVisible
                      ? "bg-content"
                      : "bg-content/70",
                )}
                style={{ height: Math.round((height * done) / total) }}
              />
            </>
          )}
        </div>
      );
    });
  }, [
    dmys,
    counts,
    width,
    inset,
    trackStart,
    firstVisible,
    lastVisible,
    today,
  ]);

  const hovered =
    hoveredDay === null || !width
      ? null
      : {
          date: addDays(startDate, hoveredDay),
          counts:
            counts.get(getDMY(addDays(startDate, hoveredDay))) ?? noCounts,
          x: Math.max(
            CARD_HALF_WIDTH,
            Math.min(
              width - CARD_HALF_WIDTH,
              inset + (hoveredDay - trackStart + 0.5) * PITCH,
            ),
          ),
        };
  const hoveredTotal = hovered ? hovered.counts.todo + hovered.counts.done : 0;

  return (
    // A pointer aid, like ScrollArea's bars; keys reach days through focus and
    // the day buttons.
    <div
      ref={trackRef}
      aria-hidden
      data-testid="timeline-minimap"
      data-dragging={isDragging || undefined}
      onPointerDown={handleTrackPointerDown}
      onPointerMove={(e) =>
        setHoveredDay(trackStart + indexAt(railX(e.clientX)))
      }
      onPointerLeave={() => setHoveredDay(null)}
      // Clear of the projects panel's divider handles below it. Touch has no
      // hover to reveal it, so there it always takes the pointer, and sits
      // higher, as Chrome moves a touch near the divider's taller handle here.
      className={cn(
        "group/track pointer-events-none absolute inset-x-4 bottom-3.5 pointer-coarse:bottom-5 z-10 h-6 cursor-pointer touch-none select-none",
        "data-hovering:pointer-events-auto data-dragging:pointer-events-auto pointer-coarse:pointer-events-auto",
      )}
    >
      {/* A background image can be as light as the ticks, so they rise out
          of a shade like the other controls' panel fill. */}
      <div
        className="pointer-events-none absolute -inset-x-4 -bottom-3.5 pointer-coarse:-bottom-5 -z-10 hidden h-20 in-data-backdrop:block"
        style={{ background: SHADE }}
      />
      {ticks}

      <div
        ref={thumbRef}
        data-testid="timeline-scrollbar-thumb"
        onPointerDown={handleThumbPointerDown}
        onPointerMove={handleThumbPointerMove}
        onLostPointerCapture={endDrag}
        className={cn(
          "absolute inset-y-0 left-0 cursor-grab rounded-md opacity-0 ring-1 transition-opacity delay-300 duration-150",
          "group-data-hovering/track:opacity-100 group-data-hovering/track:delay-0 group-data-scrolling/track:opacity-100 group-data-scrolling/track:delay-0 group-data-dragging/track:opacity-100 pointer-coarse:opacity-100",
          isDragging
            ? "cursor-grabbing bg-content/15 ring-content/30"
            : "bg-content/10 ring-content/20 hover:bg-content/15 hover:ring-content/30",
        )}
      />

      {hovered && (
        <div
          data-testid="timeline-minimap-card"
          className="pointer-events-none absolute bottom-full mb-2 w-max max-w-48 -translate-x-1/2 rounded-xl bg-popover px-3 py-2 text-content shadow-[0_16px_48px_rgba(0,0,0,0.6)] ring-1 ring-dialog-border"
          style={{ left: hovered.x }}
        >
          <div className="text-[13px] font-medium">
            {format(hovered.date, "EEE, d MMM yyyy")}
          </div>
          <div className="text-xs text-content-tinted">
            {hoveredTotal === 0
              ? "Nothing planned"
              : `${hoveredTotal} planned · ${hovered.counts.done} done`}
          </div>
        </div>
      )}
    </div>
  );
};
