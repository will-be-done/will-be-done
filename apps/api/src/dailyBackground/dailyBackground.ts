import {
  type DB,
  asyncDispatch,
  selectAsync,
  selectFrom,
  upsert,
} from "@will-be-done/hyperdb";
import { Clock, Effect, Schema } from "effect";
import { action, selector } from "../builders";
import { MainDatabase } from "../db/mainDatabase";
import { getEnvConfig } from "../env";
import { dailyBackgroundTable, type DailyBackground } from "./tables";

const ROW_ID = "current";
export const DAILY_BACKGROUND_TTL_MS = 24 * 60 * 60 * 1000;
const CHECK_INTERVAL_MS = 60 * 60 * 1000;
const UNSPLASH_API = "https://api.unsplash.com";
// Unsplash asks for these on every link back to it.
const UTM = "utm_source=will_be_done&utm_medium=referral";

export const currentDailyBackground = selector({
  name: "currentDailyBackground",
  args: {},
  handler: function* currentDailyBackground() {
    return yield* selectFrom(dailyBackgroundTable, "byId")
      .where((q) => q.eq("id", ROW_ID))
      .first();
  },
});

// Whether clients are offered a photo of the day, as the tRPC query answers.
export const isDailyBackgroundAvailable = async (mainDB: DB) =>
  Boolean(getEnvConfig().WBD_UNSPLASH_ACCESS_KEY) &&
  (await selectAsync(mainDB, {
    selector: currentDailyBackground,
    args: {},
  })) !== undefined;

export const saveDailyBackground = action({
  name: "saveDailyBackground",
  args: { row: dailyBackgroundTable.v() },
  handler: function* saveDailyBackground({ row }) {
    yield* upsert(dailyBackgroundTable, [row]);
  },
});

const withUtm = (url: string) => `${url}${url.includes("?") ? "&" : "?"}${UTM}`;

const UnsplashPhoto = Schema.Struct({
  id: Schema.String,
  color: Schema.NullOr(Schema.String),
  urls: Schema.Struct({ raw: Schema.String }),
  links: Schema.Struct({
    html: Schema.String,
    download_location: Schema.String,
  }),
  user: Schema.Struct({
    name: Schema.String,
    links: Schema.Struct({ html: Schema.String }),
  }),
});

const unsplashGet = (accessKey: string, url: string) =>
  Effect.tryPromise(async () => {
    const response = await fetch(url, {
      headers: {
        Authorization: `Client-ID ${accessKey}`,
        "Accept-Version": "v1",
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Unsplash HTTP ${response.status}`);
    return (await response.json()) as unknown;
  });

export const fetchUnsplashPhoto = (accessKey: string, now: number) =>
  Effect.gen(function* () {
    const photo = yield* Schema.decodeUnknownEffect(UnsplashPhoto)(
      yield* unsplashGet(
        accessKey,
        `${UNSPLASH_API}/photos/random?orientation=landscape&content_filter=high&query=landscape`,
      ),
    );
    // Unsplash counts this as the photo being used; failing it keeps the photo.
    yield* unsplashGet(accessKey, photo.links.download_location).pipe(
      Effect.ignore,
    );
    return {
      id: ROW_ID,
      photoId: photo.id,
      imageUrl: photo.urls.raw,
      color: photo.color ?? "#1a1a24",
      authorName: photo.user.name,
      authorUrl: withUtm(photo.user.links.html),
      photoUrl: withUtm(photo.links.html),
      fetchedAt: now,
    } satisfies DailyBackground;
  });

export const refreshDailyBackgroundIfStale = (
  fetchPhoto: (now: number) => Effect.Effect<DailyBackground, unknown>,
  at?: number,
) =>
  Effect.gen(function* () {
    const mainDB = yield* MainDatabase;
    const now = at ?? (yield* Clock.currentTimeMillis);
    const row = yield* Effect.promise(() =>
      selectAsync(mainDB, { selector: currentDailyBackground, args: {} }),
    );
    if (row && now - row.fetchedAt < DAILY_BACKGROUND_TTL_MS) return false;
    const next = yield* fetchPhoto(now);
    yield* Effect.promise(() =>
      asyncDispatch(mainDB, saveDailyBackground({ row: next })),
    );
    return true;
  });

// Checks hourly while its scope is open; a failed fetch keeps the old photo.
export const dailyBackgroundLoop = (accessKey: string) =>
  refreshDailyBackgroundIfStale((now) =>
    fetchUnsplashPhoto(accessKey, now),
  ).pipe(
    Effect.catchCause((cause) =>
      Effect.logError("[DailyBackground] Refresh failed", cause),
    ),
    Effect.andThen(Effect.sleep(CHECK_INTERVAL_MS)),
    Effect.forever,
  );
