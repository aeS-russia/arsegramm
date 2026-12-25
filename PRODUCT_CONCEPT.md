# Arsegramm 6 — product concept

## Product direction

Arsegramm is a personal communication space: conversations first, identity and digital services around them. The interface should feel calm, deliberate, fast and private rather than like a generic social network or a dashboard full of effects.

### Product principles
- **Conversation is the center.** Chats, search and contacts remain the primary navigation.
- **Identity is portable.** Every account receives a permanent, unique eight-digit Arsegramm ID.
- **Profiles are shareable.** A public profile opens from a stable link using the numeric ID, without requiring the visitor to sign in.
- **Digital services stay connected.** ArseCoin, gifts and Premium live inside the same product, not in separate mini-sites.
- **Privacy is explicit.** Public profile data is limited to display name, username, avatar, description, ID, public role/badges and join date. Passwords, sessions, private messages and wallet history are never part of a public profile response.
- **One account across screens.** The web app and installed PWA share the same cloud identity and database.

## Visual language

- Neutral slate surfaces, clear borders and generous spacing.
- One cobalt accent, used for important actions and selected states.
- Strong typography and clear hierarchy; no decorative gradients, glowing cards or excessive glass effects.
- Subtle motion only where it communicates a state change.
- Light and dark themes use the same structure and contrast rules.

## Main screen concept

### Desktop
The main workspace is a quiet welcome canvas beside the chat list:
1. A compact status line identifies the Arsegramm Cloud connection.
2. A large editorial welcome panel introduces the product and offers two primary actions: find a person and open the user's profile.
3. Three compact shortcuts lead to people, Favorites and ArseCoin.
4. A profile identity strip shows the user's permanent ID and offers a one-tap share link.
5. The canvas is replaced by the conversation view when a chat is selected.

### Phone
The phone experience is list-first, because conversations are the most frequent action:
1. A restrained brand header and cloud connection state.
2. A compact personal greeting and the user's permanent ID.
3. Three thumb-friendly shortcuts: Profile, ArseCoin and Find people.
4. Search and recent conversations remain immediately below the welcome card.
5. Opening a chat uses a dedicated full-screen view with a safe-area-aware composer and a clear back action.

## Identity and public profiles

- Database IDs are allocated from a PostgreSQL sequence and protected by a unique index.
- IDs are rendered as eight digits with leading zeroes; the first account ezovsk1y is 00000001.
- A profile link uses the app's own deployment URL with the profile query parameter, for example ?profile=00000001.
- Public profile lookup is handled by the Arsegramm API before session authentication, so a link can be opened by a visitor who is not signed in.
- Public role and Premium labels come from server-side account data.

## Owner account

The ezovsk1y account is assigned the owner role and permanent Arse Premium in the database. Registration also applies these privileges server-side when the first account is created, so the browser cannot grant itself owner access.

## Current implementation boundary

The Arsegramm 6 interface, eight-digit identity, public profile lookup, permanent Premium and owner role are implemented in the web client and Supabase API. Other messaging features still depend on their separate backend migrations; this redesign does not claim that every legacy Android/desktop binary has been rebuilt.
