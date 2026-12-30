import type { DB } from "@will-be-done/hyperdb";
import type { BackendAnalytics } from "../analytics";
import type { EmailTemplateConfig } from "../email/config";
import type { SignInConfig } from "./config";
import type { GoogleConfig } from "./googleConfig";
import {
  createSignInService,
  defaultRules,
  googleDefinition,
  oidcDefinition,
  type ProviderDefinition,
  type SignInRules,
  type SignInService,
} from "./service";

export interface SignInProviders {
  // Google first, then OIDC providers in WBD_OIDC_PROVIDERS order.
  byId: Map<string, SignInService>;
  rules: SignInRules;
}

export const noSignInProviders: SignInProviders = {
  byId: new Map(),
  rules: defaultRules,
};

export function createSignInProviders(
  db: DB,
  definitions: ProviderDefinition[],
  options: {
    passwordLogin?: boolean;
    now?: () => number;
    analytics?: BackendAnalytics;
    emailConfig?: EmailTemplateConfig;
  } = {},
): SignInProviders {
  const { passwordLogin = true, ...rest } = options;
  const rules: SignInRules = {
    passwordLogin,
    signInIssuers: definitions.map((definition) => definition.policy.issuer),
  };
  return {
    byId: new Map(
      definitions.map((definition) => [
        definition.id,
        createSignInService(db, definition, { ...rest, rules }),
      ]),
    ),
    rules,
  };
}

export function configuredDefinitions(
  google: GoogleConfig | null,
  config: SignInConfig,
): ProviderDefinition[] {
  return [
    ...(google ? [googleDefinition(google)] : []),
    ...config.providers.map((provider) =>
      oidcDefinition(provider, config.appUrl!),
    ),
  ];
}
