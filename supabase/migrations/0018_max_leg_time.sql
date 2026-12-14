-- Max time per leg. When it runs out, the team sees every clue plus the destination itself,
-- side quests close and gates stop blocking check-in, so every team still reaches every stop.
-- 10 minutes before, and when time is up, the team's phone gets a push notification.

alter table public.scripts add column max_leg_minutes integer check (max_leg_minutes > 0);
alter table public.script_legs add column max_minutes integer check (max_minutes > 0);
alter table public.plays add column max_leg_minutes integer check (max_leg_minutes > 0);
alter table public.play_legs add column max_minutes integer check (max_minutes > 0);
alter table public.team_legs
  add column extra_minutes integer not null default 0,
  add column warned_at timestamptz,
  add column timeout_notified_at timestamptz;

-- The deadline for one team on one leg, or null when the leg has no max time.
create or replace function public.leg_deadline(p_started timestamptz, p_leg_max int, p_play_max int, p_extra int)
returns timestamptz
language sql
immutable
set search_path = ''
as $$
  select case when p_started is not null and coalesce(p_leg_max, p_play_max) is not null
    then p_started + make_interval(mins => coalesce(p_leg_max, p_play_max) + coalesce(p_extra, 0)) end;
$$;

create or replace function public.team_leg_deadline(p_team_leg_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select public.leg_deadline(tl.started_at, l.max_minutes, p.max_leg_minutes, tl.extra_minutes)
  from public.team_legs tl
  join public.play_legs l on l.id = tl.play_leg_id
  join public.plays p on p.id = l.play_id
  where tl.id = p_team_leg_id;
$$;
revoke execute on function public.team_leg_deadline(uuid) from public, anon, authenticated;

-- The game master gives one team more (or less) time on its current leg.
create or replace function public.add_leg_time(p_team_leg_id uuid, p_minutes int)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  tl public.team_legs;
  pid uuid;
  dl timestamptz;
begin
  if not public.is_admin() then
    raise exception 'Only the game master can change the time';
  end if;
  update public.team_legs set extra_minutes = extra_minutes + p_minutes
  where id = p_team_leg_id returning * into tl;
  dl := public.team_leg_deadline(tl.id);
  -- New time in the future: warnings can go out again.
  update public.team_legs set
    warned_at = case when dl - interval '10 minutes' > now() then null else warned_at end,
    timeout_notified_at = case when dl > now() then null else timeout_notified_at end
  where id = tl.id;
  select play_id into pid from public.play_legs where id = tl.play_leg_id;
  insert into public.events (play_id, team_id, type, data)
  values (pid, tl.team_id, 'leg_time_changed', jsonb_build_object('team_leg_id', tl.id, 'minutes', p_minutes));
end;
$$;
revoke execute on function public.add_leg_time(uuid, int) from public, anon;
grant execute on function public.add_leg_time(uuid, int) to authenticated;

-- Side quests close at check-in or when time is up.
create or replace function public.resolve_task(p_task_id uuid, OUT task public.play_tasks, OUT team_id uuid, OUT available boolean)
returns record
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  dev public.team_devices;
  leg_pos int;
  leg_play uuid;
  started timestamptz;
  checked timestamptz;
  deadline timestamptz;
  cur_pos int;
begin
  available := false;
  select * into dev from public.my_team_device();
  if dev.id is null then return; end if;
  team_id := dev.team_id;
  select * into task from public.play_tasks where id = p_task_id;
  if task.id is null then return; end if;

  if task.play_id is not null then
    available := task.play_id = dev.play_id
      and exists (select 1 from public.team_legs tl where tl.team_id = dev.team_id and tl.started_at is not null)
      and exists (select 1 from public.plays p where p.id = dev.play_id and p.revealed_at is null);
    return;
  end if;

  select tl.started_at, tl.checked_in_at, l.position, l.play_id, public.team_leg_deadline(tl.id)
  into started, checked, leg_pos, leg_play, deadline
  from public.team_legs tl join public.play_legs l on l.id = tl.play_leg_id
  where tl.team_id = dev.team_id and tl.play_leg_id = task.play_leg_id;
  if started is null or leg_play <> dev.play_id then return; end if;

  select max(l.position) into cur_pos
  from public.team_legs tl join public.play_legs l on l.id = tl.play_leg_id
  where tl.team_id = dev.team_id and tl.started_at is not null and not l.skipped;

  available := leg_pos = cur_pos and case task.timing
    when 'on_site' then checked is not null
    when 'side_quest' then checked is null and (deadline is null or now() < deadline)
    else true
  end;
end;
$$;

-- Check-in: when time is up, gates no longer block.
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
  deadline timestamptz;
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
  deadline := public.team_leg_deadline(cur.id);
  if (deadline is null or now() < deadline) and exists (
    select 1 from public.play_tasks pt
    where pt.play_leg_id = cur.leg_id and pt.timing = 'gate'
      and not exists (select 1 from public.submissions s where s.play_task_id = pt.id and s.team_id = dev.team_id and s.gate_passed)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'gate');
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

-- The phone's view: deadline, and when time is up every clue plus the destination.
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
  deadline timestamptz;
  timed_out boolean := false;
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
         tl.extra_minutes, l.max_minutes,
         l.id as leg_id, l.position, l.name, l.clue_interval_sec,
         l.location_name, l.address, l.lat, l.lng,
         l.task_title, l.task_body, l.task_image, l.task_bonus_points
  into cur
  from public.team_legs tl join public.play_legs l on l.id = tl.play_leg_id
  where tl.team_id = tid and tl.started_at is not null and not l.skipped
  order by l.position desc
  limit 1;

  if cur.team_leg_id is not null then
    deadline := public.leg_deadline(cur.started_at, cur.max_minutes, pl.max_leg_minutes, cur.extra_minutes);
    timed_out := cur.checked_in_at is null and deadline is not null and now() >= deadline;
    select count(*) into total from public.play_clues where play_leg_id = cur.leg_id;
    step_sec := coalesce(cur.clue_interval_sec, pl.clue_interval_sec);
    base := 1 + floor(extract(epoch from now() - cur.started_at) / step_sec)::int;
    revealed := case when timed_out then total else least(total, base + cur.extra_clues) end;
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
      'deadline_at', deadline,
      'timed_out', timed_out,
      'destination', case when timed_out then jsonb_build_object(
        'name', cur.location_name, 'address', cur.address, 'lat', cur.lat, 'lng', cur.lng) end,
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
      ) end,
      'tasks', coalesce((
        select jsonb_agg(public.task_json(pt, tid, pt.timing = 'side_quest' and (cur.checked_in_at is not null or timed_out))
                         order by case pt.timing when 'gate' then 0 when 'side_quest' then 1 else 2 end, pt.position)
        from public.play_tasks pt
        where pt.play_leg_id = cur.leg_id and (pt.timing <> 'on_site' or cur.checked_in_at is not null)
          and not (timed_out and pt.timing = 'gate')
      ), '[]'::jsonb),
      'gates_open', timed_out or not exists (
        select 1 from public.play_tasks pt
        where pt.play_leg_id = cur.leg_id and pt.timing = 'gate'
          and not exists (select 1 from public.submissions s where s.play_task_id = pt.id and s.team_id = tid and s.gate_passed)
      )
    );
  end if;

  return jsonb_build_object(
    'server_now', now(),
    'role', dev.role,
    'play', jsonb_build_object('id', pl.id, 'name', pl.name, 'status', pl.status, 'show_leaderboard', pl.show_leaderboard,
                            'revealed', pl.revealed_at is not null, 'scoring_mode', pl.scoring_mode),
    'team', jsonb_build_object('id', tm.id, 'name', tm.name, 'color', tm.color),
    'leg_count', leg_count,
    'leg', leg_json,
    'bonus_tasks', case when cur.team_leg_id is null then '[]'::jsonb else coalesce((
      select jsonb_agg(public.task_json(pt, tid, pl.revealed_at is not null) order by pt.position)
      from public.play_tasks pt where pt.play_id = pl.id
    ), '[]'::jsonb) end
  );
end;
$$;

-- Scripts and plays carry the max times.
create or replace function public.save_script(p jsonb)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  sid uuid := (p->>'id')::uuid;
  leg jsonb;
  leg_pos bigint;
  clue jsonb;
  clue_pos bigint;
  lid uuid;
  task jsonb;
  task_pos bigint;
begin
  if not public.is_admin() then
    raise exception 'Only the game master can save scripts';
  end if;

  insert into public.scripts (id, name, city, clue_interval_sec, scoring_mode, placement_points, max_leg_minutes, updated_at)
  values (
    sid,
    coalesce(nullif(trim(p->>'name'), ''), 'Untitled script'),
    nullif(trim(p->>'city'), ''),
    coalesce((p->>'clue_interval_sec')::int, 300),
    coalesce(p->>'scoring_mode', 'placement'),
    coalesce(nullif(array(select jsonb_array_elements_text(p->'placement_points')::int), '{}'), '{4,3,2,1}'),
    nullif((p->>'max_leg_minutes')::int, 0),
    now()
  )
  on conflict (id) do update set
    name = excluded.name,
    city = excluded.city,
    clue_interval_sec = excluded.clue_interval_sec,
    scoring_mode = excluded.scoring_mode,
    placement_points = excluded.placement_points,
    max_leg_minutes = excluded.max_leg_minutes,
    updated_at = now();

  delete from public.script_legs where script_id = sid;
  delete from public.script_tasks where script_id = sid;

  for task, task_pos in
    select value, ordinality from jsonb_array_elements(coalesce(p->'bonus_tasks', '[]'::jsonb)) with ordinality
  loop
    insert into public.script_tasks (id, script_id, position, kind, timing, scoring, title, body, max_points, time_limit_sec, config)
    values (
      coalesce((task->>'id')::uuid, gen_random_uuid()),
      sid, task_pos,
      coalesce(task->>'kind', 'info'),
      'bonus',
      coalesce(task->>'scoring', 'best'),
      coalesce(task->>'title', ''),
      nullif(task->>'body', ''),
      greatest(coalesce((task->>'max_points')::int, 0), 0),
      nullif((task->>'time_limit_sec')::int, 0),
      coalesce(task->'config', '{}'::jsonb)
    );
  end loop;

  for leg, leg_pos in
    select value, ordinality from jsonb_array_elements(coalesce(p->'legs', '[]'::jsonb)) with ordinality
  loop
    lid := coalesce((leg->>'id')::uuid, gen_random_uuid());
    insert into public.script_legs (
      id, script_id, position, name, is_social_stop, location_name, address, lat, lng, radius_m,
      clue_interval_sec, max_minutes, task_title, task_body, task_image, task_bonus_points
    ) values (
      lid, sid, leg_pos,
      coalesce(leg->>'name', ''),
      coalesce((leg->>'is_social_stop')::boolean, false),
      nullif(trim(leg->>'location_name'), ''),
      nullif(trim(leg->>'address'), ''),
      (leg->>'lat')::double precision,
      (leg->>'lng')::double precision,
      coalesce((leg->>'radius_m')::int, 75),
      (leg->>'clue_interval_sec')::int,
      nullif((leg->>'max_minutes')::int, 0),
      nullif(trim(leg->>'task_title'), ''),
      nullif(leg->>'task_body', ''),
      nullif(leg->>'task_image', ''),
      coalesce((leg->>'task_bonus_points')::int, 0)
    );

    for clue, clue_pos in
      select value, ordinality from jsonb_array_elements(coalesce(leg->'clues', '[]'::jsonb)) with ordinality
    loop
      insert into public.script_clues (id, leg_id, position, text, image)
      values (
        coalesce((clue->>'id')::uuid, gen_random_uuid()),
        lid, clue_pos,
        coalesce(clue->>'text', ''),
        nullif(clue->>'image', '')
      );
    end loop;

    for task, task_pos in
      select value, ordinality from jsonb_array_elements(coalesce(leg->'tasks', '[]'::jsonb)) with ordinality
    loop
      insert into public.script_tasks (id, leg_id, position, kind, timing, scoring, title, body, max_points, time_limit_sec, config)
      values (
        coalesce((task->>'id')::uuid, gen_random_uuid()),
        lid, task_pos,
        coalesce(task->>'kind', 'info'),
        coalesce(task->>'timing', 'on_site'),
        coalesce(task->>'scoring', 'best'),
        coalesce(task->>'title', ''),
        nullif(task->>'body', ''),
        greatest(coalesce((task->>'max_points')::int, 0), 0),
        nullif((task->>'time_limit_sec')::int, 0),
        coalesce(task->'config', '{}'::jsonb)
      );
    end loop;
  end loop;

  return sid;
end;
$$;

create or replace function public.create_play(p_script_id uuid, p_name text, p_code text default null)
returns uuid
language plpgsql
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

  insert into public.plays (script_id, name, game_code, clue_interval_sec, scoring_mode, placement_points, max_leg_minutes)
  select s.id, coalesce(nullif(trim(p_name), ''), s.name), code, s.clue_interval_sec, s.scoring_mode, s.placement_points, s.max_leg_minutes
  from public.scripts s where s.id = p_script_id
  returning id into pid;

  if pid is null then
    raise exception 'Script not found';
  end if;

  for leg in select * from public.script_legs where script_id = p_script_id order by position loop
    insert into public.play_legs (
      play_id, position, name, is_social_stop, location_name, address, lat, lng, radius_m,
      clue_interval_sec, max_minutes, task_title, task_body, task_image, task_bonus_points
    ) values (
      pid, leg.position, leg.name, leg.is_social_stop, leg.location_name, leg.address, leg.lat, leg.lng,
      leg.radius_m, leg.clue_interval_sec, leg.max_minutes, leg.task_title, leg.task_body, leg.task_image, leg.task_bonus_points
    ) returning id into new_leg;

    insert into public.play_clues (play_leg_id, position, text, image)
    select new_leg, c.position, c.text, c.image from public.script_clues c where c.leg_id = leg.id;

    insert into public.play_tasks (play_leg_id, position, kind, timing, scoring, title, body, max_points, time_limit_sec, config)
    select new_leg, st.position, st.kind, st.timing, st.scoring, st.title, st.body, st.max_points, st.time_limit_sec, st.config
    from public.script_tasks st where st.leg_id = leg.id;
  end loop;

  insert into public.play_tasks (play_id, position, kind, timing, scoring, title, body, max_points, time_limit_sec, config)
  select pid, st.position, st.kind, st.timing, st.scoring, st.title, st.body, st.max_points, st.time_limit_sec, st.config
  from public.script_tasks st where st.script_id = p_script_id;

  insert into public.events (play_id, type, data) values (pid, 'play_created', jsonb_build_object('script_id', p_script_id));
  return pid;
end;
$$;

-- Push warnings: a job every minute finds teams 10 minutes from their deadline, or past it,
-- marks them so each warning goes out once, and asks the push function to notify that team.
insert into private.settings (key, value)
values ('cron_secret', encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (key) do nothing;

create or replace function public.get_push_settings()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
  from private.settings where key in ('vapid_public', 'vapid_private', 'vapid_subject', 'cron_secret');
$$;
revoke execute on function public.get_push_settings() from public, anon, authenticated;
grant execute on function public.get_push_settings() to service_role;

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
      select tl.id, tl.team_id, l.play_id, l.position,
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
    -- A newer leg already started for this team: this one is history.
    continue when exists (
      select 1 from public.team_legs o join public.play_legs ol on ol.id = o.play_leg_id
      where o.team_id = r.team_id and o.started_at is not null and not ol.skipped and ol.position > r.position);
    if r.kind = 'timeout' then
      update public.team_legs set timeout_notified_at = now(), warned_at = coalesce(warned_at, now()) where id = r.id;
      insert into public.events (play_id, team_id, type, data)
      values (r.play_id, r.team_id, 'leg_timed_out', jsonb_build_object('team_leg_id', r.id));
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
