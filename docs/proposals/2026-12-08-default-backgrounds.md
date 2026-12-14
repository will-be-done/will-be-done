# Default backgrounds for new spaces and the demo

## Problem

New spaces and the demo start with plain dark surfaces. The background photos sit unused until the user finds the picker.

## Scope

When a space is created (web, desktop, or v1 API), and whenever the demo regenerates its data, set:

- **Timeline:** the photo of the day (`unsplash:daily`) when the server offers it, otherwise _Majestic mountain peak_ (`mmcSaJrRuCM`). The timeline background also covers the date and calendar pages.
- **Inbox project:** _A large ocean wave crests and breaks_ (`vYc1k5x_f7I`).

The demo never fetches the photo of the day, so it always gets the mountain. Its screenshots are unaffected.

Out of scope:

- existing spaces, which never get defaults;
- other projects and mindmaps.

## Decisions

- **Presets are built-in IDs, not uploads.** A background link may name `attachmentId: "preset:<unsplashId>"`, like `unsplash:daily`: no file row, no 0.3–0.5 MB upload per space. The preset list moves from `apps/web` to `apps/slices` so the server can validate the ID; the image files stay in `apps/web/public/backgrounds`.
- **No sync version bump.** The link's columns don't change. A v11 client sees an unknown attachment ID and shows no background, as it did for `unsplash:daily`.
- **One slice action writes the defaults** (`setDefaultBackgrounds({ timelineDaily })`): it sets only surfaces that still have no background. Clients and the server call it; no other code decides what the defaults are.
- **Web: applied once, on the device that created the space.** `handleCreateSpace` and demo regeneration leave a localStorage marker; the space page consumes it on first open. Writing defaults whenever a space looks empty would hit existing spaces on a device that has not synced yet. Daily is decided then, from `trpcClient.dailyBackground.query()`.
- **v1 API: `createSpace` applies them on the server,** right after it creates the space DB, using the server's own daily-photo setting.
- **Backups keep preset links** as they keep `unsplash:daily`; a preset ID the slices don't know is dropped.
- Ships on its own branch.
- **The picker stores preset IDs too,** and existing uploaded presets migrate to them: a one-time, per-replica migration (web and server, at DB load) rewrites each background whose shown file has a preset's upload name, keeping its panel opacity. Derived link IDs make replicas converge; the old file becomes unlisted and the existing 30-day sweep deletes it.
- **v1 API: `backgroundAttachmentId` returns and accepts `preset:<id>`** on projects and mindmaps. No new field; unknown IDs are a 400.

## Surfaces

- Entry points: existing spaces (migration), web/desktop space creation, v1 `createSpace`, demo regeneration, the background picker.
- Reverse state: the existing Remove and the presets in the picker.
- Offline and sync: link rows sync as today; nothing to upload.
- API: `backgroundAttachmentId` read/write on projects and mindmaps; E2E test for `createSpace` defaults.
- Docs: `docs/attachments.md` (backgrounds paragraph), public features page (one line, done).
