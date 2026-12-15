import { asyncDispatch, type DB } from "@will-be-done/hyperdb";
import type { FastifyRequest } from "fastify";
import { setSentryRequestUser } from "../instrument";
import { getMainHyperDB } from "../db/db";
import { validateToken } from "../slices/authSlice";

export interface AuthenticatedUser {
  id: string;
  email: string;
  // Set when the token belongs to an AI assistant.
  agentId?: string;
}

export interface TokenUsage {
  usedAt?: string;
  ip?: string;
  userAgent?: string;
}

const authenticatedRequestUsers = new WeakMap<
  FastifyRequest,
  AuthenticatedUser | null
>();

export function getAuthenticatedRequestUser(
  request: FastifyRequest,
): AuthenticatedUser | null | undefined {
  return authenticatedRequestUsers.get(request);
}

export async function authenticateBearerToken(
  authHeader?: string,
  mainDB?: DB,
  usage: TokenUsage = {},
): Promise<AuthenticatedUser | null> {
  if (!authHeader?.startsWith("Bearer ")) {
    return null;
  }

  const token = authHeader.slice("Bearer ".length);
  if (!token) {
    return null;
  }

  try {
    const validated = await asyncDispatch(
      mainDB ?? (await getMainHyperDB()),
      validateToken({
        tokenId: token,
        usedAt: usage.usedAt ?? new Date().toISOString(),
        ...(usage.ip !== undefined ? { ip: usage.ip } : {}),
        ...(usage.userAgent !== undefined
          ? { userAgent: usage.userAgent }
          : {}),
      }),
    );
    if (!validated) return null;
    const { user, agentId } = validated;
    return {
      id: user.id,
      email: user.email,
      ...(agentId !== undefined ? { agentId } : {}),
    };
  } catch (error) {
    console.error("Token validation error:", error);
    return null;
  }
}

export async function authenticateRequest(
  request: FastifyRequest,
  authHeader: string | undefined = request.headers.authorization,
  mainDB?: DB,
): Promise<AuthenticatedUser | null> {
  const userAgent = request.headers["user-agent"];

  const user = await authenticateBearerToken(authHeader, mainDB, {
    ip: request.ip,
    ...(userAgent !== undefined ? { userAgent } : {}),
  });
  authenticatedRequestUsers.set(request, user);
  setSentryRequestUser(request, user?.id ?? null);
  return user;
}
