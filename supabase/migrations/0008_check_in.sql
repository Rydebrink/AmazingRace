-- Step 5: check-in. Distance is calculated on the server and never sent to phones.

create or replace function public.distance_m(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision)
returns double precision
language sql
immutable
set search_path = ''
as $$
  select 2 * 6371000 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)
  ));
$$;

-- Placement = order of check-in within a leg (1 = first). Recomputed after any change.
create or replace function public.recompute_placements(p_play_leg_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.team_legs tl set placement = r.rn
  from (
    select id, row_number() over (order by checked_in_at, id) as rn
    from public.team_legs where play_leg_id = p_play_leg_id and checked_in_at is not null
  ) r
  where tl.id = r.id;
  update public.team_legs set placement = null where play_leg_id = p_play_leg_id and checked_in_at is null;
$$;
revoke execute on function public.recompute_placements(uuid) from public, anon, authenticated;

-- Marks a team leg as checked in (shared by GPS and manual check-in).
create or replace function public.mark_checked_in(p_team_leg_id uuid, p_method text, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  tl public.team_legs;
  pid uuid;
begin
  select * into tl from public.team_legs where id = p_team_leg_id;
  perform pg_advisory_xact_lock(hashtext(tl.play_leg_id::text));
  update public.team_legs set checked_in_at = now(), check_in_method = p_method
  where id = p_team_leg_id and checked_in_at is null;
  perform public.recompute_placements(tl.play_leg_id);
  select play_id into pid from public.play_legs where id = tl.play_leg_id;
  insert into public.events (play_id, team_id, type, data)
  values (pid, tl.team_id, 'checked_in', p_data || jsonb_build_object('method', p_method, 'team_leg_id', tl.id));
end;
$$;
revoke execute on function public.mark_checked_in(uuid, text, jsonb) from public, anon, authenticated;

-- A team's phone checks in with its position. Returns ok, or a reason code:
-- no_leg, already, no_location (no pin: ask the game master), too_far.
create or replace function public.check_in(p_lat double precision, p_lng double precision, p_accuracy double precision)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  dev public.team_devices;
  cur record;
  dist double precision;
  slack double precision := least(greatest(coalesce(p_accuracy, 0), 0), 50);
begin
  select d.* into dev
  from public.team_devices d join public.plays p on p.id = d.play_id
  where d.user_id = auth.uid() and d.role = 'team' and p.status <> 'finished'
  order by d.created_at desc
  limit 1;
  if dev.id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_leg');
  end if;

  select tl.id, tl.checked_in_at, l.lat, l.lng, l.radius_m, l.id as leg_id
  into cur
  from public.team_legs tl join public.play_legs l on l.id = tl.play_leg_id
  where tl.team_id = dev.team_id and tl.started_at is not null and not l.skipped
  order by l.position desc
  limit 1;

  if cur.id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_leg');
  end if;
  if cur.checked_in_at is not null then
    return jsonb_build_object('ok', true, 'reason', 'already');
  end if;
  if cur.lat is null or cur.lng is null then
    return jsonb_build_object('ok', false, 'reason', 'no_location');
  end if;

  dist := public.distance_m(p_lat, p_lng, cur.lat, cur.lng);

  insert into public.events (play_id, team_id, type, data)
  values (dev.play_id, dev.team_id, 'checkin_attempt', jsonb_build_object(
    'team_leg_id', cur.id, 'distance_m', round(dist::numeric), 'accuracy_m', round(coalesce(p_accuracy, 0)::numeric),
    'ok', dist - slack <= cur.radius_m));

  if dist - slack > cur.radius_m then
    return jsonb_build_object('ok', false, 'reason', 'too_far');
  end if;

  perform public.mark_checked_in(cur.id, 'gps', jsonb_build_object('distance_m', round(dist::numeric)));
  return jsonb_build_object('ok', true);
end;
$$;

-- The game master checks a team in by hand.
create or replace function public.admin_check_in(p_team_leg_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Only the game master can check teams in';
  end if;
  perform public.mark_checked_in(p_team_leg_id, 'manual', '{}'::jsonb);
end;
$$;

-- The game master undoes a check-in (e.g. a mistake). Placements are recalculated.
create or replace function public.admin_undo_check_in(p_team_leg_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  tl public.team_legs;
  pid uuid;
begin
  if not public.is_admin() then
    raise exception 'Only the game master can undo check-ins';
  end if;
  select * into tl from public.team_legs where id = p_team_leg_id;
  perform pg_advisory_xact_lock(hashtext(tl.play_leg_id::text));
  update public.team_legs set checked_in_at = null, check_in_method = null, placement = null where id = p_team_leg_id;
  perform public.recompute_placements(tl.play_leg_id);
  select play_id into pid from public.play_legs where id = tl.play_leg_id;
  insert into public.events (play_id, team_id, type, data)
  values (pid, tl.team_id, 'check_in_undone', jsonb_build_object('team_leg_id', tl.id));
end;
$$;

revoke execute on function public.check_in(double precision, double precision, double precision) from public, anon;
revoke execute on function public.admin_check_in(uuid) from public, anon;
revoke execute on function public.admin_undo_check_in(uuid) from public, anon;
grant execute on function public.check_in(double precision, double precision, double precision) to authenticated;
grant execute on function public.admin_check_in(uuid) to authenticated;
grant execute on function public.admin_undo_check_in(uuid) to authenticated;

-- The phone's view now also shows the team's placement after check-in.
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

  select tl.id as team_leg_id, tl.started_at, tl.extra_clues, tl.checked_in_at, tl.finished_at, tl.placement,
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
      'placement', cur.placement,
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

