-- A team's phone may read its own submissions, so it gets live updates when the game master
-- gives points or lets the team through a gate. (Correct answers live in play_tasks.config, which players can't read.)
create policy "team reads own submissions" on public.submissions for select to authenticated
using (team_id in (select d.team_id from public.team_devices d where d.user_id = auth.uid() and d.role = 'team'));
