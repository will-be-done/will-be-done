import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  createSpace,
  getTask,
  listSectionItems,
  listStashTasks,
} from "../generated/v1-client";
import {
  createAuthorization,
  createSectionFixture,
  expectResponseStatus,
} from "./harness";

const mcpUrl = () => new URL("/api/mcp", process.env.WBD_API_BASE_URL);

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

test("answers plain JSON-RPC requests and rejects missing tokens", async () => {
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

  // The self-hosting docs use this request to check a server.
  const response = await listTools({
    Authorization: await createAuthorization(),
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    result: { tools: { name: string }[] };
  };
  expect(body.result.tools.map((tool) => tool.name)).toContain("get_agenda");
});

test("plans a day through bulk tools and reads it back", async () => {
  const authorization = await createAuthorization();
  const { space, project, projectSection, options } =
    await createSectionFixture(authorization);
  const client = await connect(authorization);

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
    "create_project",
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
  expect(created.text).toContain("2026-12-03 09:30 · red · checklist 0/2");

  const spec = expectResponseStatus(
    await getTask(space.id, specId, options),
    200,
  ).data.task;
  expect([spec.scheduledDate, spec.scheduledTime]).toEqual([
    "2026-12-03",
    "09:30",
  ]);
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
  expect(agenda.text).toContain("## Stash · 1\n- [ ] Buy milk");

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
      { id: specId, title: "Write the spec", state: "done", nature: null },
    ],
  });
  expect(updated.text).toContain("- [x] Write the spec");
  const done = expectResponseStatus(
    await getTask(space.id, specId, options),
    200,
  ).data.task;
  expect([done.title, done.state, done.nature]).toEqual([
    "Write the spec",
    "done",
    "unknown",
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
  const client = await connect(authorization);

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
  const client = await connect(authorization);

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
  const client = await connect(authorization);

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
