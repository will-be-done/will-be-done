import { OAuth2Client, CodeChallengeMethod } from "google-auth-library";
import { z } from "zod";
import type { GoogleConfig } from "./googleConfig";
import { codeChallenge, type SignInProvider } from "./provider";

export function createGoogleProvider(config: GoogleConfig): SignInProvider {
  const client = new OAuth2Client({
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    redirectUri: `${config.appUrl}/api/auth/google/callback`,
    transporterOptions: { timeout: 10_000, retry: false },
  });
  return {
    async authorizationUrl(flow, redirectUri) {
      return client.generateAuthUrl({
        redirect_uri: redirectUri,
        scope: ["openid", "email"],
        state: flow.id,
        nonce: flow.nonce,
        code_challenge: codeChallenge(flow),
        code_challenge_method: CodeChallengeMethod.S256,
        prompt: "select_account",
      });
    },
    async verify({ code }, flow, redirectUri) {
      const { tokens } = await client.getToken({
        code,
        redirect_uri: redirectUri,
        codeVerifier: flow.pkceVerifier,
      });
      if (!tokens.id_token) throw new Error("Missing Google ID token");
      const ticket = await client.verifyIdToken({
        idToken: tokens.id_token,
        audience: config.clientId,
      });
      const payload = ticket.getPayload();
      if (
        !payload ||
        payload.nonce !== flow.nonce ||
        !flow.nonce ||
        !z.string().min(1).max(255).safeParse(payload.sub).success ||
        payload.email_verified !== true ||
        !z.email().safeParse(payload.email).success
      ) {
        throw new Error("Invalid Google identity");
      }
      return {
        subject: payload.sub,
        email: payload.email!,
        emailAuthoritative:
          payload.email!.toLowerCase().endsWith("@gmail.com") ||
          Boolean(payload.hd),
      };
    },
  };
}
