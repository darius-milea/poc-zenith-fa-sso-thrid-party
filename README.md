# poc-zenith-fa-sso-thrid-party

A Proof of Concept showing how a **third-party vendor web app** can integrate with
**Zenith's FusionAuth** for Single Sign-On (SSO).

Goal you will see working end-to-end:

1. You sign in to **Zenith** (any application in the same FusionAuth tenant).
2. You open this third-party app — you are **already signed in** (no password prompt).
3. You **refresh** the page — still signed in.
4. The app **displays every claim** from the OAuth/OIDC JWTs (ID token + access token).
5. **Refresh tokens** keep the session alive after the access token expires.
6. **Logout** ends the session.

Your FusionAuth: `https://authdev.np.digitalzenith.io` (v1.66.0, PostgreSQL 17.7).

---

## How the SSO actually works (the important idea)

FusionAuth is the **Identity Provider (IdP)**. Zenith and this app are two
**Applications inside the same FusionAuth tenant**.

- When you log in to *any* application, FusionAuth sets a **single sign-on session
  cookie on its own domain** (`authdev.np.digitalzenith.io`).
- When this app sends the browser to FusionAuth's `/oauth2/authorize` endpoint,
  FusionAuth sees that existing SSO session cookie and issues an **authorization
  code without asking for a password**. That is the SSO.
- This works no matter what domain the third-party app is served from, because the
  session lives on FusionAuth's domain — not on the app's.

This app is a **public OAuth client** (pure browser JS, no backend, no client
secret). It uses the **Authorization Code grant with PKCE**, and requests the
`offline_access` scope to receive a **refresh token**.

```
Browser (this app)                 FusionAuth (authdev...)              Zenith app
      |                                    |                                 |
      |  (earlier) user logs into Zenith ---------------------------------->|
      |                                    |<-- sets SSO session cookie -----|
      |                                    |                                 |
      |-- GET /oauth2/authorize (PKCE) --->|                                 |
      |                                    |  sees SSO cookie -> no prompt    |
      |<-- 302 redirect ?code=... ---------|                                 |
      |-- POST /oauth2/token (code+verifier)->|                              |
      |<-- access_token + id_token + refresh_token                          |
```

---

## Prerequisites

- [ngrok](https://ngrok.com/download) installed and an ngrok account/authtoken
  (`ngrok config add-authtoken <token>`).
- Any static file server. Examples below use Python 3 (preinstalled on macOS).
- Admin access to your FusionAuth instance.
- At least one user in the FusionAuth tenant (the same user you log into Zenith with).

---

## Step 1 — Serve the app locally and expose it with ngrok

First set your config in `.env`:

```bash
cp .env.example .env
# edit .env and set CLIENT_ID (after Step 2), FUSIONAUTH_URL is prefilled
```

Then, from the project root:

```bash
# terminal 1 — generates js/env.js from .env, then serves on port 8000
./serve.sh

# terminal 2 — expose it publicly over HTTPS
ngrok http 8000
```

`serve.sh` reads `.env` and writes `js/env.js` (`window.ENV`) each start, so all
configuration lives in `.env` — you never edit the JS. `.env` and `js/env.js` are
gitignored.

Copy the public HTTPS URL ngrok prints, e.g. `https://abc123.ngrok-free.app`.

> **ngrok free tier notes**
> - The URL changes every time you restart ngrok. Whenever it changes you must
>   update the redirect URL in FusionAuth (Step 2) — or reserve a static domain in
>   your ngrok dashboard and run `ngrok http 8000 --url=https://your-name.ngrok-free.app`.
> - The first visit shows an ngrok interstitial ("Visit Site"). Click through it
>   **once** before starting the login flow, so the OAuth redirect back to the app
>   is not intercepted.

Open the ngrok URL in your browser. You should see the app with a Configuration panel.

---

## Step 2 — Create the Application in FusionAuth

Log in to `https://authdev.np.digitalzenith.io`, then **Applications → + (add)**.

**Name:** `Zenith Third-Party PoC` (anything).

Open the **OAuth** tab and set:

| Setting | Value |
| --- | --- |
| **Client authentication** | `Not required when using PKCE` |
| **PKCE** | `Required` |
| **Enabled grants** | check ✅ **Authorization Code** and ✅ **Refresh Token** |
| **Authorized redirect URLs** | `https://<your-ngrok>.ngrok-free.app/` (the trailing `/` matters; it must match the "Redirect URI" shown in the app's Configuration panel *exactly*) |
| **Authorized request origin URLs** | `https://<your-ngrok>.ngrok-free.app` (no trailing slash) |
| **Logout URL** | `https://<your-ngrok>.ngrok-free.app/` |
| **Logout behavior** | `All applications` (so logging out here ends the shared SSO session) |
| **Require registration** | see Step 3 |

Open the **Tenant** (Tenants → your tenant → **OAuth**) and make sure refresh
tokens are enabled for the tenant:

- **Refresh token** duration is set (e.g. 30 days) and generation is allowed.
  Requesting the `offline_access` scope (this app does) is what triggers issuing a
  refresh token. If your tenant uses **one-time-use** refresh tokens (rotation),
  this app already handles it — it stores the new refresh token returned on each
  refresh.

**Save** the application, then copy its **Client Id**.

---

## Step 3 — Allow a user to access the app

FusionAuth only lets a user log into an application they are **registered** to
(unless registration is not required). Pick one:

**Option A — register the specific user (recommended, mirrors real vendor access):**
1. **Users → search your user → Manage.**
2. **Add registration** → select `Zenith Third-Party PoC` → Save.
3. (Optional) assign application roles if you defined any on the app's **Roles** tab —
   they will appear in the token `roles` claim.

**Option B — open access to everyone in the tenant (fastest for a demo):**
- In the app's **OAuth** tab set **Require registration = off**. Any tenant user can
  then sign in without an explicit registration.

Use the **same user** you sign in to Zenith with, so SSO has something to reuse.

---

## Step 4 — Allow the browser to call FusionAuth (CORS)

The app calls `/oauth2/token` directly from the browser, so FusionAuth must return
CORS headers for your ngrok origin.

- Setting **Authorized request origin URLs** on the application (Step 2) is usually
  enough for the OAuth endpoints.
- If you still get a CORS error in the browser console, also configure the global
  CORS filter: **Settings → System → CORS** and add:
  - **Allowed origins:** `https://<your-ngrok>.ngrok-free.app`
  - **Allowed methods:** `GET`, `POST`, `OPTIONS`
  - **Allowed headers:** `Accept`, `Content-Type`, `Origin`

No credentials/cookies are sent on the token request (PKCE public client), so
"Allow credentials" is not required.

---

## Step 5 — Point the app at your FusionAuth

Put the Client Id from Step 2 into `.env`:

```dotenv
FUSIONAUTH_URL=https://authdev.np.digitalzenith.io
CLIENT_ID=<paste-your-client-id>
SCOPE=openid profile email offline_access
```

Restart `./serve.sh` so it regenerates `js/env.js`. Reload the app — it is now
configured.

> The in-app **⚙️ Configuration** panel still works as a runtime override (stored
> in this browser's localStorage) if you want to change values without restarting.
> `.env` is the source of truth; the panel just overrides it locally.

---

## Step 6 — Run the test

1. Click **Sign in with FusionAuth SSO**.
   - If you have **not** logged into Zenith yet, FusionAuth shows its login page.
     Sign in once.
   - If you **have** an active Zenith session, you are redirected straight back,
     already signed in — that is the SSO.
2. The app shows **all ID-token and access-token claims** in tables, plus the raw
   tokens and a live expiry countdown.
3. **Refresh the page (F5)** — you stay signed in (tokens are read from
   localStorage; if the access token expired it is silently renewed with the
   refresh token).
4. Click **Refresh token now** to force a refresh-token exchange and watch the
   `access_token` / `exp` change.
5. Click **Logout** — you are signed out here *and* the FusionAuth SSO session is
   cleared (because Logout behavior = All applications).

---

## How Zenith opens this third-party app with SSO

Because the SSO session lives on FusionAuth, Zenith does **not** pass tokens to this
app. It simply **deep-links** to it, and the app runs the normal OAuth redirect —
which is silent when a FusionAuth session already exists.

Add a link/button in Zenith that opens:

```
https://<your-ngrok>.ngrok-free.app/?sso=auto
```

The `?sso=auto` query tells this app to start the authorize redirect immediately on
load (see `js/app.js`). Flow for the user:

1. User is logged into Zenith (FusionAuth session exists).
2. User clicks "Open Vendor App" in Zenith → new tab to `.../?sso=auto`.
3. App redirects to FusionAuth `/oauth2/authorize`; FusionAuth reuses the session
   and returns a code with **no prompt**.
4. App exchanges the code for tokens and shows the user signed in.

If you prefer an explicit button instead of auto-redirect, link to the app root
without `?sso=auto`; the user clicks **Sign in** and gets the same silent result.

---

## Refresh tokens — what the app does

- `offline_access` scope is requested so FusionAuth returns a `refresh_token`.
- Tokens (`access_token`, `id_token`, `refresh_token`, `expires_at`) are stored in
  `localStorage`, so a page refresh keeps you signed in.
- A timer renews the access token ~60s before it expires, and on load an
  already-expired access token is renewed before rendering.
- If FusionAuth rotates refresh tokens (one-time use), the new refresh token from
  each response is stored.

> Security note: this PoC stores tokens in `localStorage` for simplicity. That is
> acceptable for a demo but **not** recommended for production — a production
> third-party integration should use a confidential client with a backend (or the
> Backend-for-Frontend pattern) and keep the refresh token in an HttpOnly cookie.

---

## Files

| File | Purpose |
| --- | --- |
| `index.html` | UI: login/logout, claims tables, configuration panel |
| `styles.css` | Styling |
| `.env` / `.env.example` | Your config (FusionAuth URL, Client Id, scope). Edit `.env` — gitignored |
| `js/env.js` | Auto-generated from `.env` by `serve.sh` (gitignored) |
| `js/config.js` | Reads `window.ENV`; UI panel can override at runtime |
| `js/auth.js` | PKCE, authorize redirect, token exchange, refresh, logout, JWT decode |
| `js/app.js` | State, rendering, auto-refresh, `?sso=auto` deep link |
| `serve.sh` | Starts a local static server on port 8000 |

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `redirect_uri did not match` | The Redirect URI in the app's Configuration panel must match an **Authorized redirect URL** exactly, including the trailing `/`. Update it after every ngrok restart. |
| CORS error on `/oauth2/token` in console | Add your ngrok origin to the app's **Authorized request origin URLs** and, if needed, **Settings → System → CORS** (Step 4). |
| No `refresh_token` in response | Enable the **Refresh Token** grant on the app, keep `offline_access` in scopes, and confirm refresh tokens are enabled on the **Tenant → OAuth** settings. |
| Always prompted for a password (no SSO) | Log into Zenith first in the **same browser**; ensure both apps are in the **same tenant**; ensure the user is registered (Step 3). |
| Redirect lands on ngrok "Visit Site" page | Click through the ngrok interstitial once, then retry; or use a reserved ngrok domain. |
