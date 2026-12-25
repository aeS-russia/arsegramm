# Arsegramm backend deployment

## GitHub Pages frontend
The web client remains at:
https://ezovsk1yarseny-code.github.io/arsegramm/

GitHub Pages is static hosting; it cannot run Node.js, persist user data, accept uploads, or host WebSockets.

## Deploy the backend
1. Create a new Web Service from this repository in Render.
2. Use the included `render.yaml` Blueprint (or set Build command to `npm ci`, Start command to `npm start`).
3. Keep the persistent disk mounted at `/var/data`; this stores accounts, sessions, messages, uploads, and backups.
4. Set `ARSEGRAMM_OWNER` to the exact owner username if it differs from the built-in default.
5. After Render assigns the service URL, set `window.ARSEGRAMM_SERVER_URL` in `WEB/app/config.js` to that HTTPS URL, commit, and wait for GitHub Pages deployment.

The frontend automatically uses WSS when the backend URL is HTTPS. Do not put a trailing slash in the server URL.

## Local Windows start
Run `START.bat` from the repository root. It installs the dependency if needed and launches the Node.js backend. Node.js 20+ is required.

## Important
- Never commit `.env`, `data/`, `storage/uploads/`, or database backups.
- Configure a strong owner account password and keep server environment variables private.
- Do not use an ephemeral filesystem for production data.
