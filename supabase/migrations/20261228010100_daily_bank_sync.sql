-- Syncs every bank once a day at 11:00 UTC, early morning in Idaho.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('daily-bank-sync', '0 11 * * *', $$
  select net.http_post(
    url := 'https://tplgfftlyhbnyebwznfp.supabase.co/functions/v1/bank',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', (select cron_secret from public.server_config)),
    body := '{"action":"sync"}'::jsonb,
    timeout_milliseconds := 120000
  );
$$);
