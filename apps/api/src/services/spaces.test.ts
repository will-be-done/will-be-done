import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { DB, execSync, selectSync, syncDispatch } from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import { spacesTable } from "@will-be-done/slices/user";
import {
  createInboxIfNotExists,
  registeredSpaceSyncableTables,
} from "@will-be-done/slices/space";
import { dbIdTrait } from "@will-be-done/slices/traits";
import {
  calendarSourcesBySpace,
  saveCalendarSource,
} from "../calendars/sources";
import { calendarSourcesTable } from "../calendars/tables";
import * as databases from "../db/db";
import { dbsTable, getDbById } from "../slices/dbSlice";
import { sharingTables } from "../sharing/tables";
import { ResourceNotFoundError } from "./errors";
import {
  createUserSpace,
  deleteUserSpace,
  getUserSpace,
  listUserSpaces,
  updateUserSpace,
} from "./spaces";

describe("space service", () => {
  afterEach(() => {
    mock.restore();
  });

  test("creates, updates, lists, and deletes spaces in the user's database", async () => {
    const userDB = new DB(new BptreeInmemDriver());
    const mainDB = new DB(new BptreeInmemDriver());
    execSync(userDB.loadTables([spacesTable]));
    const spaceDB = new DB(new BptreeInmemDriver(), {
      traits: [dbIdTrait("space", "00000000-0000-4000-8000-000000000001")],
    });
    execSync(
      mainDB.loadTables([dbsTable, ...sharingTables, calendarSourcesTable]),
    );
    execSync(spaceDB.loadTables(registeredSpaceSyncableTables));
    syncDispatch(spaceDB, createInboxIfNotExists({}));
    spyOn(databases, "getHyperDB").mockImplementation(
      (config) =>
        ({
          db: config.dbType === "space" ? spaceDB : userDB,
        }) as unknown as ReturnType<typeof databases.getHyperDB>,
    );

    const created = await createUserSpace({
      userId: "user-1",
      name: "Personal",
      mainDB,
    });

    expect(created).toMatchObject({ name: "Personal" });
    expect(created).not.toHaveProperty("type");
    expect(
      await getUserSpace({ userId: "user-1", spaceId: created.id }),
    ).toEqual(created);
    expect(
      selectSync(mainDB, {
        selector: getDbById,
        args: { id: created.id, type: "space" },
      }),
    ).toMatchObject({ id: created.id, userId: "user-1" });
    expect(await listUserSpaces({ userId: "user-1" })).toEqual([created]);
    expect(
      await updateUserSpace({
        userId: "user-1",
        spaceId: created.id,
        name: "Renamed",
        mainDB,
      }),
    ).toMatchObject({ id: created.id, name: "Renamed" });
    // eslint-disable-next-line @typescript-eslint/await-thenable -- Bun's rejects matchers are thenable at runtime.
    await expect(
      updateUserSpace({
        userId: "user-1",
        spaceId: "missing",
        name: "Missing",
        mainDB,
      }),
    ).rejects.toBeInstanceOf(ResourceNotFoundError);
    syncDispatch(
      mainDB,
      saveCalendarSource({
        source: {
          id: "source-1",
          userId: "user-1",
          spaceId: created.id,
          kind: "ics",
          name: "Feed",
          secret: "sealed",
          calendars: "[]",
          disabledCalendarKeys: "[]",
          status: "ok",
          lastError: null,
          lastSyncedAt: null,
          nextSyncAt: 0,
          createdAt: 0,
        },
      }),
    );
    expect(
      await deleteUserSpace({
        userId: "user-1",
        spaceId: created.id,
        action: "delete",
        mainDB,
      }),
    ).toBe(true);
    expect(
      selectSync(mainDB, {
        selector: calendarSourcesBySpace,
        args: { spaceId: created.id },
      }),
    ).toEqual([]);
    expect(await listUserSpaces({ userId: "user-1" })).toEqual([]);
    // Kept so that nobody else can register the deleted space.
    expect(
      selectSync(mainDB, {
        selector: getDbById,
        args: { id: created.id, type: "space" },
      }),
    ).toMatchObject({ userId: "user-1", deletedAt: expect.any(Number) });
    expect(
      await deleteUserSpace({
        userId: "user-1",
        spaceId: created.id,
        action: "delete",
        mainDB,
      }),
    ).toBe(false);
  });
});
