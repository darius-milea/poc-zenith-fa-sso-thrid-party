# poc-zenith-fa-sso-thrid-party

A Proof of Concept showing how a **third-party vendor web app** can integrate with
**Zenith's FusionAuth** for Single Sign-On (SSO).

This version is a **pure React (Vite) SPA with no backend**. The browser runs the
whole OAuth flow itself as a **public client** using **Authorization Code + PKCE**.
There is no server, no client secret, and no session cookie of our own.

Goal you will see working end-to-end:

1. You sign in to **Zenith** (any application in the same FusionAuth tenant).
2. You open this third-party app — you are **already signed in** (no password prompt).
3. You **refresh** the page — still signed in.
4. The app **displays every claim** from the OAuth/OIDC JWTs (ID token + access token).
5. **Refresh tokens** keep the session alive after the access token expires.
6. **Logout** ends the FusionAuth SSO session (front-channel logout) — see Step 6.

Your FusionAuth: `https://authdev.np.digitalzenith.io` (v1.66.0, PostgreSQL 17.7).

---

## Architecture: pure SPA, public client, no backend

OAuth has two channels:

- **Front-channel** — the legs that travel **through the browser** as redirects:
  the `/oauth2/authorize` request, the `?code=...` redirect back, and the
  `/oauth2/logout` redirect. Visible in the address bar, so they carry no secret —
  only a short-lived code protected by **PKCE**.
- **Back-channel** — the `/oauth2/token` call (code→token exchange and refresh).
  In a confidential client this is server-to-server with a client secret; in a
  **public** client there is no secret, and PKCE alone proves the caller.

This PoC is a **public client**: the browser runs **both** channels itself. No
backend exists to hold a secret, so PKCE is the only proof the token endpoint gets —
which is exactly the flow public SPA clients are designed for.

- **Login** — the SPA generates PKCE + `state`, stashes them in `sessionStorage`,
  and redirects to FusionAuth `/oauth2/authorize`.
- **Callback** — FusionAuth redirects the browser back to the app's **own origin**
  (`/`) with `?code=...`. The SPA verifies `state`, then does the code→token
  exchange by calling `/oauth2/token` **directly from JavaScript** (needs CORS).
- **Refresh** — the SPA calls `/oauth2/token` directly again with the refresh token.
- **Logout** — the SPA redirects the browser to FusionAuth `/oauth2/logout`, which
  clears the SSO session cookie and bounces back. Pure front-channel; no backend
  was ever needed for this.

So the **redirect URI is the app's own origin** (`https://<origin>/`), not a
backend route.

**Token custody (this PoC's choice):** the access / id / refresh tokens are stored
in the browser's `localStorage`.

```
Browser (React SPA)                                   FusionAuth (authdev...)
      |                                                        |
      |-- click "Sign in": make PKCE+state, save, redirect --->|  /oauth2/authorize
      |                                (front-channel)         |  sees SSO cookie
      |<------------- 302 ?code=... back to  /  ---------------|  -> no prompt
      |-- POST /oauth2/token  (code + verifier, NO secret) --->|  (CORS request)
      |<------------- access / id / refresh tokens ------------|
      |  store in localStorage                                 |
      |                                                        |
      |-- click "Logout": redirect to /oauth2/logout --------->|  clears SSO cookie
      |<------------- 302 back to post_logout_redirect_uri ----|
```

### Trade-off vs. a backend (BFF)

| | This PoC (pure SPA) | BFF alternative |
| --- | --- | --- |
| Client type | **Public** (no secret) | Confidential (client secret) |
| Who calls `/oauth2/token` | **The browser** | The backend |
| Browser → FusionAuth CORS | **Required** | Not needed |
| Redirect URI | app origin `/` | backend `/auth/callback` |
| Moving parts | React + Vite only | React + Express + session store |
| Token exposure | `localStorage` (readable by XSS) | can be httpOnly cookie, never in JS |

Pure SPA is the **simplest** setup and makes front-channel logout trivial, but the
refresh token lives in the browser. A full BFF (tokens in an httpOnly cookie, never
in JS) is the more hardened option — see the security note at the end.

---

## Project layout

| Path | Purpose |
| --- | --- |
| `web/index.html`, `web/src/*` | The entire app (Vite React SPA) |
| `web/src/config.js` | Public config from `VITE_*` build-time env; derives the redirect URI |
| `web/src/oauth.js` | PKCE (Web Crypto), authorize URL, code exchange + refresh (no secret), logout URL, JWT decode |
| `web/src/App.jsx` | React UI: login, in-browser callback + token exchange, claims tables, auto-refresh, logout |
| `web/src/styles.css` | Styling |
| `vite.config.js` | Builds SPA to `dist/`; dev server on `:5173`, preview on `:8000` |
| `.env` / `.env.example` | Public `VITE_*` config (no secrets) — `.env` gitignored |
| `serve.sh` | Build the SPA and serve `dist/` statically on `:8000` |
| `dist/` | Built SPA (generated, gitignored) |

There is **no `server/` directory** — that was the old BFF and has been removed.

---

## Prerequisites

- **Node.js 20+** and npm (build tooling only; the app itself is static).
- [ngrok](https://ngrok.com/download) installed and authed (`ngrok config add-authtoken <token>`).
- Admin access to your FusionAuth instance.
- At least one user in the FusionAuth tenant (the same user you log into Zenith with).

---

## Step 1 — Configure, build, and run

```bash
cp .env.example .env
# edit .env: set VITE_CLIENT_ID (after Step 2). Everything here is PUBLIC — no secret.
```

```bash
# terminal 1 — installs deps (first run), builds the SPA, serves dist/ on :8000
./serve.sh

# terminal 2 — expose it publicly over HTTPS
ngrok http 8000
```

For hot-reload development instead of `serve.sh`, run `npm run dev` — Vite serves the
SPA on `:5173`.

Copy the public HTTPS URL ngrok prints, e.g. `https://abc123.ngrok-free.app`.

> **ngrok free tier notes**
> - The URL changes every restart. Whenever it changes, update the redirect + logout
>   URLs in FusionAuth (Step 2) — or reserve a static domain and run
>   `ngrok http 8000 --url=https://your-name.ngrok-free.app`.
> - The first visit shows an ngrok interstitial ("Visit Site"). Click through it
>   **once** before starting login so the OAuth redirect is not intercepted.

---

## Step 2 — Create the Application in FusionAuth

Log in to `https://authdev.np.digitalzenith.io`, then **Applications → + (add)**.

**Name:** `Zenith Third-Party PoC` (anything).

Open the **OAuth** tab and set:

| Setting | Value |
| --- | --- |
| **Client authentication** | `Not required` (this is a **public** client — no secret) |
| **PKCE** | `Required` (this is what secures a secretless client) |
| **Enabled grants** | check ✅ **Authorization Code** and ✅ **Refresh Token** |
| **Authorized redirect URLs** | `https://<your-ngrok>.ngrok-free.app/` (must match the "Redirect URI" in the app's Configuration panel *exactly*, including the trailing `/`) |
| **Logout URL** | `https://<your-ngrok>.ngrok-free.app/` (used as `post_logout_redirect_uri`) |
| **Logout behavior** | `All applications` (so logging out here ends the shared SSO session) |
| **Require registration** | see Step 3 |

Open **Authorized request origin URLs** (same OAuth tab) and add your origin so the
browser's direct `/oauth2/token` call is allowed by CORS:

| Setting | Value |
| --- | --- |
| **Authorized request origin URLs** | `https://<your-ngrok>.ngrok-free.app` (no trailing slash) |

> CORS is **required now** because the browser calls FusionAuth's token endpoint
> directly. If this is missing you'll see a CORS error in the console and the token
> exchange fails. (You may also need to allow the origin in **System → CORS** at the
> tenant/system level, depending on your FusionAuth config.)

Open the **Tenant** (Tenants → your tenant → **OAuth**) and make sure refresh tokens
are enabled. Requesting `offline_access` (this app does) triggers issuing a refresh
token. Rotation/one-time-use is handled — the new refresh token from each response is
stored.

**Save** the application, then copy its **Client Id** (there is no secret to copy).

---

## Step 3 — Allow a user to access the app

FusionAuth only lets a user log into an application they are **registered** to
(unless registration is not required). Pick one:

**Option A — register the specific user (recommended, mirrors real vendor access):**
1. **Users → search your user → Manage.**
2. **Add registration** → select `Zenith Third-Party PoC` → Save.
3. (Optional) assign application roles from the app's **Roles** tab — they appear in
   the token `roles` claim.

**Option B — open access to everyone in the tenant (fastest for a demo):**
- In the app's **OAuth** tab set **Require registration = off**.

Use the **same user** you sign in to Zenith with, so SSO has something to reuse.

---

## Step 4 — Point the SPA at your FusionAuth

Put the Client Id from Step 2 into `.env` (all public, `VITE_*`):

```dotenv
VITE_FUSIONAUTH_URL=https://authdev.np.digitalzenith.io
VITE_CLIENT_ID=<paste-your-client-id>
VITE_SCOPE=openid profile email offline_access
```

Re-run `./serve.sh` (a rebuild bakes the values into the bundle). The **⚙️
Configuration** panel in the app shows these public values and the exact Redirect URI
to register.

---

## Step 5 — Run the login test

1. Click **Sign in with FusionAuth SSO**.
   - Not logged into Zenith yet → FusionAuth shows its login page. Sign in once.
   - Active Zenith session → redirected straight back, already signed in — the SSO.
2. The app shows **all ID-token and access-token claims** in tables, the raw tokens,
   and a live expiry countdown.
3. **Refresh the page (F5)** — you stay signed in (tokens read from `localStorage`;
   an expired access token is silently renewed by calling FusionAuth directly).
4. Click **Refresh token now** to force a refresh and watch `access_token` / `exp` change.

---

## Step 6 — Verify logout (front-channel)

This is the part the question was about: **front-channel logout works with no backend.**

**What the Logout button does** (`web/src/App.jsx` → `doLogout`):
1. Clears the app's own tokens from `localStorage`.
2. Redirects the browser to the FusionAuth logout endpoint:
   ```
   https://authdev.np.digitalzenith.io/oauth2/logout
       ?client_id=<your-client-id>
       &post_logout_redirect_uri=https://<your-origin>/
   ```
3. FusionAuth **deletes its SSO session cookie** and redirects back to
   `post_logout_redirect_uri` (your app origin).

**How to prove the SSO session — not just local tokens — was really killed:**

1. Sign in to this app (Step 5). Confirm you see claims.
2. Click **Logout**. You land back on the app, signed out.
3. Now click **Sign in with FusionAuth SSO** again.
   - ✅ **Correct (logout worked):** FusionAuth shows the **login page** again. The
     SSO session is gone, so it cannot silently re-issue a code.
   - ❌ If it silently logs you straight back in, the SSO session was **not** cleared —
     check **Logout behavior = All applications** and that the Logout URL is registered.
4. Cross-check the shared session: after logging out here, open **Zenith** (or any
   other app in the same tenant) — you should be prompted to log in there too, proving
   the **single** logout ended the **shared** FusionAuth session (`Logout behavior =
   All applications`).

> Front-channel logout is just a browser redirect to FusionAuth. It never depended on
> having a backend — that is why dropping the server does not affect it.

---

## How Zenith opens this third-party app with SSO

The SSO session lives on FusionAuth, so Zenith does **not** pass tokens to this app.
It simply **deep-links**, and the app runs the normal OAuth redirect — silent when a
FusionAuth session already exists.

Add a link/button in Zenith that opens:

```
https://<your-ngrok>.ngrok-free.app/?sso=auto
```

`?sso=auto` tells the SPA to start login immediately on load with `prompt=none`, so an
absent SSO session fails fast (`error=login_required`) instead of showing a form. Flow:

1. User is logged into Zenith (FusionAuth session exists).
2. User clicks "Open Vendor App" in Zenith → new tab to `.../?sso=auto`.
3. The SPA redirects to `/oauth2/authorize`; FusionAuth reuses the session and returns
   a code with **no prompt**.
4. The SPA exchanges the code in-browser and the user is signed in.

For an explicit button instead, link to the app root without `?sso=auto`.

---

## Refresh tokens — what the app does

- `offline_access` scope is requested so FusionAuth returns a `refresh_token`.
- Tokens (`access_token`, `id_token`, `refresh_token`, `expires_at`) are stored in
  `localStorage`, so a page refresh keeps you signed in.
- A timer renews the access token ~60s before expiry; on load an already-expired access
  token is renewed before rendering. Every refresh is a direct call to FusionAuth's
  `/oauth2/token` (public client, no secret).
- Refresh-token rotation (one-time use) is handled — the new refresh token from each
  response is stored.

> **Security note.** This PoC is a **public client** and stores **all tokens
> (including the refresh token) in `localStorage`**, which is readable by any XSS on
> the page. That is acceptable for a PoC, not for production. The hardened alternative
> is a **BFF**: a small backend holds the tokens (and, if desired, a client secret) in
> a server session and exposes only an **httpOnly, Secure, SameSite** cookie to the
> browser, so the browser never holds a token. Front-channel logout works the same way
> either way.

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| CORS error on `/oauth2/token` | Add your origin to **Authorized request origin URLs** (and System → CORS if used). The browser now calls FusionAuth directly. |
| `redirect_uri did not match` | The Redirect URI (Configuration panel, your origin ending `/`) must exactly match an **Authorized redirect URL**. Update after every ngrok restart. |
| No `refresh_token` in response | Enable the **Refresh Token** grant, keep `offline_access` in scopes, confirm refresh tokens are enabled on **Tenant → OAuth**. |
| Always prompted for a password (no SSO) | Log into Zenith first in the **same browser**; both apps in the **same tenant**; user registered (Step 3). |
| Logout doesn't end the SSO session | Set **Logout behavior = All applications** and register the **Logout URL**. Verify with Step 6. |
| `invalid_client` on token exchange | App must be **public**: **Client authentication = Not required**. Do not send a secret from the browser. |
| "State mismatch" after redirect | `sessionStorage` was cleared between the login and callback legs (e.g. different tab/origin). Start login and finish it in the same tab/origin. |
| Redirect lands on ngrok "Visit Site" page | Click through the interstitial once, then retry; or use a reserved ngrok domain. |
