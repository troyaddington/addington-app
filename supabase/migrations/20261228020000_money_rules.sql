-- Money rules: decides each transaction's name, category, and whether it counts, and remembers the family's fixes.

-- Banks punctuate the same merchant differently ("APPLE.COM/BILL", "APPLE COM BILL"), so only letters and digits are compared.
create function public.clean_text(t text) returns text language sql immutable set search_path = '' as $$
  select trim(regexp_replace(lower(coalesce(t, '')), '[^a-z0-9]+', ' ', 'g'))
$$;

alter table public.merchant_rules add column pattern_clean text generated always as (public.clean_text(pattern)) stored;

-- The bank's own name for the merchant, kept so a rename can be undone.
alter table public.transactions add column bank_merchant text;
update public.transactions set bank_merchant = merchant;

-- Where a charge goes when no rule matches. The longest matching Plaid category wins.
create table public.category_defaults (
  plaid_prefix text primary key,
  category_id uuid not null references public.budget_categories (id) on delete cascade
);
create index category_defaults_category_idx on public.category_defaults (category_id);
alter table public.category_defaults enable row level security;
revoke all on public.category_defaults from anon, authenticated;
grant select on public.category_defaults to authenticated;
grant all on public.category_defaults to service_role;
create policy members_read on public.category_defaults for select to authenticated using ((select public.is_member()));

insert into public.category_defaults (plaid_prefix, category_id)
select v.prefix, c.id from (values
  ('FOOD_AND_DRINK', 'Eating out'),
  ('FOOD_AND_DRINK_GROCERIES', 'Groceries & household'),
  ('GENERAL_MERCHANDISE', 'Other shopping'),
  ('GENERAL_MERCHANDISE_SUPERSTORES', 'Groceries & household'),
  ('GENERAL_MERCHANDISE_DISCOUNT_STORES', 'Groceries & household'),
  ('GENERAL_MERCHANDISE_CONVENIENCE_STORES', 'Groceries & household'),
  ('ENTERTAINMENT', 'Other shopping'),
  ('ENTERTAINMENT_TV_AND_MOVIES', 'Subscriptions'),
  ('ENTERTAINMENT_MUSIC_AND_AUDIO', 'Subscriptions'),
  ('GENERAL_SERVICES', 'Gas, personal care, home & misc'),
  ('GENERAL_SERVICES_INSURANCE', 'Insurance'),
  ('GENERAL_SERVICES_STORAGE', 'Storage'),
  ('GENERAL_SERVICES_EDUCATION', 'School tuition'),
  ('RENT_AND_UTILITIES', 'Utilities & phones'),
  ('RENT_AND_UTILITIES_RENT', 'Rent'),
  ('HOME_IMPROVEMENT', 'Gas, personal care, home & misc'),
  ('MEDICAL', 'Gas, personal care, home & misc'),
  ('PERSONAL_CARE', 'Gas, personal care, home & misc'),
  ('TRANSPORTATION', 'Gas, personal care, home & misc'),
  ('TRAVEL', 'Gas, personal care, home & misc'),
  ('GOVERNMENT_AND_NON_PROFIT', 'Gas, personal care, home & misc'),
  ('BANK_FEES', 'Gas, personal care, home & misc')
) v(prefix, name) join public.budget_categories c on c.name = v.name;

-- The one place that sorts a transaction. An exact-amount rule wins, then the longest pattern, then the bank's own category.
create function public.classify(p_raw text, p_amount numeric, p_category text, p_bank_merchant text)
returns table (merchant text, category_id uuid, flag text, is_transfer boolean, is_venmo boolean, is_fee boolean, alert text)
language sql stable set search_path = '' as $$
  with raw as (select ' ' || public.clean_text(p_raw) as t),
  rule as (
    select m.* from public.merchant_rules m, raw
    where m.pattern_clean <> '' and position(' ' || m.pattern_clean in raw.t) > 0 and (m.amount is null or m.amount = abs(p_amount))
    order by (m.amount is not null) desc, length(m.pattern_clean) desc, m.id limit 1
  ),
  facts as (
    select
      -- Money moved between accounts, and pay advances that are paid back, are neither spending nor income.
      coalesce((select r.is_transfer from rule r),
        p_category ~ '^TRANSFER_(IN|OUT)_(ACCOUNT_TRANSFER|SAVINGS|INVESTMENT_AND_RETIREMENT_FUNDS)$' or p_category in ('LOAN_DISBURSEMENTS_EWA', 'LOAN_PAYMENTS_EWA'), false) as transfer,
      p_amount > 0 and (raw.t ~ ' (late|retry|returned|overdraft|nsf) (fee|pymt|payment|charge)' or coalesce(p_category in
        ('BANK_FEES_OVERDRAFT_FEES', 'BANK_FEES_INSUFFICIENT_FUNDS', 'BANK_FEES_LATE_FEES'), false)) as failed
    from raw
  )
  select coalesce(r.display_name, p_bank_merchant),
    case when f.transfer then null when r.category_id is not null then r.category_id when coalesce(r.is_venmo, false) then null else
      (select d.category_id from public.category_defaults d where starts_with(p_category, d.plaid_prefix) order by length(d.plaid_prefix) desc limit 1) end,
    coalesce(r.flag, 'Normal'), f.transfer, coalesce(r.is_venmo, false),
    coalesce(r.is_fee, false) or f.failed,
    coalesce(r.alert, case when f.failed then 'Late or failed-payment fee' end)
  from facts f left join rule r on true
$$;

-- Sorts existing transactions again, leaving anything fixed by hand alone. With a pattern, only that merchant's.
create function public.resort_transactions(p_pattern text default null) returns integer language plpgsql set search_path = '' as $$
declare n integer;
begin
  update public.transactions t set merchant = k.merchant, category_id = k.category_id, flag = k.flag, is_transfer = k.is_transfer,
    is_venmo = k.is_venmo, is_fee = k.is_fee, alert = k.alert
  from public.transactions s cross join lateral public.classify(s.raw_merchant, s.amount, s.plaid_category, s.bank_merchant) k
  where s.id = t.id and not s.edited
    and (p_pattern is null or position(' ' || public.clean_text(p_pattern) in ' ' || public.clean_text(s.raw_merchant)) > 0)
    and (t.merchant, t.category_id, t.flag, t.is_transfer, t.is_venmo, t.is_fee, t.alert)
      is distinct from (k.merchant, k.category_id, k.flag, k.is_transfer, k.is_venmo, k.is_fee, k.alert);
  get diagnostics n = row_count;
  return n;
end $$;

-- Saves a fix to one transaction. p_remember: 'no', 'merchant' (every charge from them) or 'amount' (only charges of this amount).
-- Returns how many other transactions changed with it.
create function public.save_fix(p_id uuid, p_merchant text, p_category uuid, p_transfer boolean, p_periods integer, p_note text, p_remember text)
returns integer language plpgsql set search_path = '' as $$
declare
  t public.transactions;
  old public.merchant_rules;
  pat text;
begin
  if p_remember is null or p_remember not in ('no', 'merchant', 'amount') then raise exception 'bad remember value'; end if;
  update public.transactions set merchant = coalesce(nullif(trim(p_merchant), ''), bank_merchant), category_id = case when p_transfer then null else p_category end,
    is_transfer = p_transfer, periods_covered = p_periods, note = nullif(trim(p_note), ''), alert = null, edited = true
  where id = p_id returning * into t;
  if not found then raise exception 'transaction not found'; end if;
  if p_remember = 'no' then return 0; end if;

  -- Use the bank's name for the merchant if it is in the bank's text. A Venmo payment is known by the person instead.
  pat := public.clean_text(t.bank_merchant);
  if t.is_venmo or length(pat) < 3 or position(' ' || pat in ' ' || public.clean_text(t.raw_merchant)) = 0 then
    -- Otherwise the words before the first long number, which is usually a reference that changes every time.
    pat := trim(regexp_replace(public.clean_text(split_part(t.raw_merchant, ' | ', 1)), '(^| )[a-z]*[0-9]{3,}.*$', ''));
    if length(pat) < 3 then pat := public.clean_text(t.raw_merchant); end if;
  end if;
  -- A longer rule already covers this merchant, so change that one. A shorter pattern would lose to it.
  select * into old from public.merchant_rules m
  where m.amount is null and m.pattern_clean <> '' and length(m.pattern_clean) >= length(pat)
    and position(' ' || m.pattern_clean in ' ' || public.clean_text(t.raw_merchant)) > 0
  order by length(m.pattern_clean) desc, m.id limit 1;

  if p_remember = 'merchant' and old.id is not null then
    update public.merchant_rules set display_name = t.merchant, category_id = t.category_id, is_transfer = t.is_transfer where id = old.id;
    pat := old.pattern;
  else
    pat := coalesce(old.pattern, pat);
    insert into public.merchant_rules (pattern, amount, display_name, category_id, is_transfer, is_venmo, is_fee)
    values (pat, case when p_remember = 'amount' then abs(t.amount) end, t.merchant, t.category_id, t.is_transfer, t.is_venmo, t.is_fee)
    on conflict (pattern, amount) do update set display_name = excluded.display_name, category_id = excluded.category_id,
      is_transfer = excluded.is_transfer, alert = null;
  end if;
  return public.resort_transactions(pat);
end $$;

-- Ties a purchase to the money that paid for it. Neither one counts as the family's spending or income.
create function public.link_reimbursement(p_purchase uuid, p_deposit uuid) returns void language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.transactions where id = p_purchase and amount > 0)
    or not exists (select 1 from public.transactions where id = p_deposit and amount < 0) then raise exception 'needs a purchase and money in'; end if;
  insert into public.reimbursement_links (purchase_id, deposit_id) values (p_purchase, p_deposit) on conflict do nothing;
  update public.transactions set flag = 'Reimbursed', edited = true where id in (p_purchase, p_deposit) and flag = 'Normal';
end $$;

-- Undoes a link. The money in counts again unless it also paid for something else.
create function public.unlink_reimbursement(p_purchase uuid, p_deposit uuid) returns void language plpgsql set search_path = '' as $$
begin
  delete from public.reimbursement_links where purchase_id = p_purchase and deposit_id = p_deposit;
  if found then
    update public.transactions set flag = 'Normal' where id = p_deposit and flag = 'Reimbursed'
      and not exists (select 1 from public.reimbursement_links where deposit_id = p_deposit);
  end if;
end $$;

-- Same sync as before, now sorting through classify().
create or replace function public.apply_bank_sync(p_item uuid, p_accounts jsonb, p_transactions jsonb, p_removed text[], p_cursor text)
returns void language plpgsql set search_path = '' as $$
declare
  item public.plaid_items;
  t record;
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

    insert into public.transactions as cur (plaid_transaction_id, account_id, date, amount, raw_merchant, bank_merchant, plaid_category, pending,
      merchant, category_id, flag, is_transfer, is_venmo, is_fee, alert)
    select t.id, a.id, t.date, t.amount, t.raw, t.merchant, t.category, t.pending,
      k.merchant, k.category_id, k.flag, k.is_transfer, k.is_venmo, k.is_fee, k.alert
    from public.accounts a cross join lateral public.classify(t.raw, t.amount, t.category, t.merchant) k
    where a.plaid_account_id = t.account_id and a.plaid_item_id = p_item
    on conflict (plaid_transaction_id) do update set
      date = excluded.date, amount = excluded.amount, raw_merchant = excluded.raw_merchant, bank_merchant = excluded.bank_merchant,
      plaid_category = excluded.plaid_category, pending = excluded.pending,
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

revoke execute on function public.clean_text(text), public.classify(text, numeric, text, text), public.resort_transactions(text),
  public.save_fix(uuid, text, uuid, boolean, integer, text, text), public.link_reimbursement(uuid, uuid), public.unlink_reimbursement(uuid, uuid) from public, anon;
grant execute on function public.clean_text(text), public.classify(text, numeric, text, text), public.resort_transactions(text),
  public.save_fix(uuid, text, uuid, boolean, integer, text, text), public.link_reimbursement(uuid, uuid), public.unlink_reimbursement(uuid, uuid) to authenticated, service_role;

-- Sort everything already loaded.
select public.resort_transactions();
