-- Tasks and minigames, part C: check-in gates, the phone's view, leaderboard, copying and saving scripts, restart.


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
  -- Every "required before check-in" task must be passed first.
  if exists (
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
      ) end,
      -- Tasks this team can see now: side quests and gates from the start, on-site tasks after check-in.
      -- Never the task config (correct answers).
      'tasks', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', pt.id, 'kind', pt.kind, 'timing', pt.timing, 'scoring', pt.scoring,
          'title', pt.title, 'body', pt.body, 'max_points', pt.max_points, 'time_limit_sec', pt.time_limit_sec,
          'question_count', case when pt.kind = 'quiz' then jsonb_array_length(coalesce(pt.config->'questions', '[]'::jsonb)) end,
          'opened_at', s.opened_at, 'submitted_at', s.submitted_at,
          'deadline', case when pt.time_limit_sec is not null and pt.kind in ('answer', 'photo') and pt.timing <> 'gate'
                           then s.opened_at + make_interval(secs => pt.time_limit_sec) end,
          'answer', s.answer, 'has_photo', s.photo_path is not null,
          'correct', case when s.submitted_at is not null then s.correct end,
          'quiz_correct', case when pt.kind = 'quiz' and s.submitted_at is not null then
            (select count(*) from jsonb_array_elements(coalesce(s.quiz->'answers', '[]'::jsonb)) a where (a->>'correct')::boolean) end,
          'score', s.score, 'gate_passed', coalesce(s.gate_passed, false)
        ) order by case pt.timing when 'gate' then 0 when 'side_quest' then 1 else 2 end, pt.position)
        from public.play_tasks pt
        left join public.submissions s on s.play_task_id = pt.id and s.team_id = tid
        where pt.play_leg_id = cur.leg_id and (pt.timing <> 'on_site' or cur.checked_in_at is not null)
      ), '[]'::jsonb),
      'gates_open', not exists (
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
    'leg', leg_json
  );
end;
$$;

create or replace function public.get_leaderboard(p_play_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  pl public.plays;
  pid uuid := p_play_id;
  is_adm boolean := public.is_admin();
  result_rows jsonb;
begin
  if pid is null then
    select d.play_id into pid
    from public.team_devices d join public.plays p on p.id = d.play_id
    where d.user_id = auth.uid() and p.status <> 'finished'
    order by d.created_at desc limit 1;
  end if;
  select * into pl from public.plays where id = pid;
  if pl.id is null then
    return null;
  end if;

  if not is_adm then
    if not exists (select 1 from public.team_devices where user_id = auth.uid() and play_id = pl.id) then
      return null;
    end if;
    if not pl.show_leaderboard and pl.revealed_at is null then
      return jsonb_build_object('mode', pl.scoring_mode, 'visible', false, 'revealed', false, 'rows', '[]'::jsonb);
    end if;
  end if;

  with done as (
    select tl.team_id, tl.placement, tl.task_points,
           extract(epoch from tl.checked_in_at - tl.started_at) as secs
    from public.team_legs tl join public.play_legs l on l.id = tl.play_leg_id
    where l.play_id = pl.id and not l.skipped and tl.checked_in_at is not null and tl.started_at is not null
  ),
  per_team as (
    select t.id, t.name, t.color, t.created_at,
      count(d.team_id)::int as legs_done,
      coalesce(sum(coalesce(pl.placement_points[d.placement], 0)), 0)::int as placement_pts,
      (coalesce(sum(d.task_points), 0) + coalesce((
        select sum(s.score) from public.submissions s
        join public.play_tasks pt on pt.id = s.play_task_id
        join public.play_legs l on l.id = pt.play_leg_id
        where s.team_id = t.id and l.play_id = pl.id and not l.skipped
      ), 0))::int as bonus,
      coalesce(sum(d.secs), 0) as leg_secs
    from public.teams t left join done d on d.team_id = t.id
    where t.play_id = pl.id
    group by t.id
  ),
  adj as (
    select team_id, sum(points)::int as pts, sum(seconds)::int as secs
    from public.adjustments where play_id = pl.id group by team_id
  ),
  scored as (
    select p.*, coalesce(a.pts, 0) as adj_pts, coalesce(a.secs, 0) as adj_secs,
      p.placement_pts + p.bonus + coalesce(a.pts, 0) as points,
      greatest(0, round(p.leg_secs - p.bonus * 60 + coalesce(a.secs, 0)))::int as time_sec
    from per_team p left join adj a on a.team_id = p.id
  ),
  ranked as (
    select s.*,
      case when pl.scoring_mode = 'placement'
        then rank() over (order by s.points desc)
        else rank() over (order by s.legs_done desc, s.time_sec asc)
      end as rnk
    from scored s
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'rank', r.rnk,
      'team', jsonb_build_object('id', r.id, 'name', r.name, 'color', r.color),
      'points', r.points,
      'placement_points', r.placement_pts,
      'bonus', r.bonus,
      'adjust_points', r.adj_pts,
      'adjust_seconds', r.adj_secs,
      'time_sec', r.time_sec,
      'legs_done', r.legs_done
    ) order by r.rnk, r.created_at), '[]'::jsonb)
  into result_rows
  from ranked r;

  return jsonb_build_object(
    'mode', pl.scoring_mode,
    'visible', true,
    'revealed', pl.revealed_at is not null,
    'rows', result_rows
  );
end;
$$;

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

    insert into public.play_tasks (play_leg_id, position, kind, timing, scoring, title, body, max_points, time_limit_sec, config)
    select new_leg, st.position, st.kind, st.timing, st.scoring, st.title, st.body, st.max_points, st.time_limit_sec, st.config
    from public.script_tasks st where st.leg_id = leg.id;
  end loop;

  insert into public.events (play_id, type, data) values (pid, 'play_created', jsonb_build_object('script_id', p_script_id));
  return pid;
end;
$$;

create or replace function public.save_script(p jsonb)
returns uuid
language plpgsql
security invoker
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

  insert into public.scripts (id, name, city, clue_interval_sec, scoring_mode, placement_points, updated_at)
  values (
    sid,
    coalesce(nullif(trim(p->>'name'), ''), 'Untitled script'),
    nullif(trim(p->>'city'), ''),
    coalesce((p->>'clue_interval_sec')::int, 300),
    coalesce(p->>'scoring_mode', 'placement'),
    coalesce(array(select jsonb_array_elements_text(p->'placement_points')::int), '{4,3,2,1}'),
    now()
  )
  on conflict (id) do update set
    name = excluded.name,
    city = excluded.city,
    clue_interval_sec = excluded.clue_interval_sec,
    scoring_mode = excluded.scoring_mode,
    placement_points = excluded.placement_points,
    updated_at = now();

  delete from public.script_legs where script_id = sid;

  for leg, leg_pos in
    select value, ordinality from jsonb_array_elements(coalesce(p->'legs', '[]'::jsonb)) with ordinality
  loop
    lid := coalesce((leg->>'id')::uuid, gen_random_uuid());
    insert into public.script_legs (
      id, script_id, position, name, is_social_stop, location_name, address, lat, lng, radius_m,
      clue_interval_sec, task_title, task_body, task_image, task_bonus_points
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

create or replace function public.reset_play(p_play_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Only the game master can reset a play';
  end if;
  delete from public.team_legs
  where play_leg_id in (select id from public.play_legs where play_id = p_play_id);
  delete from public.adjustments where play_id = p_play_id;
  delete from public.submissions
  where play_task_id in (select t.id from public.play_tasks t join public.play_legs l on l.id = t.play_leg_id where l.play_id = p_play_id);
  update public.plays set status = 'setup', revealed_at = null where id = p_play_id;
  delete from public.events where play_id = p_play_id and type = 'join_failed';
  insert into public.events (play_id, type) values (p_play_id, 'play_reset');
end;
$$;
