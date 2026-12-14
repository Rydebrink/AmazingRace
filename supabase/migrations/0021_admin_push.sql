-- Push notifications to the game master's own devices (phone, iPad) about things that need attention:
-- a photo to review, a team waiting at a check-in gate, all teams checked in, a team out of time,
-- and (off by default) every single check-in and every fastest-wins photo.

create table public.admin_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  lang text not null default 'sv',
  prefs jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.admin_push_subscriptions enable row level security;
create policy "own admin subscriptions" on public.admin_push_subscriptions for all to authenticated
  using (user_id = auth.uid() and public.is_admin()) with check (user_id = auth.uid() and public.is_admin());
grant select, update, delete on public.admin_push_subscriptions to authenticated;

-- Default choices: everything that needs the game master, but not every single check-in.
create or replace function public.admin_push_default_prefs()
returns jsonb language sql immutable set search_path = '' as $$
  select '{"review": true, "gate": true, "all_in": true, "timeout": true, "checkin": false, "photo": false}'::jsonb;
$$;

create or replace function public.save_admin_push_subscription(
  p_endpoint text, p_p256dh text, p_auth text, p_lang text default 'sv', p_prefs jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  saved jsonb;
begin
  if not public.is_admin() then
    raise exception 'Only the game master can get these notifications';
  end if;
  insert into public.admin_push_subscriptions (user_id, endpoint, p256dh, auth, lang, prefs)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, coalesce(p_lang, 'sv'),
          public.admin_push_default_prefs() || coalesce(p_prefs, '{}'::jsonb))
  on conflict (endpoint) do update set
    user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, lang = excluded.lang,
    prefs = case when p_prefs is null then public.admin_push_subscriptions.prefs
                 else public.admin_push_default_prefs() || public.admin_push_subscriptions.prefs || p_prefs end
  returning prefs into saved;
  return saved;
end;
$$;
revoke execute on function public.save_admin_push_subscription(text, text, text, text, jsonb) from public, anon;
grant execute on function public.save_admin_push_subscription(text, text, text, text, jsonb) to authenticated;

-- Asks the push function to notify the game master. Only when someone has a device to notify.
create or replace function private.notify_admins(p_type text, p_play_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  secret text;
begin
  if not exists (
    select 1 from public.admin_push_subscriptions s
    where coalesce((public.admin_push_default_prefs() || s.prefs)->>p_type, 'false')::boolean
  ) then
    return;
  end if;
  select value into secret from private.settings where key = 'cron_secret';
  perform net.http_post(
    url := 'https://odoxgisarftsbyglzgpc.supabase.co/functions/v1/notify-leg-start',
    body := jsonb_build_object('kind', 'admin', 'type', p_type, 'play_id', p_play_id, 'data', p_data),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', secret)
  );
end;
$$;
revoke execute on function private.notify_admins(text, uuid, jsonb) from public, anon, authenticated;

-- A photo came in (or was replaced).
create or replace function private.on_photo_submitted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.play_tasks;
  l public.play_legs;
  tm public.teams;
  kind text;
begin
  select * into t from public.play_tasks where id = new.play_task_id;
  select * into tm from public.teams where id = new.team_id;
  select * into l from public.play_legs where id = t.play_leg_id;
  kind := case when t.timing = 'gate' then 'gate' when t.scoring = 'best' then 'review' else 'photo' end;
  perform private.notify_admins(kind, tm.play_id, jsonb_build_object(
    'team', tm.name, 'task', t.title, 'bonus', t.play_id is not null,
    'leg_number', case when l.id is null then null else
      (select count(*) from public.play_legs x where x.play_id = l.play_id and not x.skipped and x.position <= l.position) end));
  return null;
end;
$$;

create trigger submissions_notify_photo
after update of photo_path on public.submissions
for each row
when (new.photo_path is not null and new.photo_path is distinct from old.photo_path)
execute function private.on_photo_submitted();

-- A team checked in; when it's the last team on that leg, say so.
create or replace function private.on_checked_in()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.play_legs;
  tm public.teams;
  n int;
  teams_total int;
  teams_in int;
begin
  select * into l from public.play_legs where id = new.play_leg_id;
  select * into tm from public.teams where id = new.team_id;
  select count(*) into n from public.play_legs x where x.play_id = l.play_id and not x.skipped and x.position <= l.position;
  select count(*) into teams_total from public.teams where play_id = l.play_id;
  select count(*) into teams_in from public.team_legs where play_leg_id = l.id and checked_in_at is not null;

  perform private.notify_admins('checkin', l.play_id, jsonb_build_object(
    'team', tm.name, 'leg_number', n, 'leg', coalesce(nullif(l.name, ''), l.location_name), 'placement', new.placement,
    'in', teams_in, 'total', teams_total));
  if teams_in >= teams_total then
    perform private.notify_admins('all_in', l.play_id, jsonb_build_object(
      'leg_number', n, 'leg', coalesce(nullif(l.name, ''), l.location_name), 'last', n >= (
        select count(*) from public.play_legs x where x.play_id = l.play_id and not x.skipped)));
  end if;
  return null;
end;
$$;

create trigger team_legs_notify_checkin
after update of checked_in_at on public.team_legs
for each row
when (old.checked_in_at is null and new.checked_in_at is not null)
execute function private.on_checked_in();

-- Time is up for a team: the minute job also tells the game master.
create or replace function private.leg_deadline_push()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  secret text;
  n int := 0;
begin
  select value into secret from private.settings where key = 'cron_secret';
  for r in
    with due as (
      select tl.id, tl.team_id, l.play_id, l.position, l.name as leg_name, l.location_name,
             public.leg_deadline(tl.started_at, l.max_minutes, p.max_leg_minutes, tl.extra_minutes) as deadline,
             tl.warned_at, tl.timeout_notified_at, tl.started_at
      from public.team_legs tl
      join public.play_legs l on l.id = tl.play_leg_id
      join public.plays p on p.id = l.play_id
      where tl.checked_in_at is null and tl.started_at is not null and not l.skipped
        and p.status = 'live' and p.revealed_at is null
        and (tl.warned_at is null or tl.timeout_notified_at is null)
    )
    select d.*,
           case when d.timeout_notified_at is null and now() >= d.deadline then 'timeout'
                when d.warned_at is null and now() >= d.deadline - interval '10 minutes'
                     and d.deadline - interval '10 minutes' > d.started_at then 'warning' end as kind,
           (select count(*) from public.play_legs x where x.play_id = d.play_id and not x.skipped and x.position <= d.position) as leg_number
    from due d
    where d.deadline is not null
  loop
    continue when r.kind is null;
    continue when exists (
      select 1 from public.team_legs o join public.play_legs ol on ol.id = o.play_leg_id
      where o.team_id = r.team_id and o.started_at is not null and not ol.skipped and ol.position > r.position);
    if r.kind = 'timeout' then
      update public.team_legs set timeout_notified_at = now(), warned_at = coalesce(warned_at, now()) where id = r.id;
      insert into public.events (play_id, team_id, type, data)
      values (r.play_id, r.team_id, 'leg_timed_out', jsonb_build_object('team_leg_id', r.id));
      perform private.notify_admins('timeout', r.play_id, jsonb_build_object(
        'team', (select name from public.teams where id = r.team_id), 'leg_number', r.leg_number,
        'leg', coalesce(nullif(r.leg_name, ''), r.location_name)));
    else
      update public.team_legs set warned_at = now() where id = r.id;
    end if;
    perform net.http_post(
      url := 'https://odoxgisarftsbyglzgpc.supabase.co/functions/v1/notify-leg-start',
      body := jsonb_build_object('kind', r.kind, 'play_id', r.play_id, 'team_id', r.team_id, 'leg_number', r.leg_number),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', secret)
    );
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke execute on function private.leg_deadline_push() from public, anon, authenticated;
