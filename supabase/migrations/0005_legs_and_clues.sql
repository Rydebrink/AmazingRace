-- Step 4: starting legs, server-timed clues, and what a team's phone sees.

-- Join functions return error codes (translated in the app) instead of English text.
create or replace function public.join_team(p_code text, p_team_id uuid, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  pl public.plays;
  tm public.teams;
  fails int;
begin
  if uid is null then
    raise exception 'Not signed in';
  end if;

  select * into pl from public.plays
  where game_code = upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g')) and status <> 'finished';
  if pl.id is null then
    return jsonb_build_object('ok', false, 'error', 'no_game');
  end if;

  select * into tm from public.teams where id = p_team_id and play_id = pl.id;
  if tm.id is null then
    return jsonb_build_object('ok', false, 'error', 'team_not_in_game');
  end if;

  select count(*) into fails from public.events
  where play_id = pl.id and type = 'join_failed' and created_by = uid and created_at > now() - interval '10 minutes';
  if fails >= 5 then
    return jsonb_build_object('ok', false, 'error', 'locked');
  end if;

  if tm.pin is null or tm.pin <> trim(coalesce(p_pin, '')) then
    insert into public.events (play_id, team_id, type, created_by) values (pl.id, tm.id, 'join_failed', uid);
    return jsonb_build_object('ok', false, 'error', 'wrong_pin');
  end if;

  insert into public.team_devices (play_id, team_id, user_id, role)
  values (pl.id, tm.id, uid, 'team')
  on conflict (play_id, user_id) do update set team_id = excluded.team_id, role = 'team';

  insert into public.events (play_id, team_id, type, created_by) values (pl.id, tm.id, 'device_joined', uid);
  return jsonb_build_object('ok', true, 'play_id', pl.id, 'team_id', tm.id);
end;
$$;

create or replace function public.join_spectator(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  pl public.plays;
begin
  if uid is null then
    raise exception 'Not signed in';
  end if;
  select * into pl from public.plays
  where game_code = upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g')) and status <> 'finished';
  if pl.id is null then
    return jsonb_build_object('ok', false, 'error', 'no_game');
  end if;

  insert into public.team_devices (play_id, team_id, user_id, role)
  values (pl.id, null, uid, 'spectator')
  on conflict (play_id, user_id) do update set team_id = null, role = 'spectator';

  insert into public.events (play_id, type, created_by) values (pl.id, 'spectator_joined', uid);
  return jsonb_build_object('ok', true, 'play_id', pl.id);
end;
$$;

-- Start a leg (by position) for every team in the play, or for one team. ------------
-- A team that already started this leg keeps its original start time.
create or replace function public.start_leg(p_play_id uuid, p_position int, p_team_id uuid default null)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  leg public.play_legs;
  n int;
begin
  if not public.is_admin() then
    raise exception 'Only the game master can start legs';
  end if;

  select * into leg from public.play_legs where play_id = p_play_id and position = p_position and not skipped;
  if leg.id is null then
    raise exception 'Leg not found';
  end if;

  insert into public.team_legs (team_id, play_leg_id, started_at)
  select t.id, leg.id, now()
  from public.teams t
  where t.play_id = p_play_id and (p_team_id is null or t.id = p_team_id)
  on conflict (team_id, play_leg_id) do update
    set started_at = coalesce(public.team_legs.started_at, excluded.started_at);
  get diagnostics n = row_count;

  update public.plays set status = 'live' where id = p_play_id and status = 'setup';

  insert into public.events (play_id, team_id, type, data)
  values (p_play_id, p_team_id, 'leg_started', jsonb_build_object('leg_id', leg.id, 'position', leg.position));
  return n;
end;
$$;

-- Reveal the next clue now for one team in one leg. -------------------------------
create or replace function public.reveal_next_clue(p_team_leg_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  tl public.team_legs;
  pid uuid;
begin
  if not public.is_admin() then
    raise exception 'Only the game master can reveal clues';
  end if;
  update public.team_legs set extra_clues = extra_clues + 1 where id = p_team_leg_id returning * into tl;
  select play_id into pid from public.play_legs where id = tl.play_leg_id;
  insert into public.events (play_id, team_id, type, data)
  values (pid, tl.team_id, 'clue_forced', jsonb_build_object('team_leg_id', tl.id));
end;
$$;

-- What a phone sees: its team (or the followed team, for spectators), the current leg,
-- and only the clues that are revealed so far. Never locations or unrevealed clues.
create or replace function public.get_team_view(p_follow_team_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  dev public.team_devices;
  pl public.plays;
  tid uuid;
  tm public.teams;
  cur record;
  total int;
  step_sec int;
  base int;
  revealed int;
  next_at timestamptz;
  leg_count int;
  leg_num int;
  leg_json jsonb := null;
begin
  select d.* into dev
  from public.team_devices d join public.plays p on p.id = d.play_id
  where d.user_id = auth.uid() and p.status <> 'finished'
  order by d.created_at desc
  limit 1;
  if dev.id is null then
    return null;
  end if;

  select * into pl from public.plays where id = dev.play_id;

  if dev.role = 'team' then
    tid := dev.team_id;
  else
    select id into tid from public.teams where id = p_follow_team_id and play_id = pl.id;
    if tid is null then
      select id into tid from public.teams where play_id = pl.id order by created_at limit 1;
    end if;
  end if;

  select * into tm from public.teams where id = tid;

  select count(*) into leg_count from public.play_legs where play_id = pl.id and not skipped;

  select tl.id as team_leg_id, tl.started_at, tl.extra_clues, tl.checked_in_at, tl.finished_at,
         l.id as leg_id, l.position, l.name, l.clue_interval_sec,
         l.task_title, l.task_body, l.task_image, l.task_bonus_points
  into cur
  from public.team_legs tl join public.play_legs l on l.id = tl.play_leg_id
  where tl.team_id = tid and tl.started_at is not null and not l.skipped
  order by l.position desc
  limit 1;

  if cur.team_leg_id is not null then
    select count(*) into total from public.play_clues where play_leg_id = cur.leg_id;
    step_sec := coalesce(cur.clue_interval_sec, pl.clue_interval_sec);
    base := 1 + floor(extract(epoch from now() - cur.started_at) / step_sec)::int;
    revealed := least(total, base + cur.extra_clues);
    next_at := case when revealed < total and cur.checked_in_at is null
                    then cur.started_at + make_interval(secs => base * step_sec) end;
    select count(*) into leg_num from public.play_legs
      where play_id = pl.id and not skipped and position <= cur.position;

    leg_json := jsonb_build_object(
      'team_leg_id', cur.team_leg_id,
      'number', leg_num,
      'name', cur.name,
      'started_at', cur.started_at,
      'checked_in_at', cur.checked_in_at,
      'finished_at', cur.finished_at,
      'total_clues', total,
      'revealed_count', revealed,
      'next_clue_at', next_at,
      'clues', coalesce((
        select jsonb_agg(jsonb_build_object('n', c.n, 'text', c.text, 'image', c.image) order by c.n desc)
        from (
          select row_number() over (order by position) as n, text, image
          from public.play_clues where play_leg_id = cur.leg_id
        ) c
        where c.n <= revealed
      ), '[]'::jsonb),
      'task', case when cur.checked_in_at is not null then jsonb_build_object(
        'title', cur.task_title, 'body', cur.task_body, 'image', cur.task_image, 'bonus', cur.task_bonus_points
      ) end
    );
  end if;

  return jsonb_build_object(
    'server_now', now(),
    'role', dev.role,
    'play', jsonb_build_object('id', pl.id, 'name', pl.name, 'status', pl.status, 'show_leaderboard', pl.show_leaderboard),
    'team', jsonb_build_object('id', tm.id, 'name', tm.name, 'color', tm.color),
    'leg_count', leg_count,
    'leg', leg_json
  );
end;
$$;

revoke execute on function public.start_leg(uuid, int, uuid) from public, anon;
revoke execute on function public.reveal_next_clue(uuid) from public, anon;
revoke execute on function public.get_team_view(uuid) from public, anon;
grant execute on function public.start_leg(uuid, int, uuid) to authenticated;
grant execute on function public.reveal_next_clue(uuid) to authenticated;
grant execute on function public.get_team_view(uuid) to authenticated;
