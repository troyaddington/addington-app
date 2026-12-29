-- A bill that is always paid with the month before's money, like rent due on the 1st. Its payments count in the month before the due date, whatever day they clear.
alter table public.bills add column paid_ahead boolean not null default false;
update public.bills b set paid_ahead = true from public.budget_categories c where c.id = b.category_id and c.name = 'Rent' and b.frequency = 'monthly' and b.due_day is not null;

-- The month such a payment counts in. Up to 10 days after a due date it is a late payment for that date; after that it is an early one for the next.
create function public.ahead_month(p_date date, p_due_day int) returns date language sql immutable set search_path = '' as $$
  select (case when m.first + least(p_due_day, extract(day from m.first + interval '1 month - 1 day')::int) - 1 >= p_date - 10
    then m.first - interval '1 month' else m.first end)::date
  from (select date_trunc('month', (p_date - 10)::timestamp)::date as first) m
$$;
revoke execute on function public.ahead_month(date, int) from public, anon;
grant execute on function public.ahead_month(date, int) to authenticated, service_role;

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
  ),
  ahead as (
    select b.category_id, b.due_day, public.clean_text(coalesce(nullif(trim(b.match_text), ''), b.name)) as pat
    from public.bills b where b.active and b.paid_ahead and b.frequency = 'monthly' and b.due_day is not null
  )
  select c.id, c.category_id, round(c.amount / c.periods_covered, 2)
  from counted c join public.transactions t on t.id = c.id
  left join lateral (
    select public.ahead_month(c.date, a.due_day) as month from ahead a
    where a.pat <> '' and a.category_id = c.category_id
      and (position(' ' || a.pat in ' ' || public.clean_text(t.merchant)) > 0 or position(' ' || a.pat in ' ' || public.clean_text(t.raw_merchant)) > 0)
    order by length(a.pat) desc limit 1
  ) e on true
  cross join lateral (select date_trunc('month', coalesce(e.month, c.date)::timestamp) as paid, date_trunc('month', p_month::timestamp) as shown, c.periods_covered * interval '1 month' as span) m
  -- Money in without a category is income, not negative spending. With a category, it is a refund.
  where (c.category_id is not null or c.amount > 0)
    and case when t.covers_ahead then m.shown >= m.paid and m.shown < m.paid + m.span else m.paid >= m.shown and m.paid < m.shown + m.span end
$$;
