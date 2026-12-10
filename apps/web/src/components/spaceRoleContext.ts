import { createContext, use } from "react";
import { canWrite, type SpaceRole } from "@will-be-done/slices/user";

export const SpaceRoleContext = createContext<SpaceRole>("owner");

export const useSpaceRole = () => use(SpaceRoleContext);
export const useCanEditSpace = () => canWrite(useSpaceRole());
