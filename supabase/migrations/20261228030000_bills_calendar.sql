-- Bills and paydays calendar: how a bill or paycheck shows up at the bank, so the app can tell when it has been paid.
alter table public.bills add column match_text text check (length(match_text) <= 80);
alter table public.paychecks add column match_text text check (length(match_text) <= 80);

-- Recent bank activity that belongs to a bill (source_id is the bill) or to a paycheck (source_id is the paycheck split).
create view public.schedule_payments with (security_invoker = true) as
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
)
select b.id as source_id, r.date, r.amount, r.periods_covered
from bill b join recent r on r.amount > 0 and (position(' ' || b.pat in r.name_text) > 0 or position(' ' || b.pat in r.bank_text) > 0)
  and (not b.shared or r.account_id = b.account_id)
union all
select p.id, r.date, -r.amount, 1
from pay p join recent r on r.amount < 0 and r.account_id = p.account_id
  and (position(' ' || p.pat in r.name_text) > 0 or position(' ' || p.pat in r.bank_text) > 0);

revoke all on public.schedule_payments from anon, authenticated;
grant select on public.schedule_payments to authenticated, service_role;
