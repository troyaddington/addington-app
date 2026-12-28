-- Some companies bill many different things under one name. These rules tell the charges apart by amount and day of the month.
alter table public.transactions
  add column purchase_date date,
  -- What a combined charge is made of: [{"name": ..., "amount": ...}].
  add column parts jsonb,
  -- A split the app thinks is likely, waiting for a yes.
  add column split_idea jsonb,
  -- A yearly charge counts toward the months after it. Otherwise several months means a late charge, counted backward.
  add column covers_ahead boolean not null default false;

create table public.dated_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  pattern text not null check (length(trim(pattern)) > 0),
  one_off_category uuid references public.budget_categories (id) on delete set null
);

create table public.dated_rules (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.dated_groups (id) on delete cascade,
  amount numeric(12,2) not null check (amount > 0),
  -- Without days, every charge of this amount goes to review with the alert below.
  day_from int check (day_from between 1 and 31),
  day_to int check (day_to between 1 and 31),
  -- Only for something billed once a year.
  month int check (month between 1 and 12),
  label text,
  category_id uuid references public.budget_categories (id) on delete set null,
  subscription_id uuid references public.subscriptions (id) on delete set null,
  parts jsonb,
  alert text,
  ends_on date,
  after_alert text,
  watch boolean not null default false,
  check ((day_from is null) = (day_to is null)),
  check (day_from is null or label is not null)
);
create index dated_rules_group_idx on public.dated_rules (group_id);
create index dated_rules_category_idx on public.dated_rules (category_id);
create index dated_rules_subscription_idx on public.dated_rules (subscription_id);
create index dated_groups_category_idx on public.dated_groups (one_off_category);

do $$
declare t text;
begin
  foreach t in array array['dated_groups', 'dated_rules'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('create policy member_all on public.%I for all to authenticated using ((select public.is_member())) with check ((select public.is_member()))', t);
  end loop;
end $$;

-- The billing window in one month. Days 28 to 1 run into the next month, and day 31 means the last day of a shorter one.
create function public.rule_window(p_from int, p_to int, p_month date) returns daterange language sql immutable set search_path = '' as $$
  select daterange(
    (m + (least(p_from, extract(day from m + interval '1 month - 1 day')::int) - 1) * interval '1 day')::date,
    (n + (least(p_to, extract(day from n + interval '1 month - 1 day')::int) - 1) * interval '1 day')::date, '[]')
  from (select date_trunc('month', p_month::timestamp) as m, date_trunc('month', p_month::timestamp) + case when p_to < p_from then interval '1 month' else interval '0' end as n) x
$$;

-- The closest billing window to a day: which month's window it is, and how many days outside it the day falls.
create function public.nearest_window(p_from int, p_to int, p_month int, p_day date) returns table (period date, days_off int)
language sql immutable set search_path = '' as $$
  select x.period, case when p_day < lower(x.w) then lower(x.w) - p_day when p_day >= upper(x.w) then p_day - upper(x.w) + 1 else 0 end
  from (
    select s::date as period, public.rule_window(p_from, p_to, s::date) as w
    from generate_series(date_trunc('month', p_day::timestamp) - interval '1 month', date_trunc('month', p_day::timestamp) + interval '1 month', interval '1 month') s
    where p_month is null or extract(month from s) = p_month
  ) x order by 2, 1 limit 1
$$;

-- Which group a charge belongs to. A rule someone saved for one exact amount wins, so those charges are left out.
create function public.dated_group(p_raw text, p_bank_merchant text, p_amount numeric) returns uuid language sql stable set search_path = '' as $$
  select g.id from public.dated_groups g
  where p_amount > 0
    and (position(' ' || public.clean_text(g.pattern) in ' ' || public.clean_text(p_raw)) > 0 or public.clean_text(p_bank_merchant) = public.clean_text(g.name))
    and not exists (select 1 from public.merchant_rules m where m.amount = p_amount and m.pattern_clean <> '' and position(' ' || m.pattern_clean in ' ' || public.clean_text(p_raw)) > 0)
  order by length(g.pattern) desc, g.id limit 1
$$;

-- Labels every charge that these rules cover. Each rule is used once per billing window, closest dates first. Returns how many changed.
create function public.sort_dated_charges() returns integer language plpgsql set search_path = '' as $$
declare
  c record;
  used text[] := '{}';
  ids uuid[] := '{}';
  rules uuid[] := '{}';
  n integer;
begin
  if not exists (select 1 from public.dated_rules) then return 0; end if;

  for c in
    select t.id as tx, r.id as rule, r.id::text || w.period as slot, t.edited
    from public.transactions t
    join public.accounts a on a.id = t.account_id and a.duplicate_of is null
    join public.dated_rules r on r.group_id = public.dated_group(t.raw_merchant, t.bank_merchant, t.amount) and r.amount = t.amount and r.day_from is not null
    cross join lateral public.nearest_window(r.day_from, r.day_to, r.month, coalesce(t.purchase_date, t.date)) w
    where not t.is_transfer and w.days_off <= 4 and (r.ends_on is null or coalesce(t.purchase_date, t.date) <= r.ends_on)
      -- A charge labeled by hand keeps its label, and still takes up that month.
      and (not t.edited or t.merchant = r.label)
    order by t.edited desc, w.days_off, coalesce(t.purchase_date, t.date), t.id, r.id
  loop
    continue when c.slot = any (used) or c.tx = any (ids);
    used := used || c.slot;
    ids := ids || c.tx;
    rules := rules || c.rule;
  end loop;

  update public.transactions t set merchant = k.merchant, category_id = k.category_id, alert = k.alert, parts = k.parts, split_idea = k.split_idea,
    periods_covered = k.periods, covers_ahead = k.ahead
  from (
    select s.id,
      coalesce(hit.label, g.name || case when review.yes then ' – needs review' else ' – one-off' end) as merchant,
      case when hit.id is not null then hit.category_id when review.yes then coalesce(known.category_id, s.category_id) else g.one_off_category end as category_id,
      case when hit.id is not null then hit.alert when review.yes then coalesce(anyday.alert, known.after, 'Could be ' || pair.names, 'Needs review') end as alert,
      hit.parts, case when hit.id is null then coalesce(anyday.parts, pair.parts) end as split_idea,
      case when hit.month is not null then 12 else 1 end as periods, hit.month is not null as ahead
    from (
      select t2.*, public.dated_group(t2.raw_merchant, t2.bank_merchant, t2.amount) as group_id, coalesce(t2.purchase_date, t2.date) as day
      from public.transactions t2 join public.accounts a on a.id = t2.account_id and a.duplicate_of is null
      where not t2.edited and not t2.is_transfer and t2.amount > 0
    ) s
    join public.dated_groups g on g.id = s.group_id
    left join unnest(ids, rules) m(tx, rule) on m.tx = s.id
    left join public.dated_rules hit on hit.id = m.rule
    left join lateral (select r.* from public.dated_rules r where r.group_id = g.id and r.amount = s.amount and r.day_from is null limit 1) anyday on true
    left join lateral (
      select (array_agg(r.category_id))[1] as category_id, max(r.after_alert) filter (where r.ends_on < s.day) as after, count(*) > 0 as yes
      from public.dated_rules r where r.group_id = g.id and r.amount = s.amount and r.day_from is not null
    ) known on true
    left join lateral (
      -- Two subscriptions that renew close together are sometimes billed as one charge.
      select r1.label || ' + ' || r2.label as names,
        jsonb_build_array(jsonb_build_object('name', r1.label, 'amount', r1.amount), jsonb_build_object('name', r2.label, 'amount', r2.amount)) as parts
      from public.dated_rules r1 join public.dated_rules r2 on r2.group_id = r1.group_id and r1.id < r2.id and r1.label <> r2.label
      cross join lateral public.nearest_window(r1.day_from, r1.day_to, r1.month, s.day) w1
      cross join lateral public.nearest_window(r2.day_from, r2.day_to, r2.month, s.day) w2
      where hit.id is null and anyday.id is null and r1.group_id = g.id and r1.amount + r2.amount = s.amount and r1.parts is null and r2.parts is null
        and r1.watch and r2.watch and w1.days_off <= 7 and w2.days_off <= 7
        and (r1.ends_on is null or s.day <= r1.ends_on) and (r2.ends_on is null or s.day <= r2.ends_on)
        and r1.id::text || w1.period <> all (used) and r2.id::text || w2.period <> all (used)
      order by w1.days_off + w2.days_off limit 1
    ) pair on true
    cross join lateral (select anyday.id is not null or known.yes or pair.names is not null as yes) review
  ) k
  where k.id = t.id and (t.merchant, t.category_id, t.alert, t.parts, t.split_idea, t.periods_covered, t.covers_ahead)
    is distinct from (k.merchant, k.category_id, k.alert, k.parts, k.split_idea, k.periods, k.ahead);
  get diagnostics n = row_count;
  return n;
end $$;

-- Says yes to a suggested split. The charge still counts once.
create function public.accept_split(p_id uuid) returns void language plpgsql set search_path = '' as $$
begin
  update public.transactions t set parts = t.split_idea, split_idea = null, alert = null, edited = true,
    merchant = (select string_agg(p ->> 'name', ' + ') from jsonb_array_elements(t.split_idea) p)
  where t.id = p_id and t.split_idea is not null;
  if not found then raise exception 'nothing to split'; end if;
end $$;

-- Subscriptions that missed their usual window by a week, or seem to have changed price. Clears itself when the charge appears.
create function public.subscription_alerts(p_today date) returns table (name text, kind text, due date, old_amount numeric, new_amount numeric, charge_date date)
language sql stable set search_path = '' as $$
  with due as (
    select r.*, w.win from public.dated_rules r left join public.subscriptions s on s.id = r.subscription_id
    cross join lateral (
      select public.rule_window(r.day_from, r.day_to, m::date) as win
      from generate_series(date_trunc('month', p_today::timestamp) - interval '12 months', date_trunc('month', p_today::timestamp), interval '1 month') m
      where (r.month is null or extract(month from m) = r.month) and upper(public.rule_window(r.day_from, r.day_to, m::date)) <= p_today
      order by m desc limit 1
    ) w
    where r.watch and r.day_from is not null and coalesce(s.status, 'keep') = 'keep' and (r.ends_on is null or lower(w.win) <= r.ends_on)
  ),
  charges as (
    select t.*, coalesce(t.purchase_date, t.date) as day, public.dated_group(t.raw_merchant, t.bank_merchant, t.amount) as group_id
    from public.transactions t join public.accounts a on a.id = t.account_id
    where a.duplicate_of is null and not t.is_transfer and t.amount > 0 and t.date >= p_today - 800
  )
  select d.label, case when p.id is null then 'missed' else 'price' end, lower(d.win), d.amount, p.amount, p.day
  from due d
  left join lateral (
    select c.* from charges c
    where c.group_id = d.group_id and not c.edited and c.amount <> d.amount and c.amount between d.amount * 0.6 and d.amount * 1.6
      and c.day between lower(d.win) - 4 and upper(d.win) + 3
      and not exists (select 1 from public.dated_rules k where k.group_id = d.group_id and k.amount = c.amount)
    order by abs(c.amount - d.amount), c.day limit 1
  ) p on true
  where exists (select 1 from charges c where c.merchant = d.label or c.parts @> jsonb_build_array(jsonb_build_object('name', d.label)))
    and not exists (select 1 from charges c where (c.merchant = d.label or c.parts @> jsonb_build_array(jsonb_build_object('name', d.label)))
      and c.day between lower(d.win) - 7 and p_today)
    and (p.id is not null or p_today >= upper(d.win) - 1 + 7)
$$;

-- Same as before, but leaves charges with dated rules to the function above.
create or replace function public.resort_transactions(p_pattern text default null) returns integer language plpgsql set search_path = '' as $$
declare n integer;
begin
  update public.transactions t set merchant = k.merchant, category_id = k.category_id, flag = k.flag, is_transfer = k.is_transfer,
    is_venmo = k.is_venmo, is_fee = k.is_fee, alert = k.alert, parts = null, split_idea = null
  from public.transactions s cross join lateral public.classify(s.raw_merchant, s.amount, s.plaid_category, s.bank_merchant) k
  where s.id = t.id and not s.edited
    and (p_pattern is null or position(' ' || public.clean_text(p_pattern) in ' ' || public.clean_text(s.raw_merchant)) > 0)
    and (k.is_transfer or public.dated_group(s.raw_merchant, s.bank_merchant, s.amount) is null)
    and (t.merchant, t.category_id, t.flag, t.is_transfer, t.is_venmo, t.is_fee, t.alert)
      is distinct from (k.merchant, k.category_id, k.flag, k.is_transfer, k.is_venmo, k.is_fee, k.alert);
  get diagnostics n = row_count;
  return n + public.sort_dated_charges();
end $$;

-- A renamed charge is no longer the split it was.
create function public.clear_split() returns trigger language plpgsql set search_path = '' as $$
begin
  new.parts := null; new.split_idea := null;
  return new;
end $$;
create trigger transactions_clear_split before update on public.transactions for each row
  when (new.edited and new.merchant is distinct from old.merchant and new.parts is not distinct from old.parts and new.split_idea is not distinct from old.split_idea)
  execute function public.clear_split();

create or replace function public.month_charges(p_month date)
returns table (transaction_id uuid, category_id uuid, share numeric)
language sql stable set search_path = '' as $$
  with counted as (
    select h.id, h.category_id, h.date, h.amount, h.periods_covered from public.household_transactions h
    union all
    -- Business charges are shown on their own and never added to household totals.
    select t.id, t.category_id, t.date, t.amount, t.periods_covered
    from public.transactions t join public.accounts a on a.id = t.account_id join public.budget_categories c on c.id = t.category_id
    where c.is_business and a.duplicate_of is null and t.flag = 'Normal' and not t.is_transfer and not t.is_venmo
  )
  select c.id, c.category_id, round(c.amount / c.periods_covered, 2)
  from counted c join public.transactions t on t.id = c.id
  cross join lateral (select date_trunc('month', c.date::timestamp) as paid, date_trunc('month', p_month::timestamp) as shown, c.periods_covered * interval '1 month' as span) m
  -- Money in without a category is income, not negative spending. With a category, it is a refund.
  where (c.category_id is not null or c.amount > 0)
    and case when t.covers_ahead then m.shown >= m.paid and m.shown < m.paid + m.span else m.paid >= m.shown and m.paid < m.shown + m.span end
$$;

-- Same sync as before, now keeping the purchase date and sorting dated charges.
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
    x(id text, pending_id text, account_id text, date date, amount numeric, raw text, merchant text, category text, pending boolean, purchase_date date)
  loop
    -- A pending charge gets a new id when it posts. Keep the same row so hand-made fixes survive.
    if t.pending_id is not null and not exists (select 1 from public.transactions where plaid_transaction_id = t.id) then
      update public.transactions set plaid_transaction_id = t.id where plaid_transaction_id = t.pending_id;
    end if;

    insert into public.transactions as cur (plaid_transaction_id, account_id, date, amount, raw_merchant, bank_merchant, plaid_category, pending, purchase_date,
      merchant, category_id, flag, is_transfer, is_venmo, is_fee, alert)
    select t.id, a.id, t.date, t.amount, t.raw, t.merchant, t.category, t.pending, t.purchase_date,
      k.merchant, k.category_id, k.flag, k.is_transfer, k.is_venmo, k.is_fee, k.alert
    from public.accounts a cross join lateral public.classify(t.raw, t.amount, t.category, t.merchant) k
    where a.plaid_account_id = t.account_id and a.plaid_item_id = p_item
    on conflict (plaid_transaction_id) do update set
      date = excluded.date, amount = excluded.amount, raw_merchant = excluded.raw_merchant, bank_merchant = excluded.bank_merchant,
      plaid_category = excluded.plaid_category, pending = excluded.pending, purchase_date = coalesce(excluded.purchase_date, cur.purchase_date),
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
  perform public.sort_dated_charges();
  update public.plaid_items set sync_cursor = nullif(p_cursor, ''), last_synced_at = now(), last_error = null where id = p_item;
end $$;

revoke execute on function public.rule_window(int, int, date), public.nearest_window(int, int, int, date), public.dated_group(text, text, numeric), public.clear_split(),
  public.sort_dated_charges(), public.accept_split(uuid), public.subscription_alerts(date) from public, anon;
grant execute on function public.rule_window(int, int, date), public.nearest_window(int, int, int, date), public.dated_group(text, text, numeric),
  public.sort_dated_charges(), public.accept_split(uuid), public.subscription_alerts(date) to authenticated, service_role;
