# Space Sharing

A space can have many members. This note records where membership lives and
why, because the answer spans the main database, every member's user
database, and the client.

## Where each fact lives

- **Membership and roles** live in the server's main database
  (`space_members`, `space_invites` in
  [apps/api/src/sharing/tables.ts](../apps/api/src/sharing/tables.ts)). They
  are the only authority for access. `getSpaceRole` in
  [databaseAccess.ts](../apps/api/src/services/databaseAccess.ts) is the
  single check used by sync, the WebSocket subscription, tRPC, and the v1 API.
- **A member's list of spaces** is the `spaces` table in that member's own
  user database. The server writes the row (with `role`) when someone joins,
  changes role, leaves, or is removed, and user-database sync carries it to
  their devices. The client reads `role` only to adapt the UI; a forged value
  changes nothing on the server.
- Spaces registered before sharing have only a `dbs` row. Its user becomes the
  owner the first time the space is accessed (`resolveSpaceRole`), so no
  migration pass is needed.

## Names are per member

The space name lives in each member's own `spaces` row, copied from the owner
when they join. A rename changes only the renamer's list. A shared name would
have to move into the space database; until there is a need, it does not.

## Viewers

The server refuses a viewer's sync chunks (`SPACE_READ_ONLY`) and v1 writes.
Sessions with empty uploads still download, so viewers stay current.

The client enforces the same rule locally so a viewer's copy never drifts from
the server: [spaceAccess.ts](../apps/web/src/store/spaceAccess.ts) aborts any
transaction that writes a synced table without the `skip-sync` trait, and the
space skips inbox creation and background upkeep (recurring task generation,
trash purge). Members who can edit produce those rows. Rows that views create
on demand under deterministic IDs, such as empty daily lists, are written with
`skip-sync` instead (`onDemandWriteTarget`), so a viewer can still open them. The role is read before
the space database opens, because its startup writes must respect it.

An editor demoted while holding unsynced edits keeps getting
`SPACE_READ_ONLY` until those edits are discarded; nothing does that
automatically yet.

## Invites and revocation

An invite token is a bearer credential: whoever opens the link joins, once,
within 7 days. The email address only decides where the link is sent and who
sees the invitation in the app. That in-app list requires a verified address
when the server sends email, since otherwise anyone could register an address
they don't own.

Removing a member stops server access immediately. Data already on their
devices stays there; local-first sync cannot take it back.

## Creators

Content rows carry an optional `createdBy` (the accountable user) and
`createdByAgent` (the AI assistant that wrote it for them), set from the
`currentUser` trait when the row is created (see
[traits/currentUser.ts](../apps/slices/src/traits/currentUser.ts)). Rows that
replace another row, such as task-note conversions and template-generated
tasks, keep the original creator. The server does not verify it; members of a
space are trusted collaborators.

Agents are not members: an agent acts with its user's role. Nothing sets
`createdByAgent` yet. The field shipped with `createdBy` so that agent tokens
can be added without another sync version bump.

Rows from before sharing belong to the space owner. The server fills in
`createdBy` once per space when it first opens it
([creatorBackfill.ts](../apps/slices/src/space/creatorBackfill.ts)), so one
writer makes the change and it syncs like any edit. Clients don't backfill:
the first member to open an old shared space would claim all of it, and every
device would upload the same edits.
