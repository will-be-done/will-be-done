import { expect, test } from "bun:test";
import {
  createProject,
  createProjectFolder,
  deleteProjectFolder,
  getProject,
  getProjectFolder,
  listProjectFolders,
  listProjects,
  moveProject,
  updateProject,
  updateProjectFolder,
} from "../generated/v1-client";
import {
  createAuthorization,
  createSpaceFixture,
  expectResponseStatus,
} from "./harness";
import { coverOperation } from "./operationCoverage";

test("covers every project folder operation and nests projects", async () => {
  const { space, options, inbox } = await createSpaceFixture(
    await createAuthorization(),
  );
  expect(inbox.parentId).toBeNull();

  const work = (
    await coverOperation(
      "createProjectFolder",
      createProjectFolder(space.id, { title: "Work" }, options),
      201,
    )
  ).data.folder;
  expect(work).toMatchObject({ title: "Work", parentId: null });
  const clients = expectResponseStatus(
    await createProjectFolder(
      space.id,
      { title: "Clients", parentId: work.id },
      options,
    ),
    201,
  ).data.folder;
  expect(clients.parentId).toBe(work.id);

  const nested = expectResponseStatus(
    await createProject(
      space.id,
      { title: "Acme", parentId: clients.id },
      options,
    ),
    201,
  ).data.project;
  expect(nested.parentId).toBe(clients.id);
  const loose = expectResponseStatus(
    await createProject(space.id, { title: "Loose" }, options),
    201,
  ).data.project;
  expect(loose.parentId).toBeNull();

  const moved = expectResponseStatus(
    await updateProject(space.id, loose.id, { parentId: nested.id }, options),
    200,
  ).data.project;
  expect(moved.parentId).toBe(nested.id);

  const listedProjects = expectResponseStatus(
    await listProjects(space.id, options),
    200,
  ).data.projects;
  expect(listedProjects.map(({ id, parentId }) => [id, parentId])).toEqual([
    [inbox.id, null],
    [nested.id, clients.id],
    [loose.id, nested.id],
  ]);

  const listed = await coverOperation(
    "listProjectFolders",
    listProjectFolders(space.id, options),
    200,
  );
  expect(listed.data.folders).toEqual([work, clients]);
  expect(
    (
      await coverOperation(
        "getProjectFolder",
        getProjectFolder(space.id, clients.id, options),
        200,
      )
    ).data.folder,
  ).toEqual(clients);
  expect((await getProjectFolder(space.id, nested.id, options)).status).toBe(
    404,
  );

  for (const response of [
    updateProjectFolder(space.id, work.id, { parentId: nested.id }, options),
    updateProjectFolder(space.id, work.id, { parentId: work.id }, options),
    updateProject(space.id, nested.id, { parentId: loose.id }, options),
    updateProject(space.id, nested.id, { parentId: inbox.id }, options),
    updateProject(space.id, inbox.id, { parentId: work.id }, options),
    createProject(space.id, { title: "X", parentId: "missing" }, options),
    moveProject(
      space.id,
      nested.id,
      { placement: { kind: "after", anchorId: loose.id } },
      options,
    ),
  ]) {
    expect((await response).status).toBe(409);
  }

  const renamed = await coverOperation(
    "updateProjectFolder",
    updateProjectFolder(space.id, clients.id, { title: "Customers" }, options),
    200,
  );
  expect(renamed.data.folder).toMatchObject({
    title: "Customers",
    parentId: work.id,
  });

  expectResponseStatus(
    await moveProject(
      space.id,
      loose.id,
      { placement: { kind: "before", anchorId: clients.id } },
      options,
    ),
    200,
  );
  expect(
    expectResponseStatus(await getProject(space.id, loose.id, options), 200)
      .data.project.parentId,
  ).toBe(work.id);

  await coverOperation(
    "deleteProjectFolder",
    deleteProjectFolder(space.id, work.id, options),
    204,
  );
  expect((await getProjectFolder(space.id, work.id, options)).status).toBe(404);
  expect(
    expectResponseStatus(
      await getProjectFolder(space.id, clients.id, options),
      200,
    ).data.folder.parentId,
  ).toBeNull();
  expect(
    expectResponseStatus(
      await listProjects(space.id, options),
      200,
    ).data.projects.map(({ id, parentId }) => [id, parentId]),
  ).toEqual([
    [inbox.id, null],
    [loose.id, null],
    [nested.id, clients.id],
  ]);

  const unnested = expectResponseStatus(
    await updateProject(space.id, nested.id, { parentId: null }, options),
    200,
  ).data.project;
  expect(unnested.parentId).toBeNull();
});
