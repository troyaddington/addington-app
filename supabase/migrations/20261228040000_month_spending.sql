-- What counts toward each category in one month. A late charge that covers several months is spread back over them.
create function public.month_charges(p_month date)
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
  from counted c
  -- Money in without a category is income, not negative spending. With a category, it is a refund.
  where (c.category_id is not null or c.amount > 0)
    and date_trunc('month', c.date) >= date_trunc('month', p_month)
    and date_trunc('month', c.date) < date_trunc('month', p_month) + c.periods_covered * interval '1 month'
$$;

create function public.month_spending(p_month date)
returns table (category_id uuid, spent numeric)
language sql stable set search_path = '' as $$
  select m.category_id, sum(m.share) from public.month_charges(p_month) m group by m.category_id
$$;

revoke execute on function public.month_charges(date), public.month_spending(date) from public, anon;
grant execute on function public.month_charges(date), public.month_spending(date) to authenticated, service_role;
