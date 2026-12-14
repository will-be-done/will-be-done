import { expect, test } from "bun:test";
import {
  convertTaskToNote,
  createComment,
  createMindmap,
  createMindmapNode,
  deleteComment,
  listComments,
  updateComment,
} from "../generated/v1-client";
import {
  createAuthorization,
  createTaskFixture,
  expectResponseStatus,
} from "./harness";
import { coverOperation } from "./operationCoverage";

test("covers every comment operation", async () => {
  const { space, task, options } = await createTaskFixture(
    await createAuthorization(),
  );
  const onTask = { parentType: "task", parentId: task.id } as const;

  const first = (
    await coverOperation(
      "createComment",
      createComment(space.id, { ...onTask, content: "First *one*" }, options),
      201,
    )
  ).data.comment;
  expect(first).toMatchObject({ ...onTask, content: "First *one*" });
  expect(first.createdBy).not.toBeNull();
  expect(first.createdBy).toBe(task.createdBy);
  const second = expectResponseStatus(
    await createComment(space.id, { ...onTask, content: "Second" }, options),
    201,
  ).data.comment;

  const listed = await coverOperation(
    "listComments",
    listComments(space.id, onTask, options),
    200,
  );
  expect(listed.data.comments.map(({ id }) => id)).toEqual([
    first.id,
    second.id,
  ]);

  const edited = await coverOperation(
    "updateComment",
    updateComment(space.id, first.id, { content: "Edited" }, options),
    200,
  );
  expect(edited.data.comment).toMatchObject({
    id: first.id,
    content: "Edited",
    createdAt: first.createdAt,
  });

  await coverOperation(
    "deleteComment",
    deleteComment(space.id, second.id, options),
    204,
  );
  expect(
    expectResponseStatus(await listComments(space.id, onTask, options), 200)
      .data.comments,
  ).toEqual([edited.data.comment]);
  expect(
    (await updateComment(space.id, second.id, { content: "x" }, options))
      .status,
  ).toBe(404);

  // Comments stay with the item when it becomes a note.
  const note = expectResponseStatus(
    await convertTaskToNote(space.id, task.id, options),
    200,
  ).data.note;
  expect(
    expectResponseStatus(
      await listComments(
        space.id,
        { parentType: "note", parentId: note.id },
        options,
      ),
      200,
    ).data.comments.map(({ id }) => id),
  ).toEqual([first.id]);
});

test("rejects empty comments and items that take none", async () => {
  const { space, task, options } = await createTaskFixture(
    await createAuthorization(),
  );
  const mindmap = expectResponseStatus(
    await createMindmap(space.id, { title: "Plan" }, options),
    201,
  ).data.mindmap;
  const taskNode = expectResponseStatus(
    await createMindmapNode(space.id, mindmap.id, { taskId: task.id }, options),
    201,
  ).data.node;

  expect(
    (
      await createComment(
        space.id,
        { parentType: "task", parentId: task.id, content: "  " },
        options,
      )
    ).status,
  ).toBe(400);
  // Text that derives empty Markdown, like an empty link, is empty too.
  expect(
    (
      await createComment(
        space.id,
        { parentType: "task", parentId: task.id, content: "[](x)" },
        options,
      )
    ).status,
  ).toBe(400);
  const kept = expectResponseStatus(
    await createComment(
      space.id,
      { parentType: "task", parentId: task.id, content: "Kept" },
      options,
    ),
    201,
  ).data.comment;
  expect(
    (await updateComment(space.id, kept.id, { content: "[](x)" }, options))
      .status,
  ).toBe(400);
  expect(
    (
      await createComment(
        space.id,
        { parentType: "note", parentId: task.id, content: "Hi" },
        options,
      )
    ).status,
  ).toBe(404);
  // A task node shows its task's comments.
  expect(
    (
      await createComment(
        space.id,
        { parentType: "mindmapNode", parentId: taskNode.id, content: "Hi" },
        options,
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await listComments(
        space.id,
        { parentType: "task", parentId: "missing" },
        options,
      )
    ).status,
  ).toBe(404);
});

test("replies join one thread and go with their comment", async () => {
  const { space, task, options } = await createTaskFixture(
    await createAuthorization(),
  );
  const onTask = { parentType: "task", parentId: task.id } as const;
  const create = async (content: string, replyToId?: string) =>
    expectResponseStatus(
      await createComment(
        space.id,
        { ...onTask, content, ...(replyToId ? { replyToId } : {}) },
        options,
      ),
      201,
    ).data.comment;

  const top = await create("Top");
  expect(top).toMatchObject({ replyToId: null, editedAt: null });
  const reply = await create("Reply", top.id);
  expect(reply.replyToId).toBe(top.id);
  // A reply to a reply joins the same thread.
  expect((await create("Nested", reply.id)).replyToId).toBe(top.id);

  expect(
    (
      await createComment(
        space.id,
        { ...onTask, content: "Lost", replyToId: "missing" },
        options,
      )
    ).status,
  ).toBe(404);

  const edited = expectResponseStatus(
    await updateComment(
      space.id,
      reply.id,
      { content: "Reply, edited" },
      options,
    ),
    200,
  ).data.comment;
  expect(edited.editedAt).toBeNumber();

  expect((await deleteComment(space.id, top.id, options)).status).toBe(204);
  expect(
    expectResponseStatus(await listComments(space.id, onTask, options), 200)
      .data.comments,
  ).toEqual([]);
});
