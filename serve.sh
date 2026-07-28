#!/usr/bin/env bash
# Build the React SPA and serve it statically on :8000 (ngrok-friendly).
# There is NO backend — the browser talks to FusionAuth directly.
# In another terminal: ngrok http 8000
# For hot-reload development instead, run: npm run dev  (Vite :5173)
set -e
cd "$(dirname "$0")"

if [ ! -f .env ]; then
  echo "No .env found. Creating one from .env.example ..."
  cp .env.example .env
  echo "Edit .env and set VITE_CLIENT_ID (and VITE_FUSIONAUTH_URL if different), then re-run ./serve.sh"
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "Installing dependencies ..."
  npm install
fi

echo "Building SPA ..."
npm run build

echo "Serving dist/ on http://localhost:8000 ..."
exec npm run preview
