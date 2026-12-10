import { expect, test } from "bun:test";
import {
  createAttachment,
  createProject,
  deleteProject,
  getProject,
  listProjects,
  moveProject,
  updateProject,
} from "../generated/v1-client";
import {
  createAuthorization,
  createSpaceFixture,
  expectResponseStatus,
} from "./harness";
import { coverOperation } from "./operationCoverage";

test("covers every project operation", async () => {
  const { space, options, inbox } = await createSpaceFixture(
    await createAuthorization(),
  );

  const initiallyListed = await coverOperation(
    "listProjects",
    listProjects(space.id, options),
    200,
  );
  expect(initiallyListed.data.projects).toContainEqual(inbox);

  const created = await coverOperation(
    "createProject",
    createProject(
      space.id,
      {
        title: "Project A",
        icon: "circle",
        color: "teal",
        placement: { kind: "last" },
      },
      options,
    ),
    201,
  );
  const projectA = created.data.project;
  expect(projectA.color).toBe("teal");
  const projectB = expectResponseStatus(
    await createProject(space.id, { title: "Project B" }, options),
    201,
  ).data.project;
  expect(projectB.color).toBeNull();

  const fetched = await coverOperation(
    "getProject",
    getProject(space.id, projectA.id, options),
    200,
  );
  expect(fetched.data.project.title).toBe("Project A");

  const updated = await coverOperation(
    "updateProject",
    updateProject(
      space.id,
      projectA.id,
      { title: "Updated project", icon: "star", color: "pink" },
      options,
    ),
    200,
  );
  expect(updated.data.project).toMatchObject({
    title: "Updated project",
    icon: "star",
    color: "pink",
  });
  const customColored = expectResponseStatus(
    await updateProject(space.id, projectA.id, { color: "#1a2B3c" }, options),
    200,
  ).data.project;
  expect(customColored.color).toBe("#1a2B3c");
  expectResponseStatus(
    await updateProject(space.id, projectA.id, { color: "#12345" }, options),
    400,
  );
  const uncolored = expectResponseStatus(
    await updateProject(space.id, projectA.id, { color: null }, options),
    200,
  ).data.project;
  expect(uncolored).toMatchObject({ title: "Updated project", color: null });

  const image = (name: string, mimeType: string) =>
    createAttachment(
      space.id,
      new Blob([new TextEncoder().encode(name)]),
      { name, mimeType },
      options,
    );
  const background = expectResponseStatus(
    await image("bg.png", "image/png"),
    201,
  ).data.attachment;
  const text = expectResponseStatus(await image("notes.txt", "text/plain"), 201)
    .data.attachment;
  expect(projectA.backgroundAttachmentId).toBeNull();
  expect(
    expectResponseStatus(
      await updateProject(
        space.id,
        projectA.id,
        { backgroundAttachmentId: background.id },
        options,
      ),
      200,
    ).data.project.backgroundAttachmentId,
  ).toBe(background.id);
  expect(
    expectResponseStatus(
      await listProjects(space.id, options),
      200,
    ).data.projects.find(({ id }) => id === projectA.id)
      ?.backgroundAttachmentId,
  ).toBe(background.id);
  expect(
    (
      await updateProject(
        space.id,
        projectA.id,
        { backgroundAttachmentId: text.id },
        options,
      )
    ).status,
  ).toBe(400);
  expect(
    expectResponseStatus(
      await updateProject(
        space.id,
        projectA.id,
        { backgroundAttachmentId: "preset:mmcSaJrRuCM" },
        options,
      ),
      200,
    ).data.project.backgroundAttachmentId,
  ).toBe("preset:mmcSaJrRuCM");
  expect(
    (
      await updateProject(
        space.id,
        projectA.id,
        { backgroundAttachmentId: "preset:unknown" },
        options,
      )
    ).status,
  ).toBe(400);
  expect(
    expectResponseStatus(
      await updateProject(
        space.id,
        projectA.id,
        { backgroundAttachmentId: null },
        options,
      ),
      200,
    ).data.project.backgroundAttachmentId,
  ).toBeNull();
  const withBackground = expectResponseStatus(
    await createProject(
      space.id,
      { title: "With background", backgroundAttachmentId: background.id },
      options,
    ),
    201,
  ).data.project;
  expect(withBackground.backgroundAttachmentId).toBe(background.id);
  const countBefore = expectResponseStatus(
    await listProjects(space.id, options),
    200,
  ).data.projects.length;
  expect(
    (
      await createProject(
        space.id,
        { title: "Text background", backgroundAttachmentId: text.id },
        options,
      )
    ).status,
  ).toBe(400);
  expect(
    expectResponseStatus(await listProjects(space.id, options), 200).data
      .projects,
  ).toHaveLength(countBefore);

  await coverOperation(
    "moveProject",
    moveProject(
      space.id,
      projectA.id,
      { placement: { kind: "after", anchorId: projectB.id } },
      options,
    ),
    200,
  );
  const reordered = expectResponseStatus(
    await listProjects(space.id, options),
    200,
  ).data.projects;
  expect(reordered.findIndex(({ id }) => id === projectA.id)).toBeGreaterThan(
    reordered.findIndex(({ id }) => id === projectB.id),
  );

  await coverOperation(
    "deleteProject",
    deleteProject(space.id, projectA.id, options),
    204,
  );
  expect((await getProject(space.id, projectA.id, options)).status).toBe(404);
});
