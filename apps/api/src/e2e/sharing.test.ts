import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { selectAsync } from "@will-be-done/hyperdb";
import {
  createSectionTask,
  createTaskTemplate,
  deleteSpace,
  getSpace,
  getTask,
  updateSpace,
  updateTaskTemplate,
} from "../generated/v1-client";
import { memberProfiles } from "@will-be-done/slices/space";
import { spaceDBConfig } from "../db/configs";
import { getHyperDB, getMainHyperDB } from "../db/db";
import { acceptInvite, inviteMember } from "../sharing/service";
import { getTokenById, getUserById } from "../slices/authSlice";
import {
  createAuthorization,
  createSpaceFixture,
  createTaskFixture,
  expectResponseStatus,
  requestOptions,
} from "./harness";

const userIdOf = async (authorization: string) => {
  const token = await selectAsync(await getMainHyperDB(), {
    selector: getTokenById,
    args: { id: authorization.slice("Bearer ".length) },
  });
  return token!.userId;
};

const joinAs = async (
  spaceId: string,
  ownerId: string,
  role: "editor" | "viewer",
) => {
  const authorization = await createAuthorization();
  const userId = await userIdOf(authorization);
  const mainDB = await getMainHyperDB();
  const { token } = await inviteMember(mainDB, undefined, {
    spaceId,
    actorId: ownerId,
    email: (await selectAsync(mainDB, {
      selector: getUserById,
      args: { id: userId },
    }))!.email,
    role,
  });
  await acceptInvite(mainDB, undefined, { userId, token });
  return authorization;
};

const spaceWrites = Object.entries(
  (
    JSON.parse(
      readFileSync(new URL("../../openapi.json", import.meta.url), "utf8"),
    ) as { paths: Record<string, Record<string, unknown>> }
  ).paths,
)
  // Renaming and deleting a space have rules of their own.
  .filter(([path]) => path.includes("{spaceId}/"))
  .flatMap(([path, operations]) =>
    Object.keys(operations)
      .filter((method) => method !== "get")
      .map((method) => ({ method: method.toUpperCase(), path })),
  );

// Every space write goes through one role check; this catches a new endpoint
// that skips it. Bodies are empty, so the check must come before validation.
test("a viewer is refused every write to a space", async () => {
  const ownerAuthorization = await createAuthorization();
  const { space } = await createSpaceFixture(ownerAuthorization);
  const viewer = await joinAs(
    space.id,
    await userIdOf(ownerAuthorization),
    "viewer",
  );
  expect(spaceWrites.length).toBeGreaterThan(40);

  const accepted = [];
  for (const { method, path } of spaceWrites) {
    const url = path
      .replace("{spaceId}", space.id)
      .replace(/\{[^}]+\}/g, "missing");
    const response = await fetch(`${process.env.WBD_API_BASE_URL}${url}`, {
      method,
      headers: { Authorization: viewer, "Content-Type": "application/json" },
      body: "{}",
    });
    if (response.status !== 403)
      accepted.push(`${method} ${path} ${response.status}`);
  }
  expect(accepted).toEqual([]);
});

test("a viewer of a shared space reads it but can't change it", async () => {
  const ownerAuthorization = await createAuthorization();
  const ownerId = await userIdOf(ownerAuthorization);
  const { space, projectSection, task } =
    await createTaskFixture(ownerAuthorization);
  expect(space.role).toBe("owner");
  expect(task.createdBy).toBe(ownerId);
  const template = expectResponseStatus(
    await createTaskTemplate(
      space.id,
      projectSection.id,
      { title: "Weekly", repeatRule: "FREQ=WEEKLY;INTERVAL=1" },
      requestOptions(ownerAuthorization),
    ),
    201,
  ).data.template;

  const viewerAuthorization = await createAuthorization();
  const viewerId = await userIdOf(viewerAuthorization);
  const viewer = requestOptions(viewerAuthorization);
  expect((await getSpace(space.id, viewer)).status).toBe(403);

  const mainDB = await getMainHyperDB();
  const { token } = await inviteMember(mainDB, undefined, {
    spaceId: space.id,
    actorId: ownerId,
    email: (await selectAsync(mainDB, {
      selector: getUserById,
      args: { id: viewerId },
    }))!.email,
    role: "viewer",
  });
  await acceptInvite(mainDB, undefined, { userId: viewerId, token });

  const shared = expectResponseStatus(await getSpace(space.id, viewer), 200);
  // Using the space records each member's email for the others' devices.
  const profiles = await selectAsync(
    (await getHyperDB(spaceDBConfig(space.id))).db,
    { selector: memberProfiles, args: {} },
  );
  expect(profiles.map((profile) => profile.id).sort()).toEqual(
    [ownerId, viewerId].sort(),
  );
  expect(shared.data.space).toMatchObject({ name: space.name, role: "viewer" });
  expectResponseStatus(await getTask(space.id, task.id, viewer), 200);

  const write = await createSectionTask(
    space.id,
    projectSection.id,
    { title: "Not allowed" },
    viewer,
  );
  expect(write.status).toBe(403);
  const templateWrite = await updateTaskTemplate(
    space.id,
    template.id,
    { title: "Not allowed" },
    viewer,
  );
  expect(templateWrite.status).toBe(403);

  // The name is shared: only managers change it, and every member sees it.
  expect((await updateSpace(space.id, { name: "Mine" }, viewer)).status).toBe(
    403,
  );
  expectResponseStatus(
    await updateSpace(
      space.id,
      { name: "Renamed" },
      requestOptions(ownerAuthorization),
    ),
    200,
  );
  expect(
    expectResponseStatus(await getSpace(space.id, viewer), 200).data.space.name,
  ).toBe("Renamed");

  // Leaving removes the space for the viewer only.
  expectResponseStatus(await deleteSpace(space.id, viewer), 204);
  expect((await getSpace(space.id, viewer)).status).toBe(403);
  expectResponseStatus(
    await getSpace(space.id, requestOptions(ownerAuthorization)),
    200,
  );
});
