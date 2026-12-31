-- Bills pushed off to a later payday. For each due date, the days it was pushed to, in order: {"2027-01-08": ["2027-01-13"]}. The last one is when it will be paid.
alter table public.bills add column pushed jsonb not null default '{}' check (jsonb_typeof(pushed) = 'object');
alter table public.subscriptions add column pushed jsonb not null default '{}' check (jsonb_typeof(pushed) = 'object');

-- The same view as before, except that a subscription's payments are also seen once it has been pushed off.
create or replace view public.schedule_payments with (security_invoker = true) as
with recent as (
  select t.account_id, t.date, t.amount, t.periods_covered,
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
)
select b.id as source_id, r.date, r.amount, r.periods_covered
from bill b join recent r on r.amount > 0 and (position(' ' || b.pat in r.name_text) > 0 or position(' ' || b.pat in r.bank_text) > 0)
  and (not b.shared or r.account_id = b.account_id)
union all
select p.id, r.date, -r.amount, 1
from pay p join recent r on r.amount < 0 and r.account_id = p.account_id
  and (position(' ' || p.pat in r.name_text) > 0 or position(' ' || p.pat in r.bank_text) > 0)
union all
-- Only near the usual price, so other purchases from the same company do not count as the subscription.
select s.id, r.date, r.amount, r.periods_covered
from sub s join recent r on s.pat <> '' and abs(r.amount - s.price) <= s.price / 2 and (position(' ' || s.pat in r.name_text) > 0 or position(' ' || s.pat in r.bank_text) > 0);
