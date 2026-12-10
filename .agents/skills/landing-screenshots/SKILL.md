---
name: landing-screenshots
description: Regenerate the README and landing-site screenshots from the demo app. Builds the demo, captures every page with Playwright (preset backgrounds, trimmed task lists, details panels), composes the desktop window, iPhone and quick-add mockups, compresses with pngquant, and replaces the files in apps/landing. Use when asked to refresh, retake, or update landing or README screenshots.
---

# Landing Screenshots

The scripts are in `scripts/`:
- `shots.cjs` captures the pages.
- `compose.sh` sizes the captures and builds the mockups.
- `publish.sh` compresses and installs them.

Every step writes to one scratch directory, called `$OUT` below. Keep it outside the repo.

## 0. Tools: check first, ask before installing

| Tool | Check | Notes |
| --- | --- | --- |
| deps | `ls node_modules` | Fresh worktrees have none: `pnpm install --frozen-lockfile`. |
| Playwright Chromium | `ls ~/.cache/ms-playwright` | `apps/web` depends on `playwright`. If missing: `pnpm -C apps/web exec playwright install chromium`. |
| ImageMagick 7 | `magick -version` | Used for all compositing. |
| pngquant | `command -v pngquant` | Installing it needs sudo (`pacman -S pngquant`). Get the password with `request_secret` (`delivery: "file"`) and run `sudo -S`. |

TinyPNG needs an API key and has no CLI. pngquant does the same lossy palette compression offline. Ask the user which they want. Last time they chose pngquant.

## 1. Find what is used and on which page

Old screenshots can come from different app versions, so check what each one shows before replacing it:

```sh
grep -noE '[^"( ]*\.(png|jpe?g|webp)' README.md
grep -rnoE "[^\"'( ]*\.(png|jpe?g|webp)" apps/landing/src/pages apps/landing/src/layouts
```

Release-note `.webp` files are history; never touch them. Several files in `src/assets` and `public` are not referenced anywhere (`bad_day.png`, `week.png`, `assets/project.png`, `repeatable-tasks.png`, `screen2.png`, `today-mobile.png`, `today-project.png`). Leave them alone.

| File | Page / content | Capture (CSS px @ DPR) |
| --- | --- | --- |
| `assets/timeline.png` | timeline, trimmed, one task focused | 1452x996 @2 |
| `public/screen.png` | OG image (`Layout.astro`), timeline | 1721x980 @2, resized to 3442x1960 |
| `assets/week2.png` | timeline day columns, no nav | clip 1259x725 @2 |
| `assets/bad_day2.png` | last week's timeline, which has done tasks | clip 894x654 @2 |
| `public/today.png` | today page with sidebar | 1452x996 @2 |
| `public/project.png` | Product Development project, trimmed | 1452x996 @2 |
| `assets/project2.png` | same project, sidebar collapsed | 1209x693 @2 |
| `assets/punishment.png` | cards with a yellow missed-date marker | clip 813x308 @2 |
| `assets/mindmap.png` | "Q2 launch" mindmap with a task's details panel | 1400x942 @2, resized to 2000x1346 |
| `assets/calendar-week.png`, `calendar.png` | calendar week view with an event's details panel | 1400x1003 / 1400x1002 @2, resized to 2000 wide |
| `assets/desktop.png` | today page in a macOS window over a wallpaper | 1200x799 @2, composed to 2604x1748 |
| `assets/quick-add-full.png`, `quick-add.png` | desktop quick-add popup over a wallpaper, plus a crop | 500x160 @2, composed |
| `assets/phone.png` | mobile today page in an iPhone frame | 393x852 @3, composed to 1284x2778 |
| `assets/mobile.png` | README only: two phones (today, Finance project trimmed to 2 per section) | `phone` + `phone-project`, composed to 1920x1920 |

The README uses only local files: `timeline`, `calendar-week`, `mindmap`, `mobile` from `apps/landing/src/assets`, and `public/project.png` and `public/today.png` in its Screenshots table.

Before finishing, grep the README for `user-attachments`. Any image hosted on GitHub never updates with the landing files:
1. Download it: `curl -sL -o x https://github.com/user-attachments/assets/<id>`. These URLs are public.
2. See which page it shows.
3. Point it at the matching local file, or add a capture for it as was done for `mobile.png`. You cannot upload to `user-attachments`.

The homepage carousel sizes every slide from `timeline.png` through an invisible `<img>`, so keep that file's aspect ratio. Every other file keeps its old pixel size, so no page code needs to change.

## 2. Build and serve the demo

Use a production build, not `pnpm run:demo`:
- The dev server shows the `[DEV] Generate Test Data` / `Load Demo Data` buttons and the HDB devtools badge.
- It also takes 20 s or more to first paint.

The production build has neither. `lib.cjs` still hides them as a fallback.

```sh
VITE_DEMO_MODE=true pnpm -C apps/web exec vite build --outDir "$OUT/dist"
pnpm -C apps/web exec vite preview --outDir "$OUT/dist" --port 5791 --strictPort   # run in background
```

Port 5791 avoids other worktrees' dev servers; override it with `BASE_URL`. Stop the preview by its task ID or captured PID, never by name (see AGENTS.md).

## 3. Capture, compose, publish

```sh
S=.agents/skills/landing-screenshots/scripts
node $S/shots.cjs "$OUT"                    # or: node $S/shots.cjs "$OUT" timeline,project
bash $S/compose.sh "$OUT"
bash $S/publish.sh "$OUT"                   # or name the files: publish.sh "$OUT" timeline week2
```

Read the results before publishing (`magick montage -label '%f' "$OUT"/out/*.png -tile 5x -geometry 520x380+4+4 sheet.png`), and compare each one with the file it replaces.

## Decisions (ask the user if they want to change them)

- **Backgrounds:** use only *Majestic mountain peak* (`mmcSaJrRuCM`) or *A large ocean wave crests and breaks* (`vYc1k5x_f7I`), mixed for variety:
  - mountain: timeline, today, calendar-week, desktop, phone and the quick-add wallpaper;
  - ocean: project, mindmap, calendar, the Finance phone and the desktop wallpaper.
  
  The mockup wallpapers come from `apps/web/public/backgrounds/<id>.webp`.
- **Few tasks, so the background shows:**
  - timeline: 1–5 per day (`TIMELINE_KEEP`);
  - project: up to 6 per section (`PROJECT_KEEP`).
- **Compression:** pngquant `--quality=85-98 --speed 1 --strip`. That is about 39.5 dB PSNR, with no visible difference. Photo backgrounds make the PNGs larger than the old dark ones (`timeline.png` is about 1.4 MB). If size matters, suggest WebP; it needs the imports changed.

## Traps that cost time

- **`networkidle` fires while "Loading space" still shows.** `go()` waits for that text to disappear. A blank navy frame means you captured too early.
- **Each capture is a fresh browser context,** so demo data reseeds. That is why every timeline or project shot repeats its trim.
- **Trim with real actions, not CSS.** Hiding cards leaves wrong counts: the day badges and the sidebar's "2 | 80". `trimColumns` shift-selects the extra cards in each column and presses `R` (unschedule) on days or `D` (delete) in sections. Deleting shows an undo toast; reloading the page removes it. Trimming also scrolls the timeline, so reload before capturing. The day minimap's bars are not recounted.
- **Clicking a task can scroll the timeline to another week** if that text exists elsewhere. Click a task you know is on the current week.
- **The background picker keeps a focus ring** after Escape. `settle()` blurs the active element and moves the mouse aside. The same applies to hover toolbars ("…") on cards.
- **Project pages have no "Change background" button.** Their picker sits behind `Customize project` (the palette icon).
- **The mindmap details panel starts collapsed:** click `Show item details` after focusing a node. The calendar opens details when you click an event.
- **Quick-add popup (`/popup`):**
  - It reads the space from `localStorage.space_id`, so open a space first or set it.
  - Without a server it shows "Failed to initialize" or "No space selected". The script replaces that line with the idle "Press Enter to add" hint.
  - The Electron window is 500x160, frameless and transparent. The rounded corners, border and shadow are added in `compose.sh`.
- **Desktop window:**
  - Adding `is-desktop-app is-macos` to `<html>` makes the nav leave room for the traffic lights. The lights themselves are drawn in `compose.sh`.
  - ImageMagick `-shadow 60x40` grows the layer by 80px per side. Place the shadow and the window with explicit offsets; centering the merged layer pushed the window against the top edge.
- **iPhone frame:**
  - The committed `phone.png` is a composite, so it can't be used as the frame again. `assets/iphone-frame.png` is the original frame (old app screen inside) and is the only input `compose.sh` uses.
  - Screen rect: x 73–1211, y 152–2627, radius about 170. The app starts at y 289, under the status bar.
  - A browser capture has no safe area, so the 137px status strip is filled by stretching the capture's top 20 rows and blurring them. A single stretched row made visible vertical streaks over the ocean photo. The frame's status text, recoloured dark (`STATUS_COLOR`), and the dynamic island are pasted back on top.
  - If you change backgrounds, check the status bar contrast.
- **Dates move.** The demo seeds relative to today, and the click targets ("Set up staging environment", "Record product demo vid", "Audit accessibility on form inputs", "Implement JWT refresh") are demo titles. If a shot fails, look at a raw capture and pick another visible title. `bad_day2` uses last week's Monday.
- **`publish.sh` maps `project`, `today` and `screen` to `public/`.** `src/assets/project.png` exists but is unused.

## Finish

- Check `git status`: only the intended images change, plus the README if its image list changed.
- Don't build or deploy the landing site; file names and sizes are unchanged.
- Report what each image now shows and any size changes.
