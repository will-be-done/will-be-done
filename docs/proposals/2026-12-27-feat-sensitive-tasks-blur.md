# Sensitive tasks and blurred emails

## Problem

Screen sharing, streaming, or working in public shows every task title and
the account email. Users want to mark some tasks as sensitive so they stay
blurred until clicked, and want emails blurred everywhere they appear.

## Scope

- A `sensitive` flag on Tasks, TaskTemplates (inherited by generated Tasks)
  and Notes, set and cleared from the item menu, the details panel, and
  Shift+H in lists, also on a selection. Task-note conversion keeps it.
- A sensitive item renders its title, description, and checklist blurred in
  every view: project, daily, stash, calendar, mindmap nodes, item page,
  details panel, search results. A click reveals it.
- Emails shown in the web/desktop app are blurred with the same click to
  reveal: account settings, the verification reminder, members and invites,
  creator and comment author labels, the invite page.
- v1 API: `sensitive` on task, template and note reads and writes. MCP:
  `create_tasks` and `update_tasks` set it and task lines show it; MCP has no
  note or template writes, so it stops there.

Out of scope: mindmap topics, encryption or hiding content from
the server or from other members, a global "blur everything" mode.

## Decisions

- Field `sensitive: v.optional(v.boolean())`, absent means false: existing
  rows stay valid with no migration.
- Sync version bumps to 16: a v15 client would drop the field when it writes
  a Task.
- Reveal state is local and in memory, per item, never synced: blur is about
  who is looking at this screen.
- One `Blurred` component (CSS `blur` + `select-none`, click to reveal) used
  for both task text and emails, so both behave the same.
- Editing a sensitive title requires revealing it first; the first click
  reveals, it does not enter edit mode.
- A revealed item stays revealed until reload (user's call).
- Blur applies in the details panel and item page too.
- Shift+H in lists; the mindmap keeps Shift+H for extending the selection.

## Surfaces

Entry points (all task views, menu, shortcut, selection), web + desktop, v1
API, reverse state (unmark), sync (new field, version bump), public docs
(short mention in the tasks feature section).
