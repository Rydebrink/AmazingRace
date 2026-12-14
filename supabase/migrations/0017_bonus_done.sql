-- Who has completed which bonus task – visible to every phone in the play, live.
-- Only "team X finished task Y at time Z"; never answers or photos (they stay in submissions).

create table public.bonus_done (
  play_id uuid not null references public.plays (id) on delete cascade,
  task_id uuid not null references public.play_tasks (id) on delete cascade,
  team_id uuid not null references public.teams (id) on delete cascade,
  done_at timestamptz not null,
  primary key (task_id, team_id)
);
alter table public.bonus_done enable row level security;
create policy "admin all" on public.bonus_done for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "players read bonus progress in own play" on public.bonus_done for select to authenticated
  using (play_id in (select public.my_play_ids()));
grant select on public.bonus_done to authenticated;
alter publication supabase_realtime add table public.bonus_done;

-- Kept in step with submissions. A task counts as done when submitted (and, if graded, not wrong).
create or replace function public.sync_bonus_done()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  t public.play_tasks;
  r public.submissions := coalesce(new, old);
begin
  select * into t from public.play_tasks where id = r.play_task_id;
  if t.play_id is null then
    return null; -- not a bonus task
  end if;
  if tg_op = 'DELETE' or new.submitted_at is null or new.correct is false then
    delete from public.bonus_done where task_id = r.play_task_id and team_id = r.team_id;
  else
    insert into public.bonus_done (play_id, task_id, team_id, done_at)
    values (t.play_id, new.play_task_id, new.team_id, new.submitted_at)
    on conflict (task_id, team_id) do update set done_at = excluded.done_at;
  end if;
  return null;
end;
$$;
revoke execute on function public.sync_bonus_done() from public, anon, authenticated;

create trigger submissions_bonus_done
after insert or update or delete on public.submissions
for each row execute function public.sync_bonus_done();
