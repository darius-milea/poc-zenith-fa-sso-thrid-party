# Third-Party SSO Integration — What We Provide & What We Need From You

This document is for a **third-party vendor** integrating a web app with **Zenith's
FusionAuth** for Single Sign-On (SSO). It lists everything Zenith provides to you,
everything we need from you to configure the integration, and how logout (including
back-channel / session-revocation) works.

**Identity Provider (IdP):** FusionAuth — `https://authdev.np.digitalzenith.io`
(v1.66.0). This is an OAuth 2.0 / OpenID Connect provider. Zenith and your app are
separate **Applications** inside the **same FusionAuth tenant**, which is what makes
SSO work: the login session is a cookie on the FusionAuth domain, shared across
every application in the tenant.

---

## 1. What Zenith provides to you

### 1.1 Identity provider metadata

| Item | Value |
| --- | --- |
| **Issuer / Base URL** | `https://authdev.np.digitalzenith.io` |
| **OIDC discovery** | `https://authdev.np.digitalzenith.io/.well-known/openid-configuration` |
| **Authorization endpoint** | `https://authdev.np.digitalzenith.io/oauth2/authorize` |
| **Token endpoint** | `https://authdev.np.digitalzenith.io/oauth2/token` |
| **UserInfo endpoint** | `https://authdev.np.digitalzenith.io/oauth2/userinfo` |
| **Logout endpoint** | `https://authdev.np.digitalzenith.io/oauth2/logout` |
| **JWKS (public signing keys)** | `https://authdev.np.digitalzenith.io/.well-known/jwks.json` |

Always prefer the discovery document — the individual endpoints above are derived
from it and may move between versions.

### 1.2 Application credentials (issued by us when we register your app)

- **`client_id`** — the FusionAuth Application Id for your integration. Public.
- **`client_secret`** — issued **only** if you use a confidential (backend) client.
  A pure-browser SPA (like this PoC) is a **public client** and receives **no
  secret**; it uses PKCE instead.
- **Tenant Id** — provided if you need it for logout theming or multi-tenant calls.

### 1.3 Grants, scopes and claims we enable

- **Grants:** Authorization Code (+ PKCE), Refresh Token.
- **Scopes:** `openid profile email offline_access`
  (`offline_access` is required for us to issue a refresh token).
- **Token claims:** standard OIDC claims in the ID token (`sub`, `email`,
  `email_verified`, `name`, `given_name`, `family_name`, …), plus FusionAuth
  claims (`aud`, `iss`, `exp`, `iat`, `tid`, `roles`, `applicationId`). Application
  roles you request appear in the `roles` claim of both tokens.

### 1.4 SSO deep link

Zenith launches your app already-authenticated by deep-linking to it. No tokens are
passed between Zenith and your app — your app runs its own OAuth flow, which is
silent because a FusionAuth session cookie already exists:

```
https://<your-app>/?sso=auto
```

`?sso=auto` tells the app to start the authorize redirect immediately on load.

---

## 2. What we need from you

To register your Application in FusionAuth we need the following URLs. **Every URL
must be HTTPS** (except `http://localhost` for local development).

| # | We need | OIDC/FusionAuth field | Purpose | Required? |
| --- | --- | --- | --- | --- |
| 1 | **Authorized redirect URL(s)** | `redirect_uri` / Authorized redirect URLs | Where FusionAuth sends the `?code=...` after login. Must match the request's `redirect_uri` **exactly**, including trailing `/`. | **Required** |
| 2 | **Authorized request origin URL(s)** | Authorized request origin URLs | The browser origin(s) allowed to call `/oauth2/token` (CORS). Public/SPA clients only. | Required for SPA |
| 3 | **Logout URL** | Application `logoutURL` | Front-channel logout target — see §3. | **Required** |
| 4 | **Post-logout redirect URI** | `post_logout_redirect_uri` | Where the browser lands after logout completes. | Recommended |
| 5 | **Webhook / event receiver URL** | Webhook URL | Server-to-server session/user events (back-channel alternative) — see §3.3. | Optional |
| 6 | **Client type** | — | Public (SPA, PKCE, no secret) **or** Confidential (backend, with secret). | **Required** |

Send us:

```
App name:                 <your app name>
Client type:              public (PKCE) | confidential (secret)
Redirect URL(s):          https://<your-app>/            (exact, incl. trailing /)
Request origin URL(s):    https://<your-app>              (no trailing slash)
Logout URL:               https://<your-app>/
Post-logout redirect URI: https://<your-app>/
Webhook receiver (opt):   https://<your-app>/events/fusionauth
Scopes needed:            openid profile email offline_access
```

> **Note on redirect URIs:** they must match byte-for-byte. If your app URL changes
> (e.g. per environment or per ngrok restart in the PoC), the redirect URL
> registered with us must be updated to match.

---

## 3. Logout & session termination

This is the part vendors most often get wrong. FusionAuth's logout model differs
from the full OIDC session-management specs — read this section carefully.

### 3.1 Initiating logout (you → FusionAuth)

Send the browser to the FusionAuth logout endpoint:

```
GET https://authdev.np.digitalzenith.io/oauth2/logout
      ?client_id=<your-client-id>
      &post_logout_redirect_uri=https://<your-app>/
      &id_token_hint=<the-id-token>      # optional but recommended
      &state=<opaque>                    # optional
```

Parameters:
- **`client_id`** — identifies your application (so FusionAuth picks the right
  logout/redirect config). Generally required unless `id_token_hint` is supplied.
- **`post_logout_redirect_uri`** — must be pre-registered with us.
- **`id_token_hint`** — a previously issued ID token identifying the user/app. As
  long as it is signed by FusionAuth it works even if expired.

This clears the **shared SSO session cookie** on the FusionAuth domain, so the user
is logged out of Zenith and every other app in the tenant (subject to the app's
**Logout behavior** setting: `All applications` vs `This application only`).

### 3.2 Front-channel logout (FusionAuth → your app) — **supported**

FusionAuth implements the **OIDC Front-Channel Logout** specification. When *any*
application in the tenant triggers a logout, FusionAuth's logout page loads each
application's **Logout URL** (the one you gave us in §2 #3), typically in a hidden
iframe. **Your Logout URL is the endpoint we need from you for this to work.**

What your Logout URL should do:
- Clear the local session for your app (cookies, `localStorage`, server session).
- Return quickly and render without requiring further user interaction (it runs in
  an iframe on the FusionAuth logout page).
- Not depend on third-party-cookie access if you can avoid it — some browsers block
  cookies in cross-site iframes, which can prevent front-channel logout from
  reaching your session. If that affects you, use §3.3.

Logout URL precedence in FusionAuth: **Application `logoutURL` → Tenant `logoutURL`
→ `/`**.

### 3.3 Back-channel logout — **NOT natively supported by FusionAuth 1.66**

> ⚠️ **Important:** FusionAuth **does not implement OIDC Back-Channel Logout**
> (the spec where the IdP POSTs a signed `logout_token` directly to your
> `backchannel_logout_uri` server-to-server). This is a known, still-open feature
> request (FusionAuth issue #465). **Do not design your integration assuming a
> `logout_token` will be delivered — it will not be.**

If you require reliable server-to-server session termination that does not depend on
the browser/iframe (e.g. because you block third-party cookies, or you must revoke
long-lived backend sessions), use one of these alternatives:

**(a) FusionAuth Webhooks (recommended back-channel substitute).**
Expose an HTTPS **webhook receiver endpoint** (§2 #5) and we subscribe it to
session/user events. Relevant events:
- `user.action` — for logout/lockout actions.
- `jwt.refresh-token.revoke` — a user's refresh tokens were revoked.
- `user.deactivate` / `user.delete` — account disabled/removed.
- `user.password.update` — force re-auth after a password change.

On receiving one of these for a `userId`, your backend invalidates that user's
sessions. Note these are FusionAuth-proprietary JSON events, **not** OIDC
`logout_token` JWTs — verify them via the webhook signing/HMAC we configure, not via
JWKS. This is the closest thing to true back-channel logout available today.

**(b) Short access-token lifetime + refresh-token revocation.**
Keep access tokens short-lived and, on logout, call the FusionAuth API to revoke the
user's refresh tokens:
```
DELETE https://authdev.np.digitalzenith.io/api/jwt/refresh?userId=<userId>
Authorization: <FusionAuth API key>
```
Once refresh tokens are revoked, the next refresh fails and the session dies within
one access-token lifetime. (Requires an API key — backend clients only.)

**(c) Token introspection / short expiry.**
For a stateless backend, validate the access token on each request and keep `exp`
short so a terminated SSO session cannot be extended.

### 3.4 What this PoC (public SPA) actually does

The PoC in this repo is a pure React SPA with no backend. Its logout
(`web/src/App.jsx` → `doLogout()`, using `web/src/oauth.js` → `logoutUrl()`) clears
tokens from `localStorage`, then redirects the browser to `/oauth2/logout` with
`client_id` + `post_logout_redirect_uri`. Because it has no backend, it relies on
front-channel logout (§3.2) and short token lifetimes — not on webhooks. The whole
OAuth flow (PKCE, code exchange, refresh) runs in the browser against the endpoints
in §4, so the SPA origin must be registered as an **Authorized request origin URL**
(§2 #2) for CORS.

---

## 4. Endpoints summary

**Endpoints we (Zenith / FusionAuth) expose to you:**

| Endpoint | Method | Use |
| --- | --- | --- |
| `/.well-known/openid-configuration` | GET | Discovery |
| `/oauth2/authorize` | GET | Start login (Authorization Code + PKCE) |
| `/oauth2/token` | POST | Exchange code for tokens; refresh tokens |
| `/oauth2/userinfo` | GET | Fetch user claims with access token |
| `/oauth2/logout` | GET | End the SSO session |
| `/.well-known/jwks.json` | GET | Public keys to verify token signatures |
| `/api/jwt/refresh` | DELETE | Revoke a user's refresh tokens (API key) |

**Endpoints you must expose to us:**

| Endpoint | Called by | Use | Required? |
| --- | --- | --- | --- |
| Redirect URI (e.g. `/`) | Browser (302 from FusionAuth) | Receive `?code=` after login | **Required** |
| Logout URL (e.g. `/`) | FusionAuth logout page (front-channel, iframe) | Clear your local session | **Required** |
| Post-logout redirect URI | Browser | Landing page after logout | Recommended |
| Webhook receiver (e.g. `/events/fusionauth`) | FusionAuth server (server-to-server) | Session/user events (back-channel alternative) | Optional |

---

## 5. Checklist for go-live

- [ ] Client type decided (public PKCE vs confidential secret).
- [ ] Redirect URL(s) sent to us and match your app exactly (trailing `/`).
- [ ] Request origin URL(s) sent (SPA/CORS).
- [ ] Logout URL implemented and clears your local session in an iframe context.
- [ ] Post-logout redirect URI registered.
- [ ] Decided how you handle back-channel needs: front-channel only, webhooks, or
      short-token + refresh revocation (§3.3) — **not** OIDC `logout_token`.
- [ ] User is registered to the Application in the tenant (or registration disabled).
- [ ] Token signatures verified against JWKS (backend clients).

---

*Sources: FusionAuth OAuth endpoints & logout documentation; FusionAuth issue #465
(OIDC Back-Channel Logout — open, unimplemented as of v1.66).*
