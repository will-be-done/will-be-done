# Default backgrounds for new spaces and the demo

## Problem

New spaces and the demo start with plain dark surfaces. The background photos sit unused until the user finds the picker.

## Scope

When a space is created, and whenever the demo regenerates its data, set:

- **Timeline:** the photo of the day (`unsplash:daily`) when the server offers it, otherwise *Majestic mountain peak* (`mmcSaJrRuCM`). The timeline background also covers the date and calendar pages.
- **Inbox project:** *A large ocean wave crests and breaks* (`vYc1k5x_f7I`).

The demo never fetches the photo of the day, so it always gets the mountain. Its screenshots are unaffected.

Out of scope:
- existing spaces, which never get defaults;
- other projects and mindmaps;
- spaces created through the v1 API (open question 2);
- any change to the picker.

## Decisions

- **Defaults are ordinary background links,** written through the existing `setBackground`. Presets upload as real attachments, the same as picking one, so there is no new field, table, sync rule, or API change. "Remove" in the picker keeps working as the way out.
- **Applied once, on the device that created the space.** `handleCreateSpace` records a pending marker. The space page consumes it on first open and sets only the surfaces that still have no background. Writing defaults whenever a space looks empty would hit existing spaces on a device that has not synced yet.
- **Daily support is decided at creation time,** from `trpcClient.dailyBackground.query()`. If that returns a photo, use daily; if it returns null or the device is offline, use the mountain.
- **The demo uses the same marker,** set when `configs.ts` regenerates demo data.

## Open questions

1. Is a real upload per preset (about 0.3–0.5 MB per space) acceptable? The alternative is built-in `preset:<id>` IDs, like `unsplash:daily`: no upload, but a model, backup, v1 API, and sync-version change.
2. Should spaces created through the v1 API get defaults too? This needs server-side attachment writes.
3. Should this ship on its own branch, separate from the screenshot refresh?

## Surfaces

- Entry points: web/desktop space creation, demo regeneration.
- Reverse state: the existing Remove and the presets in the picker.
- Offline and sync: link rows sync as today. Uploads retry through the existing transfer queue.
- Docs: `docs/attachments.md` (defaults paragraph). The public feature docs need a line on backgrounds if they describe defaults.
