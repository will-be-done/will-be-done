import * as client from "openid-client";
import { z } from "zod";
import type { OidcProviderConfig } from "./config";
import { codeChallenge, type SignInProvider } from "./provider";

const TIMEOUT_SECONDS = 10;
const claimsSchema = z.object({
  email: z.email().optional(),
  email_verified: z.unknown().optional(),
});

export function createOidcProvider(
  config: Pick<OidcProviderConfig, "issuer" | "clientId" | "clientSecret">,
): SignInProvider {
  const issuer = new URL(config.issuer);
  let discovered: Promise<client.Configuration> | undefined;
  // Discovered on first use and cached, so an IdP that is down does not stop
  // the server from starting; a failed discovery is retried next time.
  const configuration = () =>
    (discovered ??= client
      .discovery(
        issuer,
        config.clientId,
        undefined,
        client.ClientSecretBasic(config.clientSecret),
        {
          timeout: TIMEOUT_SECONDS,
          execute:
            issuer.protocol === "http:" ? [client.allowInsecureRequests] : [],
        },
      )
      .catch((error: unknown) => {
        discovered = undefined;
        throw error;
      }));

  return {
    async authorizationUrl(flow, redirectUri) {
      return client.buildAuthorizationUrl(await configuration(), {
        redirect_uri: redirectUri,
        scope: "openid email profile",
        state: flow.id,
        nonce: z.string().parse(flow.nonce),
        code_challenge: codeChallenge(flow),
        code_challenge_method: "S256",
      }).href;
    },
    async verify({ code, iss }, flow, redirectUri) {
      const oidc = await configuration();
      const callback = new URL(redirectUri);
      callback.searchParams.set("code", code);
      callback.searchParams.set("state", flow.id);
      if (iss) callback.searchParams.set("iss", iss);
      const tokens = await client.authorizationCodeGrant(oidc, callback, {
        pkceCodeVerifier: z.string().parse(flow.pkceVerifier),
        expectedNonce: z.string().parse(flow.nonce),
        expectedState: flow.id,
        idTokenExpected: true,
      });
      const idToken = tokens.claims();
      if (!idToken) throw new Error("Missing ID token");
      const subject = z.string().min(1).max(255).parse(idToken.sub);
      // Authelia, among others, puts email only in the userinfo response.
      const userInfo = oidc.serverMetadata().userinfo_endpoint
        ? await client.fetchUserInfo(oidc, tokens.access_token, subject)
        : {};
      const fromToken = claimsSchema.parse(idToken);
      const fromUserInfo = claimsSchema.parse(userInfo);
      const source = fromUserInfo.email ? fromUserInfo : fromToken;
      const { email } = source;
      if (!email) throw new Error("The identity provider sent no email");
      // email_verified vouches only for the address sent along with it.
      const verified =
        source.email_verified ??
        (fromToken.email === email ? fromToken.email_verified : undefined);
      return { subject, email, emailAuthoritative: verified === true };
    },
  };
}
