import {
  deleteRows,
  insert,
  selectFrom,
  upsert,
  v,
} from "@will-be-done/hyperdb";
import { uuidv7 } from "uuidv7";
import { action, selector } from "../builders";
import { agentsTable, tokensTable, type Agent, type Token } from "./tables";

export const agentById = selector({
  name: "agentById",
  args: { id: v.string() },
  handler: function* agentById({ id }) {
    return (yield* selectFrom(agentsTable, "byId")
      .where((q) => q.eq("id", id))
      .first()) as Agent | undefined;
  },
});

// A user connects a handful of assistants, so the list is small.
export const listUserAgents = selector({
  name: "listUserAgents",
  args: { userId: v.string() },
  handler: function* listUserAgents({ userId }) {
    const agents = (yield* selectFrom(agentsTable, "byUserId").where((q) =>
      q.eq("userId", userId),
    )) as Agent[];
    const tokens = (yield* selectFrom(tokensTable, "byUserId").where((q) =>
      q.eq("userId", userId),
    )) as Token[];

    const lastUsedAt = new Map<string, string>();
    // A password reset revokes every token but keeps agents for attribution;
    // an agent without a token is no longer connected.
    const connected = new Set(tokens.flatMap((token) => token.agentId ?? []));
    for (const token of tokens) {
      if (token.agentId === undefined || token.lastUsedAt === undefined) {
        continue;
      }
      const current = lastUsedAt.get(token.agentId);
      if (current === undefined || token.lastUsedAt > current) {
        lastUsedAt.set(token.agentId, token.lastUsedAt);
      }
    }

    return agents
      .filter(
        (agent) => agent.deletedAt === undefined && connected.has(agent.id),
      )
      .sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
      )
      .map((agent) => ({
        id: agent.id,
        name: agent.name,
        createdAt: agent.createdAt,
        lastUsedAt: lastUsedAt.get(agent.id) ?? null,
      }));
  },
});

export const createAgent = action({
  name: "createAgent",
  args: { userId: v.string(), name: v.string() },
  handler: function* createAgent({ userId, name }) {
    const createdAt = new Date().toISOString();
    const agent: Agent = { id: uuidv7(), userId, name, createdAt };
    // Not uuidv7: in the same millisecond it would share the public agent ID's
    // timestamp and counter, leaving only 32 random bits.
    const token: Token = {
      id: crypto.randomUUID(),
      userId,
      createdAt,
      agentId: agent.id,
    };
    yield* insert(agentsTable, [agent]);
    yield* insert(tokensTable, [token]);
    return { id: agent.id, name, createdAt, token: token.id };
  },
});

export const deleteAgent = action({
  name: "deleteAgent",
  args: { userId: v.string(), agentId: v.string() },
  handler: function* deleteAgent({ userId, agentId }) {
    const agent = yield* agentById({ id: agentId });
    if (!agent || agent.userId !== userId || agent.deletedAt !== undefined) {
      return false;
    }

    const tokens = (yield* selectFrom(tokensTable, "byUserId").where((q) =>
      q.eq("userId", userId),
    )) as Token[];
    const tokenIds = tokens
      .filter((token) => token.agentId === agentId)
      .map((token) => token.id);
    if (tokenIds.length > 0) yield* deleteRows(tokensTable, tokenIds);

    yield* upsert(agentsTable, [
      { ...agent, deletedAt: new Date().toISOString() },
    ]);
    return true;
  },
});
