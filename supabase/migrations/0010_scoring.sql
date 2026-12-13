-- Step 6: results per leg, manual adjustments, leaderboard and the final reveal.

-- Manual point/time adjustments by the game master (with a note, removable).
create table public.adjustments (
  id uuid primary key default gen_random_uuid(),
  play_id uuid not null references public.plays (id) on delete cascade,
  team_id uuid not null references public.teams (id) on delete cascade,
  points integer not null default 0,
  seconds integer not null default 0, -- time mode: positive = penalty, negative = bonus
  note text,
  created_at timestamptz not null default now()
);
create index on public.adjustments (play_id);
alter table public.adjustments enable row level security;
create policy "admin all" on public.adjustments for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
grant select, insert, update, delete on public.adjustments to authenticated;

-- Result of a team's task in a leg: bonus points (placement mode) or bonus minutes (time mode).
create or replace function public.set_leg_result(p_team_leg_id uuid, p_points int)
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
    raise exception 'Only the game master can enter results';
  end if;
  update public.team_legs
  set task_points = greatest(0, coalesce(p_points, 0)), finished_at = coalesce(finished_at, now())
  where id = p_team_leg_id
  returning * into tl;
  select play_id into pid from public.play_legs where id = tl.play_leg_id;
  insert into public.events (play_id, team_id, type, data)
  values (pid, tl.team_id, 'result_entered', jsonb_build_object('team_leg_id', tl.id, 'points', tl.task_points));
end;
$$;

-- Leaderboard. The game master always sees it; players see it if the play shows it live,
-- or after the final reveal. Ties share a rank.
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
      coalesce(sum(d.task_points), 0)::int as bonus,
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

-- Final reveal (or hide it again).
create or replace function public.reveal_results(p_play_id uuid, p_reveal boolean)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Only the game master can reveal results';
  end if;
  update public.plays set revealed_at = case when p_reveal then now() end where id = p_play_id;
  insert into public.events (play_id, type) values (p_play_id, case when p_reveal then 'final_reveal' else 'final_hidden' end);
end;
$$;

revoke execute on function public.set_leg_result(uuid, int) from public, anon;
revoke execute on function public.get_leaderboard(uuid) from public, anon;
revoke execute on function public.reveal_results(uuid, boolean) from public, anon;
grant execute on function public.set_leg_result(uuid, int) to authenticated;
grant execute on function public.get_leaderboard(uuid) to authenticated;
grant execute on function public.reveal_results(uuid, boolean) to authenticated;

-- Restarting a play also clears adjustments.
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
  update public.plays set status = 'setup', revealed_at = null where id = p_play_id;
  delete from public.events where play_id = p_play_id and type = 'join_failed';
  insert into public.events (play_id, type) values (p_play_id, 'play_reset');
end;
$$;

-- The phone's view also says whether the final results are revealed.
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
    'play', jsonb_build_object('id', pl.id, 'name', pl.name, 'status', pl.status, 'show_leaderboard', pl.show_leaderboard,
                            'revealed', pl.revealed_at is not null, 'scoring_mode', pl.scoring_mode),
    'team', jsonb_build_object('id', tm.id, 'name', tm.name, 'color', tm.color),
    'leg_count', leg_count,
    'leg', leg_json
  );
end;
$$;

