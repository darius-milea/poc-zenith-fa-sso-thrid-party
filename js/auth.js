// OAuth2 Authorization Code + PKCE against FusionAuth.
// Public client: no client secret is used or stored in the browser.

const AUTH = {
  // ---- PKCE / crypto helpers ----
  base64url(buffer) {
    const bytes = new Uint8Array(buffer);
    let str = '';
    for (const b of bytes) str += String.fromCharCode(b);
    return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },

  randomString(length = 64) {
    const arr = new Uint8Array(length);
    crypto.getRandomValues(arr);
    return this.base64url(arr).slice(0, length);
  },

  async sha256(plain) {
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(plain));
  },

  // ---- Flow ----
  async login() {
    if (!CONFIG.clientId) {
      throw new Error('No Client Id configured. Open the Configuration panel and paste your FusionAuth Application Client Id.');
    }
    const verifier = this.randomString(64);
    const challenge = this.base64url(await this.sha256(verifier));
    const state = this.randomString(32);

    sessionStorage.setItem('pkce_verifier', verifier);
    sessionStorage.setItem('oauth_state', state);

    const params = new URLSearchParams({
      client_id: CONFIG.clientId,
      redirect_uri: CONFIG.redirectUri,
      response_type: 'code',
      scope: CONFIG.scope,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    window.location.href = `${CONFIG.fusionAuthUrl}/oauth2/authorize?${params}`;
  },

  // Returns token response object, or null if there is no code in the URL.
  async handleRedirect() {
    const url = new URL(window.location.href);
    const error = url.searchParams.get('error');
    if (error) {
      const desc = url.searchParams.get('error_description') || '';
      this._cleanUrl();
      throw new Error(`Authorization error: ${error} ${desc}`);
    }

    const code = url.searchParams.get('code');
    if (!code) return null;

    const returnedState = url.searchParams.get('state');
    if (returnedState !== sessionStorage.getItem('oauth_state')) {
      this._cleanUrl();
      throw new Error('State mismatch — possible CSRF. Aborting token exchange.');
    }

    const verifier = sessionStorage.getItem('pkce_verifier');
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: CONFIG.clientId,
      code,
      redirect_uri: CONFIG.redirectUri,
      code_verifier: verifier,
    });

    const res = await fetch(`${CONFIG.fusionAuthUrl}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });

    sessionStorage.removeItem('pkce_verifier');
    sessionStorage.removeItem('oauth_state');
    this._cleanUrl();

    if (!res.ok) {
      throw new Error(`Token exchange failed (${res.status}): ${await res.text()}`);
    }
    return res.json();
  },

  async refresh(refreshToken) {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: CONFIG.clientId,
      refresh_token: refreshToken,
      scope: CONFIG.scope,
    });
    const res = await fetch(`${CONFIG.fusionAuthUrl}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!res.ok) {
      throw new Error(`Refresh failed (${res.status}): ${await res.text()}`);
    }
    return res.json();
  },

  logout() {
    const params = new URLSearchParams({
      client_id: CONFIG.clientId,
      post_logout_redirect_uri: CONFIG.redirectUri,
    });
    // FusionAuth clears the tenant SSO session, then redirects to the
    // application's configured Logout URL.
    window.location.href = `${CONFIG.fusionAuthUrl}/oauth2/logout?${params}`;
  },

  // ---- JWT decode (display only; no signature verification client-side) ----
  decodeJwt(token) {
    try {
      const payload = token.split('.')[1];
      const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
      return JSON.parse(decodeURIComponent(escape(json)));
    } catch (e) {
      return { _decodeError: String(e) };
    }
  },

  _cleanUrl() {
    // Strip ?code/&state/&sso from the address bar without reloading.
    window.history.replaceState({}, document.title, CONFIG.redirectUri);
  },
};
