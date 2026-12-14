-- Every minute: send leg-time warnings (10 minutes left) and time-is-up notices.
create extension if not exists pg_cron;
select cron.schedule('leg-deadline-push', '* * * * *', $$select private.leg_deadline_push()$$);
