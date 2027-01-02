-- A bill payment that the bank sent back is not a payment. The same view as before, with the day the money came back, so the app can show the bill as still owed.
create or replace view public.schedule_payments with (security_invoker = true) as
with recent as (
  select t.id, t.account_id, t.date, t.amount, t.periods_covered,
    ' ' || public.clean_text(t.merchant) as name_text, ' ' || public.clean_text(t.raw_merchant) as bank_text
  from public.transactions t join public.accounts a on a.id = t.account_id
  where a.duplicate_of is null and not t.is_transfer and t.flag = 'Normal' and t.date >= current_date - 75
),
bill as (
  select b.id, b.account_id, public.clean_text(b.match_text) as pat,
    -- Two bills to the same company are told apart by the account each one pulls from.
    count(*) over (partition by public.clean_text(b.match_text)) > 1 as shared
  from public.bills b where b.active and public.clean_text(b.match_text) <> ''
),
pay as (
  select s.id, s.account_id, public.clean_text(p.match_text) as pat
  from public.paycheck_splits s join public.paychecks p on p.id = s.paycheck_id where public.clean_text(p.match_text) <> ''
),
sub as (
  select s.id, s.price, public.clean_text(regexp_replace(coalesce(s.match_text, s.name), '\([^)]*\)', '', 'g')) as pat
  from public.subscriptions s where s.status = 'keep' and (s.can_wait_days > 0 or s.pushed <> '{}') and s.price > 0
),
paid as (
  select b.id as source_id, r.id, r.account_id, r.date, r.amount, r.periods_covered
  from bill b join recent r on r.amount > 0 and (position(' ' || b.pat in r.name_text) > 0 or position(' ' || b.pat in r.bank_text) > 0)
    and (not b.shared or r.account_id = b.account_id)
),
back as (
  select b.id as source_id, r.id, r.account_id, r.date, r.amount
  from bill b join recent r on r.amount < 0 and (position(' ' || b.pat in r.name_text) > 0 or position(' ' || b.pat in r.bank_text) > 0)
    and (not b.shared or r.account_id = b.account_id)
)
select m.source_id, m.date, m.amount, m.periods_covered,
  -- The latest payment still standing when the money came back is the one that was returned, so a retry after that still counts.
  (select min(x.date) from back x where x.source_id = m.source_id and x.account_id = m.account_id and x.amount = -m.amount and x.date between m.date and m.date + 30
    and (select count(*) from paid p where p.source_id = m.source_id and p.account_id = m.account_id and p.amount = m.amount and p.date <= x.date and (p.date, p.id) > (m.date, m.id))
      < (select count(*) from back y where y.source_id = m.source_id and y.account_id = m.account_id and y.amount = x.amount and (y.date, y.id) <= (x.date, x.id) and y.date >= m.date)) as returned_on
from paid m
union all
select p.id, r.date, -r.amount, 1, null
from pay p join recent r on r.amount < 0 and r.account_id = p.account_id
  and (position(' ' || p.pat in r.name_text) > 0 or position(' ' || p.pat in r.bank_text) > 0)
union all
-- Only near the usual price, so other purchases from the same company do not count as the subscription.
select s.id, r.date, r.amount, r.periods_covered, null
from sub s join recent r on s.pat <> '' and abs(r.amount - s.price) <= s.price / 2 and (position(' ' || s.pat in r.name_text) > 0 or position(' ' || s.pat in r.bank_text) > 0);
