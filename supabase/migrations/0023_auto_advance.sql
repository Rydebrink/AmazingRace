-- Automatic start of the next leg after a stop that is not a social stop.
-- A team "completes" a leg when it has checked in and submitted every required on-site task
-- (answer, quiz, photo). The next leg then starts for that team after a delay (default 5 min),
-- with started_at set to exactly that moment, so a slow game master can't make it unfair.
-- After social stops the game master starts the next leg by hand, as before.

alter table public.scripts
  add column auto_advance boolean not null default true,
  add column auto_advance_delay_sec integer not null default 300 check (auto_advance_delay_sec >= 0);
alter table public.plays
  add column auto_advance boolean not null default true,
  add column auto_advance_delay_sec integer not null default 300 check (auto_advance_delay_sec >= 0);
alter table public.script_tasks add column required boolean not null default true;
alter table public.play_tasks add column required boolean not null default true;
alter table public.team_legs
  add column completed_at timestamptz,
  add column next_start_at timestamptz,
  add column auto_paused boolean not null default false;

-- Required on-site tasks the team has not submitted yet.
create or replace function public.leg_required_left(p_team_leg_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::int
  from public.team_legs tl
  join public.play_tasks pt on pt.play_leg_id = tl.play_leg_id
  where tl.id = p_team_leg_id and pt.timing = 'on_site' and pt.required and pt.kind in ('answer', 'quiz', 'photo')
    and not exists (select 1 from public.submissions s
                    where s.play_task_id = pt.id and s.team_id = tl.team_id and s.submitted_at is not null);
$$;
revoke execute on function public.leg_required_left(uuid) from public, anon, authenticated;

-- The leg that comes after this one, if any.
create or replace function public.next_play_leg(p_play_leg_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select n.id from public.play_legs l
  join public.play_legs n on n.play_id = l.play_id and not n.skipped and n.position > l.position
  where l.id = p_play_leg_id
  order by n.position limit 1;
$$;
revoke execute on function public.next_play_leg(uuid) from public, anon, authenticated;

-- Recompute completed_at / next_start_at for one team on one leg.
create or replace function private.update_leg_progress(p_team_leg_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  tl public.team_legs;
  l public.play_legs;
  p public.plays;
  nxt uuid;
begin
  select * into tl from public.team_legs where id = p_team_leg_id;
  if tl.id is null then return; end if;
  if tl.checked_in_at is null then
    update public.team_legs set completed_at = null, next_start_at = null where id = tl.id
      and (completed_at is not null or next_start_at is not null);
    return;
  end if;
  select * into l from public.play_legs where id = tl.play_leg_id;
  select * into p from public.plays where id = l.play_id;

  if tl.completed_at is null then
    if public.leg_required_left(tl.id) > 0 then return; end if;
    update public.team_legs set completed_at = now() where id = tl.id returning * into tl;
  end if;

  nxt := public.next_play_leg(l.id);
  if tl.next_start_at is null and not tl.auto_paused and p.auto_advance and not l.is_social_stop
     and p.status = 'live' and p.revealed_at is null and nxt is not null
     and not exists (select 1 from public.team_legs x where x.team_id = tl.team_id and x.play_leg_id = nxt and x.started_at is not null)
  then
    update public.team_legs set next_start_at = tl.completed_at + make_interval(secs => p.auto_advance_delay_sec)
    where id = tl.id;
  end if;
end;
$$;
revoke execute on function private.update_leg_progress(uuid) from public, anon, authenticated;

create or replace function private.on_team_leg_checkin_progress()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform private.update_leg_progress(new.id);
  return null;
end;
$$;

create trigger team_legs_progress
after update of checked_in_at on public.team_legs
for each row execute function private.on_team_leg_checkin_progress();

create or replace function private.on_submission_progress()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  tlid uuid;
begin
  select tl.id into tlid from public.team_legs tl
  join public.play_tasks pt on pt.play_leg_id = tl.play_leg_id
  where pt.id = new.play_task_id and tl.team_id = new.team_id;
  if tlid is not null then perform private.update_leg_progress(tlid); end if;
  return null;
end;
$$;

create trigger submissions_progress
after insert or update of submitted_at on public.submissions
for each row when (new.submitted_at is not null)
execute function private.on_submission_progress();

-- Start every leg whose time has come. With a team id, only that team (the phone asks when its countdown ends);
-- without, all teams (the minute job), and then the team's phones get a push.
create or replace function private.start_due_legs(p_team uuid default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  nxt public.play_legs;
  n int := 0;
  inserted int;
  secret text;
begin
  select value into secret from private.settings where key = 'cron_secret';
  for r in
    select tl.*, l.play_id from public.team_legs tl
    join public.play_legs l on l.id = tl.play_leg_id
    join public.plays p on p.id = l.play_id
    where tl.next_start_at is not null and tl.next_start_at <= now() and tl.checked_in_at is not null
      and not tl.auto_paused and p.auto_advance and p.status = 'live' and p.revealed_at is null
      and (p_team is null or tl.team_id = p_team)
    for update of tl skip locked
  loop
    select * into nxt from public.play_legs where id = public.next_play_leg(r.play_leg_id);
    update public.team_legs set next_start_at = null where id = r.id;
    continue when nxt.id is null;

    insert into public.team_legs (team_id, play_leg_id, started_at)
    values (r.team_id, nxt.id, r.next_start_at)
    on conflict (team_id, play_leg_id) do update
      set started_at = coalesce(public.team_legs.started_at, excluded.started_at)
      where public.team_legs.started_at is null;
    get diagnostics inserted = row_count;
    continue when inserted = 0;

    insert into public.events (play_id, team_id, type, data)
    values (r.play_id, r.team_id, 'leg_started', jsonb_build_object('leg_id', nxt.id, 'position', nxt.position, 'auto', true));
    n := n + 1;

    if p_team is null then
      perform net.http_post(
        url := 'https://odoxgisarftsbyglzgpc.supabase.co/functions/v1/notify-leg-start',
        body := jsonb_build_object('kind', 'auto_leg', 'play_id', r.play_id, 'team_id', r.team_id,
          'leg_number', (select count(*) from public.play_legs x where x.play_id = r.play_id and not x.skipped and x.position <= nxt.position)),
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', secret)
      );
    end if;
  end loop;
  return n;
end;
$$;
revoke execute on function private.start_due_legs(uuid) from public, anon, authenticated;

-- The team's phone asks for its leg as soon as its own countdown ends, so nobody waits for the minute job.
create or replace function public.start_my_due_leg()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  dev public.team_devices;
begin
  select * into dev from public.my_team_device();
  if dev.id is null then return 0; end if;
  return private.start_due_legs(dev.team_id);
end;
$$;
revoke execute on function public.start_my_due_leg() from public, anon;
grant execute on function public.start_my_due_leg() to authenticated;

-- The game master can hold one team's automatic start (and release it again).
create or replace function public.set_auto_paused(p_team_leg_id uuid, p_paused boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Only the game master can change this';
  end if;
  update public.team_legs set auto_paused = p_paused,
    next_start_at = case when p_paused then null else next_start_at end
  where id = p_team_leg_id;
  if not p_paused then perform private.update_leg_progress(p_team_leg_id); end if;
end;
$$;
revoke execute on function public.set_auto_paused(uuid, boolean) from public, anon;
grant execute on function public.set_auto_paused(uuid, boolean) to authenticated;

select cron.schedule('auto-advance-legs', '* * * * *', $$select private.start_due_legs(null)$$);
