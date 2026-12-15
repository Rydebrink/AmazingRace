-- Auto-advance, part 2: the phone sees required tasks and the countdown; scripts and plays carry the settings.

create or replace function public.task_json(p_task public.play_tasks, p_team uuid, p_closed boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_task.id, 'kind', p_task.kind, 'timing', p_task.timing, 'scoring', p_task.scoring,
    'title', p_task.title, 'body', p_task.body, 'max_points', p_task.max_points, 'time_limit_sec', p_task.time_limit_sec,
    'required', p_task.required and p_task.timing = 'on_site' and p_task.kind in ('answer', 'quiz', 'photo'),
    'question_count', case when p_task.kind = 'quiz' then jsonb_array_length(coalesce(p_task.config->'questions', '[]'::jsonb)) end,
    'opened_at', s.opened_at, 'submitted_at', s.submitted_at,
    'deadline', case when p_task.time_limit_sec is not null and p_task.kind in ('answer', 'photo') and p_task.timing <> 'gate'
                     then s.opened_at + make_interval(secs => p_task.time_limit_sec) end,
    'answer', s.answer, 'has_photo', s.photo_path is not null,
    'correct', case when s.submitted_at is not null then s.correct end,
    'quiz_correct', case when p_task.kind = 'quiz' and s.submitted_at is not null then
      (select count(*) from jsonb_array_elements(coalesce(s.quiz->'answers', '[]'::jsonb)) a where (a->>'correct')::boolean) end,
    'score', s.score, 'gate_passed', coalesce(s.gate_passed, false),
    'closed', p_closed
  )
  from (select 1) one
  left join public.submissions s on s.play_task_id = p_task.id and s.team_id = p_team;
$$;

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
  nxt uuid;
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
         tl.extra_minutes, l.max_minutes, tl.completed_at, tl.next_start_at, tl.auto_paused, l.is_social_stop,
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
    nxt := public.next_play_leg(cur.leg_id);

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
      'social', cur.is_social_stop,
      'auto_next', pl.auto_advance and not cur.is_social_stop and nxt is not null and not cur.auto_paused,
      'required_left', case when cur.checked_in_at is not null then public.leg_required_left(cur.team_leg_id) end,
      'completed_at', cur.completed_at,
      'next_leg_at', cur.next_start_at,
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

  insert into public.scripts (id, name, city, clue_interval_sec, scoring_mode, placement_points, max_leg_minutes, auto_advance, auto_advance_delay_sec, updated_at)
  values (
    sid,
    coalesce(nullif(trim(p->>'name'), ''), 'Untitled script'),
    nullif(trim(p->>'city'), ''),
    coalesce((p->>'clue_interval_sec')::int, 300),
    coalesce(p->>'scoring_mode', 'placement'),
    coalesce(nullif(array(select jsonb_array_elements_text(p->'placement_points')::int), '{}'), '{4,3,2,1}'),
    nullif((p->>'max_leg_minutes')::int, 0),
    coalesce((p->>'auto_advance')::boolean, true),
    greatest(coalesce((p->>'auto_advance_delay_sec')::int, 300), 0),
    now()
  )
  on conflict (id) do update set
    name = excluded.name,
    city = excluded.city,
    clue_interval_sec = excluded.clue_interval_sec,
    scoring_mode = excluded.scoring_mode,
    placement_points = excluded.placement_points,
    max_leg_minutes = excluded.max_leg_minutes,
    auto_advance = excluded.auto_advance,
    auto_advance_delay_sec = excluded.auto_advance_delay_sec,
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
      insert into public.script_tasks (id, leg_id, position, kind, timing, scoring, title, body, max_points, time_limit_sec, config, required)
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
        coalesce(task->'config', '{}'::jsonb),
        coalesce((task->>'required')::boolean, true)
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

  insert into public.plays (script_id, name, game_code, clue_interval_sec, scoring_mode, placement_points, max_leg_minutes, auto_advance, auto_advance_delay_sec)
  select s.id, coalesce(nullif(trim(p_name), ''), s.name), code, s.clue_interval_sec, s.scoring_mode, s.placement_points, s.max_leg_minutes, s.auto_advance, s.auto_advance_delay_sec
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

    insert into public.play_tasks (play_leg_id, position, kind, timing, scoring, title, body, max_points, time_limit_sec, config, required)
    select new_leg, st.position, st.kind, st.timing, st.scoring, st.title, st.body, st.max_points, st.time_limit_sec, st.config, st.required
    from public.script_tasks st where st.leg_id = leg.id;
  end loop;

  insert into public.play_tasks (play_id, position, kind, timing, scoring, title, body, max_points, time_limit_sec, config)
  select pid, st.position, st.kind, st.timing, st.scoring, st.title, st.body, st.max_points, st.time_limit_sec, st.config
  from public.script_tasks st where st.script_id = p_script_id;

  insert into public.events (play_id, type, data) values (pid, 'play_created', jsonb_build_object('script_id', p_script_id));
  return pid;
end;
$$;
