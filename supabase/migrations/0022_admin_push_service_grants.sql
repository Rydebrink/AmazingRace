-- The push function (service role) reads the game master's devices and the admins list.
grant select, delete on public.admin_push_subscriptions to service_role;
grant select on public.admins to service_role;
