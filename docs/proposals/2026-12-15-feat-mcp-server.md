# MCP server for AI assistants

## Problem

People want Claude, ChatGPT and similar assistants to read and plan their
tasks. The v1 API is too fine-grained: a model pays a turn per call, so "plan
my week" would take dozens. Shared spaces record `createdBy` and reserve
`createdByAgent`, which nothing sets yet.

## Scope

- `POST /api/mcp`, stateless, authenticated with a registered agent's token
  (design in `docs/mcp.md`). 19 tools: reads `list_projects`, `get_project`,
  `get_agenda`, `search`, `get_items`; task writes `create_tasks`,
  `update_tasks`, `schedule_tasks`, `move_tasks`, `delete_tasks`; comment
  writes `add_comments`, `update_comments`, `delete_comments`; tree writes
  `create_project`, `create_folder`, `update_projects`, `update_folders`,
  `delete_projects`, `delete_folders`.
- Agents: an `agents` table; `createdByAgent` is set on every row MCP creates
  and shown in the details creator line ("You · via Claude") and in v1.
- Settings: an "AI assistants" group on the tokens page.
- Public docs: connecting Claude Code, Claude Desktop, self-hosted servers.

Out of scope: OAuth connectors (added later as another way to register an
agent), attributing edits and deletes, read-only agents and rate limits,
renaming agents, colors and backgrounds, templates, notes, checklists and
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
- `delete_projects` trashes tasks and notes first (restores land in the
  inbox) and refuses the inbox or a project that still has templates, which
  can't be trashed. `delete_folders` lifts children to the parent, like the
  app.

## Surfaces

- v1: `createdByAgent` on every response with `createdBy`.
- Web and desktop: creator line, AI assistants settings.
- Sync: `agent_profiles` (version 15).
- Reverse states: unschedule, unstash, reopen, trash restore, move back,
  delete agent.
- Docs: `docs/mcp.md`, `docs/sharing.md`, `docs/sync.md`, public API docs.
- MCP comments: tasks, notes, templates; viewers can't add them.

## Next

Gaps worth closing, roughly in order of how often an assistant would hit them:

- OAuth connectors (Claude custom connectors, ChatGPT): dynamic client
  registration and consent, creating an agent and its tokens. Needs a public
  server URL.
- Plain-text titles in every view. Titles are stored as Markdown, so lines
  show escapes such as `https\://www\.` and `&#x20;`; send
  `richTextMarkdownToPlainText`, show `[image]` for an image-only title, and
  say in tool descriptions that written titles are Markdown.
- Dates on task lines: `created` from `createdAt` and `done` from
  `lastToggledAt`. An "edited" date would come from the newest field clock in
  the change record, a bounded extra read per view; add it if staleness
  reviews need it.
- Done tasks in `get_project` (`includeDone`): the most recently completed
  per section through `byProjectSectionIdStatesToggledAt`, with `…N more`.
  Today an assistant can't tell an open task from one already done.
- Markers that say when `get_items` is worth a call: `· notes` for a
  description and `· N comments` on `get_project` and `get_agenda` lines
  (checklist counts already show). Comments in `search` too; the search index
  skips them today.
- Notes and templates: create, edit and delete them; today MCP only reads
  them.
- Sections in existing projects: add, rename, reorder, delete. Today they are
  made only with `create_project`.
- Checklists after creation: add, check, uncheck, remove items.
- Trash: list it and restore from it, so an assistant can undo its own
  deletes.
- Ordering: put a task at a position in a section, the daily list or the stash,
  not only at the end.
- Mindmaps: read a map as an outline, add topics, place tasks and notes,
  comment on topics.
- Calendar events in `get_agenda`, so planning sees meetings.
- Files: list an item's attachments; attach text or images an assistant
  produces.
- Agents: rename, limit to some spaces or to reading, rate limits, and an
  activity list of what an agent changed (edits and deletes are not attributed
  today).
- MCP prompts such as "plan my week" or "weekly review".
