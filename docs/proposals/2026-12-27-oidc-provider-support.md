# OIDC sign-in providers

## Problem

Self-hosters run their own identity provider (Authentik, Pocket ID, Authelia,
Keycloak) and want to sign in with it. The server only knows Google, and stores
that link on `users.googleSubject`.

## Scope

- A generic OIDC client (discovery, PKCE, nonce, userinfo), several providers
  per server, configured by env. Google runs on the same flow code.
- An optional SSO-only mode that turns off password sign-in.
- Out of scope: the hosted app, Apple/Microsoft/GitHub, group or role claims,
  RP-initiated logout, an admin UI.

## Decisions

1. Env: `WBD_OIDC_PROVIDERS=authentik,pocketid`, then
   `WBD_OIDC_<ID>_ISSUER|CLIENT_ID|CLIENT_SECRET|NAME|SIGNUP|LINK_BY_EMAIL`.
   `WBD_OIDC_PUBLIC_APP_URL` is the origin for redirect URIs.
   Self-hosters run several IdPs rarely, but env keeps docker-compose simple.
2. Routes `/api/auth/oidc/<id>/{launch,callback}`; Google keeps
   `/api/auth/google/*` so installed desktop and iOS builds keep working. The
   old `google.*` tRPC calls stay as an adapter over `signIn.*` for now, because
   the iOS app opens its cached web build first.
3. An identity is `(issuer, subject)` in `user_identities`, never an email or a
   slug. Google links move there at startup; rolling the server back after that
   is not supported. One identity per issuer per user.
4. An email match with an account that has not linked the IdP is refused,
   unless `_LINK_BY_EMAIL=true` and the IdP says `email_verified: true`. For
   Google, only Gmail and Workspace addresses count as verified. If the server
   sends email, the account must also have confirmed its address, since someone
   else could have registered it; without email delivery nobody can, so it links.
5. `_SIGNUP` (default true) allows creating accounts through that IdP.
6. A new account's email is verified only when `email_verified` is true.
7. `WBD_PASSWORD_LOGIN=false` (needs a provider) refuses password sign-in,
   sign-up and reset on the server, and hides them in the apps. Then:
   - the password only confirms changes; a user without one may set it in
     Account settings from any session; a forgotten one cannot be replaced;
   - email matches link without `_LINK_BY_EMAIL`; the other checks in 4 apply;
   - connecting a provider needs the password ("set a password first");
   - disconnecting needs the password and another connected provider.
     With password login on, every provider follows today's Google rules.
8. A provider removed from config keeps its identity rows, hidden; they work
   again if the same issuer returns. Google is the exception, as before this
   change: an unconfigured Google stays listed in Account settings while it is
   connected, so the user can disconnect it.
9. New desktop and iOS builds accept the OIDC launch path and say so on their
   bridge; older builds hide OIDC buttons and ask for an update.

The anyone-with-a-session first password (7) is a deliberate tradeoff: such a
session can then connect another IdP account.

## Surfaces

- Entry points: sign-in, sign-up, Account settings (connect, disconnect, set
  password); web, desktop, iOS.
- Reverse states: connect/disconnect, password login on again restores forms.
- v1 API and MCP: unchanged; tokens keep working.
- Sync: none; main-DB tables only.
- Tests: `apps/web/e2e/oidc` signs in through all four IdPs in Docker.
- Docs: `docs/sign-in-providers.md`, public self-hosting docs.
