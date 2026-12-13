-- Web push: phones subscribe; the notify-leg-start edge function sends when a leg starts.
-- The VAPID keys live in a private table (inserted outside version control, never in the repo).

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.settings (
  key text primary key,
  value text not null
);
revoke all on private.settings from public, anon, authenticated;

-- Only the server (service role) can read the push keys.
create or replace function public.get_push_settings()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
  from private.settings where key in ('vapid_public', 'vapid_private', 'vapid_subject');
$$;
revoke execute on function public.get_push_settings() from public, anon, authenticated;
grant execute on function public.get_push_settings() to service_role;

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  play_id uuid not null references public.plays (id) on delete cascade,
  team_id uuid references public.teams (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  lang text not null default 'sv',
  created_at timestamptz not null default now()
);
create index on public.push_subscriptions (play_id);
alter table public.push_subscriptions enable row level security;
create policy "admin all" on public.push_subscriptions for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
grant select, insert, update, delete on public.push_subscriptions to authenticated;
grant all on public.push_subscriptions to service_role;

-- A phone saves its subscription for the play (and team) it has joined.
create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_lang text default 'sv')
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  dev public.team_devices;
begin
  select d.* into dev
  from public.team_devices d join public.plays p on p.id = d.play_id
  where d.user_id = auth.uid() and p.status <> 'finished'
  order by d.created_at desc
  limit 1;
  if dev.id is null then
    return false;
  end if;

  insert into public.push_subscriptions (play_id, team_id, user_id, endpoint, p256dh, auth, lang)
  values (dev.play_id, dev.team_id, auth.uid(), p_endpoint, p_p256dh, p_auth, coalesce(p_lang, 'sv'))
  on conflict (endpoint) do update set
    play_id = excluded.play_id, team_id = excluded.team_id, user_id = excluded.user_id,
    p256dh = excluded.p256dh, auth = excluded.auth, lang = excluded.lang;
  return true;
end;
$$;
revoke execute on function public.save_push_subscription(text, text, text, text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text) to authenticated;

-- Leaving a play also stops its notifications on that phone.
create or replace function public.leave_play(p_play_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.push_subscriptions where play_id = p_play_id and user_id = auth.uid();
  delete from public.team_devices where play_id = p_play_id and user_id = auth.uid();
$$;
