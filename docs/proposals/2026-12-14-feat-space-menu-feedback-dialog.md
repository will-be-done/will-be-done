# Space menu and feedback dialog

## Problem

The sidebar's space block has loose switch-space and settings icons, and users
have no in-app way to report a problem.

## Scope

- One "…" menu in the space block: Change space, Settings, and "Something
  missing?". Guests get only the feedback item; their "Sign in" link
  stays outside the menu.
- The feedback dialog is prefilled with page, browser, user and space IDs, and
  sync state (synced or not, last sync time).
- Cloud: a Send button that emails the message from the server.
- Self-hosted: Open on GitHub (a prefilled issue) and Send by email (mailto).

Out of scope: attachments and screenshots, a v1 API method, storing feedback.

## Decisions

- The server sends feedback when `WBD_FEEDBACK_EMAIL` and the Resend email
  settings are set (`getAuthConfig().feedbackEnabled`). This means "cloud" is
  a capability, not a flag, and the address stays out of the source.
- `sendFeedback` is a protected tRPC mutation, rate-limited to 5 per hour per
  user, with the user's email as reply-to. Guests and demo mode fall back to
  the self-hosted buttons.
- It sends directly, not through the email outbox. A failure shows in the
  dialog for a retry, and nothing needs to survive a restart.
- The self-hosted mailto address is the build-time `VITE_FEEDBACK_EMAIL`. Its
  button is hidden when the variable is unset. Release images take it from
  the `WBD_FEEDBACK_EMAIL` repository variable.

## Surfaces

Web and desktop share the sidebar. The v1 API does not apply. No sync, schema,
or user docs changes.
