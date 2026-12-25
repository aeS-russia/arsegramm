# Arsegramm Cloud deployment

The active application is hosted as a static web/PWA client on GitHub Pages and uses Supabase Edge Functions + PostgreSQL. There is no user-configurable server URL and no local Node.js server requirement.

- App: https://aeS-russia.github.io/arsegramm/
- Frontend source: `WEB/`
- Supabase project: `ghmghatetbhqavybgemp` (Frankfurt)
- Edge Function: `arsegramm-api`
- Public client configuration: `WEB/app/config.js`

GitHub Actions deploys `WEB/` on pushes to `main`. Supabase Edge Function secrets are managed in Supabase and must never be copied into the browser bundle.

The legacy Node server source remains in `scripts/server.js` for reference/export only and is disabled by default. Use `npm start` or `START.bat` to open the hosted app; neither starts a local backend.
