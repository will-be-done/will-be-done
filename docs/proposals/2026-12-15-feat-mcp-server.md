# MCP server for AI assistants

## Problem

People want Claude, ChatGPT and similar assistants to read and plan their
tasks. The v1 API is too fine-grained: a model pays a turn per call, so "plan
my week" would take dozens. Shared spaces record `createdBy` and reserve
`createdByAgent`, which nothing sets yet.

## Scope

- `POST /api/mcp`, stateless, authenticated with a registered agent's token
  (design in `docs/mcp.md`). 38 tools: reads `list_projects`, `get_project`,
  `get_agenda`, `search`, `get_items`, `list_trash`, `get_mindmap`; item
  writes `create_tasks`, `update_tasks`, `schedule_tasks`, `create_notes`,
  `update_notes`, `create_templates`, `update_templates`, `move_items`,
  `reorder_items`, `convert_items`, `delete_items`, `restore_trash`;
  checklist writes `add_checklist_items`, `update_checklist_items`,
  `delete_checklist_items`; comment writes `add_comments`, `update_comments`,
  `delete_comments`; tree writes `create_project`, `create_folder`,
  `update_projects`, `update_folders`, `create_sections`, `update_sections`,
  `delete_projects`, `delete_sections`, `delete_folders`; mindmap writes
  `create_mindmap`, `add_mindmap_nodes`, `update_mindmap_nodes`,
  `delete_mindmap_nodes`. Six prompts (`plan_day`, `plan_week`,
  `weekly_review`, `triage_inbox`, `break_down_task`, `brainstorm_mindmap`).
- Agents: an `agents` table; `createdByAgent` is set on every row MCP creates
  and shown in the details creator line ("You · via Claude") and in v1.
- Settings: an "AI assistants" group on the tokens page.
- Public docs: connecting Claude Code, Claude Desktop, self-hosted servers.

Out of scope: OAuth connectors (added later as another way to register an
agent), attributing edits and deletes, read-only agents and rate limits,
renaming agents, colors and backgrounds, MCP resources, duplicating items
(the app has no duplicate, and `create_tasks` copies what matters). See
Next.

## Decisions

- Own endpoint, not v1 as tools: the tools are shaped around round trips.
- Compact text output, every line with its ID: a third of JSON's tokens.
- One HyperDB action per write batch: a bad entry rolls back the whole batch.
- `spaceId` is optional; with several spaces the error lists them.
- MCP follows space roles like v1: viewers only read, calls record the member
  profile, recurring generation skips viewers.
- `agents` (id, userId, name, createdAt, deletedAt) lives in the main DB, so
  the server alone decides who exists. Each MCP call writes a server-owned
  `agent_profiles` row into the space, like `member_profiles`, so devices name
  agents offline. New synced table: sync version 14 -> 15 (comments took 14
  on main first); backups skip it and public-link guests don't get it.
- `tokens.agentId` is optional; an agent may have several tokens (OAuth
  refresh later), settings creates one. `/api/mcp` refuses a token without an
  agent (401 pointing to settings), so every MCP write has an agent; v1
  writes never record one.
- Deleting an agent revokes its tokens and keeps the row, so items keep its
  name. An agent reaches every space its user can, with the user's role.
- Creating an agent shows its token once with Claude Code and Claude Desktop
  configs. The list shows name, created, last used, and delete.
- MCP views add `· by <email>` when the creator isn't the caller and
  `· via <agent>` when another agent made it; what the calling agent made
  carries no marker, so its own items cost no tokens.
- `list_projects` groups projects under folders. `create_project` takes an
  optional `parentId` (a folder or a project, since projects nest too);
  `create_folder` takes nested projects, so a folder with its projects is one
  call. New and moved items go to the top of their parent,
  like the app; moving a folder into itself is an entry error.
- Separate update and delete tools for projects and folders: clearer schemas.
- Comments on tasks, notes and templates: `get_items` lists them with
  replies; `add_comments` (with `replyToId`), `update_comments` and
  `delete_comments` take arrays like every write. Reason: the app's comment
  actions already set the creator and agent, so MCP only resolves the item.
- Comments show `via you` on the calling assistant's own, unlike items.
  Reason: in a thread, "did I already answer?" depends on it.
- `delete_comments` deletes for good, with replies, and is marked
  destructive. Reason: comments have no trash; the client asks first.
- `delete_projects` and `delete_sections` trash tasks and notes first
  (restores land in the inbox) and refuse the inbox or anything that still
  has templates, which can't be trashed. `delete_folders` lifts children to
  the parent, like the app.
- Item tools take tasks, notes and templates alike (`move_items`,
  `delete_items`) instead of a copy per kind. Reason: fewer tools in every
  conversation.
- `move_items` moves done tasks and changes only their section. Reason: done
  tasks sort by completion; the app's move does the same.
- Templates and mindmaps are listed in `list_projects`, not their own list
  tools. Reason: both are small collections, and each tool costs context.
- `delete_items` deletes templates for good. Reason: they have no trash, and
  a separate tool would only repeat the ID list.
- `reorder_items` places after an item, or first, in a section, a day or the
  stash. Reason: one placement shape for every ordered list.
- Mindmap writes take node IDs; a map ID is its central topic's, so
  `delete_mindmap_nodes` deletes a map. Reason: one delete tool for both.
- `get_agenda` shows calendar events and takes `timeZone`. Reason: events are
  instants and the server doesn't know the user's zone.
- `convert_items` needs `repeatRule` for a template and answers
  `old-id → new line`. Reason: conversion replaces the ID, and a template
  without a rule would repeat daily by surprise.
- Task and note lines show `created <UTC date>`. Reason: reviews of stale
  items need an age, and a date costs a few tokens.
- `search` finds templates and comments
  (`2026-12-30-feat-search-comments-templates.md`). Reason: what was said in
  a thread is otherwise unreachable.
- A map is renamed by `mindmapName` on its ID in `update_mindmap_nodes`, and
  projects take `color`. Reason: fields on existing tools, not new tools.

## Surfaces

- v1: `createdByAgent` on every response with `createdBy`.
- Web and desktop: creator line, AI assistants settings.
- Sync: `agent_profiles` (version 15).
- Reverse states: unschedule, unstash, reopen, trash restore, move back,
  convert back, uncheck, delete agent.
- Docs: `docs/mcp.md`, `docs/sharing.md`, `docs/sync.md`, public API docs.
- MCP comments: tasks, notes, templates; viewers can't add them.

## Next

Gaps worth closing, roughly in order of how often an assistant would hit them:

- OAuth connectors (Claude custom connectors, ChatGPT): dynamic client
  registration and consent, creating an agent and its tokens. Needs a public
  server URL.
- An "edited" date on lines, from the newest field clock in the change
  record: a bounded extra read per view; add it if staleness reviews need it.
- Mindmaps: float topics at a point.
- Files: list an item's attachments; attach text or images an assistant
  produces.
- Agents: rename, limit to some spaces or to reading, rate limits, and an
  activity list of what an agent changed (edits and deletes are not attributed
  today).
