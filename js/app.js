// App state + rendering. Tokens are persisted in localStorage so a page
// refresh keeps you signed in; an expiring access token is silently renewed
// with the refresh token.

const TOKENS = {
  get() {
    const s = localStorage.getItem('tokens');
    return s ? JSON.parse(s) : null;
  },
  set(t) { localStorage.setItem('tokens', JSON.stringify(t)); },
  clear() { localStorage.removeItem('tokens'); },
};

let refreshTimer = null;

function storeTokenResponse(resp) {
  const existing = TOKENS.get() || {};
  const t = {
    access_token: resp.access_token,
    // FusionAuth may omit id_token / rotate refresh_token on refresh — keep old if absent.
    id_token: resp.id_token || existing.id_token,
    refresh_token: resp.refresh_token || existing.refresh_token,
    expires_at: Date.now() + (resp.expires_in || 0) * 1000,
  };
  TOKENS.set(t);
  return t;
}

// ---------- boot ----------
async function init() {
  wireConfig();
  wireButtons();

  try {
    const resp = await AUTH.handleRedirect(); // token exchange if ?code present
    if (resp) storeTokenResponse(resp);
  } catch (e) {
    showError(e.message);
  }

  await render();
}

async function render() {
  clearTimeout(refreshTimer);
  let t = TOKENS.get();

  // If expired (or within 5s) and we have a refresh token, renew before rendering.
  if (t && Date.now() >= t.expires_at - 5000 && t.refresh_token) {
    try {
      t = storeTokenResponse(await AUTH.refresh(t.refresh_token));
    } catch (e) {
      showError('Session refresh failed, signing out. ' + e.message);
      TOKENS.clear();
      t = null;
    }
  }

  if (t) {
    renderLoggedIn(t);
    scheduleRefresh(t);
  } else {
    renderLoggedOut();
    // Deep-link SSO entry point: Zenith opens https://<this-app>/?sso=auto
    // and, thanks to the shared FusionAuth session, login completes silently.
    if (new URLSearchParams(location.search).get('sso') === 'auto' && CONFIG.clientId) {
      AUTH.login();
    }
  }
}

function scheduleRefresh(t) {
  if (!t.refresh_token) return;
  const ms = Math.max(t.expires_at - Date.now() - 60_000, 5_000); // 60s before expiry
  refreshTimer = setTimeout(async () => {
    try {
      storeTokenResponse(await AUTH.refresh(t.refresh_token));
    } catch (e) {
      showError('Auto-refresh failed. ' + e.message);
    }
    render();
  }, ms);
}

// ---------- views ----------
function renderLoggedOut() {
  show('logged-out');
  hide('logged-in');
}

function renderLoggedIn(t) {
  hide('logged-out');
  show('logged-in');

  const idClaims = t.id_token ? AUTH.decodeJwt(t.id_token) : {};
  const accessClaims = AUTH.decodeJwt(t.access_token);

  const who = idClaims.email || idClaims.preferred_username || idClaims.sub || accessClaims.sub || 'unknown user';
  document.getElementById('whoami').textContent = `Signed in as ${who}`;

  renderClaims('claims-id', idClaims);
  renderClaims('claims-access', accessClaims);

  document.getElementById('raw-access').textContent = t.access_token || '';
  document.getElementById('raw-id').textContent = t.id_token || '(none)';
  document.getElementById('raw-refresh').textContent = t.refresh_token || '(none)';

  startCountdown(t.expires_at);
}

const TIME_CLAIMS = new Set(['exp', 'iat', 'nbf', 'auth_time']);

function renderClaims(tbodyId, claims) {
  const tbody = document.getElementById(tbodyId);
  tbody.innerHTML = '';
  Object.keys(claims).sort().forEach((k) => {
    let v = claims[k];
    if (TIME_CLAIMS.has(k) && typeof v === 'number') {
      v = `${v}  (${new Date(v * 1000).toLocaleString()})`;
    } else if (typeof v === 'object') {
      v = JSON.stringify(v);
    }
    const tr = document.createElement('tr');
    const td1 = document.createElement('td');
    const td2 = document.createElement('td');
    td1.textContent = k;
    td2.textContent = String(v);
    tr.append(td1, td2);
    tbody.appendChild(tr);
  });
}

let countdownTimer = null;
function startCountdown(expiresAt) {
  clearInterval(countdownTimer);
  const el = document.getElementById('expiry-countdown');
  const tick = () => {
    const s = Math.round((expiresAt - Date.now()) / 1000);
    el.textContent = s > 0 ? `${s}s` : 'expired (refreshing…)';
  };
  tick();
  countdownTimer = setInterval(tick, 1000);
}

// ---------- config panel ----------
function wireConfig() {
  document.getElementById('cfg-authUrl').value = localStorage.getItem('cfg_authUrl') || DEFAULTS.fusionAuthUrl;
  document.getElementById('cfg-clientId').value = localStorage.getItem('cfg_clientId') || '';
  document.getElementById('cfg-scope').value = localStorage.getItem('cfg_scope') || DEFAULTS.scope;
  document.getElementById('cfg-redirect').textContent = CONFIG.redirectUri;

  document.getElementById('btn-save-cfg').addEventListener('click', () => {
    localStorage.setItem('cfg_authUrl', document.getElementById('cfg-authUrl').value.trim());
    localStorage.setItem('cfg_clientId', document.getElementById('cfg-clientId').value.trim());
    localStorage.setItem('cfg_scope', document.getElementById('cfg-scope').value.trim());
    hide('error');
    render();
    document.getElementById('settings').open = false;
  });

  // Open the panel automatically if nothing is configured yet.
  if (!CONFIG.clientId) document.getElementById('settings').open = true;
}

function wireButtons() {
  document.getElementById('btn-login').addEventListener('click', () => AUTH.login().catch((e) => showError(e.message)));
  document.getElementById('btn-logout').addEventListener('click', () => { TOKENS.clear(); AUTH.logout(); });
  document.getElementById('btn-refresh').addEventListener('click', async () => {
    const t = TOKENS.get();
    if (!t || !t.refresh_token) return showError('No refresh token available.');
    try {
      storeTokenResponse(await AUTH.refresh(t.refresh_token));
      render();
    } catch (e) { showError(e.message); }
  });
}

// ---------- small DOM utils ----------
function show(id) { document.getElementById(id).classList.remove('hidden'); }
function hide(id) { document.getElementById(id).classList.add('hidden'); }
function showError(msg) {
  const el = document.getElementById('error');
  el.textContent = msg;
  el.classList.remove('hidden');
}

init();
