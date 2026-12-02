import { createContext, use } from "react";
import type { SubscribableDB } from "@will-be-done/hyperdb";

export const UserDBContext = createContext<SubscribableDB | null>(null);

/** The signed-in user's database, where appearance settings sync. */
export function useUserDB() {
  const db = use(UserDBContext);
  if (!db) throw new Error("useUserDB must be used inside ThemeProvider");
  return db;
}
