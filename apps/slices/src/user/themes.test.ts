import { describe, expect, it } from "vitest";
import { DB, execSync, selectSync, syncDispatch } from "@will-be-done/hyperdb";
import { BptreeInmemDriver } from "@will-be-done/hyperdb/drivers/inmemory";
import { appearanceTable, themesTable } from "./tables";
import {
  createTheme,
  defaultThemeId,
  deleteTheme,
  getAppearance,
  listThemes,
  themeColors,
  updateAppearance,
  updateTheme,
} from "./themes";

function createDB() {
  const db = new DB(new BptreeInmemDriver());
  execSync(db.loadTables([themesTable, appearanceTable]));
  return db;
}

const themeArgs = {
  name: "Aurora",
  light: { background: "#ffffff", accent: "#346bf1" },
  dark: { background: "#000000", accent: "#346bf1" },
  css: "",
};

describe("themes", () => {
  it("reads the default appearance before anything is saved", () => {
    const db = createDB();
    expect(selectSync(db, { selector: getAppearance, args: {} })).toMatchObject(
      { colorScheme: "dark", themeId: defaultThemeId },
    );
  });

  it("updates scheme and theme independently and ignores unknown schemes", () => {
    const db = createDB();
    syncDispatch(db, updateAppearance({ colorScheme: "light" }));
    syncDispatch(db, updateAppearance({ themeId: "forest" }));
    syncDispatch(db, updateAppearance({ colorScheme: "sepia" }));

    expect(selectSync(db, { selector: getAppearance, args: {} })).toMatchObject(
      { colorScheme: "light", themeId: "forest" },
    );
  });

  it("drops colors that are not hex", () => {
    const db = createDB();
    const theme = syncDispatch(
      db,
      createTheme({
        ...themeArgs,
        dark: { background: "#000", accent: "url(x)", text: "#f5f5f5" },
      }),
    );
    expect(themeColors(theme.dark)).toEqual({
      background: "#000",
      text: "#f5f5f5",
    });
    expect(themeColors("not json")).toEqual({});

    const updated = syncDispatch(
      db,
      updateTheme({ id: theme.id, ...themeArgs, light: { accent: "red" } }),
    );
    expect(themeColors(updated?.light ?? "")).toEqual({});
  });

  it("falls back to the default theme when the selected theme is deleted", () => {
    const db = createDB();
    const kept = syncDispatch(db, createTheme(themeArgs));
    const selected = syncDispatch(db, createTheme(themeArgs));
    syncDispatch(db, updateAppearance({ themeId: selected.id }));

    syncDispatch(db, deleteTheme({ id: kept.id }));
    expect(selectSync(db, { selector: getAppearance, args: {} }).themeId).toBe(
      selected.id,
    );

    syncDispatch(db, deleteTheme({ id: selected.id }));
    expect(selectSync(db, { selector: getAppearance, args: {} }).themeId).toBe(
      defaultThemeId,
    );
    expect(selectSync(db, { selector: listThemes, args: {} })).toEqual([]);
  });
});
