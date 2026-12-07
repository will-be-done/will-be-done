import { describe, expect, test } from "bun:test";
import {
  asyncDispatch,
  DB,
  execAsync,
  selectAsync,
} from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import { Effect } from "effect";
import { createAppRouter } from "../appRouter";
import { MainDatabase } from "../db/mainDatabase";
import {
  currentDailyBackground,
  DAILY_BACKGROUND_TTL_MS,
  refreshDailyBackgroundIfStale,
  saveDailyBackground,
} from "./dailyBackground";
import { dailyBackgroundTable } from "./tables";

const photo = (photoId: string, fetchedAt: number) => ({
  id: "current",
  photoId,
  imageUrl: `https://images.unsplash.com/${photoId}?ixid=x`,
  color: "#000000",
  authorName: "A",
  authorUrl: "https://unsplash.com/@a",
  photoUrl: `https://unsplash.com/photos/${photoId}`,
  fetchedAt,
});

describe("daily background", () => {
  test("fetches when missing or a day old, and keeps a fresh photo", async () => {
    const db = new DB(new BptreeInmemDriver());
    await execAsync(db.loadTables([dailyBackgroundTable]));
    let fetches = 0;
    const refresh = (at: number) =>
      Effect.runPromise(
        refreshDailyBackgroundIfStale((now) => {
          fetches += 1;
          return Effect.succeed(photo(`p${fetches}`, now));
        }, at).pipe(Effect.provideService(MainDatabase, db)),
      );
    const current = () =>
      selectAsync(db, { selector: currentDailyBackground, args: {} });

    expect(await refresh(1_000)).toBe(true);
    expect((await current())?.photoId).toBe("p1");

    expect(await refresh(1_000 + DAILY_BACKGROUND_TTL_MS - 1)).toBe(false);
    expect((await current())?.photoId).toBe("p1");

    expect(await refresh(1_000 + DAILY_BACKGROUND_TTL_MS)).toBe(true);
    expect(await current()).toEqual(
      photo("p2", 1_000 + DAILY_BACKGROUND_TTL_MS),
    );
  });

  test("a failed fetch keeps the old photo", async () => {
    const db = new DB(new BptreeInmemDriver());
    await execAsync(db.loadTables([dailyBackgroundTable]));
    const run = (at: number, fail: boolean) =>
      Effect.runPromiseExit(
        refreshDailyBackgroundIfStale(
          (now) =>
            fail
              ? Effect.fail(new Error("down"))
              : Effect.succeed(photo("p1", now)),
          at,
        ).pipe(Effect.provideService(MainDatabase, db)),
      );

    await run(0, false);
    expect((await run(DAILY_BACKGROUND_TTL_MS, true))._tag).toBe("Failure");
    expect(
      (await selectAsync(db, { selector: currentDailyBackground, args: {} }))
        ?.photoId,
    ).toBe("p1");
  });

  test("the query hides a stored photo once the key is removed", async () => {
    const mainDB = new DB(new BptreeInmemDriver());
    await execAsync(mainDB.loadTables([dailyBackgroundTable]));
    await asyncDispatch(mainDB, saveDailyBackground({ row: photo("p1", 0) }));
    const query = (dailyBackgroundEnabled: boolean) =>
      createAppRouter({ mainDB, captchaConfig: null, dailyBackgroundEnabled })
        .createCaller({ user: { id: "u1", email: "u1@example.com" } })
        .dailyBackground();

    expect((await query(true))?.photoId).toBe("p1");
    expect(await query(false)).toBeNull();
  });
});
