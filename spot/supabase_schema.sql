-- Run this once in your Supabase Dashboard -> SQL Editor
-- It creates the persistent store table used by Spot on Render & local deployments.

create table if not exists public.spot_state (
  id text primary key,
  payload jsonb not null default '{}'::jsonb,
  updated_at bigint not null default 0
);

-- Recommended security configuration:
-- Enable RLS with NO public anon policies, and set SUPABASE_KEY in Render
-- to your Supabase Project "service_role" / secret key (server-side only).
-- If you temporarily use an anon / publishable key in SUPABASE_KEY, run:
--   alter table public.spot_state disable row level security;
alter table public.spot_state enable row level security;
