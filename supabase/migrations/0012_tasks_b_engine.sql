-- Tasks and minigames, part B: the engine. All grading and timing happens here; correct answers never leave the server.

-- The team device of the caller (null if not a team phone).
create or replace function public.my_team_device()
returns public.team_devices
language sql
stable
security definer
set search_path = ''
as $$
  select d.* from public.team_devices d join public.plays p on p.id = d.play_id
  where d.user_id = auth.uid() and d.role = 'team' and p.status <> 'finished'
  order by d.created_at desc limit 1;
$$;

-- Can the caller's team work on this task right now? It must belong to the team's current leg,
-- and on-site tasks open only after check-in.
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

  select tl.started_at, tl.checked_in_at, l.position, l.play_id into started, checked, leg_pos, leg_play
  from public.team_legs tl join public.play_legs l on l.id = tl.play_leg_id
  where tl.team_id = dev.team_id and tl.play_leg_id = task.play_leg_id;
  if started is null or leg_play <> dev.play_id then return; end if;

  select max(l.position) into cur_pos
  from public.team_legs tl join public.play_legs l on l.id = tl.play_leg_id
  where tl.team_id = dev.team_id and tl.started_at is not null and not l.skipped;

  available := leg_pos = cur_pos and (task.timing <> 'on_site' or checked is not null);
end;
$$;

-- Loose text comparison: case, spaces and punctuation don't matter.
create or replace function public.norm_answer(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select trim(regexp_replace(lower(coalesce(p, '')), '[^[:alnum:]]+', ' ', 'g'));
$$;

-- "Fastest wins": order of (correct) submissions gives max, max-1, ... points.
create or replace function public.recompute_fastest(p_task_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.play_tasks;
begin
  select * into t from public.play_tasks where id = p_task_id;
  if t.scoring <> 'fastest' then return; end if;
  update public.submissions s set score = greatest(t.max_points - (r.rn - 1), 0)
  from (
    select id, row_number() over (order by submitted_at, id) as rn
    from public.submissions
    where play_task_id = p_task_id and submitted_at is not null and coalesce(correct, true)
  ) r
  where s.id = r.id;
  update public.submissions set score = 0
  where play_task_id = p_task_id and submitted_at is not null and correct is false;
end;
$$;

-- Sets the score of a just-submitted row according to the task's scoring.
create or replace function public.apply_score(p_sub_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.submissions;
  t public.play_tasks;
  n int;
  right_n int;
begin
  select * into s from public.submissions where id = p_sub_id;
  select * into t from public.play_tasks where id = s.play_task_id;
  if t.scoring = 'correct' then
    if t.kind = 'quiz' then
      n := greatest(jsonb_array_length(coalesce(t.config->'questions', '[]'::jsonb)), 1);
      select count(*) into right_n from jsonb_array_elements(coalesce(s.quiz->'answers', '[]'::jsonb)) a where (a->>'correct')::boolean;
      update public.submissions set score = round(t.max_points::numeric * right_n / n) where id = s.id;
    else
      update public.submissions set score = case when s.correct then t.max_points else 0 end where id = s.id;
    end if;
  elsif t.scoring = 'fastest' then
    perform public.recompute_fastest(t.id);
  end if;
end;
$$;

-- Open a task: starts its clock (time limit, or the first quiz question).
create or replace function public.open_task(p_task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  select * into r from public.resolve_task(p_task_id);
  if not coalesce(r.available, false) then
    return jsonb_build_object('ok', false, 'reason', 'not_available');
  end if;
  insert into public.submissions (play_task_id, team_id, opened_at, quiz)
  values (p_task_id, r.team_id, now(),
          case when (r.task).kind = 'quiz' then jsonb_build_object('index', 0, 'started', now(), 'answers', '[]'::jsonb) else '{}'::jsonb end)
  on conflict (play_task_id, team_id) do update set opened_at = coalesce(public.submissions.opened_at, excluded.opened_at);
  return jsonb_build_object('ok', true);
end;
$$;

-- Submit a typed answer.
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
  select l.play_id into play from public.play_legs l where l.id = t.play_leg_id;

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

-- Submit a photo (already uploaded to storage under <play_id>/<team_id>/...).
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
  select l.play_id into play from public.play_legs l where l.id = t.play_leg_id;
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

-- Quiz: the current question (never the correct answer). Questions whose time ran out count as wrong.
create or replace function public.quiz_state(p_task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  t public.play_tasks;
  s public.submissions;
  qs jsonb;
  total int;
  idx int;
  started timestamptz;
  step interval;
  answers jsonb;
  right_n int;
begin
  select * into r from public.resolve_task(p_task_id);
  t := r.task;
  if t.id is null or t.kind <> 'quiz' then
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  end if;
  qs := coalesce(t.config->'questions', '[]'::jsonb);
  total := jsonb_array_length(qs);
  select * into s from public.submissions where play_task_id = p_task_id and team_id = r.team_id;
  if s.id is null or s.opened_at is null then
    return jsonb_build_object('ok', true, 'started', false, 'total', total, 'per_question', coalesce(t.time_limit_sec, 30));
  end if;

  idx := coalesce((s.quiz->>'index')::int, 0);
  started := coalesce((s.quiz->>'started')::timestamptz, s.opened_at);
  answers := coalesce(s.quiz->'answers', '[]'::jsonb);
  step := make_interval(secs => coalesce(t.time_limit_sec, 30));

  -- Time ran out on the current question(s): record no answer and move on.
  while idx < total and now() > started + step loop
    answers := answers || jsonb_build_array(jsonb_build_object('choice', null, 'correct', false));
    idx := idx + 1;
    started := started + step;
  end loop;

  if idx >= total and s.submitted_at is null then
    update public.submissions
    set quiz = jsonb_build_object('index', idx, 'started', started, 'answers', answers),
        submitted_at = now(),
        correct = not exists (select 1 from jsonb_array_elements(answers) a where not (a->>'correct')::boolean)
    where id = s.id;
    perform public.apply_score(s.id);
  elsif (s.quiz->>'index')::int is distinct from idx then
    update public.submissions set quiz = jsonb_build_object('index', idx, 'started', started, 'answers', answers) where id = s.id;
  end if;

  if idx >= total then
    select count(*) into right_n from jsonb_array_elements(answers) a where (a->>'correct')::boolean;
    return jsonb_build_object('ok', true, 'started', true, 'done', true, 'total', total, 'correct_count', right_n);
  end if;

  return jsonb_build_object(
    'ok', true, 'started', true, 'done', false, 'total', total, 'index', idx,
    'question', jsonb_build_object('text', qs->idx->>'text', 'options', qs->idx->'options'),
    'deadline', started + step,
    'server_now', now()
  );
end;
$$;

-- Quiz: answer the current question.
create or replace function public.quiz_answer(p_task_id uuid, p_index int, p_choice int)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  t public.play_tasks;
  s public.submissions;
  st jsonb;
  qs jsonb;
  idx int;
begin
  select * into r from public.resolve_task(p_task_id);
  if not coalesce(r.available, false) then
    return jsonb_build_object('ok', false, 'reason', 'not_available');
  end if;
  t := r.task;
  st := public.quiz_state(p_task_id); -- also moves past questions whose time ran out
  if not coalesce((st->>'started')::boolean, false) or coalesce((st->>'done')::boolean, false) then
    return st;
  end if;
  idx := (st->>'index')::int;
  if idx <> p_index then
    return st; -- too late for that question
  end if;

  select * into s from public.submissions where play_task_id = p_task_id and team_id = r.team_id;
  qs := t.config->'questions';
  update public.submissions
  set quiz = jsonb_build_object(
    'index', idx + 1,
    'started', now(),
    'answers', coalesce(s.quiz->'answers', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
      'choice', p_choice, 'correct', p_choice is not null and p_choice = (qs->idx->>'correct')::int))
  )
  where id = s.id;
  return public.quiz_state(p_task_id);
end;
$$;

-- Game master: set points and/or let a team through a gate (creates the row if the team never opened the task).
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
  select l.play_id into play from public.play_tasks t join public.play_legs l on l.id = t.play_leg_id where t.id = p_task_id;
  insert into public.events (play_id, team_id, type, data)
  values (play, p_team_id, 'task_scored', jsonb_build_object('task_id', p_task_id, 'score', p_score, 'gate', p_gate));
end;
$$;

revoke execute on function public.my_team_device() from public, anon, authenticated;
revoke execute on function public.resolve_task(uuid) from public, anon, authenticated;
revoke execute on function public.recompute_fastest(uuid) from public, anon, authenticated;
revoke execute on function public.apply_score(uuid) from public, anon, authenticated;
revoke execute on function public.open_task(uuid) from public, anon;
revoke execute on function public.submit_answer(uuid, text) from public, anon;
revoke execute on function public.submit_photo(uuid, text) from public, anon;
revoke execute on function public.quiz_state(uuid) from public, anon;
revoke execute on function public.quiz_answer(uuid, int, int) from public, anon;
revoke execute on function public.admin_score_task(uuid, uuid, int, boolean) from public, anon;
grant execute on function public.open_task(uuid) to authenticated;
grant execute on function public.submit_answer(uuid, text) to authenticated;
grant execute on function public.submit_photo(uuid, text) to authenticated;
grant execute on function public.quiz_state(uuid) to authenticated;
grant execute on function public.quiz_answer(uuid, int, int) to authenticated;
grant execute on function public.admin_score_task(uuid, uuid, int, boolean) to authenticated;
