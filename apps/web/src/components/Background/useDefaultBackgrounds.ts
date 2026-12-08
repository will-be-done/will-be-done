import { useEffect } from "react";
import { useAsyncDispatch } from "@will-be-done/hyperdb/react";
import { setDefaultBackgrounds } from "@will-be-done/slices/space";
import { isDemoMode } from "@/lib/demoMode";
import { trpcClient } from "@/lib/trpc";
import { takeDefaultBackgroundsRequest } from "./defaultBackgrounds.ts";

export const useDefaultBackgrounds = (dbId: string) => {
  const dispatch = useAsyncDispatch();

  useEffect(() => {
    if (!takeDefaultBackgroundsRequest(dbId)) return;
    void (async () => {
      const daily = isDemoMode()
        ? null
        : await trpcClient.dailyBackground.query().catch(() => null);
      await dispatch(setDefaultBackgrounds({ timelineDaily: daily !== null }));
    })().catch((error: unknown) => {
      console.error("Couldn't set default backgrounds", error);
    });
  }, [dispatch, dbId]);
};
