import React, { useEffect, useState } from 'react';
import { CONFIG, redirectUri, frontChannelLogoutUri } from './config.js';
import {
  generatePkce,
  randomState,
  buildAuthorizeUrl,
  exchangeCode,
  refreshTokens,
  logoutUrl,
  decodeJwt,
} from './oauth.js';

// ---- token custody: localStorage, same as before (public-client PoC) ----
const KEY = 'tokens';
const loadTokens = () => {
  const s = localStorage.getItem(KEY);
  return s ? JSON.parse(s) : null;
};
const clearTokens = () => localStorage.removeItem(KEY);
// Merge a fresh token response with what we already have — FusionAuth may omit
// id_token and may or may not rotate refresh_token on a refresh.
function saveTokenResponse(resp) {
  const ex = loadTokens() || {};
  const t = {
    access_token: resp.access_token,
    id_token: resp.id_token || ex.id_token,
    refresh_token: resp.refresh_token || ex.refresh_token,
    expires_at: Date.now() + (resp.expires_in || 0) * 1000,
  };
  localStorage.setItem(KEY, JSON.stringify(t));
  return t;
}

// PKCE verifier + state survive the redirect in sessionStorage (cleared on the
// callback leg). sessionStorage, not localStorage, so a closed tab drops it.
const PKCE_KEY = 'pkce';

// ---- Front-channel: kick off login (build PKCE, stash it, redirect to FA) ----
async function login(auto = false) {
  const { verifier, challenge } = await generatePkce();
  const state = randomState();
  sessionStorage.setItem(PKCE_KEY, JSON.stringify({ verifier, state }));
  window.location.href = buildAuthorizeUrl({
    state,
    challenge,
    prompt: auto ? 'none' : undefined,
  });
}

const TIME_CLAIMS = new Set(['exp', 'iat', 'nbf', 'auth_time']);

export default function App() {
  const [tokens, setTokens] = useState(null);
  const [cfg, setCfg] = useState(null);
  const [error, setError] = useState(null);
  const [now, setNow] = useState(Date.now());

  // ---- boot: handle the callback leg + restore any existing session ----
  useEffect(() => {
    (async () => {
      const params = new URLSearchParams(window.location.search);

      // Front-channel Single Logout: FusionAuth loads <origin>/?fa_slo=1 (this
      // app's registered Logout URL) in a hidden iframe whenever ANY app in the
      // tenant logs out. Drop our local tokens and stop — no login, no refresh.
      // The removeItem fires a 'storage' event that logs out our open tab live.
      if (params.get('fa_slo') === '1') {
        clearTokens();
        setTokens(null);
        return;
      }

      const code = params.get('code');
      const state = params.get('state');
      const urlError = params.get('error');
      const auto = params.get('sso') === 'auto';
      if (urlError) {
        setError(`${urlError} ${params.get('error_description') || ''}`.trim());
      }

      let current = loadTokens();

      // FusionAuth redirected back with ?code — finish the exchange in-browser.
      if (code) {
        const saved = JSON.parse(sessionStorage.getItem(PKCE_KEY) || 'null');
        sessionStorage.removeItem(PKCE_KEY);
        if (!saved || saved.state !== state) {
          setError('State mismatch or missing PKCE verifier — aborting.');
        } else {
          try {
            current = saveTokenResponse(await exchangeCode({ code, verifier: saved.verifier }));
          } catch (e) {
            setError('Token exchange failed: ' + e.message);
          }
        }
      }

      // Clean ?code/?state/?error/?sso out of the address bar.
      window.history.replaceState({}, document.title, '/');

      // Deep-link SSO entry point: Zenith opens https://<this-app>/?sso=auto and,
      // thanks to the shared FusionAuth session, login completes with no prompt.
      // Guard on !urlError so a login_required bounce doesn't loop forever.
      if (!current && auto && !code && !urlError) {
        login(true);
        return;
      }

      // If what we loaded is already expired, refresh before showing it.
      if (current && Date.now() >= current.expires_at - 5000 && current.refresh_token) {
        try {
          current = saveTokenResponse(await refreshTokens(current.refresh_token));
        } catch (e) {
          setError('Session refresh failed: ' + e.message);
          clearTokens();
          current = null;
        }
      }
      setTokens(current);
      setCfg({
        fusionAuthUrl: CONFIG.fusionAuthUrl,
        clientId: CONFIG.clientId,
        scope: CONFIG.scope,
        redirectUri: redirectUri(),
        logoutUrl: frontChannelLogoutUri(),
      });
    })();
  }, []);

  // ---- silent auto-refresh ~60s before expiry ----
  useEffect(() => {
    if (!tokens?.refresh_token) return;
    const ms = Math.max(tokens.expires_at - Date.now() - 60_000, 3_000);
    const id = setTimeout(() => doRefresh(), ms);
    return () => clearTimeout(id);
  }, [tokens]);

  // ---- live logout: token key removed in any same-origin context ----
  // Fires when the FusionAuth SLO iframe (or another tab) clears our tokens, so
  // an already-open tab reflects the logout without needing a manual refresh.
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === KEY && e.newValue === null) setTokens(null);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // ---- 1s countdown tick ----
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  async function doRefresh() {
    const t = loadTokens();
    if (!t?.refresh_token) return setError('No refresh token available.');
    try {
      setTokens(saveTokenResponse(await refreshTokens(t.refresh_token)));
      setError(null);
    } catch (e) {
      setError('Refresh failed: ' + e.message);
      clearTokens();
      setTokens(null);
    }
  }

  function doLogout() {
    // Drop our local copy first, then front-channel logout at FusionAuth so the
    // SSO session cookie itself is cleared (not just this app's tokens).
    clearTokens();
    window.location.href = logoutUrl();
  }

  return (
    <>
      <header>
        <h1>Zenith Third-Party App</h1>
        <p className="subtitle">FusionAuth SSO Proof of Concept · Pure SPA · Public Client + PKCE</p>
      </header>

      <main>
        <ConfigCard cfg={cfg} />
        {error && <div className="banner error">{error}</div>}
        {tokens ? (
          <LoggedIn tokens={tokens} now={now} onRefresh={doRefresh} onLogout={doLogout} />
        ) : (
          <LoggedOut onLogin={() => login(false)} />
        )}
      </main>
    </>
  );
}

function ConfigCard({ cfg }) {
  return (
    <details className="card">
      <summary>⚙️ Configuration (public — baked in at build time)</summary>
      <div className="settings-body">
        <p className="hint">
          There is no backend and no client secret. These are all public values, set via
          repo-root <code>.env</code> (<code>VITE_*</code>) at build time.
        </p>
        <table className="claims">
          <tbody>
            <tr><td>FusionAuth URL</td><td>{cfg?.fusionAuthUrl || '…'}</td></tr>
            <tr><td>Client Id</td><td>{cfg?.clientId || '…'}</td></tr>
            <tr><td>Scopes</td><td>{cfg?.scope || '…'}</td></tr>
            <tr><td>Redirect URI</td><td>{cfg?.redirectUri || '…'}</td></tr>
            <tr><td>Logout URL</td><td>{cfg?.logoutUrl || '…'}</td></tr>
          </tbody>
        </table>
        <p className="hint">
          In FusionAuth register the <strong>Redirect URI</strong> as an{' '}
          <strong>Authorized redirect URL</strong>, and the <strong>Logout URL</strong> above as the
          app's <strong>Logout URL</strong>. Set <strong>Logout behavior = All applications</strong>{' '}
          so a logout in any app front-channel-clears this one too (Single Logout). Both change on
          every ngrok restart.
        </p>
      </div>
    </details>
  );
}

function LoggedOut({ onLogin }) {
  return (
    <section className="card">
      <h2>You are signed out</h2>
      <p>
        Sign in with your Zenith identity (FusionAuth). If you already signed in to Zenith in this
        browser, this will be silent — no password prompt.
      </p>
      <button className="primary" onClick={onLogin}>Sign in with FusionAuth SSO</button>
    </section>
  );
}

function LoggedIn({ tokens, now, onRefresh, onLogout }) {
  const idClaims = tokens.id_token ? decodeJwt(tokens.id_token) : {};
  const accessClaims = decodeJwt(tokens.access_token);
  const who =
    idClaims.email || idClaims.preferred_username || idClaims.sub || accessClaims.sub || 'unknown user';
  const secs = Math.round((tokens.expires_at - now) / 1000);

  return (
    <section className="card">
      <div className="row-between">
        <h2>Signed in ✅</h2>
        <div>
          <button onClick={onRefresh}>Refresh token now</button>
          <button className="danger" onClick={onLogout}>Logout</button>
        </div>
      </div>

      <p className="whoami">Signed in as {who}</p>
      <p className="expiry">
        Access token expires in {secs > 0 ? `${secs}s` : 'expired (refreshing…)'} (auto-refreshed
        directly against FusionAuth).
      </p>

      <h3>ID Token claims</h3>
      <ClaimsTable claims={idClaims} />

      <h3>Access Token claims</h3>
      <ClaimsTable claims={accessClaims} />

      <details className="card raw">
        <summary>Raw tokens</summary>
        <h4>access_token</h4><pre>{tokens.access_token || ''}</pre>
        <h4>id_token</h4><pre>{tokens.id_token || '(none)'}</pre>
        <h4>refresh_token</h4><pre>{tokens.refresh_token || '(none)'}</pre>
      </details>
    </section>
  );
}

function ClaimsTable({ claims }) {
  const rows = Object.keys(claims).sort().map((k) => {
    let v = claims[k];
    if (TIME_CLAIMS.has(k) && typeof v === 'number') {
      v = `${v}  (${new Date(v * 1000).toLocaleString()})`;
    } else if (typeof v === 'object') {
      v = JSON.stringify(v);
    }
    return (
      <tr key={k}>
        <td>{k}</td>
        <td>{String(v)}</td>
      </tr>
    );
  });
  return <table className="claims"><tbody>{rows}</tbody></table>;
}
