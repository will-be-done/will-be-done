import { useEffect } from "react";
import { create } from "zustand";
import { isDemoMode } from "@/lib/demoMode";
import { trpcClient } from "@/lib/trpc";

export type DailyPhoto = NonNullable<
  Awaited<ReturnType<typeof trpcClient.dailyBackground.query>>
>;

type Stored = { photo: DailyPhoto; blob: Blob };

// The last photo of the day this device downloaded, shown however old it is,
// so the background survives any time offline. Device-wide, not per space.
const useDailyPhotoStore = create<{
  photo?: DailyPhoto;
  url?: string;
}>(() => ({}));

const DB_NAME = "daily-background";
const STORE = "photo";
const KEY = "current";
const CHECK_INTERVAL_MS = 60 * 60 * 1000;

const request = <T>(run: (store: IDBObjectStore) => IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, "readwrite");
      const req = run(tx.objectStore(STORE));
      tx.oncomplete = () => {
        db.close();
        resolve(req.result);
      };
      tx.onerror = tx.onabort = () => {
        db.close();
        reject(tx.error ?? req.error);
      };
    };
  });

const show = (stored: Stored) => {
  const previous = useDailyPhotoStore.getState().url;
  useDailyPhotoStore.setState({
    photo: stored.photo,
    url: URL.createObjectURL(stored.blob),
  });
  if (previous) URL.revokeObjectURL(previous);
};

// Unsplash serves sizes from `urls.raw`; its `ixid` must stay in the URL.
const sizedUrl = (imageUrl: string) =>
  `${imageUrl}&w=2560&q=80&fm=webp&fit=crop`;

const refresh = async () => {
  const photo = await trpcClient.dailyBackground.query();
  if (!photo) {
    // The server answered that the feature is off, so forget our copy.
    const { url } = useDailyPhotoStore.getState();
    useDailyPhotoStore.setState({ photo: undefined, url: undefined });
    if (url) URL.revokeObjectURL(url);
    await request((store) => store.delete(KEY));
    return;
  }
  if (photo.photoId === useDailyPhotoStore.getState().photo?.photoId) return;
  const response = await fetch(sizedUrl(photo.imageUrl));
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const stored = { photo, blob: await response.blob() };
  // Full storage keeps the old saved copy but still shows the new photo.
  await request((store) => store.put(stored, KEY)).catch((error: unknown) => {
    console.warn("Couldn't save the photo of the day", error);
  });
  show(stored);
};

let loaded: Promise<void> | undefined;
let lastCheckAt = 0;

const loadAndRefresh = () => {
  loaded ??= request<Stored | undefined>((store) => store.get(KEY))
    .then((stored) => {
      if (stored && !useDailyPhotoStore.getState().url) show(stored);
    })
    .catch((error: unknown) => {
      console.error("Couldn't read the photo of the day", error);
    });
  if (isDemoMode() || Date.now() - lastCheckAt < CHECK_INTERVAL_MS) return;
  lastCheckAt = Date.now();
  void loaded.then(refresh).catch((error: unknown) => {
    // Offline or the server is down: keep the photo we have.
    console.warn("Couldn't refresh the photo of the day", error);
  });
};

// Shows the stored photo and checks the server for a newer one, at most
// hourly, while a surface or picker that may show it is mounted.
export const useDailyPhoto = (enabled: boolean) => {
  useEffect(() => {
    if (!enabled) return;
    loadAndRefresh();
    const interval = setInterval(loadAndRefresh, CHECK_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [enabled]);
  return useDailyPhotoStore();
};
