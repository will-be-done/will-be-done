import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { selectAsync } from "@will-be-done/hyperdb";
import {
  CURRENT_SYNC_VERSION,
  type SyncCommitResponse,
} from "@will-be-done/slices/common";
import {
  createAttachment,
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
import { SharingForbiddenError } from "../sharing/actions";
import {
  acceptInvite,
  disablePublicLink,
  enablePublicLink,
  inviteMember,
  previewPublicLink,
} from "../sharing/service";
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

  // Leaving removes the space for the viewer only. A member's delete is
  // refused rather than turned into a leave.
  expect((await deleteSpace(space.id, undefined, viewer)).status).toBe(403);
  expectResponseStatus(
    await deleteSpace(space.id, { action: "leave" }, viewer),
    204,
  );
  expect((await getSpace(space.id, viewer)).status).toBe(403);
  expectResponseStatus(
    await getSpace(space.id, requestOptions(ownerAuthorization)),
    200,
  );
});

test("a public link lets anyone read that space, without emails", async () => {
  const ownerAuthorization = await createAuthorization();
  const ownerId = await userIdOf(ownerAuthorization);
  const owner = requestOptions(ownerAuthorization);
  const { space, task } = await createTaskFixture(ownerAuthorization);
  const other = (await createSpaceFixture(ownerAuthorization)).space;
  const attachment = expectResponseStatus(
    await createAttachment(
      space.id,
      new Blob([new TextEncoder().encode("hello")]),
      {
        name: "hello.txt",
        mimeType: "text/plain",
        parentType: "task",
        parentId: task.id,
      },
      owner,
    ),
    201,
  ).data.attachment;

  const mainDB = await getMainHyperDB();
  const editor = await joinAs(space.id, ownerId, "editor");
  // eslint-disable-next-line @typescript-eslint/await-thenable -- Bun's rejects matchers are thenable at runtime.
  await expect(
    enablePublicLink(mainDB, {
      spaceId: space.id,
      actorId: await userIdOf(editor),
    }),
  ).rejects.toThrow(SharingForbiddenError);
  const { token } = await enablePublicLink(mainDB, {
    spaceId: space.id,
    actorId: ownerId,
  });
  expect(await previewPublicLink(mainDB, token)).toEqual({
    spaceId: space.id,
    spaceName: space.name,
  });

  const asGuest = (
    method: string,
    path: string,
    body?: unknown,
    shareToken = token,
  ) =>
    fetch(`${process.env.WBD_API_BASE_URL}${path}`, {
      method,
      headers: {
        "x-share-token": shareToken,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const openSession = (spaceId: string, shareToken = token) =>
    asGuest(
      "POST",
      `/api/sync/v4/space/${spaceId}/sessions`,
      {
        syncVersion: CURRENT_SYNC_VERSION,
        dbId: spaceId,
        dbType: "space",
        clientId: "guest-browser",
        expectedAcceptedClientCursor: null,
        coveredClientCursor: null,
        expectedAcknowledgedServerRevision: 0,
        appliedServerRevision: 0,
      },
      shareToken,
    );

  const session = await openSession(space.id);
  expect(session.status).toBe(200);
  const { uploadId } = (await session.json()) as { uploadId: string };
  const commit = await asGuest(
    "POST",
    `/api/sync/v4/space/${space.id}/sessions/${uploadId}/commit`,
    {
      chunkCount: 0,
      changeCount: 0,
      throughCursor: null,
      checksum: createHash("sha256").update("").digest("hex"),
    },
  );
  expect(commit.status).toBe(200);
  const { download } = (await commit.json()) as SyncCommitResponse;
  if (download.type !== "inline") throw new Error("Expected inline download");
  const tables = download.changesets.map((changeset) => changeset.tableName);
  expect(tables).toContain("tasks");
  // Members' emails are in the space, but not in what a guest receives.
  expect(
    await selectAsync((await getHyperDB(spaceDBConfig(space.id))).db, {
      selector: memberProfiles,
      args: {},
    }),
  ).not.toEqual([]);
  expect(tables).not.toContain("member_profiles");

  const write = await asGuest(
    "PUT",
    `/api/sync/v4/space/${space.id}/sessions/${uploadId}/chunks/0`,
    { checksum: "x", payload: "[]" },
  );
  expect(write.status).toBe(403);
  expect((await openSession(other.id)).status).toBe(403);

  const content = `/api/v1/spaces/${space.id}/attachments/${attachment.id}/content`;
  const file = await asGuest("GET", content);
  expect(file.status).toBe(200);
  expect(await file.text()).toBe("hello");
  expect(
    (
      await asGuest(
        "GET",
        `/api/v1/spaces/${other.id}/attachments/${attachment.id}/content`,
      )
    ).status,
  ).toBe(403);
  expect((await getSpace(space.id, { headers: {} })).status).toBe(401);

  // Turning the link off locks guests out at once.
  await disablePublicLink(mainDB, { spaceId: space.id, actorId: ownerId });
  expect(await previewPublicLink(mainDB, token)).toBeNull();
  expect((await openSession(space.id)).status).toBe(401);
  expect((await asGuest("GET", content)).status).toBe(401);
});
