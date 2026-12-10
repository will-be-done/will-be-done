# Daily background photo (timeline and today)

**Problem.** The timeline and today views can show a background, but only a file the user picks. We want a Momentum-style new photo every day.

**Scope.** A "Photo of the day" choice in the timeline background picker. Out of scope: projects and mindmaps, the v1 API, per-user photos, and caching image bytes on our server.

## Decisions

- **Source: Unsplash's random-photo endpoint** (landscape, `content_filter=high`). It has the best wallpaper photos, and one call a day stays far under the demo rate limit.
- **One global photo, refreshed by the server every 24h.** The API key stays on the server and there is one call a day for everyone.
- **The server keeps one row in the main DB** (`daily_background`). Restarts keep the photo and don't spend API calls. An hourly loop refreshes the row once it is 24h old.
- **Enabled by `WBD_UNSPLASH_ACCESS_KEY`.** Without it the row is never filled, the query returns `null`, and the picker hides the choice.
- **The choice is a timeline background link with `attachmentId: "unsplash:daily"` (outside the attachment ID alphabet).** It syncs, keeps panel opacity, and follows last-link-wins with no schema change. Older clients find no attachment and show nothing. Backups keep it. `setBackground` refuses it for any other surface.
- **The client keeps the last photo in IndexedDB** (metadata plus blob, device-wide). It shows that photo at once and while offline for any length of time, and replaces it when the server reports a new one. Stale is fine.
- **Unsplash terms:**
  - The client downloads from the returned `urls.raw` (keeping `ixid`).
  - The server calls `download_location` once when it picks a photo.
  - The "Photo by X on Unsplash" credit with UTM links shows only in the background picker, not on the timeline or Today, to keep the page clean.

## Surfaces

- **Entry points:** the timeline and today views share the `timeline` background, so one picker covers both.
- **Reverse:** Remove, or picking another image, replaces the link.
- **Sync:** existing link sync, nothing new.
- **Desktop:** loads the web app, nothing to change.
- **v1:** the timeline background isn't exposed there.
- **Docs:** `docs/attachments.md`, plus self-hosting env docs.
