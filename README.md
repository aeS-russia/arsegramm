# Arsegramm Cloud

Arsegramm is a browser-first messenger. The web client is published from `WEB/` through GitHub Pages and uses Supabase as its only application backend.

## Open the app

https://aeS-russia.github.io/arsegramm/

No local server address, server picker, or local database setup is required. Install the site as a PWA from your browser if you want an app-like experience on a phone or desktop.

## Cloud architecture

- Frontend: `WEB/` (GitHub Pages)
- Database and API: Supabase project `ghmghatetbhqavybgemp`, Frankfurt region
- API function: `arsegramm-api`
- Browser configuration: `WEB/app/config.js`
- The publishable key is public by design; the service-role key remains in Supabase secrets.

## Development

`npm start` opens the hosted Cloud app. The old local Node.js backend is disabled by default and is retained only as legacy migration reference. It is not the active source of truth.

## Migration status

The Cloud backend currently supports accounts, sessions, profile/settings, user search, public profile lookup by 8-digit ID, direct text messages, message history, WebSocket delivery, contacts, blocks, wallet history, daily bonus, Premium purchase, ArseCoin transfers, reports, and basic admin read views.

Still being ported: full file uploads/storage, group chat workflows, gift sending/upgrades/conversion and catalog administration, complete admin moderation and verification flows, support inbox, push notifications, and full read/delivery receipts. Do not treat legacy EXE/APK packages as current Cloud clients.
