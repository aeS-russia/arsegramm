-- Arsegramm Supabase schema.
-- Existing bot_* tables are intentionally untouched.
-- All access is server-side through the Edge Function; browser roles get no table grants.

create table if not exists public.arsegramm_users (
  username_lower text primary key,
  username text not null,
  password_hash text not null,
  user_data jsonb not null default '{}'::jsonb,
  created_at bigint not null default (extract(epoch from now()) * 1000)::bigint,
  updated_at bigint not null default (extract(epoch from now()) * 1000)::bigint
);

create table if not exists public.arsegramm_sessions (
  token_hash text primary key,
  username_lower text not null references public.arsegramm_users(username_lower) on delete cascade,
  created_at bigint not null,
  last_seen bigint not null,
  ip text,
  user_agent text,
  revoked_at bigint
);
create index if not exists arsegramm_sessions_user_idx on public.arsegramm_sessions(username_lower);

create table if not exists public.arsegramm_messages (
  id text primary key,
  from_username text not null,
  from_username_lower text not null references public.arsegramm_users(username_lower),
  to_username text not null,
  to_username_lower text not null references public.arsegramm_users(username_lower),
  payload jsonb not null,
  created_at bigint not null,
  delivered boolean not null default false,
  read boolean not null default false,
  delivered_at bigint,
  read_at bigint,
  deleted_for_sender boolean not null default false,
  deleted_for_recipient boolean not null default false
);
create index if not exists arsegramm_messages_sender_time_idx on public.arsegramm_messages(from_username_lower, created_at desc);
create index if not exists arsegramm_messages_recipient_time_idx on public.arsegramm_messages(to_username_lower, created_at desc);

create table if not exists public.arsegramm_groups (
  id text primary key,
  title text not null,
  owner_username_lower text not null references public.arsegramm_users(username_lower),
  group_data jsonb not null default '{}'::jsonb,
  created_at bigint not null default (extract(epoch from now()) * 1000)::bigint
);
create table if not exists public.arsegramm_group_members (
  group_id text not null references public.arsegramm_groups(id) on delete cascade,
  username_lower text not null references public.arsegramm_users(username_lower) on delete cascade,
  member_role text not null default 'member',
  joined_at bigint not null default (extract(epoch from now()) * 1000)::bigint,
  primary key (group_id, username_lower)
);
create index if not exists arsegramm_group_members_user_idx on public.arsegramm_group_members(username_lower);

create table if not exists public.arsegramm_group_messages (
  id text primary key,
  group_id text not null references public.arsegramm_groups(id) on delete cascade,
  sender_username_lower text not null references public.arsegramm_users(username_lower),
  payload jsonb not null,
  created_at bigint not null
);
create index if not exists arsegramm_group_messages_group_time_idx on public.arsegramm_group_messages(group_id, created_at desc);

create table if not exists public.arsegramm_reactions (
  message_id text not null,
  username_lower text not null references public.arsegramm_users(username_lower) on delete cascade,
  emoji text not null,
  created_at bigint not null default (extract(epoch from now()) * 1000)::bigint,
  primary key (message_id, username_lower, emoji)
);

create table if not exists public.arsegramm_state (
  state_key text primary key,
  state_value jsonb not null,
  updated_at bigint not null default (extract(epoch from now()) * 1000)::bigint
);

create table if not exists public.arsegramm_uploads (
  id text primary key,
  owner_username_lower text not null references public.arsegramm_users(username_lower),
  bucket_id text not null default 'arsegramm-files',
  object_path text not null unique,
  content_type text,
  byte_size bigint,
  metadata jsonb not null default '{}'::jsonb,
  created_at bigint not null default (extract(epoch from now()) * 1000)::bigint
);

alter table public.arsegramm_users enable row level security;
alter table public.arsegramm_sessions enable row level security;
alter table public.arsegramm_messages enable row level security;
alter table public.arsegramm_groups enable row level security;
alter table public.arsegramm_group_members enable row level security;
alter table public.arsegramm_group_messages enable row level security;
alter table public.arsegramm_reactions enable row level security;
alter table public.arsegramm_state enable row level security;
alter table public.arsegramm_uploads enable row level security;

revoke all on public.arsegramm_users, public.arsegramm_sessions, public.arsegramm_messages,
 public.arsegramm_groups, public.arsegramm_group_members, public.arsegramm_group_messages,
 public.arsegramm_reactions, public.arsegramm_state, public.arsegramm_uploads
from anon, authenticated;
