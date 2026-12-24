# MCP server for AI assistants

## Problem

People want Claude, ChatGPT and similar assistants to read and plan their
tasks. The v1 API is too fine-grained: a model pays a turn per call, so "plan
my week" would take dozens. Shared spaces record `createdBy` and reserve
`createdByAgent`, which nothing sets yet.

## Scope

- `POST /api/mcp`, stateless, authenticated with a registered agent's token
  (design in `docs/mcp.md`). 30 tools: reads `list_projects`, `get_project`,
  `get_agenda`, `search`, `get_items`, `list_trash`; item writes
  `create_tasks`, `update_tasks`, `schedule_tasks`, `create_notes`,
  `update_notes`, `move_items`, `convert_items`, `delete_items`,
  `restore_trash`; checklist writes `add_checklist_items`,
  `update_checklist_items`, `delete_checklist_items`; comment writes
  `add_comments`, `update_comments`, `delete_comments`; tree writes
  `create_project`, `create_folder`, `update_projects`, `update_folders`,
  `create_sections`, `update_sections`, `delete_projects`, `delete_sections`,
  `delete_folders`.
- Agents: an `agents` table; `createdByAgent` is set on every row MCP creates
  and shown in the details creator line ("You · via Claude") and in v1.
- Settings: an "AI assistants" group on the tokens page.
- Public docs: connecting Claude Code, Claude Desktop, self-hosted servers.

Out of scope: OAuth connectors (added later as another way to register an
agent), attributing edits and deletes, read-only agents and rate limits,
renaming agents, colors and backgrounds, creating or editing templates and
mindmaps through MCP, MCP prompts and resources. See Next.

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
- `convert_items` needs `repeatRule` for a template and answers
  `old-id → new line`. Reason: conversion replaces the ID, and a template
  without a rule would repeat daily by surprise.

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
- Dates on task lines: `created` from `createdAt` (done lines already show
  `done`). An "edited" date would come from the newest field clock in the
  change record, a bounded extra read per view; add it if staleness reviews
  need it.
- Comments in `search`; the search index skips them today.
- Templates: create and edit them directly (rule, time, nature, duration),
  find them through `search`, and show their nature, time and duration.
  Today one is made only by converting a task.
- Duplicating items (`copyItems`).
- Ordering: put a task at a position in a section, the daily list or the stash,
  not only at the end.
- Mindmaps: read a map as an outline, add topics, place tasks and notes,
  comment on topics. Until then a mindmap topic found by `search` leads
  nowhere.
- Project color in `create_project` and `update_projects`.
- Calendar events in `get_agenda`, so planning sees meetings.
- Files: list an item's attachments; attach text or images an assistant
  produces.
- Agents: rename, limit to some spaces or to reading, rate limits, and an
  activity list of what an agent changed (edits and deletes are not attributed
  today).
- MCP prompts such as "plan my week" or "weekly review".
