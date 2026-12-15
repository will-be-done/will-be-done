import { selectAsync, type DB } from "@will-be-done/hyperdb";
import type { FastifyRequest } from "fastify";
import {
  agentProfilesTable,
  externalCalendarsTable,
  externalEventsTable,
  memberProfilesTable,
} from "@will-be-done/slices/space";
import { getMainHyperDB } from "../db/db";
import { hashEmailToken } from "../email/actions";
import { getPublicLinkByTokenHash } from "./actions";

export const SHARE_TOKEN_HEADER = "x-share-token";

// Members' emails, their agents, and personal calendars stay private to
// members.
export const guestHiddenTables = new Set(
  [
    memberProfilesTable,
    agentProfilesTable,
    externalCalendarsTable,
    externalEventsTable,
  ].map((table) => table.tableName),
);

export type Guest = { spaceId: string; id: string };

// A public link's token reads one space and nothing else. The ID names the
// link, so turning it off also orphans the guests' sync sessions.
export async function authenticateGuest(
  token: string | undefined,
  mainDB?: DB,
): Promise<Guest | null> {
  if (!token) return null;
  const tokenHash = hashEmailToken(token);
  const link = await selectAsync(mainDB ?? (await getMainHyperDB()), {
    selector: getPublicLinkByTokenHash,
    args: { tokenHash },
  });
  return link ? { spaceId: link.id, id: `guest:${tokenHash}` } : null;
}

export const requestShareToken = (request: FastifyRequest) => {
  const value = request.headers[SHARE_TOKEN_HEADER];
  return typeof value === "string" && value ? value : undefined;
};
