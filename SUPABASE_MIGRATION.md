# Arsegramm — Supabase migration

The frontend remains on GitHub Pages. Supabase project: `ghmghatetbhqavybgemp` (Frankfurt, Free plan).

## Current deployment

- Edge Function: `arsegramm-api`
- Function URL: `https://ghmghatetbhqavybgemp.supabase.co/functions/v1/arsegramm-api`
- Current function version: health/database connectivity check only.
- Schema: `supabase/schema/arsegramm.sql`
- The function is deliberately **not** wired into the production frontend yet: login, existing sessions, messaging and WebSocket/Realtime routes are not migrated.

## Data and compatibility

The existing Node server stores accounts, sessions, messages, coins, reports, audit, files, gifts, gift sales and support data in local JSON/SQLite files. Those runtime data files are not tracked in Git, so they cannot be imported from the repository. Do not delete the old server data.

Legacy passwords use Node.js scrypt hashes. The migration must verify those hashes without forcing password resets. Session tokens must be stored as SHA-256 hashes, never in plaintext.

## Safety

All `arsegramm_*` tables have RLS enabled and no grants to `anon` or `authenticated`. Only trusted server-side code using the Supabase secret key may access them. Never put a secret/service-role key in GitHub Pages or any public repository.

## Next steps

1. Build the complete Edge Function API and preserve the existing response formats.
2. Add a secure one-time import path for the user's existing JSON/SQLite export.
3. Move uploads into a private Storage bucket.
4. Implement authenticated realtime delivery and migrate the browser client.
5. Test login, sessions, personal messages, edits/deletes, groups, reactions, and voice uploads before switching the frontend server URL.
