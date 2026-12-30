import { createHash } from "node:crypto";
import { z } from "zod";
import type { SignInFlow, SignInProfile } from "./tables";

export interface CallbackParams {
  code: string;
  // RFC 9207 issuer identification, which some IdPs require clients to check.
  iss?: string;
}

export interface SignInProvider {
  authorizationUrl(flow: SignInFlow, redirectUri: string): Promise<string>;
  verify(
    callback: CallbackParams,
    flow: SignInFlow,
    redirectUri: string,
  ): Promise<SignInProfile>;
}

export const codeChallenge = (flow: SignInFlow) =>
  createHash("sha256")
    .update(z.string().parse(flow.pkceVerifier))
    .digest("base64url");
