-- Zero-based budgeting: categories in groups, a plan that can differ by month, and an extra amount on the month's last paycheck.

alter table public.budget_categories add column section text check (length(section) <= 40);
alter table public.budget_categories add column kind text not null default 'need' check (kind in ('need', 'want', 'save'));
update public.budget_categories c set section = v.section, kind = v.kind from (values
  ('Rent', 'Housing', 'need'), ('Utilities & phones', 'Housing', 'need'), ('Storage', 'Housing', 'need'),
  ('Groceries & household', 'Food', 'need'), ('Eating out', 'Food', 'want'),
  ('School tuition', 'School', 'need'), ('Insurance', 'Insurance & medical', 'need'),
  ('Subscriptions', 'Everyday', 'want'), ('Amazon', 'Everyday', 'want'), ('Other shopping', 'Everyday', 'want'), ('Gas, personal care, home & misc', 'Everyday', 'need'),
  ('Debt payments', 'Debt & savings', 'save')) v(name, section, kind) where c.name = v.name;

-- What one month does differently. A category without a row uses its usual monthly_target.
-- The row without a category is other money coming in that month, on top of the paychecks.
create table public.month_plans (
  id uuid primary key default gen_random_uuid(),
  month date not null check (extract(day from month) = 1),
  category_id uuid references public.budget_categories (id) on delete cascade,
  amount numeric(12,2) not null check (amount >= 0),
  unique nulls not distinct (month, category_id)
);
create index month_plans_category_idx on public.month_plans (category_id);
alter table public.month_plans enable row level security;
revoke all on public.month_plans from anon, authenticated;
grant select, insert, update, delete on public.month_plans to authenticated;
grant all on public.month_plans to service_role;
create policy member_all on public.month_plans for all to authenticated using ((select public.is_member())) with check ((select public.is_member()));

-- Saves several planned amounts together, for one month or for every month. For one month, no amount means "back to the usual".
create function public.save_plan(p_month date, p_plans jsonb, p_every boolean) returns void language plpgsql set search_path = '' as $$
begin
  if p_every then
    update public.budget_categories c set monthly_target = (p ->> 'amount')::numeric
    from jsonb_array_elements(p_plans) p where c.id = (p ->> 'category_id')::uuid;
  end if;
  delete from public.month_plans m using jsonb_array_elements(p_plans) p
  where m.month = p_month and m.category_id is not distinct from (p ->> 'category_id')::uuid;
  if not p_every then
    insert into public.month_plans (month, category_id, amount)
    select p_month, (p ->> 'category_id')::uuid, (p ->> 'amount')::numeric from jsonb_array_elements(p_plans) p where p ->> 'amount' is not null;
  end if;
end $$;
revoke execute on function public.save_plan(date, jsonb, boolean) from public, anon;
grant execute on function public.save_plan(date, jsonb, boolean) to authenticated, service_role;

-- Part of a paycheck that only comes with the last one of the month, and what it is set aside for.
alter table public.paycheck_splits add column month_end boolean not null default false;
alter table public.paycheck_splits add column category_id uuid references public.budget_categories (id) on delete set null;
create index paycheck_splits_category_idx on public.paycheck_splits (category_id);

create or replace function public.save_paycheck(p_id uuid, p_who text, p_anchor date, p_match text, p_splits jsonb) returns uuid language plpgsql set search_path = '' as $$
declare v_id uuid := p_id; total numeric := (select sum((s ->> 'amount')::numeric) from jsonb_array_elements(p_splits) s where not coalesce((s ->> 'month_end')::boolean, false));
begin
  if total is null then raise exception 'needs at least one account'; end if;
  if p_id is null then
    insert into public.paychecks (who, expected_amount, anchor_date, match_text) values (trim(p_who), total, p_anchor, nullif(trim(p_match), '')) returning id into v_id;
  else
    update public.paychecks set who = trim(p_who), expected_amount = total, anchor_date = p_anchor, match_text = nullif(trim(p_match), '') where id = p_id;
    if not found then raise exception 'paycheck not found'; end if;
    delete from public.paycheck_splits where paycheck_id = p_id;
  end if;
  insert into public.paycheck_splits (paycheck_id, account_id, amount, month_end, category_id)
  select v_id, (s ->> 'account_id')::uuid, (s ->> 'amount')::numeric, coalesce((s ->> 'month_end')::boolean, false), (s ->> 'category_id')::uuid from jsonb_array_elements(p_splits) s;
  return v_id;
end $$;

-- Where each debt started, so the app can show how much of it is gone. The view lists its columns when it is made, so it is made again.
alter table public.debts add column start_balance numeric(12,2) check (start_balance >= 0);
update public.debts set start_balance = balance;
drop view public.debt_balances;
create view public.debt_balances with (security_invoker = true) as
select d.*, greatest(d.balance - coalesce(p.paid, 0), 0) as current_balance, p.last_paid
from public.debts d
left join lateral (
  -- Money that comes back from a returned payment is negative, so it goes back on the balance.
  select sum(t.amount) filter (where t.date > d.balance_as_of) as paid, max(t.date) filter (where t.amount > 0) as last_paid
  from public.transactions t join public.accounts a on a.id = t.account_id
  where public.clean_text(d.match_text) <> '' and a.duplicate_of is null and t.flag = 'Normal' and not t.is_transfer and not t.is_fee
    and (position(' ' || public.clean_text(d.match_text) in ' ' || public.clean_text(t.merchant)) > 0
      or position(' ' || public.clean_text(d.match_text) in ' ' || public.clean_text(t.raw_merchant)) > 0)
) p on true;
revoke all on public.debt_balances from anon, authenticated;
grant select on public.debt_balances to authenticated, service_role;
