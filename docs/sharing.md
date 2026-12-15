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

## Names

The space list must load without opening every space, so the name is not
stored in the space database. Each member's `spaces` row holds a copy, taken
from the owner's when they join. Owners and admins rename through the server
(`renameSpace`), which writes the new name into every member's row. Offline,
a rename changes only the renamer's list until the next rename.

## Viewers

The server refuses a viewer's sync chunks (`SPACE_READ_ONLY`) and v1 writes.
Sessions with empty uploads still download, so viewers stay current.

The client enforces the same rule locally so a viewer's copy never drifts from
the server: [spaceAccess.ts](../apps/web/src/store/spaceAccess.ts) aborts any
transaction that writes a synced table without the `skip-sync` trait, and the
space skips inbox creation and background upkeep (recurring task generation,
trash purge). Members who can edit produce those rows. Rows that views create
on demand under deterministic IDs, such as empty daily lists, are written with
`skip-sync` instead (`onDemandWriteTarget`), so a viewer can still open them.
The role is read before the space database opens, because its startup writes
must respect it. A space not yet in the local list (joined on another device)
opens view-only until sync brings its row; treating it as owned would create
an inbox the server then refuses.

An editor demoted while holding unsynced edits keeps getting
`SPACE_READ_ONLY` until those edits are discarded; nothing does that
automatically yet.

## Invites and revocation

An invite works once, within 7 days, and only for an account with the invited
address. A leaked link helps only someone who can also sign in as that address,
or register it while no account has it. Opening the link counts as proof of
the address, so it does not require a verified one; the in-app list does when the
server sends email, since otherwise anyone could register an address they
don't own and see its invitations. The server keeps the token so managers can
copy the link again from the pending list; session tokens are stored as-is
already, so this gives a database reader nothing new.

Joining claims the invite for that user (`acceptedBy`) and deletes it only
after the space is written to their list, so a join that fails halfway can be
retried with the same link while nobody else can use it. A claimed invite
whose member was removed since is void.

Removing a member stops server access immediately and disconnects their
calendars, whose events would otherwise keep mirroring into the space.
Demoting one to viewer disconnects them too: the server writes those events on
the member's behalf, and a viewer can't write. Data already on their devices
stays there; local-first sync cannot take it back.

Deleting a space keeps its `dbs` row with `deletedAt` set. Without it, any
device that still lists the space would register it again as its owner on the
next access, because that is how spaces created offline are registered.

Deleting or leaving goes through the server, which picks the operation from
the caller's role. Callers send the action the user confirmed (v1 takes it as
`action`, defaulting to delete), and a mismatch is refused, so a role change
in between can't turn a leave into a delete. Offline, the space is only
removed from the local list, as before sharing.

## Public links

A manager can publish a read-only link (`space_public_links`, one row per
space). A guest has no account: the token in the link stands in for one, for
that space only, and only in sync, the WebSocket wake-up, and attachment
downloads ([guests.ts](../apps/api/src/sharing/guests.ts)). One public tRPC
query, `previewPublicLink`, also takes it, to name the space before opening
it. Every other route ignores it, so a token can't reach user databases, other
tRPC procedures, or v1 writes. Turning the link off deletes the row, which locks guests out at once;
making a new link replaces the token. The token travels in the URL fragment,
like invites, so it stays out of server logs.

Guests download the whole space except members' emails and calendar events,
which are personal to members (`guestHiddenTables`). Sync filters them out of
the guest's download stream; a guest never uploads. The client opens a guest
space through the same pages as members, read-only, with the link's token in
place of the session; a member opening a link gets their own copy instead.
A guest's local copy is a separate database (`guest-space-<id>`) with its own
client ID. Sharing the member's would carry the guest's sync position, which
skipped the hidden tables, into a later membership, and a removed member's
unsynced edits into the guest's uploads.

## Creators

Content rows carry an optional `createdBy` (the accountable user) and
`createdByAgent` (the AI assistant that wrote it for them), set from the
`currentUser` trait when the row is created (see
[traits/currentUser.ts](../apps/slices/src/traits/currentUser.ts)). Rows that
replace another row, such as task-note conversions and template-generated
tasks, keep the original creator. The server does not verify it; members of a
space are trusted collaborators.

Agents are not members: an agent acts with its user's role. Only MCP writes
set `createdByAgent` (see [mcp.md](mcp.md#transport-and-auth)); the agent
itself lives in the main DB's `agents` table.

Clients name creators from `member_profiles`, a server-owned table in the
space database holding each user's email, and agents from `agent_profiles`,
which the server writes the same way when an agent calls MCP in the space. The server writes the caller's row
when they open a sync session or call the v1 API, so an email change reaches
other members the next time that user syncs, and a removed member's row stays
to name what they created. Reading emails from the main database instead
would leave creators unnamed offline.

Rows from before sharing belong to the space owner. The server fills in
`createdBy` once per space when it first opens it
([creatorBackfill.ts](../apps/slices/src/space/creatorBackfill.ts)), so one
writer makes the change and it syncs like any edit. Clients don't backfill:
the first member to open an old shared space would claim all of it, and every
device would upload the same edits.
