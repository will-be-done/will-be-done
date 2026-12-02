import {
  Appearance,
  appearanceTable,
  Space,
  spacesTable,
  Theme,
  themesTable,
} from "./tables";

export type AnyTable =
  | typeof spacesTable
  | typeof themesTable
  | typeof appearanceTable;
export type AnyModel = Space | Theme | Appearance;
export type AnyModelType = AnyModel["type"];
