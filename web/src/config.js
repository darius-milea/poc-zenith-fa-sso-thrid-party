// All config is PUBLIC — this is a pure-SPA *public* OAuth client, so there is
// no secret to protect. Values come from Vite build-time env (repo-root .env,
// VITE_ prefixed) with sane fallbacks.
const env = import.meta.env;

export const CONFIG = {
  fusionAuthUrl: (env.VITE_FUSIONAUTH_URL || 'https://authdev.np.digitalzenith.io').replace(/\/+$/, ''),
  clientId: env.VITE_CLIENT_ID || '',
  scope: env.VITE_SCOPE || 'openid profile email offline_access',
};

// Public client → the redirect target is just this app's own origin. It is
// derived at runtime so it follows wherever the app is served (localhost, the
// ngrok URL, etc.). Register this EXACT value as an Authorized redirect URL in
// FusionAuth (and as the post-logout redirect). It changes per ngrok restart.
export const redirectUri = () => window.location.origin + '/';

// Front-channel Single Logout endpoint. Register this EXACT value as the app's
// Logout URL in FusionAuth. When ANY app in the tenant logs out (Logout
// behavior = All applications), FusionAuth loads this in a hidden iframe so the
// app can drop its own local tokens. The ?fa_slo=1 marker is what App.jsx keys
// off to run the token-clearing branch instead of the normal boot flow.
export const frontChannelLogoutUri = () => window.location.origin + '/?fa_slo=1';
