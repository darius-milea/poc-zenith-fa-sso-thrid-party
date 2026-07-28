// OAuth2 Authorization Code + PKCE run ENTIRELY in the browser.
//
// This is a PUBLIC client: there is no client secret. PKCE (RFC 7636) is the
// only proof the token endpoint gets, which is exactly why a public SPA client
// is allowed to skip the secret. The SPA calls FusionAuth's endpoints DIRECTLY
// (no backend), so FusionAuth must have CORS enabled for this app's origin.
import { CONFIG, redirectUri } from './config.js';

function base64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));

// ---- PKCE (Web Crypto — no Node needed) ----
export async function generatePkce() {
  const verifier = base64url(randomBytes(48));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(digest) };
}
export const randomState = () => base64url(randomBytes(24));

// ---- Front-channel: the URL the browser is redirected to for login ----
export function buildAuthorizeUrl({ state, challenge, prompt }) {
  const params = new URLSearchParams({
    client_id: CONFIG.clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: CONFIG.scope,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  // prompt=none lets a deep-link (?sso=auto) fail fast (error=login_required)
  // instead of showing a form when there is no FusionAuth SSO session yet.
  if (prompt) params.set('prompt', prompt);
  return `${CONFIG.fusionAuthUrl}/oauth2/authorize?${params}`;
}

// ---- Token endpoint: called straight from the browser (needs CORS in FA) ----
async function tokenRequest(body) {
  const res = await fetch(`${CONFIG.fusionAuthUrl}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Token endpoint ${res.status}: ${text}`);
  return JSON.parse(text);
}

// No client_secret anywhere — the public client authenticates with PKCE only.
export const exchangeCode = ({ code, verifier }) =>
  tokenRequest({
    grant_type: 'authorization_code',
    client_id: CONFIG.clientId,
    code,
    redirect_uri: redirectUri(),
    code_verifier: verifier,
  });

export const refreshTokens = (refreshToken) =>
  tokenRequest({
    grant_type: 'refresh_token',
    client_id: CONFIG.clientId,
    refresh_token: refreshToken,
    scope: CONFIG.scope,
  });

// ---- Front-channel logout: clears the FusionAuth SSO session cookie ----
// A plain browser redirect. This is what makes SSO logout work with NO backend:
// FusionAuth ends its own session and bounces back to post_logout_redirect_uri.
export function logoutUrl() {
  const params = new URLSearchParams({
    client_id: CONFIG.clientId,
    post_logout_redirect_uri: redirectUri(),
  });
  return `${CONFIG.fusionAuthUrl}/oauth2/logout?${params}`;
}

// ---- Display-only JWT decode (no signature check — display purposes only) ----
export function decodeJwt(token) {
  try {
    const payload = token.split('.')[1];
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    return JSON.parse(decodeURIComponent(escape(json)));
  } catch (e) {
    return { _decodeError: String(e) };
  }
}
