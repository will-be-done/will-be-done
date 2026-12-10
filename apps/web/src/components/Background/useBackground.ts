import { useMemo, type CSSProperties } from "react";
import { create } from "zustand";
import { useAsyncSelector } from "@will-be-done/hyperdb/react";
import { background } from "@will-be-done/slices/space";

export type Background = NonNullable<ReturnType<typeof useBackground>>;

// The opacity slider previews here while it's dragged and saves on release,
// so one drag doesn't write and sync every step.
export const usePanelOpacityDrafts = create<Record<string, number>>(() => ({}));

// Panels over an image are solid until the background says otherwise.
export const defaultPanelOpacity = 1;

// See-through panels blur the image behind them (see [data-backdrop] in
// index.css); opaque ones skip the cost.
export const panelBackdropFilter = (panelOpacity: number) =>
  panelOpacity < 1 ? "blur(16px) saturate(1.2)" : "none";

// Marks a surface root with a background so the panels on it take the
// background's opacity (see [data-backdrop] in index.css).
export const backdropProps = (current: Background | undefined) =>
  current && {
    "data-backdrop": "",
    style: {
      "--panel-opacity": current.panelOpacity ?? defaultPanelOpacity,
      "--panel-backdrop": panelBackdropFilter(
        current.panelOpacity ?? defaultPanelOpacity,
      ),
    } as CSSProperties,
  };

// Read once per surface and pass the result down: a second subscription to
// the same selector mounted later can miss the update that sets it.
export const useBackground = (parentId: string) => {
  const current = useAsyncSelector({
    selector: background,
    args: { parentId },
  }).data;
  const draft = usePanelOpacityDrafts((drafts) => drafts[parentId]);
  return useMemo(
    () =>
      current && draft !== undefined
        ? { ...current, panelOpacity: draft }
        : current,
    [current, draft],
  );
};
