import { expect, test } from "bun:test";
import { selectAsync } from "@will-be-done/hyperdb";
import {
  createSectionTask,
  createTaskTemplate,
  deleteSpace,
  getSpace,
  getTask,
  updateTaskTemplate,
} from "../generated/v1-client";
import { getMainHyperDB } from "../db/db";
import { acceptInvite, inviteMember } from "../sharing/service";
import { getTokenById } from "../slices/authSlice";
import {
  createAuthorization,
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
    email: "viewer@example.com",
    role: "viewer",
  });
  await acceptInvite(mainDB, undefined, { userId: viewerId, token });

  const shared = expectResponseStatus(await getSpace(space.id, viewer), 200);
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

  // Leaving removes the space for the viewer only.
  expectResponseStatus(await deleteSpace(space.id, viewer), 204);
  expect((await getSpace(space.id, viewer)).status).toBe(403);
  expectResponseStatus(
    await getSpace(space.id, requestOptions(ownerAuthorization)),
    200,
  );
});
