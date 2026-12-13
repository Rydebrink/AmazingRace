-- Plays, team PINs and joining from a phone.

-- PINs are 4 digits the game master hands out. They're stored as-is so the game master can
-- see them, but no player-facing API can read them (column grants exclude "pin").
alter table public.teams drop column if exists pin_hash;
alter table public.teams add column pin text check (pin ~ '^[0-9]{4}$');
grant insert (pin), update (pin) on public.teams to authenticated;

-- Create a play from a script: copies settings, legs and clues ------------------
create or replace function public.create_play(p_script_id uuid, p_name text, p_code text default null)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  code text := upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'));
  alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  pid uuid;
  leg record;
  new_leg uuid;
begin
  if not public.is_admin() then
    raise exception 'Only the game master can create plays';
  end if;

  if code = '' then
    loop
      code := '';
      for i in 1..6 loop
        code := code || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
      end loop;
      exit when not exists (select 1 from public.plays where game_code = code);
    end loop;
  end if;

  insert into public.plays (script_id, name, game_code, clue_interval_sec, scoring_mode, placement_points)
  select s.id, coalesce(nullif(trim(p_name), ''), s.name), code, s.clue_interval_sec, s.scoring_mode, s.placement_points
  from public.scripts s where s.id = p_script_id
  returning id into pid;

  if pid is null then
    raise exception 'Script not found';
  end if;

  for leg in select * from public.script_legs where script_id = p_script_id order by position loop
    insert into public.play_legs (
      play_id, position, name, is_social_stop, location_name, address, lat, lng, radius_m,
      clue_interval_sec, task_title, task_body, task_image, task_bonus_points
    ) values (
      pid, leg.position, leg.name, leg.is_social_stop, leg.location_name, leg.address, leg.lat, leg.lng,
      leg.radius_m, leg.clue_interval_sec, leg.task_title, leg.task_body, leg.task_image, leg.task_bonus_points
    ) returning id into new_leg;

    insert into public.play_clues (play_leg_id, position, text, image)
    select new_leg, c.position, c.text, c.image from public.script_clues c where c.leg_id = leg.id;
  end loop;

  insert into public.events (play_id, type, data) values (pid, 'play_created', jsonb_build_object('script_id', p_script_id));
  return pid;
end;
$$;

-- Teams with PINs and joined phones, for the game master -------------------------
create or replace function public.admin_list_teams(p_play_id uuid)
returns table (id uuid, name text, color text, pin text, devices integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Only the game master can see team PINs';
  end if;
  return query
    select t.id, t.name, t.color, t.pin,
      (select count(*)::int from public.team_devices d where d.team_id = t.id and d.role = 'team')
    from public.teams t
    where t.play_id = p_play_id
    order by t.created_at;
end;
$$;

-- Look up a play by its code (what a phone sees before joining) ------------------
create or replace function public.find_play(p_code text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p.id,
    'name', p.name,
    'status', p.status,
    'teams', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'color', t.color) order by t.created_at)
      from public.teams t where t.play_id = p.id
    ), '[]'::jsonb)
  )
  from public.plays p
  where p.game_code = upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'))
    and p.status <> 'finished';
$$;

-- Join as a team. Wrong PINs are counted; 5 wrong in 10 minutes locks this phone out for a while.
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
    return jsonb_build_object('ok', false, 'error', 'No game with that code.');
  end if;

  select * into tm from public.teams where id = p_team_id and play_id = pl.id;
  if tm.id is null then
    return jsonb_build_object('ok', false, 'error', 'That team is not in this game.');
  end if;

  select count(*) into fails from public.events
  where play_id = pl.id and type = 'join_failed' and created_by = uid and created_at > now() - interval '10 minutes';
  if fails >= 5 then
    return jsonb_build_object('ok', false, 'error', 'Too many wrong PINs. Wait a few minutes and ask the game master.');
  end if;

  if tm.pin is null or tm.pin <> trim(coalesce(p_pin, '')) then
    insert into public.events (play_id, team_id, type, created_by) values (pl.id, tm.id, 'join_failed', uid);
    return jsonb_build_object('ok', false, 'error', 'Wrong PIN.');
  end if;

  insert into public.team_devices (play_id, team_id, user_id, role)
  values (pl.id, tm.id, uid, 'team')
  on conflict (play_id, user_id) do update set team_id = excluded.team_id, role = 'team';

  insert into public.events (play_id, team_id, type, created_by) values (pl.id, tm.id, 'device_joined', uid);
  return jsonb_build_object('ok', true, 'play_id', pl.id, 'team_id', tm.id);
end;
$$;

-- Join as a spectator --------------------------------------------------------------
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
    return jsonb_build_object('ok', false, 'error', 'No game with that code.');
  end if;

  insert into public.team_devices (play_id, team_id, user_id, role)
  values (pl.id, null, uid, 'spectator')
  on conflict (play_id, user_id) do update set team_id = null, role = 'spectator';

  insert into public.events (play_id, type, created_by) values (pl.id, 'spectator_joined', uid);
  return jsonb_build_object('ok', true, 'play_id', pl.id);
end;
$$;

-- Leave a play (this phone only) --------------------------------------------------
create or replace function public.leave_play(p_play_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.team_devices where play_id = p_play_id and user_id = auth.uid();
$$;

revoke execute on function public.create_play(uuid, text, text) from public, anon;
revoke execute on function public.admin_list_teams(uuid) from public, anon;
revoke execute on function public.find_play(text) from public, anon;
revoke execute on function public.join_team(text, uuid, text) from public, anon;
revoke execute on function public.join_spectator(text) from public, anon;
revoke execute on function public.leave_play(uuid) from public, anon;
grant execute on function public.create_play(uuid, text, text) to authenticated;
grant execute on function public.admin_list_teams(uuid) to authenticated;
grant execute on function public.find_play(text) to authenticated;
grant execute on function public.join_team(text, uuid, text) to authenticated;
grant execute on function public.join_spectator(text) to authenticated;
grant execute on function public.leave_play(uuid) to authenticated;
