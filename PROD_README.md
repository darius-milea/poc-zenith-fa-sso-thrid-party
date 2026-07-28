# zenith-fa-sso-thirdparty (Production)

Production-grade guide for a **third-party vendor web app** integrating with
**Zenith's FusionAuth** for Single Sign-On (SSO).

This is the hardened counterpart to the PoC `README.md`. The PoC is a **pure React
SPA / public OAuth client** (no backend) that runs the whole PKCE flow in the browser
and stores tokens in `localStorage` — fine for a demo, unsafe for production. This
document describes the **secure target architecture**: a **Backend-for-Frontend
(BFF)** with a **confidential OAuth client**, tokens held server-side, and only an
opaque session cookie in the browser.

> If you only need the demo, use `README.md`. Do **not** ship the PoC as-is.

---

## Why the PoC is not production-ready

| PoC choice | Risk | Production fix |
| --- | --- | --- |
| Public client, no secret | Anyone can impersonate the client | Confidential client with a secret held only on the server |
| Tokens in `localStorage` | XSS can exfiltrate access + refresh tokens | Tokens never reach the browser; kept in server session store |
| Token exchange in browser | `refresh_token` exposed to JS | Token/refresh exchange runs server-side |
| Browser calls `/oauth2/token` (CORS) | Widens attack surface, needs CORS on IdP | Server-to-server call; no browser CORS to the IdP |
| `ngrok` tunnel | Not durable, shared trust, interstitial | Owned domain, TLS, WAF/CDN |
| Config baked into the JS bundle (`VITE_*`, public) | Anything shipped to the browser is readable | Config from server env/secrets manager; secrets never in the bundle |

**Core principle:** the browser gets a **first-party, HttpOnly, Secure, SameSite
session cookie**. It never sees `access_token`, `id_token`, or `refresh_token`.

---

## Target architecture (BFF)

```
Browser (SPA / server-rendered)      BFF (your backend)            FusionAuth (IdP)
      |                                    |                             |
      |-- GET /auth/login --------------->|                             |
      |                                    |-- 302 /oauth2/authorize --->|  (PKCE + state + nonce)
      |<----------------------- 302 to FusionAuth login/SSO ------------|
      |                                    |                             |
      |<-- 302 /auth/callback?code&state --|<-- 302 back with code ------|
      |-- GET /auth/callback ------------>|                             |
      |                                    |-- POST /oauth2/token ------>|  (code + verifier + client secret)
      |                                    |<-- access+id+refresh -------|
      |<-- Set-Cookie: __Host-sid (HttpOnly, Secure, SameSite=Lax) -----|
      |                                    |   tokens stored server-side |
      |-- GET /api/* (cookie) ----------->|-- validated call w/ access -|
```

- **Browser ↔ BFF:** opaque session cookie only.
- **BFF ↔ FusionAuth:** confidential client, server-to-server, PKCE **still used**
  (defense in depth even with a secret).
- **Session store:** server-side (Redis/DB), holds tokens keyed by session id.

---

## Prerequisites

- A backend runtime you control (Node/Go/Java/.NET — any with a mature OIDC lib).
  Prefer a **certified OIDC relying-party library**; do not hand-roll token
  validation.
- An **owned domain** with a valid TLS certificate (e.g. `app.vendor.com`).
- A **secrets manager** (Vault, AWS/GCP/Azure secrets) for the client secret.
- A **session store** (Redis or equivalent) if running more than one instance.
- Admin access to FusionAuth (`https://auth.digitalzenith.io` — use the **prod**
  instance, not `authdev.np`).

---

## Step 1 — Create a confidential Application in FusionAuth

**Applications → + (add)**, then **OAuth** tab:

| Setting | Value |
| --- | --- |
| **Client authentication** | `Required` (confidential client) |
| **PKCE** | `Required` (keep it — defense in depth) |
| **Enabled grants** | ✅ **Authorization Code**, ✅ **Refresh Token** |
| **Authorized redirect URLs** | `https://app.vendor.com/auth/callback` (exact, no wildcard) |
| **Authorized request origin URLs** | *(leave empty — browser never calls the IdP)* |
| **Logout URL** | `https://app.vendor.com/auth/logout/callback` |
| **Logout behavior** | `All applications` (ends shared SSO session) |
| **Require registration** | `On` (explicit per-user grant — least privilege) |
| **ID token / Access token signing** | asymmetric (**RS256/ES256**), never HS256 |

Copy **Client Id** and **Client Secret**. The secret goes to your secrets manager,
**never** into `.env`, git, or any browser-served file.

**Tenant → OAuth:**
- Refresh token duration set to a sane value; enable **one-time-use (rotation)**.
- Set **refresh token expiration policy** (sliding or fixed) per your session policy.
- Enforce short **access token TTL** (e.g. 5–15 min); the BFF refreshes silently.

---

## Step 2 — Register users (least privilege)

Keep **Require registration = On**. Register only the users/groups entitled to the
vendor app:

1. **Users → user → Manage → Add registration →** select the app.
2. Assign **application roles** on the app's **Roles** tab; they land in the `roles`
   claim and drive your authorization.

Do **not** open access to the whole tenant in production.

---

## Step 3 — Implement the BFF endpoints

Minimum surface:

| Route | Does |
| --- | --- |
| `GET /auth/login` | Generate `state`, `nonce`, PKCE `verifier`; store them server-side bound to a temporary cookie; 302 to `/oauth2/authorize`. |
| `GET /auth/callback` | Verify `state`; exchange `code` + `verifier` + secret at `/oauth2/token`; **validate** `id_token`; create server session; set session cookie. |
| `POST /auth/logout` | Revoke tokens at FusionAuth; clear session + cookie; 302 to FusionAuth logout (RP-initiated logout with `id_token_hint`). |
| `GET /api/*` | Read session, attach access token server-side, proxy/serve data. |

**Token validation (non-negotiable) on the `id_token`:**
- Signature via FusionAuth **JWKS** (`/.well-known/jwks.json`); cache keys, honor
  rotation.
- `iss` matches your FusionAuth issuer exactly.
- `aud` contains your Client Id.
- `exp` / `nbf` within clock skew.
- `nonce` equals the value you sent.
- Enforce `azp` if present.

**Access token:** validate the same way before trusting any claim; treat it as
opaque to the browser regardless.

---

## Step 4 — Session cookie hardening

Set the session cookie with **all** of:

- `HttpOnly` — JS cannot read it (blunts XSS token theft).
- `Secure` — HTTPS only.
- `SameSite=Lax` (or `Strict` if no cross-site top-level nav needed).
- `__Host-` prefix (e.g. `__Host-sid`) — locks it to the exact host, no `Domain`
  attribute, path `/`.
- Short idle + absolute lifetime; rotate the session id on privilege change.
- Server-side session store so you can **revoke** instantly on logout/compromise.

The cookie value is an **opaque random id**, not a token, not user data.

---

## Step 5 — Transport & HTTP security headers

Serve everything over TLS 1.2+ (prefer 1.3). Set:

- **HSTS:** `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`
- **CSP:** strict `Content-Security-Policy` — `default-src 'self'`, no inline JS
  (use nonces/hashes), `frame-ancestors 'none'`, `connect-src` limited to your BFF.
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: no-referrer` (or `strict-origin-when-cross-origin`)
- `X-Frame-Options: DENY` (redundant with CSP `frame-ancestors`, keep for old UAs)
- `Permissions-Policy` locking down unused features.

**CSRF:** because auth rides on a cookie, protect state-changing routes with the
double-submit or synchronizer-token pattern in addition to `SameSite`.

**No CORS to the IdP:** the browser never calls FusionAuth directly, so drop
**Authorized request origin URLs** and any System CORS entries added for the PoC.

---

## Step 6 — SSO deep-link from Zenith

Same idea as the PoC, but the entry point is the **BFF**, not a static page:

```
https://app.vendor.com/auth/login?return_to=/dashboard
```

1. User is logged into Zenith (FusionAuth SSO session exists).
2. Zenith links to the vendor app → `/auth/login`.
3. BFF redirects to `/oauth2/authorize`; FusionAuth reuses the session → **no
   prompt**, returns a code.
4. BFF exchanges server-side, sets the session cookie, redirects to `return_to`.

Validate `return_to` against an **allowlist** (relative paths only) to prevent open
redirect.

---

## Step 7 — Refresh & logout

- **Refresh:** BFF detects near-expiry access token and calls `/oauth2/token` with
  the stored `refresh_token`, server-side. Store the rotated refresh token
  (one-time-use). The browser sees nothing.
- **Refresh reuse detection:** with rotation on, a replayed old refresh token
  should trigger session revocation (FusionAuth flags reuse) — treat as compromise.
- **Logout:** revoke tokens (`/oauth2/logout` / token revocation), destroy the
  server session, clear the cookie, then RP-initiated logout to FusionAuth so the
  **shared SSO session** ends (Logout behavior = All applications).

---

## Operational security

- **Secrets:** client secret + signing material in a secrets manager; rotate
  regularly; never in git, logs, or env files committed to the repo.
- **Logging:** never log tokens, `code`, `verifier`, or full cookies. Log auth
  events (login, logout, refresh, failures) with correlation ids for audit.
- **Rate limiting / WAF** on `/auth/*` to blunt brute force and abuse.
- **Dependency hygiene:** pin and scan (SCA); the OIDC library is security-critical.
- **Least privilege infra:** session store network-isolated; egress to FusionAuth
  only from the BFF.
- **Monitoring/alerting:** on refresh-reuse, spike in auth failures, JWKS fetch
  errors, cookie anomalies.
- **Backups/DR** for the session store if session continuity matters.

---

## Environment & config

Server-side only, injected from the environment/secrets manager — never served to
the browser:

```dotenv
FUSIONAUTH_URL=https://auth.digitalzenith.io
CLIENT_ID=<client-id>
CLIENT_SECRET=<from-secrets-manager>          # server-only, never client-side
REDIRECT_URI=https://app.vendor.com/auth/callback
SCOPE=openid profile email offline_access
SESSION_STORE_URL=redis://...                 # server-only
COOKIE_NAME=__Host-sid
```

There is **no** `js/env.js`, no runtime config panel, no `localStorage` config in
production. Configuration is immutable at runtime and comes from trusted server
sources.

---

## Security checklist (ship gate)

- [ ] Confidential client; secret in secrets manager, not in repo.
- [ ] PKCE required (in addition to the secret).
- [ ] Tokens never sent to the browser; no `localStorage`/`sessionStorage` tokens.
- [ ] Session cookie: `HttpOnly` + `Secure` + `SameSite` + `__Host-` prefix.
- [ ] Server-side session store with instant revocation.
- [ ] Full `id_token` validation: signature (JWKS), `iss`, `aud`, `exp/nbf`, `nonce`.
- [ ] Asymmetric signing (RS256/ES256), never HS256.
- [ ] `state` + `nonce` on every authorize request.
- [ ] Refresh token rotation + reuse detection.
- [ ] CSRF protection on state-changing routes.
- [ ] HSTS + strict CSP + security headers.
- [ ] `return_to` / redirect allowlist (no open redirect).
- [ ] Require registration on; least-privilege user/role grants.
- [ ] No browser CORS to FusionAuth.
- [ ] TLS 1.2+ on an owned domain; no ngrok.
- [ ] Audit logging without secrets; WAF/rate limiting on `/auth/*`.

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `redirect_uri did not match` | `REDIRECT_URI` must equal an **Authorized redirect URL** exactly. Use a stable owned domain, not a rotating tunnel. |
| `invalid_client` on token exchange | Confidential client requires the secret; verify it is sent server-side and matches FusionAuth. |
| `id_token` signature invalid | Fetch and cache JWKS from `/.well-known/jwks.json`; handle key rotation; confirm RS256/ES256. |
| No `refresh_token` | Enable Refresh Token grant, keep `offline_access`, enable refresh tokens at Tenant → OAuth. |
| Session lost on refresh | Confirm the session cookie is set with correct flags and the server session store is reachable. |
| Always prompted (no SSO) | Same tenant, same browser session, user registered; confirm FusionAuth SSO cookie exists. |
| Logout doesn't end Zenith session | Logout behavior = All applications; perform RP-initiated logout with `id_token_hint`. |
