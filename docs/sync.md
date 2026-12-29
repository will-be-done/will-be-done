# Sync Engine Design and Invariants

This document is the normative design for the Will Be Done sync engine. Any
change to sync behavior, storage, merge rules, clocks, transport, backup, or
database hooks must preserve the invariants below. If an invariant must change,
update this document and the recovery/consistency tests in the same change.

The current sync version is 16, carried over the v4 transport routes. Version 5
added restore clocks; a v4 client would treat a restored entity as still deleted.
Version 6 added the server-owned external calendar tables, which a v5 client
cannot apply. Version 7 added the creation clock set (`rivalCreations`), which a
v6 client would drop while still merging rival creations by first creator. The
server rejects older clients and they must update. A new synced table always
needs a version bump for the same reason. Version 8 added the attachment
tables and inline attachment nodes in titles and descriptions; a v7 client
derives Markdown without the nodes and would sync that text. v3 upload and
download procedures must not be reintroduced as an alternate path. Attachment
bytes never travel over sync; see [attachments.md](attachments.md). Version 9
added the cover attachment field to Tasks, TaskTemplates, and Notes; a v8
client cannot preserve that field when it writes those rows. Version 10 added
files, covers, and descriptions on mindmap topics; a v9 client cannot read
their attachment links or preserve a topic's cover or description. Version 11
added the Project color and a background's panel opacity; a v10 client cannot
preserve them when it writes a Project or an attachment link. Version 12
added project folders and the Project parent; a v11 client cannot apply the
folders table or preserve a Project's parent. Version 13 added the
`createdBy` and `createdByAgent` fields to Tasks, TaskTemplates, Notes,
Projects, ProjectSections, ChecklistItems, mindmaps, mindmap nodes, and
attachments, which a v12 client cannot preserve when it writes those rows, and
the server-owned `member_profiles` table. Version 14 added the comments table. Version 15
added the server-owned `agent_profiles` table, which a v14 client cannot apply.
Version 16 added the `sensitive` flag to Tasks, TaskTemplates, Notes, and
mindmap nodes, which a v15 client cannot preserve when it writes those rows.

## Required Server-Backup Recovery Guarantee

The protocol must support restoring the server from a backup that is older
than one or more clients. A restored server is not automatically authoritative
for history that occurred after its backup: synchronized clients are recovery
sources for that missing history.

When a client reports a server-confirmed cursor or revision newer than the
restored server has persisted, the server must detect that it is behind and ask
the client to resend its newer materialized changes. It must not reject those
changes merely because their HLC values are ahead of the restored server, clamp
them to the restored state, or incorrectly treat the client's higher covered
cursor as already accepted.

The server merges the resent materialized state using the normal deterministic
merge rules and assigns new server revisions in the restored history. As
clients reconnect, their newer states collectively reconstruct changes lost by
the server backup. This recovery must be incremental from each restored
per-client cursor; only a missing cursor requires that client to resend its
complete materialized change set.

## Goals

Request-serving database connections serialize transactions. Concurrent requests
wait for the active transaction instead of overlapping writes or failing because
another transaction is open. If Tursod reports that it rolled back an active
transaction, the API completes HyperDB's savepoint cleanup locally. The API
rejects other statements with the original error until HyperDB rolls back the
outer transaction. If a stale SQLite snapshot aborts an upload handshake, the
API retries the handshake transaction once after Tursod confirms the rollback.

The engine provides:

- deterministic convergence between clients and the server;
- atomic visibility for related domain changes;
- safe recovery when either a client or the server is restored from backup;
- resumable transport without making transport chunks logical transactions;
- effect-idempotent retries at every network boundary;
- suppression of redundant upload echoes without hiding conflict corrections;
- bounded request-path reads and memory use.

## Two Independent Orders

The protocol deliberately does not use one value for every ordering problem.

### Hybrid logical clock

Every materialized `Change` contains HLC timestamps. HLC values determine
causal/LWW ordering for creations, fields, tombstones, and restores. They use the fixed
width form:

```text
<16-digit physical milliseconds>-<8-digit logical counter>-<actor id>
```

A writer observes the latest persisted clock when it opens and every clock it
receives. Before stamping an edit, it also observes the clocks of the record it
edits, which can be another tab's write this tab has not merged yet; the edit
must stamp after the values it overwrites. The browser does not reread the
latest persisted clock on each write, the server does. Browser windows use an
ephemeral writer suffix in addition to the stable client ID, preventing
simultaneous tabs from producing the same timestamp. Existing legacy clocks are
canonicalized when a database is opened.

The session handshake returns the server's current Unix time. The browser
anchors HLC physical time to that value and advances it with a process-local
monotonic timer. This prevents a fast or slow device wall clock, including a
wall-clock correction after the handshake, from directly skewing newly
generated HLC values. Calibration never rewrites or lowers an HLC that has
already been generated or persisted.

Uploaded materialized changes may be at most five minutes ahead of current
server wall time. The server validates the maximum creation, field, deletion,
restore, and materialization HLC before staging and validates the session maximum again
before commit. A value beyond the bound is rejected with
`SYNC_CLOCK_SKEW`; it is never clamped, merged, or observed by the server HLC.
Clamping is forbidden because it can change causal order or make distinct
timestamps collide. Past timestamps are not rejected merely for being old.

The future-skew check is relative to trusted current server time, not the
server's persisted HLC or revision. Consequently, restoring an older database
backup does not make valid newer client recovery state fail the check. A
server whose own wall clock is incorrect must be repaired operationally; the
database backup's age is not a clock-skew signal.

HLC is not the server download cursor. Wall-clock rollback must never make a
new HLC smaller, but HLC values still describe causal domain state rather than
server history.

### Server revision

The server maintains a monotonic revision and a materialized change feed.
Revisions determine which canonical server states a client has applied.
Revision/feed writes occur in the same database transaction as the associated
`changes` writes. A client acknowledges only the final revision returned after
an atomic server operation; it must not treat an individual internal feed
revision as a separately visible domain transaction.

The `skip-sync` database trait suppresses generation of a new local `changes`
record from a domain-table hook. Such a write is not a local edit, so it also
does not wake the upload after it persists. It does not suppress feed
publication when a merge explicitly writes a canonical `changes` record, nor
cross-tab publication (see Cross-window visibility).

WebSocket authentication is revalidated before protected operations and before
each notification is yielded. Revoking an account token prevents an existing
connection from authorizing further operations or receiving further notifications.
This check does not change sync clocks or cursors.

The WebSocket notification is only a wake-up hint. It carries no authoritative
cursor and may be duplicated or lost. The persisted server revision is the
authority. A rejected subscription (a space the server does not know yet)
wakes nothing and is re-established only after the next session completes, so
a server that keeps rejecting it is retried at most once per session. The
server therefore checks access before it reports the subscription started.
Every started subscription, including one resent after a reconnect, wakes a
session for changes made before the server registered it, but at most once per
10 seconds: a socket that keeps reconnecting would otherwise sync nonstop. A
start inside that window delays its session instead of dropping it.

Cross-tab change broadcasts are also wake-up/data-transfer hints sent only
after the originating tab has persisted its changes. UI subscribers observe
atomic memory commits before persistence completes. The publication queue
waits for runtime durability before broadcasting or waking sync, and sync
operations wait for durability before advancing transport or acknowledging a
download. Which writes are published, and how a receiving tab merges them
without echoes, is described in Cross-window visibility. The broadcast is not
authoritative and does not replace persisted sync state.

The WebSocket authenticates with the token in its URL, so storing a new token
resets it. A subscription that completes, such as one closed by that reset, is
re-established after the next session like a rejected one.

The client snapshots local and WebSocket wake-up versions before each sync
session. A notification that arrives while that session is running therefore
remains pending and starts another session instead of being lost between the
session and the next wait. A space session rejected with 404 also wakes when the
same tab's user database next syncs, because a newly created space reaches the
server only through that user sync. Opening a space directly starts user sync
so a space created offline can upload after an app restart.

The sidebar sync indicator reports the current stage, completed transport
batches, and the last successful sync time. A session succeeds only after
download apply and acknowledgement finish. A deferred or discarded transfer
does not count as a successful sync. Pending wake-ups keep the indicator busy
until a subsequent session finishes. Browser offline state overrides the
indicator immediately. Request failures and required app updates also show
interrupted sync.

The elected sync leader broadcasts this UI status on a versioned, client-scoped
status channel. New tabs request the current status. Follower wake-ups ask
the leader to run the ordinary sync loop. These messages carry no authoritative
cursor and do not acknowledge data. They never bypass persistence, staging,
or atomic apply. Status and last successful sync times live in memory and reset
when the app starts a new session.

A tab runs at most one sync loop. Leader handoff and required app updates stop
the running loop before another starts: in-flight requests are aborted, while a
local transaction that already started completes. An aborted request is
therefore just a lost response, which the idempotency invariant covers.

## Persisted State

### Materialized change log

Each syncable row has one materialized `changes` record identified by
`<tableName>:<entityId>`. It stores:

- the creation HLC;
- the latest receipt/materialization HLC;
- an optional deletion HLC and an optional restore HLC;
- per-field HLC values;
- the client that won the relevant merge state.

Field clocks are per top-level column, and the transport accepts only
primitive column values (string, number, boolean, null). A syncable table that
needs structured data stores it as a JSON string column, which merges as one
field.

The outbound cursor is the stable compound key `[updatedAt, id]`. The `id`
tie-breaker is mandatory: a timestamp alone can skip rows that share an HLC.

### Server state

Each user or space database stores:

- the current server revision;
- a revision-indexed materialized change feed;
- for every client ID, the greatest accepted client cursor;
- for every client ID, the greatest acknowledged server revision;
- temporary upload and download sessions/chunks.

The per-client cursor is part of server backup state. Restoring an older backup
therefore makes the server ask clients to resend only the materialized changes
after the restored cursor.

### Client state

The client separately persists:

- `serverConfirmedClientCursor`: what the server has confirmed accepting;
- `localCoveredClientCursor`: locally generated receipt clocks for server data
  that the server already semantically knows;
- `lastServerAppliedRevision`: the newest server revision atomically applied;
- `serverConfirmedAppliedRevision`: the revision the server has confirmed the
  client acknowledged.

These values must not be collapsed into one cursor. They represent different
facts and are intentionally redundant enough to detect backup rollback.

The client also persists temporary frozen upload chunks and staged download
chunks. This makes a transport retry use the same logical snapshot after a
reload or lost response.

### Cross-window visibility

Browser windows sharing one persistent database publish committed local
changesets over the versioned BroadcastChannel. The leader's applied server
downloads are published the same way: every durable transaction that writes
`changes` records reaches the other tabs, except a merge that itself came from
another tab (the `cross-tab` trait), which would only echo. Each tab keeps its
own in-memory copy of the database, so without this publication a follower
would show server changes only after a reload. A receiving window observes the
incoming clocks and runs the normal idempotent merge with `skip-sync`, so this
coordination path cannot create another local change record or an upload echo.

The persistent write is already in shared storage when the merge starts. The
web runtime is a `HybridDB` that keeps every space domain table except the
mindmap and comments tables in memory, but keeps `changes` in storage
([`configs.ts`](../apps/web/src/store/configs.ts)). Only the set of change IDs
is in memory, so a new row's missing record is known without a storage read.

A merge or an edit pairs a record's field clocks with a row's values, so both
must come from one snapshot. A record therefore enters a tab's memory only
together with its row, read in one storage transaction (HybridDB `refresh` in
[`changeRecords.ts`](../apps/web/src/store/changeRecords.ts)), or when the tab
writes it. Records of rows a view reads load this way in the background, so
a tap finds its record in memory.

A record this tab has not loaded has no edit or merge from this tab that
storage could lack, so storage wins: before merging, the receiving tab
reloads each such entity's row and record from storage, which replaces its
cached row and notifies subscribers. The merge then finds the state already
converged. A record already in memory merges against this tab's own pair, as
any merge does. The `skip-sync` trait prevents those writes from producing a
second local change record or upload echo.

The leader uploads `changes` by `[updatedAt, id]`, read from storage, so a
freeze can read a record this tab does not hold with its row: another tab's
write whose broadcast has not arrived, or a record not read since startup.
Paired with the cached row, it would upload old values under new clocks. So
when any record after the cursor has an `updatedAt` other than the one this
tab loaded, wrote or merged, the freeze writes nothing and returns those
records; the syncer loads their pairs from storage and freezes again. Stopping
partway instead would split a local transaction across two server commits.

A sender's clock, or the clock of the merge of its change, can sort below a
cursor the leader froze meanwhile, so the leader stamps a receipt clock on
every received record left at either. The freeze observes its cursor inside
its transaction and the stamp takes its clock inside its own, so the stamp
sorts after the cursor. Followers do not stamp, and the stamp is not
broadcast: a tab that later becomes leader finds those records not held and
reloads them before uploading.

The space store loads the domain tables after the first page has rendered,
in pages so taps are not held up, once the page's own reads from storage have
settled (`deferredPreload` in
[`storeRegistry.ts`](../apps/web/src/store/storeRegistry.ts)). A space that
has never synced is empty and preloads before its first page instead. Until
the preload finishes, cross-tab merges and the sync loop wait; a failed preload
is retried, never skipped. The preload replaces cached rows from storage
without their records, so it then rereads every pair the tab holds. No merge
has run yet, so storage has everything this tab knows of them.

One gap remains: the first edit of a row whose record has not loaded yet reads
the record from storage inside the write, beside the cached row. If another
tab changed that row and its broadcast has not arrived, the edit pairs the
other tab's clocks with this tab's older values. When the broadcast merges,
each field the edit did not touch carries one clock with two values and keeps
whichever value sorts higher, possibly the older one. An edit made during the
preload to a row the preload has not reached yet has the same exposure.

Derived tables kept only in storage, such as the search index, are not
re-derived inside a cross-tab merge. The receiving tab queues the item and
indexes it from storage later ([Other tabs](search.md#other-tabs)).

After a cross-tab merge completes, the receiving tab wakes the ordinary sync
loop so the leader uploads the changes from its updated view. The changes and
status channels have independent delivery order. A follower's `request-sync`
can finish an empty session before its changes arrive, so that request cannot
replace the wake-up after the merge. The merge keeps `skip-sync` to suppress
echo writes. A failed merge does not emit a completion wake-up.

## Session Handshake and Recovery

At session start the client sends both what it believes the server confirmed
and what its current local database covers. The server compares those claims
with its persisted per-client state.

The response also carries `serverTimeMs` and the enforced
`maxFutureSkewMs`. It returns `downloadFromRevision` and
`serverAcknowledgedRevision` as separate facts: the former is where this
client must start downloading, while the latter is the greatest client
acknowledgement persisted by the server. Before freezing a new upload, the
client calibrates its HLC time source from `serverTimeMs`. A resumed, already
frozen upload keeps its original bytes and clocks; retry identity is never
changed by calibration.

### Normal case

When the expected client cursor and acknowledged revision match server state,
the server may advance the accepted cursor through
`localCoveredClientCursor`. This is safe because that range consists of local
receipt records for canonical server data. The server returns the authoritative
upload start cursor and download start revision.

### Server restored from an older backup

If the server's accepted client cursor or acknowledged revision is behind what
the client expected, `serverHistoryLost` is true.

The server must:

- ignore the client's higher covered cursor;
- use the restored server cursor as `uploadFromCursor`;
- use the restored acknowledged revision as `downloadFromRevision`;
- require the client to resend every materialized change after that cursor.

The resend is incremental. A full upload is required only when the restored
server has no cursor for that client. Replaying materialized state reconstructs
the lost server state without requiring a permanent operation log.

This includes changes created locally after the backup and newer canonical
changes the client previously received from the server. Resent HLC values are
observed before the restored server generates new merge clocks, preserving
causal ordering even when the restored server's wall clock or persisted HLC is
older.

### Client restored from an older backup or lost a response

If the server is ahead of the client's expected state, `serverAhead` is true.
The server remains authoritative. The client starts after the server's accepted
cursor and downloads canonical state after its applied revision. It must not
force the server cursor backward.

This also applies when the client's expected server acknowledgement matches,
but its locally applied revision is lower, such as after recording a handshake
and then restoring or crashing before download apply. The persisted server
acknowledgement never moves backward; the lower applied revision is used only
as the download start.

A committed upload result is stored on the server. If the commit response was
lost, retrying the same commit returns the stored result rather than merging a
second logical batch.

## Consistency and Atomicity

Transport chunks are never consistency boundaries.

### Upload

1. The client starts a session and receives the authoritative upload cursor.
2. In one local database transaction, it freezes every materialized change
   after `[clock, changeId]` into temporary chunk rows.
3. It uploads those chunks as their exact frozen JSON payload strings and may
   retry them. The checksum covers those payload bytes before schema parsing,
   so object-key reconstruction cannot change the checksum identity.
4. The server keeps them only in staging tables. Staged rows are invisible to
   the live domain tables.
5. Commit validates a complete, contiguous manifest.
6. The server processes tables in dependency order and merges every staged
   change inside one live database transaction.

An upload with no changes has no chunks, a zero change count, the SHA-256
manifest of the empty checksum list, and a `throughCursor` equal to the
session's inherited upload base cursor. When that base cursor is absent the
request cursor is `null`. The server compares these values as complete nullable
client cursors, so an empty upload confirms inherited state without inventing a
new cursor.

Clients must be able to compute the same SHA-256 checksums over plain HTTP on
a self-hosted server, where the browser does not expose `crypto.subtle`.

For example, a `Task` and a `DailyEntry`/projection that references it may be
transported in different chunks, but neither becomes visible until the whole
commit succeeds. A failed commit rolls back the entire merge.

### Download

Small responses are returned inline. Large responses are stored as server
download chunks. The client verifies and persists every chunk before applying
anything.

The client then applies all chunks and advances its server revision in one
local database transaction. It never applies a page and advances the cursor
before later pages arrive. New local writes that appear after the frozen upload
cause the apply to be deferred to another sync session rather than overwritten.

This rule is absolute: pagination/chunking may bound transport and staging, but
must never expose a partially applied logical sync response.

## Merge Rules

- Per-field conflicts use HLC last-writer-wins ordering, except registered
  rich-text fields (`registerRichTextFields`). A rich-text doc field holds
  base64 Yjs state and merges by CRDT union; its markdown text field is
  always re-derived from the merged doc. A side whose text won LWW but
  disagrees with its own doc (a client that predates docs) is replayed as a
  doc edit with a content-derived client ID, so it merges and its replay is a
  no-op. A doc that fails to decode is treated as missing, and dropped if no
  valid doc remains. The union keeps one side's exact bytes when it already
  contains the other and picks the smaller encoding for equal states, so replicas
  converge on identical rows and replays stay no-ops. A doc is created lazily
  from the text with a deterministic seed (`seedRichTextDoc`): replicas
  seeding the same markdown produce identical Yjs structs, which a random
  client ID would duplicate on merge. Whole-text writes such as API updates
  edit the doc (`richTextItems.ts`) rather than replacing it. See
  [rich-text.md](rich-text.md) for the reasons and traps.
- Two devices can create the same ID independently, such as a recurring task
  instance, a daily list, or the inbox. Each creation clocks its fields with
  its creation HLC, and the change record keeps every creation HLC seen for the
  entity: the earliest as `createdAt`, the rest as `rivalCreations`. A field
  clock in that set is a creation default; any other clock is a user edit. Per
  field, an edit beats a default whatever the clocks, the later of two edits
  wins, and of two defaults the earliest creation wins. The set only grows and
  an edit clock can never join it, so every device classifies a clock the same
  way and the merge stays independent of arrival order.
- A row that predates its change record gets a synthesized creation on its
  first local edit or delete: every column is clocked with one fixed
  epoch-zero HLC shared by all devices. First edits on two devices then belong
  to the same creation and merge per field, and the server receives a clock
  for every column instead of only the edited ones. Records synthesized before
  this rule carry the first edit's clock as `createdAt`, so those first edits
  rank as creation defaults and lose to the epoch-zero default when a device
  that never received the record edits the row. No migration rewrites them;
  the exposure is limited to rows that predate the change log. A record that
  clocks only some of its row's columns merges as if the rest carried the
  epoch-zero clock, so the merged record covers every column.
- A live change that arrives without its row is ignored rather than rejected.
  It has field clocks but no values, and rejecting it would fail the sender's
  upload on every retry. When the server has the entity, the uploader receives
  its canonical state back as a correction.
- An entity is deleted when its deletion HLC is newer than its restore HLC.
  Both clocks merge by maximum, so a later delete beats an earlier restore and
  a later restore beats an earlier delete in any arrival order.
- Only a restore revives an entity. A field edit or recreation without a newer
  restore HLC never brings a deleted ID back, even when its clock is newer.
  Locally, inserting a row whose ID is tombstoned records a restore.
- Each restore starts a new incarnation. When restore HLCs differ, the newer
  incarnation's row and field clocks win wholesale; per-field LWW and rich-text
  doc unions apply only within one incarnation. A deleted row's values are not
  kept, so this is what keeps convergence independent of arrival order. Edits
  made concurrently with a delete are lost even if the delete is later restored,
  and of two concurrent restores the later one wins, discarding edits made to
  the other.
- Entry conflicts such as multiple daily/stash entries for one task are
  resolved deterministically before the generic merge.
- Mindmap nodes merge with the generic rules only. Concurrent moves, deletes
  and conversions can leave a node whose parent is gone, a parent cycle, a
  node whose Task or Note is gone, a node linking both (it shows the Task), or
  a map whose central-topic node has not arrived (an empty one stands in);
  `buildMindmapTree` repairs these deterministically on read instead of
  writing fixes back, so every replica shows the same tree.
- Projects and project folders form one sidebar tree through their
  `parentId`, and merge with the generic rules only. Concurrent moves can leave
  a node whose parent is gone or a parent cycle; `projectTreeParentsOf` shows
  such a node at the root, breaking a cycle at its smallest ID. Reads never
  write the repair, but every tree write stores the cycle breaks first, so a
  node never jumps under its old parent once another write removes the cycle.
- DailyLists are deterministic, ensure-only date scaffolding. They are not
  user-deletable, and replacement imports preserve existing DailyLists while
  upserting the canonical lists contained in the backup. Backup omission must
  never create a DailyList tombstone.
- Server-owned tables have a server writer and no client action that writes
  them: the calendar fetcher for `external_calendars` and `external_events`,
  sync session creation, v1 requests, and MCP calls for `member_profiles`, which
  record the caller's current email, and MCP calls for `agent_profiles`. The server still merges uploaded rows for them, because server
  backup recovery resends canonical rows clients received, and the next fetch
  corrects anything stale. Backup load and export skip them, so a restore
  cannot tombstone every event. The fetcher writes only rows whose content
  changed, so an unchanged refresh adds nothing to the feed.
- Dependency-bearing table types are committed in a stable order: parents and
  lists first, tasks/templates next, then checklist and entry/projection rows.
- Receipt metadata such as a newly generated `updatedAt` must not by itself
  make an already converged state a new semantic change.

## Echo Suppression

The commit response omits a currently uploaded change only when the resulting
canonical server state is semantically identical to the staged state. The
comparison includes the row, creation/deletion state, winning client, and
per-field clocks; it ignores the server's receipt/materialization `updatedAt`.

If the server changed any semantic value while resolving a conflict, the
canonical correction is returned to the uploader. Commit derives these
corrections directly from the bounded staged-upload pages as well as walking
the revision feed. Therefore a canonical value that predates the client's feed
cursor cannot be hidden merely because merging the stale upload produced no new
domain write.

Never suppress changes solely because `clientId` matches. A change from the
same client may be required after a lost response, client restore, conflict, or
server recovery. Echo suppression is an optimization after a semantic equality
check, not a correctness rule.

## Idempotency

Every retry boundary is effect-idempotent:

- Upload chunks use `(uploadId, sequence)` as identity. Repeating the same
  checksum succeeds; sending different content for that identity fails. The
  checksum is verified against the exact frozen payload before the server
  parses and validates its changesets.
- Commit checks the contiguous chunk count, total change count, through cursor,
  and SHA-256 manifest checksum.
- The server persists the successful commit response. A commit retry returns
  that response without reapplying the batch.
- Domain merge compares semantic state without receipt `updatedAt`, so replaying
  an already converged change performs no domain or change-log write.
- Download chunks and their manifest are checksummed. The client stages them by
  `(downloadId, sequence)` and verifies them before apply.
- Applying a staged download and advancing the client revision is one
  transaction. A crash leaves either the old state or the complete new state.
- Download acknowledgement and temporary-session cleanup are effect-idempotent.
- Deletion and restore HLCs merge by maximum, so a replay cannot resurrect a
  deleted entity or undo a restore.

## Transport Limits and Lifecycle

Current v4 limits are:

- at most 256 changes per upload chunk;
- at most 1 MiB of encoded changes per upload chunk;
- at most 4,096 chunks and 256 MiB per upload session;
- inline download only up to 256 changes and 1 MiB;
- uploaded HLC physical time at most five minutes ahead of server wall time;
- temporary server sessions expire after 24 hours;
- one client may have at most 8 active upload sessions per user/database.

At that limit, a new handshake reclaims the oldest active session that has no
uploaded changes or bytes. A lost handshake response can otherwise leave an
unresumable session occupying the quota for 24 hours. Sessions containing chunks
and committed results are preserved. If all eight active sessions contain data,
the handshake still returns 409. Requests for a reclaimed session return 404,
so a client with a frozen upload recovers through the existing retry path.

Request-path reads must remain bounded by a session, indexed cursor, table, or
chunk limit. Large transfers may be scanned and staged incrementally, but the
final domain apply remains atomic.

Expired staging is also cleaned by a periodic server task, independently of
session-creation traffic. Each maintenance invocation repeatedly drains bounded
batches, up to 100 passes per loaded database, and observability
captures upload, download, and total staged bytes for each loaded database.
Failure in one database is logged without preventing maintenance of later
loaded databases.
Acknowledgement marks a staged download unavailable and immediately eligible
for that bounded cleanup; it does not load and delete every chunk on the HTTP
request path.
Clients discard a persisted upload and start a fresh handshake when an upload
or commit request returns an actual HTTP 404, or when commit returns HTTP 409
with code `SYNC_CLIENT_CURSOR_ADVANCED` because another session advanced the
same client's cursor. Other 409 responses, including checksum and manifest
conflicts, remain errors and do not discard the frozen transfer. Unexpected
server failures return a generic 500 response while their details remain in
server logs.

An upload containing an HLC beyond the future-skew limit returns HTTP 422 with
code `SYNC_CLOCK_SKEW`, the offending maximum clock, server time, and the
configured skew bound. Rejected chunks leave no staged rows. A commit repeats
the validation so chunks staged by an older server version cannot advance the
server clock after deployment of this rule.

Download chunk reads and acknowledgements use the same request deadline as the
other sync requests. If a new local change appears after the upload snapshot
was frozen, the freshness check skips the staged download and discards both
local transfer snapshots. The client immediately starts a fresh session from
persisted cursors, even if the local change predates the current loop's wake-up
snapshot, as can happen when resuming an upload after reload.
After a successful apply, the legacy sent clock is derived from the maximum
locally covered compound cursor, not from iteration order.

## Internal HTTP Protocol

Protocol v4 uses authenticated routes under:

```text
/api/sync/v4/:dbType/:dbId
```

The flow consists of session creation, idempotent chunk `PUT`s, commit,
optional staged download chunk reads, and download acknowledgement. These are
internal sync routes, not public v1 API operations.

Fastify is intentionally the transport adapter for this data plane. The
protocol relies on ordinary HTTP details such as idempotent `PUT` identities,
per-route body limits, status codes, request deadlines, and direct chunk reads.
tRPC remains appropriate for the WebSocket wake-up/control plane, but wrapping
bulk sync payloads in tRPC would not remove the protocol's staging, checksums,
or recovery state. The route handlers therefore authenticate and authorize,
then delegate to a database-bound `ServerSyncV4` module that owns validation,
clocks, staging, commit, download, and acknowledgement behavior.

Handshake, commit, and acknowledgement bodies are limited to 64 KiB. Upload
chunk HTTP bodies are limited to 4 MiB so the nested JSON representation can
carry at most 1 MiB of decoded frozen payload. The decoded payload limit remains
authoritative.

A guest of a public link ([sharing.md](sharing.md#public-links)) syncs a
space through the same routes with its link token instead of a session. Its
uploads must be empty, and its download is built from a table map without
`member_profiles`, `agent_profiles`, `external_calendars`, and
`external_events`, so it never receives those rows or their tombstones. The guest's revision still advances
past them, which is safe only because a guest never uploads them back.

No direct "send changes and merge immediately" endpoint may coexist with v4.
Such an endpoint would bypass staging, manifest validation, recovery cursors,
and atomic consistency.

## Rules for Future Changes

Any sync change must preserve all of the following:

1. Never use wall-clock/HLC time as the server download cursor.
2. Never remove the `id` tie-breaker from a client change cursor.
3. Never trust a higher client covered cursor while the server is behind.
4. Never move a server cursor backward when the client is behind.
5. Never merge an upload chunk directly into live domain tables.
6. Never apply or expose only part of a logical upload/download batch.
7. Never acknowledge a cursor or revision before the associated transaction
   commits.
8. Never suppress an echo without semantic equality; always return canonical
   conflict corrections.
9. Never make receipt timestamps defeat merge idempotency.
10. Never discard tombstones, and never revive a deleted ID except through a
    restore HLC newer than its deletion HLC.
11. Every syncable server-side domain write must update the revision feed in
    the same database transaction.
12. Retries after timeouts, reloads, duplicated requests, and lost responses
    must remain effect-idempotent.
13. Server-backup and client-backup recovery must remain incremental whenever a
    persisted cursor exists.
14. A restored server must accept newer client materialized state as recovery
    input and must never silently discard it because the server backup is older.
15. Keep queries and memory bounded during snapshotting, staging, and download
    construction.
16. Never observe, stage, or merge an uploaded HLC beyond the future-skew bound,
    and never clamp a received timestamp.
17. Update this document and add regression tests whenever protocol state or an
    invariant changes.

At minimum, sync-logic changes must test normal convergence, exact echo
suppression, canonical conflict correction, duplicate chunk/commit retries,
atomic parent-and-projection application, server backup rollback, client backup
rollback, HLC wall-clock rollback, fast and slow client-clock calibration,
future-skew rejection, tombstones and restores in every arrival order, and
staged-download recovery. The merge properties (order independence, batch
equivalence, replay idempotency, and value/clock pairing) are checked against
generated multi-replica histories in
[`changes.property.test.ts`](../apps/slices/src/common/changes.property.test.ts).
