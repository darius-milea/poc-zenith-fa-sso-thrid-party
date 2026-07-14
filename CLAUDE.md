# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Proof-of-concept: a third-party vendor web app integrating with **Zenith's FusionAuth** for SSO. FusionAuth instance: `https://authdev.np.digitalzenith.io` (v1.66.0, PostgreSQL 17.7).

## Run

```bash
./serve.sh            # static server on :8000 (python3 -m http.server)
ngrok http 8000       # expose publicly over HTTPS (redirect URI must be public)
```

No build, no dependencies, no tests — plain static files (`index.html`, `styles.css`, `js/*.js`).

## Architecture

Pure browser **public OAuth client** (no backend, no client secret). OAuth2 **Authorization Code + PKCE** against FusionAuth; requests `offline_access` for a refresh token.

- Config source of truth is `.env` (`.env.example` template). `serve.sh` parses `.env` and generates `js/env.js` (`window.ENV`) on each start; both `.env` and `js/env.js` are gitignored.
- `js/config.js` — reads `window.ENV` for defaults; UI Configuration panel overrides at runtime via `localStorage` (`cfg_*` keys). `redirectUri` auto-derives from `window.location.origin` so it adapts to the ngrok URL.
- `js/auth.js` — `AUTH` object: PKCE helpers, `login()` (authorize redirect), `handleRedirect()` (code→token exchange), `refresh()`, `logout()`, `decodeJwt()`. All token calls hit `/oauth2/token` directly from the browser (needs CORS configured on FusionAuth).
- `js/app.js` — `TOKENS` (localStorage persistence), render logic, silent auto-refresh timer (~60s before expiry), claims tables. `?sso=auto` query auto-starts login (the deep-link Zenith uses).

**SSO model:** the session lives as a cookie on the FusionAuth domain. Zenith and this app are separate Applications in the same tenant. Zenith deep-links to `.../?sso=auto`; FusionAuth reuses its session cookie and returns a code with no prompt. Tokens are never passed from Zenith to this app.

## Key gotchas

- Redirect URI must match FusionAuth's Authorized redirect URL exactly, trailing `/` included; changes each ngrok restart.
- Token endpoint needs CORS: app "Authorized request origin URLs" + possibly Settings → System → CORS.
- Refresh token requires: Refresh Token grant enabled, `offline_access` scope, tenant refresh tokens enabled. Rotation handled (new refresh_token stored per response).
- Tokens in `localStorage` = fine for PoC, not production (see README security note).
