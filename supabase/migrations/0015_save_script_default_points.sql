-- Fix: a script saved without placement points gets the default 4,3,2,1 (not an empty list).
create or replace function public.save_script(p jsonb)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  sid uuid := (p->>'id')::uuid;
  leg jsonb;
  leg_pos bigint;
  clue jsonb;
  clue_pos bigint;
  lid uuid;
  task jsonb;
  task_pos bigint;
begin
  if not public.is_admin() then
    raise exception 'Only the game master can save scripts';
  end if;

  insert into public.scripts (id, name, city, clue_interval_sec, scoring_mode, placement_points, updated_at)
  values (
    sid,
    coalesce(nullif(trim(p->>'name'), ''), 'Untitled script'),
    nullif(trim(p->>'city'), ''),
    coalesce((p->>'clue_interval_sec')::int, 300),
    coalesce(p->>'scoring_mode', 'placement'),
    coalesce(nullif(array(select jsonb_array_elements_text(p->'placement_points')::int), '{}'), '{4,3,2,1}'),
    now()
  )
  on conflict (id) do update set
    name = excluded.name,
    city = excluded.city,
    clue_interval_sec = excluded.clue_interval_sec,
    scoring_mode = excluded.scoring_mode,
    placement_points = excluded.placement_points,
    updated_at = now();

  delete from public.script_legs where script_id = sid;

  for leg, leg_pos in
    select value, ordinality from jsonb_array_elements(coalesce(p->'legs', '[]'::jsonb)) with ordinality
  loop
    lid := coalesce((leg->>'id')::uuid, gen_random_uuid());
    insert into public.script_legs (
      id, script_id, position, name, is_social_stop, location_name, address, lat, lng, radius_m,
      clue_interval_sec, task_title, task_body, task_image, task_bonus_points
    ) values (
      lid, sid, leg_pos,
      coalesce(leg->>'name', ''),
      coalesce((leg->>'is_social_stop')::boolean, false),
      nullif(trim(leg->>'location_name'), ''),
      nullif(trim(leg->>'address'), ''),
      (leg->>'lat')::double precision,
      (leg->>'lng')::double precision,
      coalesce((leg->>'radius_m')::int, 75),
      (leg->>'clue_interval_sec')::int,
      nullif(trim(leg->>'task_title'), ''),
      nullif(leg->>'task_body', ''),
      nullif(leg->>'task_image', ''),
      coalesce((leg->>'task_bonus_points')::int, 0)
    );

    for clue, clue_pos in
      select value, ordinality from jsonb_array_elements(coalesce(leg->'clues', '[]'::jsonb)) with ordinality
    loop
      insert into public.script_clues (id, leg_id, position, text, image)
      values (
        coalesce((clue->>'id')::uuid, gen_random_uuid()),
        lid, clue_pos,
        coalesce(clue->>'text', ''),
        nullif(clue->>'image', '')
      );
    end loop;

    for task, task_pos in
      select value, ordinality from jsonb_array_elements(coalesce(leg->'tasks', '[]'::jsonb)) with ordinality
    loop
      insert into public.script_tasks (id, leg_id, position, kind, timing, scoring, title, body, max_points, time_limit_sec, config)
      values (
        coalesce((task->>'id')::uuid, gen_random_uuid()),
        lid, task_pos,
        coalesce(task->>'kind', 'info'),
        coalesce(task->>'timing', 'on_site'),
        coalesce(task->>'scoring', 'best'),
        coalesce(task->>'title', ''),
        nullif(task->>'body', ''),
        greatest(coalesce((task->>'max_points')::int, 0), 0),
        nullif((task->>'time_limit_sec')::int, 0),
        coalesce(task->'config', '{}'::jsonb)
      );
    end loop;
  end loop;

  return sid;
end;
$$;
