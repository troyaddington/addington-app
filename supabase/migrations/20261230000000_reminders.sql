-- Phone reminders to move money before bills pull, and due dates learned from the charges themselves.

-- The charge a due date was learned from, and the day someone last typed one in. Only charges after that day can change it.
alter table public.bills add column due_learned date, add column due_set_on date;
alter table public.subscriptions add column due_learned date, add column due_set_on date;

-- Phones that asked for reminders. Only the server function reads or writes these two tables.
create table public.push_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.members (user_id) on delete cascade,
  endpoint text not null unique check (length(endpoint) <= 1000),
  p256dh text not null check (length(p256dh) <= 200),
  auth text not null check (length(auth) <= 100),
  created_at timestamptz not null default now()
);
-- What was already sent, so the same reminder never comes twice.
create table public.reminders_sent (
  key text primary key,
  sent_at timestamptz not null default now()
);
alter table public.push_devices enable row level security;
alter table public.reminders_sent enable row level security;
revoke all on public.push_devices, public.reminders_sent from anon, authenticated;
grant all on public.push_devices, public.reminders_sent to service_role;

-- The keys that prove a notification came from this app. The function makes them the first time it runs.
alter table public.server_config add column push_public text, add column push_private text;
grant update (push_public, push_private) on public.server_config to service_role;

-- Balances that come free with each sync. They never replace a live one from the last 6 hours.
create function public.save_synced_balances(p_item uuid, p_balances jsonb)
returns void language sql set search_path = '' as $$
  update public.accounts a set balance_available = b.available, balance_current = b.current, balance_at = now()
  from jsonb_to_recordset(p_balances) b(account_id text, available numeric, current numeric)
  where a.plaid_account_id = b.account_id and a.plaid_item_id = p_item and (a.balance_at is null or a.balance_at < now() - interval '6 hours')
$$;
revoke execute on function public.save_synced_balances(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_synced_balances(uuid, jsonb) to service_role;

-- Every morning at 15:00 UTC (8 or 9 in Idaho), after the daily bank sync.
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.schedule('daily-reminders', '0 15 * * *', $$
  select net.http_post(
    url := 'https://tplgfftlyhbnyebwznfp.supabase.co/functions/v1/reminders',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', (select cron_secret from public.server_config)),
    body := '{"action":"run"}'::jsonb,
    timeout_milliseconds := 120000
  );
$$);
