import { TRPCError } from "@trpc/server";
import type { DB } from "@will-be-done/hyperdb";
import { z } from "zod";
import type { AccountEmailService } from "../email/service";
import { DatabaseAccessDeniedError } from "../services/databaseAccess";
import {
  BadRequestError,
  ConflictError,
  ResourceNotFoundError,
} from "../services/errors";
import {
  enforceRateLimit,
  protectedProcedure,
  publicProcedure,
  router,
} from "../trpc";
import { InviteNotFoundError, SharingForbiddenError } from "./actions";
import {
  acceptInvite,
  changeMemberRole,
  declineInvite,
  deleteOrLeaveSpace,
  disablePublicLink,
  enablePublicLink,
  inviteMember,
  listMembers,
  listMyInvites,
  previewInvite,
  previewPublicLink,
  removeMember,
  renameSpace,
  revokeInvite,
  transferOwnership,
} from "./service";

const inviteRole = z.enum(["admin", "editor", "viewer"]);
const spaceInput = z.object({ spaceId: z.string().min(1) });
const token = z.string().min(1).max(128);

const toTRPCError = (error: unknown) => {
  if (
    error instanceof SharingForbiddenError ||
    error instanceof DatabaseAccessDeniedError
  )
    return new TRPCError({ code: "FORBIDDEN", message: error.message });
  if (error instanceof InviteNotFoundError)
    return new TRPCError({ code: "NOT_FOUND", message: error.message });
  if (error instanceof ResourceNotFoundError)
    return new TRPCError({ code: "NOT_FOUND", message: error.message });
  if (error instanceof ConflictError)
    return new TRPCError({ code: "CONFLICT", message: error.message });
  if (error instanceof BadRequestError)
    return new TRPCError({ code: "BAD_REQUEST", message: error.message });
  return error;
};

const mapErrors = async <T>(run: () => Promise<T>) => {
  try {
    return await run();
  } catch (error) {
    throw toTRPCError(error);
  }
};

export function sharingRouter(
  mainDB: DB,
  accountEmail: AccountEmailService | undefined,
) {
  return router({
    members: protectedProcedure
      .input(spaceInput)
      .query(({ ctx, input }) =>
        mapErrors(() =>
          listMembers(mainDB, { spaceId: input.spaceId, userId: ctx.user.id }),
        ),
      ),
    invite: protectedProcedure
      .input(
        spaceInput.extend({
          email: z.string().trim().pipe(z.email()),
          role: inviteRole,
        }),
      )
      .use(enforceRateLimit("spaceInvite"))
      .mutation(({ ctx, input }) =>
        mapErrors(() =>
          inviteMember(mainDB, accountEmail, {
            spaceId: input.spaceId,
            actorId: ctx.user.id,
            email: input.email,
            role: input.role,
          }),
        ),
      ),
    revokeInvite: protectedProcedure
      .input(spaceInput.extend({ inviteId: z.string().min(1) }))
      .mutation(({ ctx, input }) =>
        mapErrors(() =>
          revokeInvite(mainDB, {
            spaceId: input.spaceId,
            actorId: ctx.user.id,
            inviteId: input.inviteId,
          }),
        ),
      ),
    changeRole: protectedProcedure
      .input(spaceInput.extend({ userId: z.string().min(1), role: inviteRole }))
      .mutation(({ ctx, input }) =>
        mapErrors(() =>
          changeMemberRole(mainDB, {
            spaceId: input.spaceId,
            actorId: ctx.user.id,
            userId: input.userId,
            role: input.role,
          }),
        ),
      ),
    transferOwnership: protectedProcedure
      .input(spaceInput.extend({ userId: z.string().min(1) }))
      .mutation(({ ctx, input }) =>
        mapErrors(() =>
          transferOwnership(mainDB, {
            spaceId: input.spaceId,
            actorId: ctx.user.id,
            userId: input.userId,
          }),
        ),
      ),
    removeMember: protectedProcedure
      .input(spaceInput.extend({ userId: z.string().min(1) }))
      .mutation(({ ctx, input }) =>
        mapErrors(() =>
          removeMember(mainDB, {
            spaceId: input.spaceId,
            actorId: ctx.user.id,
            userId: input.userId,
          }),
        ),
      ),
    rename: protectedProcedure
      .input(spaceInput.extend({ name: z.string().trim().min(1) }))
      .mutation(({ ctx, input }) =>
        mapErrors(() =>
          renameSpace(mainDB, {
            spaceId: input.spaceId,
            userId: ctx.user.id,
            name: input.name,
          }),
        ),
      ),
    // Owners delete the space for everyone; anyone else leaves it.
    deleteOrLeave: protectedProcedure
      .input(spaceInput.extend({ action: z.enum(["delete", "leave"]) }))
      .mutation(({ ctx, input }) =>
        mapErrors(() =>
          deleteOrLeaveSpace(mainDB, {
            spaceId: input.spaceId,
            userId: ctx.user.id,
            action: input.action,
          }),
        ),
      ),
    // Making a new link is turning it on again.
    enablePublicLink: protectedProcedure
      .input(spaceInput)
      .mutation(({ ctx, input }) =>
        mapErrors(() =>
          enablePublicLink(mainDB, {
            spaceId: input.spaceId,
            actorId: ctx.user.id,
          }),
        ),
      ),
    disablePublicLink: protectedProcedure
      .input(spaceInput)
      .mutation(({ ctx, input }) =>
        mapErrors(() =>
          disablePublicLink(mainDB, {
            spaceId: input.spaceId,
            actorId: ctx.user.id,
          }),
        ),
      ),
    previewPublicLink: publicProcedure
      .input(z.object({ token }))
      .use(enforceRateLimit("spacePublicLinkOpen"))
      .query(({ input }) => previewPublicLink(mainDB, input.token)),
    previewInvite: publicProcedure
      .input(z.object({ token }))
      .use(enforceRateLimit("spaceInviteConsume"))
      .query(({ input }) => previewInvite(mainDB, input.token)),
    myInvites: protectedProcedure.query(({ ctx }) =>
      listMyInvites(mainDB, accountEmail, ctx.user.id),
    ),
    acceptInvite: protectedProcedure
      .input(
        z.union([
          z.object({ token }),
          z.object({ inviteId: z.string().min(1) }),
        ]),
      )
      .use(enforceRateLimit("spaceInviteConsume"))
      .mutation(({ ctx, input }) =>
        mapErrors(() =>
          acceptInvite(mainDB, accountEmail, { userId: ctx.user.id, ...input }),
        ),
      ),
    declineInvite: protectedProcedure
      .input(z.object({ inviteId: z.string().min(1) }))
      .mutation(({ ctx, input }) =>
        declineInvite(mainDB, accountEmail, {
          userId: ctx.user.id,
          inviteId: input.inviteId,
        }),
      ),
  });
}
