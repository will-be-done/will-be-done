import { createContext, use } from "react";

// Some rows (mindmap nodes, comments) live only in storage, and a storage read
// holds HybridDB's write lock. The side panel names the item the pointer or
// focus has reached; other items skip those reads, so focusing a task and
// adding one stays instant. Outside the panel nothing is named and reads run.
const StorageReadsItemId = createContext<string | null | undefined>(undefined);
export const StorageReadsItemIdProvider = StorageReadsItemId.Provider;

export function useStorageReadsAllowed(itemId: string) {
  const loadedItemId = use(StorageReadsItemId);
  return loadedItemId === undefined || loadedItemId === itemId;
}
