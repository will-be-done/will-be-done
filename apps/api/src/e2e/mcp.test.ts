import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { asyncDispatch, selectAsync } from "@will-be-done/hyperdb";
import { trashedTasks } from "@will-be-done/slices/space";
import { spaceDBConfig } from "../db/configs";
import { getHyperDB, getMainHyperDB } from "../db/db";
import {
  createComment,
  createSpace,
  createTaskTemplate,
  getTask,
  listProjectFolders,
  listProjects,
  listSectionItems,
  listStashTasks,
} from "../generated/v1-client";
import { deleteAgent } from "../slices/agentsSlice";
import {
  createAgentAuthorization,
  createAuthorization,
  createSectionFixture,
  createTaskFixture,
  expectResponseStatus,
  joinAs,
  requestOptions,
  userIdOf,
} from "./harness";

const mcpUrl = () => new URL("/api/mcp", process.env.WBD_API_BASE_URL);

// MCP takes only an AI assistant's token; v1 calls use the user's own.
async function connectAgent(authorization: string, name = "Claude") {
  const agent = await createAgentAuthorization(authorization, name);
  return { ...agent, client: await connect(agent.authorization) };
}

async function connect(authorization: string) {
  const client = new Client({ name: "e2e", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(mcpUrl(), {
      requestInit: { headers: { Authorization: authorization } },
    }),
  );
  return client;
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text: string }[];
  return { isError: result.isError === true, text: content[0]?.text ?? "" };
}

function idOf(text: string, title: string) {
  const id = new RegExp(`${title} \\(([0-9a-f-]{36})\\)`).exec(text)?.[1];
  if (!id) throw new Error(`No ${title} in:\n${text}`);
  return id;
}

test("answers plain JSON-RPC requests and takes only an assistant's token", async () => {
  const listTools = (headers: Record<string, string>) =>
    fetch(mcpUrl(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });

  expect((await listTools({})).status).toBe(401);
  const authorization = await createAuthorization();
  const plain = await listTools({ Authorization: authorization });
  expect(plain.status).toBe(401);
  expect(await plain.text()).toContain("AI assistants");

  const agent = await createAgentAuthorization(authorization);
  // The self-hosting docs use this request to check a server.
  const response = await listTools({ Authorization: agent.authorization });
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    result: { tools: { name: string }[] };
  };
  expect(body.result.tools.map((tool) => tool.name)).toContain("get_agenda");

  await asyncDispatch(
    await getMainHyperDB(),
    deleteAgent({
      userId: await userIdOf(authorization),
      agentId: agent.agentId,
    }),
  );
  expect((await listTools({ Authorization: agent.authorization })).status).toBe(
    401,
  );
});

test("plans a day through bulk tools and reads it back", async () => {
  const authorization = await createAuthorization();
  const { space, project, projectSection, options } =
    await createSectionFixture(authorization);
  const { client, agentId } = await connectAgent(authorization);

  expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual([
    "list_projects",
    "get_project",
    "get_agenda",
    "search",
    "get_items",
    "create_tasks",
    "update_tasks",
    "schedule_tasks",
    "move_tasks",
    "delete_tasks",
    "add_comments",
    "update_comments",
    "delete_comments",
    "create_project",
    "create_folder",
    "update_projects",
    "update_folders",
    "delete_projects",
    "delete_folders",
  ]);

  const projects = await call(client, "list_projects", {});
  expect(projects.text).toContain(`(${project.id})`);
  expect(projects.text).toContain(`(${projectSection.id})`);

  const created = await call(client, "create_tasks", {
    tasks: [
      {
        title: "Write spec",
        sectionId: projectSection.id,
        date: "2026-12-03",
        time: "09:30",
        nature: "red",
        sensitive: true,
        checklist: ["Outline", "Draft"],
      },
      { title: "Buy milk", stash: true },
      { title: "Inbox thought" },
    ],
  });
  expect(created.isError).toBe(false);
  const specId = idOf(created.text, "Write spec");
  const milkId = idOf(created.text, "Buy milk");
  const thoughtId = idOf(created.text, "Inbox thought");
  expect(created.text).toContain(
    "2026-12-03 09:30 · red · sensitive · checklist 0/2",
  );

  const spec = expectResponseStatus(
    await getTask(space.id, specId, options),
    200,
  ).data.task;
  expect([spec.scheduledDate, spec.scheduledTime]).toEqual([
    "2026-12-03",
    "09:30",
  ]);
  // The user stays accountable; the agent is recorded as the writer.
  expect([spec.createdBy, spec.createdByAgent]).toEqual([
    await userIdOf(authorization),
    agentId,
  ]);
  // The caller's own items carry no creator marker.
  expect(created.text).not.toContain(" by ");
  const stash = expectResponseStatus(
    await listStashTasks(space.id, undefined, options),
    200,
  ).data.tasks;
  expect(stash.map((task) => task.id)).toEqual([milkId]);

  const agenda = await call(client, "get_agenda", {
    from: "2026-12-03",
    to: "2026-12-04",
  });
  expect(agenda.text).toContain("## 2026-12-03 Thu\n- [ ] Write spec");
  expect(agenda.text).toContain("## 2026-12-04 Fri · free");
  expect(agenda.text).toContain("## Stash\n- [ ] Buy milk");

  const scheduled = await call(client, "schedule_tasks", {
    changes: [
      { id: specId, date: null },
      { id: milkId, date: "2026-12-04", stash: false },
      { id: thoughtId, stash: true },
    ],
  });
  expect(scheduled.isError).toBe(false);
  expect(
    expectResponseStatus(await getTask(space.id, specId, options), 200).data
      .task.scheduledDate,
  ).toBeNull();
  expect(
    expectResponseStatus(
      await listStashTasks(space.id, undefined, options),
      200,
    ).data.tasks.map((task) => task.id),
  ).toEqual([thoughtId]);

  const updated = await call(client, "update_tasks", {
    updates: [
      {
        id: specId,
        title: "Write the spec",
        state: "done",
        nature: null,
        sensitive: false,
      },
    ],
  });
  expect(updated.text).toContain("- [x] Write the spec");
  const done = expectResponseStatus(
    await getTask(space.id, specId, options),
    200,
  ).data.task;
  expect([done.title, done.state, done.nature, done.sensitive]).toEqual([
    "Write the spec",
    "done",
    "unknown",
    false,
  ]);

  const moved = await call(client, "move_tasks", {
    moves: [{ id: thoughtId, sectionId: projectSection.id }],
  });
  expect(moved.isError).toBe(false);
  const projectView = await call(client, "get_project", {
    projectId: project.id,
  });
  expect(projectView.text).toContain(
    `## ${projectSection.title} (${projectSection.id}) · 1 items\n- [ ] Inbox thought (${thoughtId}) · stash`,
  );
  // A cut-off section continues from an offset.
  const rest = await call(client, "get_project", {
    projectId: project.id,
    sectionId: projectSection.id,
    offset: 1,
  });
  expect(rest.text).toContain(`(${projectSection.id}) · 1 items`);
  expect(rest.text).not.toContain(thoughtId);

  const items = await call(client, "get_items", { ids: [specId, "missing"] });
  expect(items.text).toContain("checklist:\n- [ ] Outline");
  expect(items.text).toContain("### Not found: missing");

  const search = await call(client, "search", { query: "milk" });
  expect(search.text).toContain(`Buy milk (${milkId})`);

  expect((await call(client, "delete_tasks", { ids: [milkId] })).isError).toBe(
    false,
  );
  expectResponseStatus(await getTask(space.id, milkId, options), 404);
  await client.close();
});

test("a failing batch entry applies nothing", async () => {
  const authorization = await createAuthorization();
  const { space, projectSection, options } =
    await createSectionFixture(authorization);
  const { client } = await connectAgent(authorization);

  const result = await call(client, "create_tasks", {
    tasks: [
      { title: "First", sectionId: projectSection.id },
      { title: "Second", sectionId: "missing-section" },
    ],
  });
  expect(result).toEqual({
    isError: true,
    text: "Nothing was applied. Entry #2: section missing-section not found",
  });
  expect(
    expectResponseStatus(
      await listSectionItems(space.id, projectSection.id, undefined, options),
      200,
    ).data.items,
  ).toEqual([]);
  await client.close();
});

test("creates a project with its sections and tasks", async () => {
  const authorization = await createAuthorization();
  await createSectionFixture(authorization);
  const { client } = await connectAgent(authorization);

  const result = await call(client, "create_project", {
    title: "Launch",
    sections: [
      { title: "Now", tasks: [{ title: "Ship", date: "2026-12-05" }] },
      { title: "Later" },
    ],
  });
  expect(result.isError).toBe(false);
  expect(result.text).toMatch(
    /^Created project:\n# Launch \(.+\)\n## Now \(.+\) · 1 items\n- \[ \] Ship \(.+\) · 2026-12-05\n## Later \(.+\) · 0 items$/,
  );
  await client.close();
});

test("asks for spaceId when the account has several spaces", async () => {
  const authorization = await createAuthorization();
  const { space, options } = await createSectionFixture(authorization);
  const { client } = await connectAgent(authorization);

  expect((await call(client, "list_projects", {})).isError).toBe(false);
  expectResponseStatus(await createSpace({ name: "Second" }, options), 201);
  const ambiguous = await call(client, "list_projects", {});
  expect(ambiguous.isError).toBe(true);
  expect(ambiguous.text).toContain(`(${space.id})`);
  expect(
    (await call(client, "list_projects", { spaceId: space.id })).isError,
  ).toBe(false);
  await client.close();
});

test("viewers read but can't write, and see who made what", async () => {
  const ownerAuthorization = await createAuthorization();
  const { space, projectSection } =
    await createSectionFixture(ownerAuthorization);
  const owner = await connectAgent(ownerAuthorization, "Claude Desktop");
  const made = await call(owner.client, "create_tasks", {
    tasks: [{ title: "Book venue", sectionId: projectSection.id }],
  });
  expect(made.isError).toBe(false);

  const viewerAuthorization = await joinAs(
    space.id,
    await userIdOf(ownerAuthorization),
    "viewer",
  );
  const viewer = await connectAgent(viewerAuthorization);

  const found = await call(viewer.client, "search", { query: "venue" });
  expect(found.text).toMatch(
    /Book venue \(.+\) · in .+ · by api-client-e2e-.+@example\.com · via Claude Desktop$/,
  );

  const refused = await call(viewer.client, "create_tasks", {
    tasks: [{ title: "Sneaky" }],
  });
  expect(refused).toEqual({
    isError: true,
    text: "You have view-only access to this space",
  });
  await owner.client.close();
  await viewer.client.close();
});

test("organizes projects into folders and deletes into the trash", async () => {
  const authorization = await createAuthorization();
  const { space, project, projectSection, options } =
    await createSectionFixture(authorization);
  const { client } = await connectAgent(authorization);

  expect(
    await call(client, "create_folder", {
      title: "Broken",
      projects: [
        { title: "Fine" },
        {
          title: "Bad",
          sections: [
            { title: "A" },
            {
              title: "B",
              tasks: [{ title: "Ok" }, { title: "T", time: "09:00" }],
            },
          ],
        },
      ],
    }),
  ).toEqual({
    isError: true,
    text: "Nothing was applied. project #2, section #2, task #2: time needs a date",
  });

  const folder = await call(client, "create_folder", {
    title: "Work",
    projects: [
      {
        title: "Hiring",
        sections: [{ title: "Now", tasks: [{ title: "Post job" }] }],
      },
      { title: "Launch" },
    ],
  });
  expect(folder.isError).toBe(false);
  const workId = idOf(folder.text, "folder: Work");
  const hiringId = idOf(folder.text, "Hiring");
  expect(folder.text).toMatch(
    /- folder: Work \(.+\)\n {2}- Hiring \(.+\) · 1 todo\n {4}- section: Now \(.+\) · 1\n {2}- Launch /,
  );

  // Moving the fixture project in puts it first; a folder can't go into itself.
  expect(
    (
      await call(client, "update_projects", {
        updates: [{ id: project.id, title: "Renamed", parentId: workId }],
      })
    ).text,
  ).toMatch(/- folder: Work \(.+\)\n {2}- Renamed /);
  expect(
    await call(client, "update_folders", {
      updates: [{ id: workId, parentId: hiringId }],
    }),
  ).toEqual({
    isError: true,
    text: "Nothing was applied. Entry #1: Cannot move a folder or project into itself",
  });
  const projects = expectResponseStatus(
    await listProjects(space.id, options),
    200,
  ).data.projects;
  expect(projects.find((p) => p.id === project.id)).toMatchObject({
    title: "Renamed",
    parentId: workId,
  });

  // Templates can't be trashed, so their project is kept.
  expectResponseStatus(
    await createTaskTemplate(
      space.id,
      projectSection.id,
      { title: "Weekly", repeatRule: "FREQ=WEEKLY;INTERVAL=1" },
      requestOptions(authorization),
    ),
    201,
  );
  const inboxId = projects.find((p) => p.isInbox)!.id;
  expect(
    (await call(client, "delete_projects", { ids: [hiringId, project.id] }))
      .text,
  ).toContain('Entry #2: project "Renamed" has recurring templates');
  expect(
    (await call(client, "delete_projects", { ids: [inboxId] })).text,
  ).toContain("the inbox cannot be deleted");

  const postJobId = idOf(
    (await call(client, "search", { query: "post job" })).text,
    "Post job",
  );
  expect(
    (await call(client, "delete_projects", { ids: [hiringId] })).isError,
  ).toBe(false);
  expectResponseStatus(await getTask(space.id, postJobId, options), 404);
  const trash = await selectAsync(
    (await getHyperDB(spaceDBConfig(space.id))).db,
    { selector: trashedTasks, args: {} },
  );
  expect(trash.map((row) => row.id)).toContain(postJobId);

  // Deleting the folder keeps what was inside it.
  expect(
    (await call(client, "delete_folders", { ids: [workId] })).isError,
  ).toBe(false);
  expect(
    expectResponseStatus(await listProjectFolders(space.id, options), 200).data
      .folders,
  ).toEqual([]);
  expect(
    expectResponseStatus(await listProjects(space.id, options), 200)
      .data.projects.filter((p) => !p.isInbox)
      .map((p) => [p.title, p.parentId]),
  ).toEqual(
    expect.arrayContaining([
      ["Renamed", null],
      ["Launch", null],
    ]),
  );
  await client.close();
});

test("comments on items, replies, edits and deletes in batches", async () => {
  const authorization = await createAuthorization();
  const { space, task, options } = await createTaskFixture(authorization);
  const { client } = await connectAgent(authorization);
  const commentId = (text: string) => {
    const id = /comment \(([0-9a-f-]{36})\)/.exec(text)?.[1];
    if (!id) throw new Error(`No comment in:\n${text}`);
    return id;
  };
  const details = async () =>
    (await call(client, "get_items", { ids: [task.id] })).text;

  expect(
    await call(client, "add_comments", {
      comments: [
        { itemId: task.id, text: "Lost" },
        { itemId: "missing", text: "Nope" },
      ],
    }),
  ).toEqual({
    isError: true,
    text: "Nothing was applied. Entry #2: item missing not found",
  });
  expect(await details()).not.toContain("comments:");

  // The user's own comment from the app carries no marker; the assistant's do.
  expectResponseStatus(
    await createComment(
      space.id,
      { parentType: "task", parentId: task.id, content: "From the app" },
      options,
    ),
    201,
  );
  const added = await call(client, "add_comments", {
    comments: [{ itemId: task.id, text: "Needs **a budget**" }],
  });
  expect(added.isError).toBe(false);
  const parentId = commentId(added.text);
  const reply = await call(client, "add_comments", {
    comments: [{ itemId: task.id, text: "Budget is 5k", replyToId: parentId }],
  });
  const replyId = commentId(reply.text);

  const edited = await call(client, "update_comments", {
    updates: [{ id: replyId, text: "Budget is 6k" }],
  });
  expect(edited.isError).toBe(false);
  const lines = (await details()).split("\n");
  const at = lines.indexOf("comments:");
  expect(lines.slice(at + 1)).toEqual([
    expect.stringMatching(/^- comment \(.+\) · \d{4}-\d\d-\d\d \d\d:\d\d UTC$/),
    "  From the app",
    expect.stringMatching(
      new RegExp(`^- comment \\(${parentId}\\) · .+ UTC · via you$`),
    ),
    "  Needs **a budget**",
    expect.stringMatching(
      new RegExp(`^  - reply \\(${replyId}\\) · .+ UTC · via you · edited$`),
    ),
    "    Budget is 6k",
  ]);

  const deleted = await call(client, "delete_comments", { ids: [parentId] });
  expect(deleted.isError).toBe(false);
  const after = await details();
  expect(after).toContain("From the app");
  expect(after).not.toContain(parentId);
  expect(after).not.toContain(replyId);
  await client.close();
});
