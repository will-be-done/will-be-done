import { getCurrentTraits } from "@will-be-done/hyperdb";

const currentUserTraitType = "currentUser";

export interface CurrentUserTrait {
  type: typeof currentUserTraitType;
  userId: string;
  // Set when the user acts through an AI assistant's token.
  agentId?: string;
}

export const currentUserTrait = (userId: string, agentId?: string) =>
  ({
    type: currentUserTraitType,
    userId,
    ...(agentId === undefined ? {} : { agentId }),
  }) satisfies CurrentUserTrait;

// The user is accountable for the row; the agent, if any, wrote it for them.
export interface Creator {
  createdBy?: string;
  createdByAgent?: string;
}

// Absent in demo mode, migrations, and server-side merges.
export const getCurrentUser = function* () {
  const traits = yield* getCurrentTraits();
  return traits.find((t) => t.type === currentUserTraitType) as
    | CurrentUserTrait
    | undefined;
};

export const getCurrentUserId = function* () {
  return (yield* getCurrentUser())?.userId;
};

// Spread into a new row; rows cannot hold undefined.
export const createdByField = function* () {
  const user = yield* getCurrentUser();
  if (!user) return {} as Creator;
  return {
    createdBy: user.userId,
    ...(user.agentId === undefined ? {} : { createdByAgent: user.agentId }),
  } as Creator;
};

// Carries a row's creator to the row that replaces it, such as on conversion.
export const keepCreatedBy = ({
  createdBy,
  createdByAgent,
}: Creator): Creator => ({
  ...(createdBy === undefined ? {} : { createdBy }),
  ...(createdByAgent === undefined ? {} : { createdByAgent }),
});

// A copy belongs to whoever makes it, not to the source's creator or agent.
export const withoutCreator = <T extends Creator>({
  createdBy: _createdBy,
  createdByAgent: _createdByAgent,
  ...row
}: T) => row;
