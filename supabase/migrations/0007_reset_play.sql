-- Reset a play for testing: clears all leg progress and sets it back to "setup".
-- Teams, PINs, joined phones and push subscriptions are kept.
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

  update public.plays set status = 'setup', revealed_at = null where id = p_play_id;

  -- Old wrong-PIN attempts shouldn't keep anyone locked out after a reset.
  delete from public.events where play_id = p_play_id and type = 'join_failed';
  insert into public.events (play_id, type) values (p_play_id, 'play_reset');
end;
$$;

revoke execute on function public.reset_play(uuid) from public, anon;
grant execute on function public.reset_play(uuid) to authenticated;
