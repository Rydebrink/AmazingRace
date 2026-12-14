-- Side quests close at check-in, and tasks can belong to the whole play ("bonus" tasks, available all game).

alter table public.script_tasks add column script_id uuid references public.scripts (id) on delete cascade;
alter table public.script_tasks alter column leg_id drop not null;
alter table public.script_tasks add constraint script_task_owner check (num_nonnulls(leg_id, script_id) = 1);
alter table public.script_tasks drop constraint script_tasks_timing_check;
alter table public.script_tasks add constraint script_tasks_timing_check check (timing in ('on_site', 'side_quest', 'gate', 'bonus'));
create index on public.script_tasks (script_id);

alter table public.play_tasks add column play_id uuid references public.plays (id) on delete cascade;
alter table public.play_tasks alter column play_leg_id drop not null;
alter table public.play_tasks add constraint play_task_owner check (num_nonnulls(play_leg_id, play_id) = 1);
alter table public.play_tasks drop constraint play_tasks_timing_check;
alter table public.play_tasks add constraint play_tasks_timing_check check (timing in ('on_site', 'side_quest', 'gate', 'bonus'));
create index on public.play_tasks (play_id);

-- The play a task belongs to (directly for bonus tasks, via its leg otherwise).
create or replace function public.task_play(p_task_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(t.play_id, l.play_id)
  from public.play_tasks t left join public.play_legs l on l.id = t.play_leg_id
  where t.id = p_task_id;
$$;
revoke execute on function public.task_play(uuid) from public, anon, authenticated;

-- What a phone may see of a task (never the config with correct answers).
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
revoke execute on function public.task_json(public.play_tasks, uuid, boolean) from public, anon, authenticated;

-- Can the caller's team work on this task right now?
--   leg tasks: only in the team's current leg; on-site after check-in; side quests only BEFORE check-in.
--   bonus tasks: from the team's first leg start until the final results are revealed.
create or replace function public.resolve_task(p_task_id uuid, out task public.play_tasks, out team_id uuid, out available boolean)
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

  select tl.started_at, tl.checked_in_at, l.position, l.play_id into started, checked, leg_pos, leg_play
  from public.team_legs tl join public.play_legs l on l.id = tl.play_leg_id
  where tl.team_id = dev.team_id and tl.play_leg_id = task.play_leg_id;
  if started is null or leg_play <> dev.play_id then return; end if;

  select max(l.position) into cur_pos
  from public.team_legs tl join public.play_legs l on l.id = tl.play_leg_id
  where tl.team_id = dev.team_id and tl.started_at is not null and not l.skipped;

  available := leg_pos = cur_pos and case task.timing
    when 'on_site' then checked is not null
    when 'side_quest' then checked is null
    else true
  end;
end;
$$;


create or replace function public.submit_answer(p_task_id uuid, p_answer text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  t public.play_tasks;
  s public.submissions;
  is_right boolean;
  play uuid;
begin
  select * into r from public.resolve_task(p_task_id);
  if not coalesce(r.available, false) then
    return jsonb_build_object('ok', false, 'reason', 'not_available');
  end if;
  t := r.task;
  if t.kind <> 'answer' or coalesce(trim(p_answer), '') = '' then
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  end if;
  perform public.open_task(p_task_id);
  select * into s from public.submissions where play_task_id = p_task_id and team_id = r.team_id;
  play := public.task_play(t.id);

  if s.submitted_at is not null and (t.timing <> 'gate' or s.gate_passed) then
    return jsonb_build_object('ok', true, 'reason', 'already');
  end if;

  if t.timing <> 'gate' and t.time_limit_sec is not null and now() > s.opened_at + make_interval(secs => t.time_limit_sec) then
    update public.submissions set submitted_at = now(), correct = false, score = 0 where id = s.id;
    return jsonb_build_object('ok', false, 'reason', 'time_up');
  end if;

  if t.timing = 'gate' and s.last_wrong_at is not null and now() < s.last_wrong_at + interval '15 seconds' then
    return jsonb_build_object('ok', false, 'reason', 'wait',
      'retry_in', ceil(extract(epoch from s.last_wrong_at + interval '15 seconds' - now())));
  end if;

  select exists (
    select 1 from jsonb_array_elements_text(coalesce(t.config->'accepted', '[]'::jsonb)) a
    where public.norm_answer(a) = public.norm_answer(p_answer) and public.norm_answer(a) <> ''
  ) into is_right;

  insert into public.events (play_id, team_id, type, data)
  values (play, r.team_id, 'answer_submitted', jsonb_build_object('task_id', t.id, 'answer', left(p_answer, 200), 'correct', is_right));

  if t.timing = 'gate' and not is_right then
    update public.submissions set last_wrong_at = now(), answer = left(p_answer, 500) where id = s.id;
    return jsonb_build_object('ok', false, 'reason', 'wrong');
  end if;

  update public.submissions
  set submitted_at = now(), answer = left(p_answer, 500), correct = is_right,
      gate_passed = (t.timing = 'gate' and is_right) or gate_passed
  where id = s.id;
  perform public.apply_score(s.id);
  return jsonb_build_object('ok', true, 'correct', is_right);
end;
$$;

create or replace function public.submit_photo(p_task_id uuid, p_path text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  t public.play_tasks;
  s public.submissions;
  play uuid;
begin
  select * into r from public.resolve_task(p_task_id);
  if not coalesce(r.available, false) then
    return jsonb_build_object('ok', false, 'reason', 'not_available');
  end if;
  t := r.task;
  play := public.task_play(t.id);
  if t.kind <> 'photo' or p_path not like play::text || '/' || r.team_id::text || '/%' then
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  end if;
  perform public.open_task(p_task_id);
  select * into s from public.submissions where play_task_id = p_task_id and team_id = r.team_id;

  if s.score is not null and t.scoring = 'best' then
    return jsonb_build_object('ok', true, 'reason', 'already');
  end if;
  if t.timing <> 'gate' and t.time_limit_sec is not null and s.submitted_at is null
     and now() > s.opened_at + make_interval(secs => t.time_limit_sec) then
    return jsonb_build_object('ok', false, 'reason', 'time_up');
  end if;

  -- A new photo replaces the old one; the first submission time counts for "fastest".
  update public.submissions set photo_path = p_path, submitted_at = coalesce(submitted_at, now()) where id = s.id;
  insert into public.events (play_id, team_id, type, data)
  values (play, r.team_id, 'photo_submitted', jsonb_build_object('task_id', t.id));
  perform public.apply_score(s.id);
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.admin_score_task(p_task_id uuid, p_team_id uuid, p_score int, p_gate boolean default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  play uuid;
begin
  if not public.is_admin() then
    raise exception 'Only the game master can score tasks';
  end if;
  insert into public.submissions (play_task_id, team_id) values (p_task_id, p_team_id)
  on conflict (play_task_id, team_id) do nothing;
  update public.submissions
  set score = case when p_score is null then score else greatest(p_score, 0) end,
      gate_passed = coalesce(p_gate, gate_passed)
  where play_task_id = p_task_id and team_id = p_team_id;
  play := public.task_play(p_task_id);
  insert into public.events (play_id, team_id, type, data)
  values (play, p_team_id, 'task_scored', jsonb_build_object('task_id', p_task_id, 'score', p_score, 'gate', p_gate));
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
        select jsonb_agg(public.task_json(pt, tid, pt.timing = 'side_quest' and cur.checked_in_at is not null)
                         order by case pt.timing when 'gate' then 0 when 'side_quest' then 1 else 2 end, pt.position)
        from public.play_tasks pt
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
    'leg', leg_json,
    -- Bonus tasks for the whole play, once the team has started its first leg.
    'bonus_tasks', case when cur.team_leg_id is null then '[]'::jsonb else coalesce((
      select jsonb_agg(public.task_json(pt, tid, pl.revealed_at is not null) order by pt.position)
      from public.play_tasks pt where pt.play_id = pl.id
    ), '[]'::jsonb) end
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
        left join public.play_legs l on l.id = pt.play_leg_id
        where s.team_id = t.id and coalesce(pt.play_id, l.play_id) = pl.id and not coalesce(l.skipped, false)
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

  insert into public.play_tasks (play_id, position, kind, timing, scoring, title, body, max_points, time_limit_sec, config)
  select pid, st.position, st.kind, st.timing, st.scoring, st.title, st.body, st.max_points, st.time_limit_sec, st.config
  from public.script_tasks st where st.script_id = p_script_id;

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
    coalesce(nullif(array(select jsonb_array_elements_text(p->'placement_points')::int), '{}'), '{4,3,2,1}'),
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
  where play_task_id in (
    select t.id from public.play_tasks t left join public.play_legs l on l.id = t.play_leg_id
    where coalesce(t.play_id, l.play_id) = p_play_id);
  update public.plays set status = 'setup', revealed_at = null where id = p_play_id;
  delete from public.events where play_id = p_play_id and type = 'join_failed';
  insert into public.events (play_id, type) values (p_play_id, 'play_reset');
end;
$$;
