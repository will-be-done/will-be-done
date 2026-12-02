import { getCurrentTraits } from "@will-be-done/hyperdb";

const currentUserTraitType = "currentUser";

export interface CurrentUserTrait {
  type: typeof currentUserTraitType;
  userId: string;
}

export const currentUserTrait = (userId: string) =>
  ({ type: currentUserTraitType, userId }) satisfies CurrentUserTrait;

// Absent in demo mode, migrations, and server-side merges.
export const getCurrentUserId = function* () {
  const traits = yield* getCurrentTraits();
  const trait = traits.find((t) => t.type === currentUserTraitType) as
    | CurrentUserTrait
    | undefined;
  return trait?.userId;
};

// Spread into a new row; rows cannot hold undefined.
export const createdByField = function* () {
  const userId = yield* getCurrentUserId();
  return userId === undefined ? {} : { createdBy: userId };
};

// Carries a row's creator to the row that replaces it, such as on conversion.
export const keepCreatedBy = ({ createdBy }: { createdBy?: string }) =>
  createdBy === undefined ? {} : { createdBy };
