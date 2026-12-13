-- Race Day core schema
-- Scripts are reusable games. A play is one run of a script, with its own copy of legs and clues.

create extension if not exists pgcrypto with schema extensions;

-- Game masters -------------------------------------------------------------
create table public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

-- Scripts (reusable games) ---------------------------------------------------
create table public.scripts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  city text,
  clue_interval_sec integer not null default 300 check (clue_interval_sec > 0),
  scoring_mode text not null default 'placement' check (scoring_mode in ('placement', 'time')),
  placement_points integer[] not null default '{4,3,2,1}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.script_legs (
  id uuid primary key default gen_random_uuid(),
  script_id uuid not null references public.scripts (id) on delete cascade,
  position integer not null,
  name text not null default '',
  is_social_stop boolean not null default false,
  location_name text,
  address text,
  lat double precision,
  lng double precision,
  radius_m integer not null default 75 check (radius_m > 0),
  clue_interval_sec integer check (clue_interval_sec > 0),
  task_title text,
  task_body text,
  task_image text,
  task_bonus_points integer not null default 0
);
create index on public.script_legs (script_id, position);

create table public.script_clues (
  id uuid primary key default gen_random_uuid(),
  leg_id uuid not null references public.script_legs (id) on delete cascade,
  position integer not null,
  text text not null default '',
  image text
);
create index on public.script_clues (leg_id, position);

-- Plays (one run of a script) ----------------------------------------------
create table public.plays (
  id uuid primary key default gen_random_uuid(),
  script_id uuid references public.scripts (id) on delete set null,
  name text not null,
  game_code text not null unique check (game_code = upper(game_code) and length(game_code) between 4 and 12),
  status text not null default 'setup' check (status in ('setup', 'live', 'finished')),
  clue_interval_sec integer not null default 300 check (clue_interval_sec > 0),
  scoring_mode text not null default 'placement' check (scoring_mode in ('placement', 'time')),
  placement_points integer[] not null default '{4,3,2,1}',
  show_leaderboard boolean not null default true,
  revealed_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.play_legs (
  id uuid primary key default gen_random_uuid(),
  play_id uuid not null references public.plays (id) on delete cascade,
  position integer not null,
  name text not null default '',
  is_social_stop boolean not null default false,
  location_name text,
  address text,
  lat double precision,
  lng double precision,
  radius_m integer not null default 75 check (radius_m > 0),
  clue_interval_sec integer check (clue_interval_sec > 0),
  task_title text,
  task_body text,
  task_image text,
  task_bonus_points integer not null default 0,
  skipped boolean not null default false
);
create index on public.play_legs (play_id, position);

create table public.play_clues (
  id uuid primary key default gen_random_uuid(),
  play_leg_id uuid not null references public.play_legs (id) on delete cascade,
  position integer not null,
  text text not null default '',
  image text
);
create index on public.play_clues (play_leg_id, position);

-- Teams and devices --------------------------------------------------------
create table public.teams (
  id uuid primary key default gen_random_uuid(),
  play_id uuid not null references public.plays (id) on delete cascade,
  name text not null,
  color text not null default '#e63946',
  pin_hash text,
  created_at timestamptz not null default now()
);
create index on public.teams (play_id);

-- A phone signed in to a play, either as a team or as a spectator.
create table public.team_devices (
  id uuid primary key default gen_random_uuid(),
  play_id uuid not null references public.plays (id) on delete cascade,
  team_id uuid references public.teams (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('team', 'spectator')),
  created_at timestamptz not null default now(),
  unique (play_id, user_id),
  check (role = 'spectator' or team_id is not null)
);

-- Progress -----------------------------------------------------------------
create table public.team_legs (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams (id) on delete cascade,
  play_leg_id uuid not null references public.play_legs (id) on delete cascade,
  started_at timestamptz,
  extra_clues integer not null default 0,
  checked_in_at timestamptz,
  check_in_method text check (check_in_method in ('gps', 'manual')),
  finished_at timestamptz,
  placement integer,
  task_points integer not null default 0,
  unique (team_id, play_leg_id)
);

create table public.events (
  id bigint generated always as identity primary key,
  play_id uuid not null references public.plays (id) on delete cascade,
  team_id uuid references public.teams (id) on delete set null,
  type text not null,
  data jsonb not null default '{}',
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index on public.events (play_id, created_at);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  play_id uuid not null references public.plays (id) on delete cascade,
  text text not null,
  created_at timestamptz not null default now()
);
create index on public.messages (play_id, created_at);

-- Helper: plays the current phone has joined ---------------------------------
create or replace function public.my_play_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select play_id from public.team_devices where user_id = auth.uid();
$$;

-- Row level security ---------------------------------------------------------
-- The game master can do everything. Players read only what's safe;
-- clues, locations and actions go through server functions added later.
alter table public.admins enable row level security;
alter table public.scripts enable row level security;
alter table public.script_legs enable row level security;
alter table public.script_clues enable row level security;
alter table public.plays enable row level security;
alter table public.play_legs enable row level security;
alter table public.play_clues enable row level security;
alter table public.teams enable row level security;
alter table public.team_devices enable row level security;
alter table public.team_legs enable row level security;
alter table public.events enable row level security;
alter table public.messages enable row level security;

create policy "admins read own row" on public.admins for select to authenticated using (user_id = auth.uid());

create policy "admin all" on public.scripts for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin all" on public.script_legs for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin all" on public.script_clues for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin all" on public.plays for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin all" on public.play_legs for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin all" on public.play_clues for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin all" on public.teams for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin all" on public.team_devices for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin all" on public.team_legs for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin all" on public.events for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "admin all" on public.messages for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Players: safe, read-only data for the play their phone has joined.
create policy "players read own play" on public.plays for select to authenticated
  using (id in (select public.my_play_ids()));
create policy "players read teams in own play" on public.teams for select to authenticated
  using (play_id in (select public.my_play_ids()));
create policy "players read own device" on public.team_devices for select to authenticated
  using (user_id = auth.uid());
create policy "players read progress in own play" on public.team_legs for select to authenticated
  using (team_id in (select id from public.teams where play_id in (select public.my_play_ids())));
create policy "players read messages in own play" on public.messages for select to authenticated
  using (play_id in (select public.my_play_ids()));

-- Never expose PIN hashes to anyone through the API.
revoke select on public.teams from anon, authenticated;
grant select (id, play_id, name, color, created_at) on public.teams to authenticated;

-- Live updates
alter publication supabase_realtime add table public.plays, public.team_legs, public.messages;

-- Helper functions are only for signed-in users (used inside policies).
revoke execute on function public.is_admin() from public, anon;
revoke execute on function public.my_play_ids() from public, anon;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.my_play_ids() to authenticated;
