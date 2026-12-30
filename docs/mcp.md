# MCP Server Design

The API serves a Model Context Protocol endpoint at `POST /api/mcp` so AI
assistants (Claude Desktop, Claude Code, Cursor) can read and change a user's
tasks. Code lives in [`apps/api/src/mcp`](../apps/api/src/mcp). Update this
document in the same change when the tool surface, its output, batching, or
auth changes.

## The goal: few round trips

An assistant pays for every tool call with a model turn: latency, tokens, and
another chance to lose the thread. A request like "plan my week" should take
two or three calls, not twenty. Most round trips come from **dependent
chains**, where a call needs IDs from the previous one; independent reads are
cheap because the model can already issue them in parallel in one turn. So the
tool surface is designed around removing chains, not around mirroring the v1
HTTP API.

1. **Reads return views, not rows.** Each read tool answers a whole question:
   `list_projects` is the folder/project/section tree with counts, then the
   recurring templates and mindmaps, `get_project` is a project with every
   section and its todo items, `get_agenda` is overdue + each day of a range
   (calendar events and tasks) + the stash, `get_mindmap` is a map as an
   outline. A view includes the IDs a write
   tool needs and the names (project / section) the model would otherwise look
   up.
2. **Writes take arrays.** Every write tool accepts 1–100 entries, so ten
   changes cost one call. The tool descriptions and server `instructions` tell
   the model to put all changes of one request into a single call.
3. **Create collapses follow-up steps.** `create_tasks` can schedule, stash and
   add a checklist in the same entry; `create_project` takes nested sections
   and tasks, and `create_folder` takes nested projects. Nesting is easier for a model than temporary-ID references
   between entries, so there is no cross-entry reference syntax.
4. **No generic batch tool.** A `batch([{tool, args}])` tool would duplicate
   parallel tool calls and hide every input schema inside one union, which
   makes tool choice worse. Add a view or an array field instead.

## Batches are all or nothing

Each write tool dispatches **one HyperDB action for the whole batch**
([`bulk.ts`](../apps/api/src/mcp/bulk.ts)), so an invalid entry throws
`BatchEntryError` and the transaction rolls back every entry before it. The
error names the entry (`Nothing was applied. Entry #3: …`), so the model fixes
one entry and resends the batch instead of reconciling a half-applied state.
It also produces one sync change set instead of one per entry.

This is why bulk writes do not loop over `apps/api/src/services`: those
functions open the DB and dispatch per call. Validation that the services do
before dispatching must be repeated inside the action (see `requireTask`).

## Output is compact text

Tools return an indented outline, not JSON, at roughly a third of the tokens:

```
## Week (0199…) · 2 items
- [ ] Write spec (0199…) · 2026-12-03 09:30 · red · checklist 1/3 · 2 comments · created 2026-11-28
- note: Vendors (0199…) · description · created 2026-11-30
```

- Every line carries the item's ID in parentheses; that is the contract write
  tools rely on.
- Leave out what the model rarely needs: order tokens, times of day,
  `unknown` nature, done tasks (unless asked). Task and note lines do carry
  their `created` UTC date, which reviews of stale items need.
- Titles are stored as Markdown but shown as plain text; an escaped URL costs
  tokens and reads wrong. Descriptions and comments stay Markdown, and tool
  schemas say that what the model writes is Markdown.
- Lines say when `get_items` has more: `description` and `N comments`, beside
  the checklist count. `get_items` itself leaves them out.
- Creators show only when they differ from the caller: `by <email>` for another
  member, `via <agent>` for another assistant. What the calling assistant made
  itself carries no marker, so a one-person space pays nothing for them.
  Comments are the exception: there the calling assistant's own show
  `via you`, because in a thread it matters whether the user or the assistant
  answered.
- `sensitive` on a line only means the apps blur it on screen. MCP still
  returns its full text: the assistant acts for the user, who can read it.
- Comments appear only in `get_items`, under their item, with replies
  indented. Views show only their count, read for the items on screen.
  `search` also finds comments: a line with the start of the text and the
  item it is on, whose ID the item tools take.
- Mindmap outlines show task and note nodes as their item's line, item ID
  first, then `node <id>`: item tools take the first, mindmap tools the
  second. A topic's ID is its node ID, and a map's ID is its central topic's,
  so `delete_mindmap_nodes` with a map ID deletes the map.
- Calendar events are fixed instants, but agenda dates are the user's local
  dates, and the server doesn't know the user's zone. `get_agenda` takes
  `timeZone` and says which zone its event times are in; without it they are
  UTC. All-day events keep their date. Events carry no IDs: nothing writes
  them.
- Write tools answer with the current lines of the items they touched, so the
  model sees the result without another read. `convert_items` writes a new
  row, so it answers `old-id → new line`; the old ID is gone.
- `reorder_items` answers with the whole list it changed (the section, the
  day, or the stash), since the position is the point.
- Caps are explicit. A view that hits its cap says `…N more` and how to get
  them; never truncate silently.

## Reads stay bounded

The query-performance rules in `AGENTS.md` apply. Views batch every related
read (schedules, stash flags, checklist counts, section and project names)
through ID-list selectors and join in memory; never call a selector per row.
`get_project` is bounded by its project, `get_agenda` by a range of at most 62
days plus capped overdue and stash lists.

## Spaces and roles

`spaceId` is optional on every tool. With exactly one space it is used; with
several, the error lists them (`name (id)`) so the model retries without an
extra listing tool.

[`openSpace`](../apps/api/src/mcp/space.ts) does what the v1 request hook
does, and must keep doing it: check the role in the main DB (write tools
refuse viewers), record the member profile, and run due recurring-task
generation for members who can write, so "what's today" includes recurring
tasks. It does not use `getSpaceDatabase`, which skips the write check.

## Deleting projects and sections

`delete_projects` and `delete_sections` trash the tasks and notes inside
before deleting, so they can be restored (into the inbox, since the section
is gone).
`restore_trash` takes the IDs the items had, so an assistant can undo its own
deletes, and `list_trash` pages the trash newest first. The app
and v1 delete them for good behind an in-session Undo, which an assistant does
not have. Templates cannot be trashed: `delete_items` deletes them for good
(the tasks they generated stay) and says so, and a project or section that
still has one is refused, so a whole-project delete never drops one
silently. Deleting a folder or project lifts its children into its place.

## Prompts

[`prompts.ts`](../apps/api/src/mcp/prompts.ts) offers starting points the
user picks in the client (plan the day or week, weekly review, inbox triage,
break down a task, brainstorm a mindmap). Each names the tools to use, asks
the user before writing, and keeps each step to one call per tool. They are
text only: they read nothing, so they cost no call until used.

## Transport and auth

The endpoint is stateless Streamable HTTP with JSON responses: each POST
builds an `McpServer` for the caller and closes it after the response, so no
session lives in the process and any instance can answer. `GET`/`DELETE`
return 405.

Only an **agent's** token works here. An agent is a row in the main DB's
`agents` table, created under Settings → API tokens and MCP → AI assistants, with a
token whose `agentId` points to it. A plain API token gets a 401 that says
where to create one. This is what lets every MCP write record its agent:
`openSpace` adds the agent to the `currentUser` trait, so new rows get
`createdByAgent` (see [sharing.md](sharing.md#creators)), and writes the
agent's name into the space's `agent_profiles` so clients can show it
offline. v1 calls never record an agent, even with an agent's token.

Deleting an agent revokes its tokens and keeps the row (`deletedAt`), so its
items stay named. OAuth connectors (Claude's custom connectors, ChatGPT) are
planned as another way to create an agent and its tokens; the MCP auth check
stays the same. Connectors connect from the vendor's servers, so they need a
publicly reachable server URL.

## Adding a tool

- Prefer extending a view or adding a field to an existing array tool over a
  new tool. Each tool costs context in every conversation.
- Annotate it: `readOnlyHint` for reads, `destructiveHint` for deletes (the
  client asks the user first), `idempotentHint` where repeating is safe.
- Writes: one action per batch, `BatchEntryError` for invalid entries, a way
  back for every way in (schedule/unschedule, stash/unstash, done/todo).
- Cover it in [`mcp.test.ts`](../apps/api/src/e2e/mcp.test.ts) through the MCP
  SDK client against the real server.
