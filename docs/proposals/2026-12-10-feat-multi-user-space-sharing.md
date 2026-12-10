# Guest view: a public read-only link to a space

**Problem.** Sharing a space needs an account and an invite. People want to show a space to someone who hasn't signed up and shouldn't need to.

**Scope.** One read-only link per space that opens the space live in the browser without an account. Out of scope: guest editing, comments, several links per space, expiring links, password-protected links, guest access through the v1 API, and per-project sharing.

## Decisions

- **Owners and admins turn it on** in Settings → Members. They already manage who sees the space.
- **One link per space, in a new main-DB table `space_public_links`** (keyed by space ID, with the token hash and the token). The token is kept, as with invites, so managers can copy the link again.
- **Turning it off deletes the row; "Make a new link" replaces the token.** Either way the old link stops at once. There is no separate revoke.
- **The link is `/shared#token=…`.** The token stays in the fragment, like invites, so it is never in server logs or `Referer`.
- **The token works in three places only:** sync routes, the WebSocket wake-up, and attachment downloads, for that one space and read-only (header `x-share-token`). Everything else ignores it, so it can't reach user DBs, tRPC, or v1 writes.
- **Guests use normal sync**, with empty uploads and their own session identity (`guest:<token hash>`). Reusing sync gives them live updates and an offline copy without a second interface.
- **Guests never receive `member_profiles`, `external_calendars`, or `external_events`.** Those rows are members' emails and personal calendars. The server drops them from the guest's download; the guest's cursor skips past them, which is safe because a guest never uploads. With no profiles, "Created by" is hidden.
- **The guest app is the member app in read-only mode.** Same pages, the existing read-only guard. Settings and the space switcher are hidden, and a "Sign in" link takes their place.
- **A member who opens the link gets their own copy**, not the guest view.
- **Shared pages carry `noindex`.**
- **Abuse limits:** the existing global per-IP limit, plus a new `spacePublicLinkOpen` limit on resolving a link.
- **A revoked guest keeps the copy already in their browser**, as removed members do. Local-first can't take it back.

## Open questions

1. Guests see "Add task" and other edit controls that only show a "view only" message, as viewers do today. Hide edit controls for viewers and guests in this change, or leave that for later?
2. When a link is turned off, a guest who already has the space open sees "sync interrupted" and keeps stale data. Should they instead be sent to the "This link doesn't work" page on the next failed sync?
3. Is one link per space enough, or do people need several links (for example, one per audience, revocable separately)?
4. Should there be a per-link limit on guest sync, so one popular link can't load the server, or is the per-IP limit enough?

## Surfaces

- **Entry points:** every space view works for guests through the shared read-only guard; Settings redirects guests away.
- **Reverse:** the switch turns the link off; "Make a new link" replaces it.
- **Surfaces:** web, and desktop (same web app). v1 API: not exposed; guests read through sync.
- **Offline and sync:** guest sync filter, documented in `docs/sync.md`; guests reopen a link they have opened before while offline.
- **Docs:** `docs/sharing.md`, `docs/sync.md`, and the public features page.
