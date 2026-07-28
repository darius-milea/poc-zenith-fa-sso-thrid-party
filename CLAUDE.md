# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Proof-of-concept: a third-party vendor web app integrating with **Zenith's FusionAuth** for SSO. FusionAuth instance: `https://authdev.np.digitalzenith.io` (v1.66.0, PostgreSQL 17.7).

Architecture is a **pure React (Vite) SPA — no backend**. Public OAuth client; the browser runs the whole flow. Node 20+ (build tooling only). A previous version used an Express BFF; that `server/` was removed in favor of this serverless design.

## Run

```bash
./serve.sh            # installs deps (first run), builds SPA -> dist/, serves static on :8000 (vite preview)
npm run dev           # dev: Vite SPA on :5173
ngrok http 8000       # expose publicly over HTTPS (redirect URI must be public)
```

No tests. Deps are build/dev only: React, Vite, @vitejs/plugin-react (no runtime server deps).

## Architecture

**Public OAuth client** (no client secret). OAuth2 **Authorization Code + PKCE** run entirely in the browser against FusionAuth; requests `offline_access` for a refresh token. The browser calls FusionAuth's `/oauth2/authorize`, `/oauth2/token`, and `/oauth2/logout` **directly**, so FusionAuth **CORS must allow the app origin** (Authorized request origin URLs).

- Config source of truth is `.env` (`.env.example` template), read by Vite at **build time**. All values are PUBLIC (`VITE_` prefixed), baked into the bundle. Keys: `VITE_FUSIONAUTH_URL`, `VITE_CLIENT_ID`, `VITE_SCOPE`. No secret, no session secret. `.env` + `dist/` + `node_modules/` gitignored.
- `web/src/config.js` — reads `import.meta.env.VITE_*`; `redirectUri()` = `window.location.origin + '/'` (runtime-derived, adapts to the ngrok URL). Registered redirect + post-logout = `<origin>/`.
- `web/src/oauth.js` — browser PKCE via **Web Crypto** (`crypto.subtle`), `buildAuthorizeUrl()`, `exchangeCode()`/`refreshTokens()` (POST `/oauth2/token`, **no** `client_secret`), `logoutUrl()`, `decodeJwt()`.
- `web/src/App.jsx` — React, does everything: `login()` (gen PKCE+state → `sessionStorage` → redirect; `?sso=auto` sends `prompt=none`), boot-time callback handling (parse `?code&state`, verify against `sessionStorage`, exchange in-browser), `localStorage` token custody, silent auto-refresh (~60s before expiry) direct to FusionAuth, claims tables, `doLogout()` (clear localStorage → redirect to `/oauth2/logout`).
- `vite.config.js` — `root: web`, `envDir` pinned to the config-file dir (repo root) via `fileURLToPath(new URL('.', import.meta.url))` so it reads repo-root `.env`. A bare `envDir: '.'` is WRONG here: Vite resolves `envDir` relative to `root` (`web/`), so `.env` is never found and all `VITE_*` come back empty (symptom: `client_id=` empty → FusionAuth `missing_client_id`). Builds to `dist/`, dev `:5173`, preview `:8000` (`allowedHosts` includes `.ngrok-free.dev/.app/.io`).

There is **no `server/` and no `web/src/api.js`** — removed with the BFF.

**Token custody:** all tokens (incl. refresh) stored in `localStorage`. Public-client PoC choice; readable by XSS, not production-safe. A BFF (tokens in httpOnly cookie, never in JS) is the documented hardening step — the opposite direction from this serverless simplification.

**Front-channel logout:** `doLogout` clears local tokens then redirects to FusionAuth `/oauth2/logout?client_id=...&post_logout_redirect_uri=<origin>/`. FusionAuth clears its SSO session cookie and redirects back. Never needed a backend. Verify: after logout, a fresh login shows the FusionAuth login page (SSO session gone) instead of silently re-issuing a code. Requires **Logout behavior = All applications** + registered Logout URL.

**SSO model:** the session lives as a cookie on the FusionAuth domain. Zenith and this app are separate Applications in the same tenant. Zenith deep-links to `.../?sso=auto`; FusionAuth reuses its session cookie and returns a code with no prompt. Tokens are never passed from Zenith to this app.

## Key gotchas

- Redirect URI = `<origin>/` (trailing slash), must match FusionAuth's Authorized redirect URL exactly; changes each ngrok restart.
- App must be a **public** client: Client authentication = **Not required**, PKCE = Required. `invalid_client` = app still confidential / a secret is being sent.
- Browser→FusionAuth **CORS is required** now (browser makes token calls): add origin to Authorized request origin URLs (+ System CORS if used). CORS error on `/oauth2/token` = origin not allowed.
- `?sso=auto` + `prompt=none` bounce returns `error=login_required`; boot guards on `!urlError` so it doesn't loop.
- Refresh token requires: Refresh Token grant enabled, `offline_access` scope, tenant refresh tokens enabled. Rotation handled (new refresh_token stored per response).
- `.env` values are PUBLIC and compiled into `dist/`. Never put a secret in `.env` here.
