-- Live updates of the event log (e.g. check-in attempts) for the game master.
-- Players have no read access to events, so nothing is sent to their phones.
alter publication supabase_realtime add table public.events;
