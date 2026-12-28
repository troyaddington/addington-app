-- Bank connection: what the server function needs to store links, accounts and transactions.

alter table public.plaid_items
  add column env text not null default 'sandbox' check (env in ('sandbox', 'production')),
  -- Whose login this is. New accounts under it start with this owner.
  add column owner text,
  add column balances_at timestamptz;

alter table public.accounts
  add column institution_id text,
  add column plaid_persistent_id text,
  -- Duplicates are looked for once, when an account first appears. After that, the family's choice stands.
  add column duplicate_checked boolean not null default false;

alter table public.transactions add column plaid_category text;

-- Lets the daily job prove itself to the server function. Generated here and readable only by the server.
create table public.server_config (
  only_row boolean primary key default true check (only_row),
  cron_secret text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
);
insert into public.server_config default values;
alter table public.server_config enable row level security;
revoke all on public.server_config from anon, authenticated;
grant select on public.server_config to service_role;

-- Saves one bank's accounts and transaction changes, and its place in the feed, all together or not at all.
create function public.apply_bank_sync(p_item uuid, p_accounts jsonb, p_transactions jsonb, p_removed text[], p_cursor text)
returns void language plpgsql set search_path = '' as $$
declare
  item public.plaid_items;
  t record;
  r public.merchant_rules;
begin
  select * into strict item from public.plaid_items where id = p_item for update;

  insert into public.accounts (plaid_item_id, plaid_account_id, plaid_persistent_id, institution, institution_id, name, last4, type, owner)
  select p_item, a.account_id, a.persistent_id, coalesce(item.institution_name, 'Bank'), item.institution_id, a.name, a.last4, a.type, item.owner
  from jsonb_to_recordset(p_accounts) a(account_id text, persistent_id text, name text, last4 text, type text)
  on conflict (plaid_account_id) do update set name = excluded.name, last4 = excluded.last4, type = excluded.type;

  -- The same account seen through a second login at the same bank is stored but not counted.
  update public.accounts a set duplicate_checked = true, duplicate_of = (
    select o.id from public.accounts o
    where o.plaid_item_id is distinct from a.plaid_item_id and o.duplicate_of is null and o.institution_id = a.institution_id
      and (o.plaid_persistent_id = a.plaid_persistent_id or (o.last4 = a.last4 and o.type is not distinct from a.type))
    order by o.created_at limit 1)
  where a.plaid_item_id = p_item and not a.duplicate_checked;

  for t in select * from jsonb_to_recordset(p_transactions)
    x(id text, pending_id text, account_id text, date date, amount numeric, raw text, merchant text, category text, pending boolean)
  loop
    -- A pending charge gets a new id when it posts. Keep the same row so hand-made fixes survive.
    if t.pending_id is not null and not exists (select 1 from public.transactions where plaid_transaction_id = t.id) then
      update public.transactions set plaid_transaction_id = t.id where plaid_transaction_id = t.pending_id;
    end if;

    -- An exact-amount rule wins, then the longest pattern.
    select * into r from public.merchant_rules m
    where position(lower(m.pattern) in lower(t.raw)) > 0 and (m.amount is null or m.amount = abs(t.amount))
    order by (m.amount is not null) desc, length(m.pattern) desc limit 1;

    insert into public.transactions as cur (plaid_transaction_id, account_id, date, amount, raw_merchant, merchant, plaid_category, pending,
      category_id, flag, is_transfer, is_venmo, is_fee, alert)
    select t.id, a.id, t.date, t.amount, t.raw, coalesce(r.display_name, t.merchant), t.category, t.pending,
      r.category_id, coalesce(r.flag, 'Normal'), coalesce(r.is_transfer, false), coalesce(r.is_venmo, false), coalesce(r.is_fee, false), r.alert
    from public.accounts a where a.plaid_account_id = t.account_id and a.plaid_item_id = p_item
    on conflict (plaid_transaction_id) do update set
      date = excluded.date, amount = excluded.amount, raw_merchant = excluded.raw_merchant, plaid_category = excluded.plaid_category, pending = excluded.pending,
      merchant = case when cur.edited then cur.merchant else excluded.merchant end,
      category_id = case when cur.edited then cur.category_id else excluded.category_id end,
      flag = case when cur.edited then cur.flag else excluded.flag end,
      is_transfer = case when cur.edited then cur.is_transfer else excluded.is_transfer end,
      is_venmo = case when cur.edited then cur.is_venmo else excluded.is_venmo end,
      is_fee = case when cur.edited then cur.is_fee else excluded.is_fee end,
      alert = case when cur.edited then cur.alert else excluded.alert end;
    if not found then raise exception 'transaction for an unknown account'; end if;
  end loop;

  delete from public.transactions where plaid_transaction_id = any (p_removed);
  update public.plaid_items set sync_cursor = nullif(p_cursor, ''), last_synced_at = now(), last_error = null where id = p_item;
end $$;

create function public.apply_bank_balances(p_item uuid, p_balances jsonb)
returns void language sql set search_path = '' as $$
  update public.accounts a set balance_available = b.available, balance_current = b.current, balance_at = now()
  from jsonb_to_recordset(p_balances) b(account_id text, available numeric, current numeric)
  where a.plaid_account_id = b.account_id and a.plaid_item_id = p_item;
  update public.plaid_items set balances_at = now() where id = p_item;
$$;

revoke execute on function public.apply_bank_sync(uuid, jsonb, jsonb, text[], text), public.apply_bank_balances(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.apply_bank_sync(uuid, jsonb, jsonb, text[], text), public.apply_bank_balances(uuid, jsonb) to service_role;
