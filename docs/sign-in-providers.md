# Sign-in providers

Users can sign in with Google or with an OpenID Connect identity provider the
server's admin runs. Both run on one flow (`apps/api/src/sso`), and the server
can turn password sign-in off.

## How it works

- An identity is `(issuer, subject)` in the main DB's `user_identities`, never
  an email or a provider slug, so renaming a slug or removing and re-adding a
  provider keeps users' accounts. Its ID is a hash of the pair, so two accounts
  racing to link one identity cannot both win. An account holds at most one
  identity per issuer. Google links used to live on `users.googleSubject`;
  startup moves them (`migrateGoogleIdentities`) and clears the old fields, so
  rolling the server back to a version without `user_identities` is not
  supported: it would not recognize accounts that sign in with Google.
- Flows live in `sign_in_flows`, bound to their provider. Desktop and iOS open
  the launch URL in the system browser and get the result on a loopback
  listener at `/google-auth`; every provider uses that path because installed
  builds listen on it.
- Installed desktop and iOS builds only open launch URLs they allowlist.
  Builds that accept `/api/auth/oidc/<id>/launch` set `oidcSignIn` on their
  bridge; the web app hides OIDC buttons on older ones and asks for an update.
- An email that matches an account without this identity links only when the
  IdP vouches for it (`email_verified`, or a Gmail/Workspace address for
  Google) and the provider allows it: `WBD_OIDC_<ID>_LINK_BY_EMAIL=true`, or
  password login is off. Otherwise someone who can set that email in an IdP
  would take over the account.
- When the server sends email, the matching account must also have confirmed its
  address: someone else could have registered it, and would keep their password
  and sessions after the owner links it. A server without email delivery cannot
  confirm addresses, so it links unconfirmed accounts and accepts that risk.
- With `WBD_PASSWORD_LOGIN=false` the server refuses password login, signup,
  and reset; the password only confirms connecting and disconnecting providers.
  A user without one sets it once in Account settings, and a forgotten one
  cannot be replaced. Disconnecting needs another connected provider.

## Enable Google sign-in

Configure one Google OAuth web client for each deployment. The same client supports
browser, desktop, and iOS sign-in. Desktop opens Google in the system browser and
receives the result on a temporary `127.0.0.1` port that only it listens on. The
iOS app runs the same loopback flow inside the system sign-in sheet
(`ASWebAuthenticationSession`), because Google refuses OAuth in web views.

1. Open [Google Auth Platform](https://console.cloud.google.com/auth/overview) in
   your Google Cloud project. Configure the app branding, audience, and consent
   screen. While the app is in testing, add your test users.
2. Create an OAuth client with application type **Web application**. Add your
   deployment's callback under **Authorized redirect URIs**:

   ```text
   https://app.example.com/api/auth/google/callback
   ```

   For local development with Vite, register the frontend origin's callback:

   ```text
   http://localhost:5173/api/auth/google/callback
   ```

   Use the exact hostname and port you open in the browser. Vite forwards the
   callback to the API. You do not need a separate desktop OAuth client or access
   to Google APIs beyond the `openid` and `email` scopes.

3. Set these variables on the API process:

   ```sh
   WBD_GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
   WBD_GOOGLE_CLIENT_SECRET=your-client-secret
   WBD_GOOGLE_PUBLIC_APP_URL=https://app.example.com
   ```

   Use your secret manager for the client secret. Do not put the secret in a
   `VITE_` variable. `WBD_GOOGLE_PUBLIC_APP_URL` must be an origin without a path,
   query, or fragment. HTTPS is required except on localhost.

   For the hosted app, set `WBD_GOOGLE_PUBLIC_APP_URL` to either
   `https://app.will-be-done.app` or `https://app2.will-be-done.app`. Sign-in
   automatically uses the domain where it starts. Register both callback URLs
   in the Google OAuth client:

   ```text
   https://app.will-be-done.app/api/auth/google/callback
   https://app2.will-be-done.app/api/auth/google/callback
   ```

   Self-hosted deployments accept only their configured origin. Requests without
   an `Origin` header use `WBD_GOOGLE_PUBLIC_APP_URL`.

   To disable Google sign-in, leave all three variables unset. Partial
   configuration prevents API startup. For self-hosted desktop use, configure
   these variables on the server selected in the desktop app.

4. Configure account email delivery if users need to establish a password or
   confirm a third-party email address. Set `WBD_EMAIL_RESEND_API_KEY`,
   `WBD_EMAIL_FROM`, and `WBD_EMAIL_PUBLIC_APP_URL` together. Use the same public
   app URL for email links so recovery opens this deployment.

   Google sign-in works without email delivery. With password login on, a
   Google-created account cannot disconnect Google until its app email is
   confirmed and it has a password.

5. Restart the API. Startup backfills the normalized email index without changing
   existing user IDs, email spellings, passwords, or account data.
6. Open **Sign up** and select **Continue with Google**. Use a Google account that
   has no matching app account. Confirm that the app opens the spaces screen.
7. Open **Account settings**. To establish a password, select **Email me a
   password setup link** and follow the email link. Password setup signs out your
   existing sessions. Sign in again with your email and new password. With
   password login off, set the password directly in Account settings instead; it
   only confirms changes, and you keep signing in with Google.
8. To connect an existing account, sign in with its password, or through another
   provider when password login is off. Open **Account settings**, select
   **Connect Google**, choose the Google account, then confirm its email and your
   current app password. A different Google email is allowed; the app account
   email stays the same.
9. To disconnect Google, confirm the app email, enter the current app password,
   and select **Disconnect Google**. Existing app sessions remain active.
10. Test the desktop app against the same server. Select **Continue with Google**.
    The system browser opens Google directly. After Google responds, the browser
    returns to the desktop app's local listener and the app finishes signing in;
    the remaining tab can be closed. The app only accepts the one-time code sent
    to that listener, so a sign-in link started on another machine cannot finish
    there. Browser sign-in closes its Google tab and resumes in the original app
    tab. Cancellation and errors also return to the app. If automatic return is
    blocked, select **Return to Will Be Done** in the browser. Sign-in flows expire
    after ten minutes. If a flow expires or the browser closes, start again.

If Google sign-in reports an existing email, sign in with the account's existing
method and connect Google from Account settings. Use email password recovery if
you have forgotten the password. Google email matches link accounts
automatically only when password login is off.

If Google reports a redirect URI mismatch, compare its registered URI with
the domain where sign-in started plus `/api/auth/google/callback`. Check the hostname,
port, protocol, and trailing path exactly.

## Enable an OIDC provider

1. Create a confidential OAuth client in the IdP with the authorization code
   flow, the `openid email profile` scopes, and this redirect URI, where
   `<id>` is the provider's slug below:

   ```text
   https://todo.example.com/api/auth/oidc/<id>/callback
   ```

   The server authenticates with `client_secret_basic` and always sends PKCE.

2. Set these variables on the API process. Slugs are lowercase letters, digits,
   and underscores; the variables use the slug in upper case:

   ```sh
   WBD_OIDC_PROVIDERS=authentik
   WBD_OIDC_PUBLIC_APP_URL=https://todo.example.com
   WBD_OIDC_AUTHENTIK_ISSUER=https://auth.example.com/application/o/will-be-done/
   WBD_OIDC_AUTHENTIK_CLIENT_ID=...
   WBD_OIDC_AUTHENTIK_CLIENT_SECRET=...
   WBD_OIDC_AUTHENTIK_NAME=Authentik       # button label, defaults to the slug
   WBD_OIDC_AUTHENTIK_SIGNUP=true          # create accounts; default true
   WBD_OIDC_AUTHENTIK_LINK_BY_EMAIL=false  # default false
   ```

   The issuer must match the IdP's discovery document exactly, including a
   trailing slash. It must use HTTPS except on localhost. Missing variables
   stop the API at startup; an unreachable IdP does not, and its discovery is
   retried on the next sign-in. Failures are logged as
   `[Sign-in] <id> launch failed` (the IdP is unreachable or the issuer is
   wrong) and `[Sign-in] <id> callback failed`.

Issuers and client settings per IdP:

- **Authentik**: an OAuth2/OpenID provider with client type Confidential.
  Issuer `https://<host>/application/o/<application slug>/`. Its default email
  scope always sends `email_verified: false`, so accounts it creates have an
  unconfirmed email, and it never links accounts by email. To allow that, use a
  custom `email` scope mapping that returns `"email_verified": True`, only if
  users cannot change their own email in Authentik.
- **Pocket ID**: an OIDC client with the callback URL. Issuer is the Pocket ID
  URL, `https://<host>`.
- **Authelia**: a client under `identity_providers.oidc.clients` with
  `token_endpoint_auth_method: client_secret_basic` and the three scopes.
  Issuer is the Authelia URL. Authelia sends the email only from userinfo,
  which the server reads.
- **Keycloak**: an OpenID Connect client with Client authentication on and the
  standard flow. Issuer `https://<host>/realms/<realm>`.

### Test against real providers

`pnpm -C apps/web test:e2e:oidc` starts the four IdPs in Docker
(`scripts/e2e-oidc`), runs the API and web app against them with and without
password sign-in, and signs in through each one's own login page. It needs
Docker, Bun, `openssl`, Playwright's Chromium (`pnpm -C apps/web exec playwright
install chromium`), and free ports 5301-5304, 5180-5181, and 3210-3211. CI runs
it when sign-in code changes. After raising an image version in `compose.yaml`,
fix the login steps in `apps/web/e2e/oidc/oidc.spec.ts` if a login page changed.

## Turn password sign-in off

Set `WBD_PASSWORD_LOGIN=false` with Google or at least one OIDC provider
configured. Existing password users get in by signing in with an IdP whose
verified email matches their account, or by connecting the IdP in Account
settings before the switch. Google vouches only for Gmail and Workspace
addresses, so users with any other Google address must connect Google before the
switch. If the server sends email, they must also confirm their account's
address before the switch, or keep a signed-in device to do it from. API tokens
and MCP keep working.
