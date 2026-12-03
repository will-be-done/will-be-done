import type { CSSProperties } from "react";
import { useAsyncSelector } from "@will-be-done/hyperdb/react";
import { background } from "@will-be-done/slices/space";

export type Background = NonNullable<ReturnType<typeof useBackground>>;

// Panels over an image are solid until the background says otherwise.
export const defaultPanelOpacity = 1;

// Marks a surface root with a background so the panels on it take the
// background's opacity (see [data-backdrop] in index.css).
export const backdropProps = (current: Background | undefined) =>
  current && {
    "data-backdrop": "",
    style: {
      "--panel-opacity": current.panelOpacity ?? defaultPanelOpacity,
    } as CSSProperties,
  };

// Read once per surface and pass the result down: a second subscription to
// the same selector mounted later can miss the update that sets it.
export const useBackground = (parentId: string) =>
  useAsyncSelector({ selector: background, args: { parentId } }).data;
