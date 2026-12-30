import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { asyncDispatch } from "@will-be-done/hyperdb";
import { generateTasksForTemplate } from "@will-be-done/slices/space";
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
    "create_notes",
    "update_notes",
    "move_items",
    "convert_items",
    "delete_items",
    "list_trash",
    "restore_trash",
    "add_checklist_items",
    "update_checklist_items",
    "delete_checklist_items",
    "add_comments",
    "update_comments",
    "delete_comments",
    "create_project",
    "create_folder",
    "update_projects",
    "update_folders",
    "create_sections",
    "update_sections",
    "delete_projects",
    "delete_sections",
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
      { title: "Inbox *thought*" },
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

  const moved = await call(client, "move_items", {
    moves: [{ id: thoughtId, sectionId: projectSection.id }],
  });
  expect(moved.isError).toBe(false);
  // Lines say when get_items has a description or comments to show.
  await call(client, "update_tasks", {
    updates: [{ id: thoughtId, content: "Why it *matters*" }],
  });
  await call(client, "add_comments", {
    comments: [{ itemId: thoughtId, text: "Agreed" }],
  });
  const projectView = await call(client, "get_project", {
    projectId: project.id,
  });
  // Titles read as plain text, not Markdown.
  expect(projectView.text).toContain(
    `## ${projectSection.title} (${projectSection.id}) · 1 items\n- [ ] Inbox thought (${thoughtId}) · stash · description · 1 comment`,
  );
  expect(projectView.text).not.toContain("done, latest first");
  const withDone = await call(client, "get_project", {
    projectId: project.id,
    includeDone: true,
  });
  expect(withDone.text).toMatch(
    new RegExp(
      `· 1 comment\\ndone, latest first · 1:\\n- \\[x\\] Write the spec \\(${specId}\\) · checklist 0/2 · done \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d UTC`,
    ),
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

  expect((await call(client, "delete_items", { ids: [milkId] })).text).toBe(
    "Moved 1 items to the trash. restore_trash with the same IDs undoes this.",
  );
  expectResponseStatus(await getTask(space.id, milkId, options), 404);
  const trash = await call(client, "list_trash", {});
  expect(trash.text).toMatch(
    new RegExp(`- \\[ \\] Buy milk \\(${milkId}\\) · trashed .+ UTC · was in `),
  );
  expect(
    await call(client, "restore_trash", { ids: [milkId, specId] }),
  ).toEqual({
    isError: true,
    text: `Nothing was applied. Entry #2: item ${specId} is not in the trash`,
  });
  expect((await call(client, "restore_trash", { ids: [milkId] })).text).toMatch(
    new RegExp(
      `^Restored 1 items:\\n- \\[ \\] Buy milk \\(${milkId}\\) · 2026-12-04`,
    ),
  );
  expectResponseStatus(await getTask(space.id, milkId, options), 200);
  expect((await call(client, "list_trash", {})).text).toBe(
    "The trash is empty.",
  );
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
  const template = expectResponseStatus(
    await createTaskTemplate(
      space.id,
      projectSection.id,
      { title: "Weekly", repeatRule: "FREQ=WEEKLY;INTERVAL=1" },
      requestOptions(authorization),
    ),
    201,
  ).data.template;
  const spaceDb = (await getHyperDB(spaceDBConfig(space.id))).db;
  await asyncDispatch(
    spaceDb,
    generateTasksForTemplate({
      templateId: template.id,
      toDate: Date.now() + 8 * 86_400_000,
    }),
  );
  expect(
    (await call(client, "get_project", { projectId: project.id })).text,
  ).toContain(`- [ ] Weekly (`);
  expect(
    (await call(client, "get_project", { projectId: project.id })).text,
  ).toContain(`from template (${template.id})`);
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
  // Its section is gone, so restoring puts it in the inbox.
  expect((await call(client, "list_trash", {})).text).toContain(
    `- [ ] Post job (${postJobId}) · trashed `,
  );
  expect((await call(client, "list_trash", {})).text).toContain(
    "· restores to the inbox",
  );
  expect(
    (await call(client, "restore_trash", { ids: [postJobId] })).isError,
  ).toBe(false);
  expect(
    (await call(client, "get_project", { projectId: inboxId })).text,
  ).toContain(`- [ ] Post job (${postJobId})`);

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

const sectionOrder = (projectView: string) =>
  [...projectView.matchAll(/^## .+ \(([0-9a-f-]{36})\)/gm)].map((m) => m[1]);

test("edits notes, sections and checklists in batches", async () => {
  const authorization = await createAuthorization();
  const { space, project, projectSection, options } =
    await createSectionFixture(authorization);
  const { client } = await connectAgent(authorization);
  const before = sectionOrder(
    (await call(client, "get_project", { projectId: project.id })).text,
  );

  const sections = await call(client, "create_sections", {
    sections: [
      { projectId: project.id, title: "Later" },
      { projectId: project.id, title: "First", afterSectionId: null },
    ],
  });
  expect(sections.isError).toBe(false);
  const laterId = idOf(sections.text, "section: Later");
  const firstId = idOf(sections.text, "section: First");
  const order = async () =>
    sectionOrder(
      (await call(client, "get_project", { projectId: project.id })).text,
    );
  expect(await order()).toEqual([firstId, ...before, laterId]);
  expect(
    (
      await call(client, "update_sections", {
        updates: [
          { id: firstId, title: "Top" },
          { id: laterId, afterSectionId: firstId },
        ],
      })
    ).text,
  ).toContain(`- section: Top (${firstId})`);
  expect(await order()).toEqual([firstId, laterId, ...before]);

  const inboxId = expectResponseStatus(
    await listProjects(space.id, options),
    200,
  ).data.projects.find((p) => p.isInbox)!.id;
  const [inboxSectionId] = sectionOrder(
    (await call(client, "get_project", { projectId: inboxId })).text,
  );
  expect(
    (
      await call(client, "create_sections", {
        sections: [{ projectId: inboxId, title: "More" }],
      })
    ).text,
  ).toContain("Entry #1: the inbox cannot have more sections");
  expect(
    (
      await call(client, "update_sections", {
        updates: [{ id: inboxSectionId, afterSectionId: null }],
      })
    ).text,
  ).toContain("Entry #1: the inbox section cannot be moved");
  expect(
    (await call(client, "delete_sections", { ids: [inboxSectionId] })).text,
  ).toContain("Entry #1: the inbox section cannot be deleted");

  const notes = await call(client, "create_notes", {
    notes: [
      { title: "Vendors", content: "Acme", sectionId: firstId },
      { title: "Loose idea" },
    ],
  });
  const vendorsId = idOf(notes.text, "note: Vendors");
  const ideaId = idOf(notes.text, "note: Loose idea");
  expect(notes.text).toContain(
    `- note: Vendors (${vendorsId}) · description · in ${project.title} / Top`,
  );
  const renamed = await call(client, "update_notes", {
    updates: [{ id: vendorsId, title: "Vendor list", content: null }],
  });
  expect(renamed.text).toContain(
    `- note: Vendor list (${vendorsId}) · in ${project.title} / Top`,
  );

  const tasks = await call(client, "create_tasks", {
    tasks: [
      { title: "Pack", sectionId: laterId, checklist: ["Socks"] },
      { title: "Old", sectionId: projectSection.id },
    ],
  });
  const packId = idOf(tasks.text, "Pack");
  const oldId = idOf(tasks.text, "Old");
  await call(client, "update_tasks", {
    updates: [{ id: oldId, state: "done" }],
  });
  // A done task moves with notes, and stays done.
  const moved = await call(client, "move_items", {
    moves: [
      { id: oldId, sectionId: laterId },
      { id: ideaId, sectionId: laterId },
    ],
  });
  expect(moved.text).toMatch(
    new RegExp(
      `- \\[x\\] Old \\(${oldId}\\) · done .+ UTC · in .+ / Later\n- note: Loose idea \\(${ideaId}\\) · in .+ / Later`,
    ),
  );

  const added = await call(client, "add_checklist_items", {
    items: [
      { itemId: packId, text: "Shoes", done: true },
      { itemId: packId, text: "Hat" },
    ],
  });
  expect(added.text).toMatch(
    /checklist 1\/3 .+\nchecklist:\n- \[ \] Socks \(.+\)\n- \[x\] Shoes \(.+\)\n- \[ \] Hat \(.+\)/,
  );
  const socksId = idOf(added.text, "Socks");
  const hatId = idOf(added.text, "Hat");
  expect(
    (
      await call(client, "add_checklist_items", {
        items: [{ itemId: vendorsId, text: "No" }],
      })
    ).text,
  ).toContain("Entry #1: notes have no checklist");
  expect(
    (
      await call(client, "update_checklist_items", {
        updates: [{ id: socksId, text: "Wool socks", state: "done" }],
      })
    ).text,
  ).toContain(`- [x] Wool socks (${socksId})`);
  const deleted = await call(client, "delete_checklist_items", {
    ids: [hatId],
  });
  expect(deleted.text).not.toContain("Hat");

  // Deleting a section trashes its tasks and notes.
  expect(
    (await call(client, "delete_sections", { ids: [laterId] })).isError,
  ).toBe(false);
  const trash = (await call(client, "list_trash", {})).text;
  for (const id of [packId, oldId, ideaId]) expect(trash).toContain(id);
  expect(await order()).toEqual([firstId, ...before]);
  expect((await call(client, "delete_items", { ids: [vendorsId] })).text).toBe(
    "Moved 1 items to the trash. restore_trash with the same IDs undoes this.",
  );
  await client.close();
});

test("converts between tasks, notes and templates", async () => {
  const authorization = await createAuthorization();
  const { space, project, projectSection, options } =
    await createSectionFixture(authorization);
  const { client } = await connectAgent(authorization);

  const taskId = idOf(
    (
      await call(client, "create_tasks", {
        tasks: [{ title: "Idea", sectionId: projectSection.id }],
      })
    ).text,
    "Idea",
  );
  await call(client, "add_comments", {
    comments: [{ itemId: taskId, text: "Keep this" }],
  });

  const toNote = await call(client, "convert_items", {
    conversions: [{ id: taskId, to: "note" }],
  });
  const noteId = idOf(toNote.text, "note: Idea");
  expect(toNote.text).toBe(
    `Converted 1 items; the old IDs are gone:\n- ${taskId} → note: Idea (${noteId}) · 1 comment · in ${project.title} / ${projectSection.title}`,
  );
  expectResponseStatus(await getTask(space.id, taskId, options), 404);
  expect(
    (
      await call(client, "convert_items", {
        conversions: [{ id: noteId, to: "note" }],
      })
    ).text,
  ).toContain(`Entry #1: ${noteId} is already a note`);

  const toTask = await call(client, "convert_items", {
    conversions: [{ id: noteId, to: "task" }],
  });
  const backId = idOf(toTask.text, "\\[ \\] Idea");
  expect(toTask.text).toContain(
    `- ${noteId} → [ ] Idea (${backId}) · 1 comment`,
  );
  await call(client, "add_checklist_items", {
    items: [{ itemId: backId, text: "Step" }],
  });

  expect(
    (
      await call(client, "convert_items", {
        conversions: [{ id: backId, to: "template" }],
      })
    ).text,
  ).toContain("Entry #1: a template needs a repeatRule");
  expect(
    (
      await call(client, "convert_items", {
        conversions: [{ id: backId, to: "template", repeatRule: "nonsense" }],
      })
    ).isError,
  ).toBe(true);
  const toTemplate = await call(client, "convert_items", {
    conversions: [
      { id: backId, to: "template", repeatRule: "FREQ=WEEKLY;BYDAY=MO" },
    ],
  });
  const templateId = idOf(toTemplate.text, "template: Idea");
  expect(toTemplate.text).toContain(
    `- ${backId} → template: Idea (${templateId}) · repeats FREQ=WEEKLY;BYDAY=MO · 1 comment`,
  );
  const details = (await call(client, "get_items", { ids: [templateId] })).text;
  expect(details).toContain("checklist:\n- [ ] Step");
  expect(details).toContain("Keep this");

  // Templates have no trash, so their sections and themselves are refused.
  expect(
    (await call(client, "delete_items", { ids: [templateId] })).text,
  ).toContain("Entry #1: " + templateId + " is a recurring template");
  expect(
    (await call(client, "delete_sections", { ids: [projectSection.id] })).text,
  ).toContain("has recurring templates; move them with move_items");

  const toNoteAgain = await call(client, "convert_items", {
    conversions: [{ id: templateId, to: "note" }],
  });
  const lastId = idOf(toNoteAgain.text, "note: Idea");
  expect(
    (await call(client, "get_items", { ids: [templateId, lastId] })).text,
  ).toMatch(new RegExp(`### Not found: ${templateId}\n\n### Note: Idea`));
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
