# Arsegramm Cloud

Arsegramm no longer requires a separately deployed Node.js server for the web client.

## Production setup

- Frontend: GitHub Pages, published from `WEB/` by GitHub Actions.
- Backend and database: Supabase project `ghmghatetbhqavybgemp` (Frankfurt, Free plan).
- Edge Function: `arsegramm-api`.
- API endpoint: `https://ghmghatetbhqavybgemp.supabase.co/functions/v1/arsegramm-api`.

The endpoint and publishable key are configured in `WEB/app/config.js`. The client connects automatically; there is no server address field or manual server selection.

## Secrets

The Supabase secret/service-role key must remain in Supabase Function secrets. Never put it in `WEB/app/config.js`, GitHub, or any client build. The publishable key in the web configuration is designed for public clients; database tables remain protected by RLS and have no direct grants to browser roles.

## Deploying changes

Push changes to `main`. The GitHub Actions workflow publishes the `WEB/` directory to GitHub Pages. Edge Function changes are deployed to Supabase separately.

## Migration status

Core authentication, profiles, settings, user lookup, personal text messages, message history and basic WebSocket delivery are connected. File uploads, groups, gifts, ArseCoin transfers, Premium, moderation/admin and several realtime features are still being ported. See `SUPABASE_MIGRATION.md` for the detailed status.

The old Node.js backend files are retained as legacy source for reference; they are not the web client's active database.
