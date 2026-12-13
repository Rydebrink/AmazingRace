-- Row level security decides what each user may see; these grants only open the door to the API.
grant usage on schema public to authenticated;
grant select on public.admins to authenticated;
grant select, insert, update, delete on
  public.scripts, public.script_legs, public.script_clues,
  public.plays, public.play_legs, public.play_clues,
  public.team_devices, public.team_legs, public.events, public.messages
  to authenticated;
-- Teams: everything except reading PIN hashes.
grant insert, update, delete on public.teams to authenticated;
grant select (id, play_id, name, color, created_at) on public.teams to authenticated;
grant usage on all sequences in schema public to authenticated;
