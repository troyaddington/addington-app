-- Debts go down on their own. The balance entered by hand is kept with its date, and later payments are taken off when it is read,
-- so a payment that changes, bounces or is re-sorted never leaves the balance wrong.
alter table public.debts add column match_text text check (length(match_text) <= 80);
alter table public.debts add column balance_as_of date not null default current_date;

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
