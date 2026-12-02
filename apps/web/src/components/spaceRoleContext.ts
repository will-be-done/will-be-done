import { createContext, use } from "react";
import type { SpaceRole } from "@will-be-done/slices/user";

export const SpaceRoleContext = createContext<SpaceRole>("owner");

export const useSpaceRole = () => use(SpaceRoleContext);
export const useCanEditSpace = () => useSpaceRole() !== "viewer";
