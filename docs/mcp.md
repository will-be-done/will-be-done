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
   `list_projects` is the full project/section map with counts, `get_project`
   is a project with every section and its todo items, `get_agenda` is
   overdue + each day of a range + the stash. A view includes the IDs a write
   tool needs and the names (project / section) the model would otherwise look
   up.
2. **Writes take arrays.** Every write tool accepts 1–100 entries, so ten
   changes cost one call. The tool descriptions and server `instructions` tell
   the model to put all changes of one request into a single call.
3. **Create collapses follow-up steps.** `create_tasks` can schedule, stash and
   add a checklist in the same entry; `create_project` takes nested sections
   and tasks. Nesting is easier for a model than temporary-ID references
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
- [ ] Write spec (0199…) · 2026-12-03 09:30 · red · checklist 1/3
- note: Vendors (0199…)
```

- Every line carries the item's ID in parentheses; that is the contract write
  tools rely on.
- Leave out what the model rarely needs: order tokens, timestamps, `unknown`
  nature, done tasks (unless asked).
- Write tools answer with the current lines of the tasks they touched, so the
  model sees the result without another read.
- Caps are explicit. A view that hits its cap says `…N more` and how to get
  them; never truncate silently.

## Reads stay bounded

The query-performance rules in `AGENTS.md` apply. Views batch every related
read (schedules, stash flags, checklist counts, section and project names)
through ID-list selectors and join in memory; never call a selector per row.
`get_project` is bounded by its project, `get_agenda` by a range of at most 62
days plus capped overdue and stash lists.

## Spaces

`spaceId` is optional on every tool. With exactly one space it is used; with
several, the error lists them (`name (id)`) so the model retries without an
extra listing tool. Every tool call runs due recurring-task generation for the
space, like the v1 request hook, so "what's today" includes recurring tasks.

## Transport and auth

The endpoint is stateless Streamable HTTP with JSON responses: each POST
builds an `McpServer` for the authenticated user and closes it after the
response, so no session lives in the process and any instance can answer.
`GET`/`DELETE` return 405.

Auth is the existing bearer API token. That covers Claude Code, Cursor, and
Claude Desktop through `mcp-remote`. The one-click custom connector in Claude
Desktop, claude.ai and mobile needs OAuth 2.1 instead: protected-resource and
authorization-server metadata, dynamic client registration, a consent page in
the web app (the session token is in localStorage, so the server cannot render
it), and a token endpoint. The planned design issues a normal `tokensTable`
row from the token endpoint, so the MCP and v1 auth checks stay unchanged and
the user revokes the connection under API tokens. Connectors connect from
Anthropic's servers, so they need a publicly reachable server URL.

## Adding a tool

- Prefer extending a view or adding a field to an existing array tool over a
  new tool. Each tool costs context in every conversation.
- Annotate it: `readOnlyHint` for reads, `destructiveHint` for deletes (the
  client asks the user first), `idempotentHint` where repeating is safe.
- Writes: one action per batch, `BatchEntryError` for invalid entries, a way
  back for every way in (schedule/unschedule, stash/unstash, done/todo).
- Cover it in [`mcp.test.ts`](../apps/api/src/e2e/mcp.test.ts) through the MCP
  SDK client against the real server.
