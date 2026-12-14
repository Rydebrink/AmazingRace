-- Template library: reusable legs (location, clues, tasks) and tasks (quiz, answer, photo, info).
-- Templates are copied into scripts. Editing a template never changes scripts that already use it.
create table public.templates (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('leg', 'task')),
  name text not null default '',
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index templates_kind_idx on public.templates (kind, updated_at desc);

alter table public.templates enable row level security;
create policy "admin all" on public.templates for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
grant select, insert, update, delete on public.templates to authenticated;
