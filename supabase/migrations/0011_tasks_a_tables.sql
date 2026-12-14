-- Tasks and minigames, part A: tables, photo storage, and moving the old single task into the new list.
--
-- kind:    info (instructions only), answer (typed answer), quiz (multiple choice, one question at a time), photo
-- timing:  on_site (after check-in), side_quest (from leg start), gate (must be passed before check-in)
-- scoring: correct (graded by the app), fastest (order of submission), best (game master sets points)
-- config:  answer: { "accepted": ["..."] }
--          quiz:   { "questions": [ { "text": "...", "options": ["..."], "correct": 0 } ] }

create table public.script_tasks (
  id uuid primary key default gen_random_uuid(),
  leg_id uuid not null references public.script_legs (id) on delete cascade,
  position integer not null,
  kind text not null check (kind in ('info', 'answer', 'quiz', 'photo')),
  timing text not null default 'on_site' check (timing in ('on_site', 'side_quest', 'gate')),
  scoring text not null default 'best' check (scoring in ('correct', 'fastest', 'best')),
  title text not null default '',
  body text,
  max_points integer not null default 3 check (max_points >= 0),
  time_limit_sec integer check (time_limit_sec > 0),
  config jsonb not null default '{}'
);
create index on public.script_tasks (leg_id, position);

create table public.play_tasks (
  id uuid primary key default gen_random_uuid(),
  play_leg_id uuid not null references public.play_legs (id) on delete cascade,
  position integer not null,
  kind text not null check (kind in ('info', 'answer', 'quiz', 'photo')),
  timing text not null default 'on_site' check (timing in ('on_site', 'side_quest', 'gate')),
  scoring text not null default 'best' check (scoring in ('correct', 'fastest', 'best')),
  title text not null default '',
  body text,
  max_points integer not null default 3 check (max_points >= 0),
  time_limit_sec integer check (time_limit_sec > 0),
  config jsonb not null default '{}'
);
create index on public.play_tasks (play_leg_id, position);

-- One row per team per task.
create table public.submissions (
  id uuid primary key default gen_random_uuid(),
  play_task_id uuid not null references public.play_tasks (id) on delete cascade,
  team_id uuid not null references public.teams (id) on delete cascade,
  opened_at timestamptz,
  submitted_at timestamptz,
  answer text,
  photo_path text,
  quiz jsonb not null default '{}',   -- { "index": n, "started": ts, "answers": [ { "choice": n, "correct": bool } ] }
  correct boolean,
  score integer,
  gate_passed boolean not null default false,
  last_wrong_at timestamptz,
  unique (play_task_id, team_id)
);
create index on public.submissions (team_id);

alter table public.script_tasks enable row level security;
alter table public.play_tasks enable row level security;
alter table public.submissions enable row level security;
create policy "admin all" on public.script_tasks for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin all" on public.play_tasks for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin all" on public.submissions for all to authenticated using (public.is_admin()) with check (public.is_admin());
grant select, insert, update, delete on public.script_tasks, public.play_tasks, public.submissions to authenticated;

-- Live updates of submissions for the game master's review panel (players have no read access).
alter publication supabase_realtime add table public.submissions;

-- The old single task per leg becomes an "info" task scored by the game master.
insert into public.script_tasks (leg_id, position, kind, timing, scoring, title, body, max_points)
select id, 1, 'info', 'on_site', 'best', coalesce(task_title, ''), task_body, greatest(task_bonus_points, 0)
from public.script_legs
where coalesce(task_title, '') <> '' or coalesce(task_body, '') <> '';

insert into public.play_tasks (play_leg_id, position, kind, timing, scoring, title, body, max_points)
select id, 1, 'info', 'on_site', 'best', coalesce(task_title, ''), task_body, greatest(task_bonus_points, 0)
from public.play_legs
where coalesce(task_title, '') <> '' or coalesce(task_body, '') <> '';

-- Photo storage: private bucket, max 10 MB, images only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('submissions', 'submissions', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'image/heic'])
on conflict (id) do nothing;

-- A team phone may upload only into  <play_id>/<team_id>/...  for its own team.
create policy "team uploads own photos" on storage.objects for insert to authenticated
with check (
  bucket_id = 'submissions'
  and exists (
    select 1 from public.team_devices d
    where d.user_id = auth.uid() and d.role = 'team'
      and d.play_id::text = (storage.foldername(name))[1]
      and d.team_id::text = (storage.foldername(name))[2]
  )
);
create policy "admin reads photos" on storage.objects for select to authenticated
using (bucket_id = 'submissions' and public.is_admin());
create policy "admin deletes photos" on storage.objects for delete to authenticated
using (bucket_id = 'submissions' and public.is_admin());
