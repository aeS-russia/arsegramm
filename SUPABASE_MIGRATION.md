# Arsegramm Cloud migration status

Updated: 25 December 2026. Cloud API version: 6.2.2 (Edge Function deployment version 13).

## Architecture

- Frontend: GitHub Pages, directory `WEB/`.
- Database/API: Supabase project `ghmghatetbhqavybgemp`, Frankfurt (`eu-central-1`), Free plan.
- API: `https://ghmghatetbhqavybgemp.supabase.co/functions/v1/arsegramm-api`.
- Browser config: `WEB/app/config.js` with Supabase URL + publishable key only.
- No local server selection or editable server URL. Root `config.js` is also Cloud-only. Legacy local backend is disabled by default.

## Database

Arsegramm-specific tables use the `arsegramm_*` prefix and have RLS enabled. They include users, sessions, direct messages, groups/members/group messages, reactions, app state, uploads metadata, contacts, blocks, reports, coin transactions, gift catalog/inventory, audit, support, and verification history. Existing unrelated bot tables in the same Supabase project were not modified.

## Cloud functionality currently implemented

- Registration, login, logout, hashed passwords, and hashed session tokens.
- Stable numeric user ID formatted as 8 digits. Existing `ezovsk1y` row has database ID 1 (`00000001`).
- Public profile lookup by ID.
- Profile and settings read/update.
- User listing/search.
- Direct text messages, file upload/download through private Supabase Storage, history, edit/delete own messages, WebSocket delivery/polling.
- Contacts and block lists.
- Active session listing and revocation.
- Message pin/unpin.
- Wallet history, daily bonus, ArseCoin transfer through a database transaction function.
- Premium plans and purchase.
- Report creation and basic admin report/audit/stats/user/config views.

The existing `ezovsk1y` database account is pinned to role `owner` and lifetime Arse Premium. This is stored server-side in Supabase.

## Still incomplete

The full legacy backend is not yet ported. File upload/download code and a private Storage bucket have been deployed but still need end-to-end client testing. Remaining work includes complete group-chat API and realtime events, full gift catalog seeding/sending/upgrading/conversion, complete admin account moderation and verification workflows, support inbox, robust presence/typing/read receipts, and push notifications. The Android APK and other old native packages are legacy; the Android source project is not present in this repository, so those binaries have not been rebuilt.

## Data migration note

The connected Supabase database currently contains the `ezovsk1y` account. Other local JSON/SQLite data is not present in this repository or in the connected Supabase project. The legacy `scripts/export-supabase.js` can export a local installation, but importing that private export requires access to the original machine's data directory. No password or session secrets should be pasted into chat or committed to Git.
