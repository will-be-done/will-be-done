import { useEffect } from "react";
import { asyncDispatch, execAsync } from "@will-be-done/hyperdb";
import { useAsyncSelector, useDB } from "@will-be-done/hyperdb/react";
import {
  presetBackgroundIdsInUse,
  presetBackgrounds,
  setDefaultBackgrounds,
} from "@will-be-done/slices/space";
import { isDemoMode } from "@/lib/demoMode";
import { trpcClient } from "@/lib/trpc";
import {
  clearDefaultBackgroundsRequest,
  hasDefaultBackgroundsRequest,
} from "./defaultBackgrounds.ts";
import { presetUrl } from "./presetBackgrounds.ts";

// The request stays until the defaults are stored, so a reload retries;
// setDefaultBackgrounds skips surfaces that already have a background.
export const useDefaultBackgrounds = (dbId: string) => {
  const db = useDB();

  useEffect(() => {
    if (!hasDefaultBackgroundsRequest(dbId)) return;
    void (async () => {
      const daily = isDemoMode()
        ? null
        : await trpcClient.dailyBackground.query().catch(() => null);
      await asyncDispatch(
        db,
        setDefaultBackgrounds({ timelineDaily: daily !== null }),
      );
      await execAsync(db.waitForPersistence());
      clearDefaultBackgroundsRequest(dbId);
    })().catch((error: unknown) => {
      console.error("Couldn't set default backgrounds", error);
    });
  }, [db, dbId]);
};

// The service worker caches a preset only once it is requested, so request
// the ones this space shows while online; they then work offline.
export const usePresetBackgroundsOffline = () => {
  const ids =
    useAsyncSelector({ selector: presetBackgroundIdsInUse, args: {} }).data ??
    [];
  const key = ids.join(",");

  useEffect(() => {
    for (const id of key ? key.split(",") : []) {
      const preset = presetBackgrounds.find((preset) => preset.id === id);
      if (!preset) continue;
      void fetch(presetUrl(preset)).catch(() => {
        // Offline: the next load tries again.
      });
    }
  }, [key]);
};
