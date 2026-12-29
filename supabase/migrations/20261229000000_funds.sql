-- Funds: money set aside in a savings vault. The bank shows only the moves in and out ("To Rent Vault", "From Rent Vault"), so the balance is worked out from them.
create table public.funds (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 80),
  -- The vault's name at the bank, without the word "vault".
  vault text not null check (length(vault) <= 80 and public.clean_text(vault) <> ''),
  category_id uuid references public.budget_categories (id) on delete set null,
  -- Each month it gets a set amount, what the category's items leave over, or the category's whole plan.
  takes text not null default 'amount' check (takes in ('amount', 'left', 'all')),
  amount numeric(12,2) check (amount >= 0),
  payday text not null default 'every' check (payday in ('every', 'first', 'last')),
  -- What the moves do not show, such as interest. Set when someone types in the real balance.
  adjust numeric(12,2) not null default 0,
  created_at timestamptz not null default now(),
  check (takes <> 'amount' or amount is not null)
);
create index funds_category_idx on public.funds (category_id);
alter table public.funds enable row level security;
revoke all on public.funds from anon, authenticated;
grant select, insert, update, delete on public.funds to authenticated;
grant all on public.funds to service_role;
create policy member_all on public.funds for all to authenticated using ((select public.is_member())) with check ((select public.is_member()));

-- Every move into a vault (positive) or out of it (negative). A move is listed once, in the account at the other end.
create view public.fund_moves with (security_invoker = true) as
select f.id as fund_id, t.id as transaction_id, t.date, t.amount
from public.funds f
join public.transactions t on ' ' || public.clean_text(t.raw_merchant) || ' ' like any (array[
  '% to ' || public.clean_text(f.vault) || ' vault %', '% from ' || public.clean_text(f.vault) || ' vault %'])
join public.accounts a on a.id = t.account_id
where a.duplicate_of is null;

create view public.fund_balances with (security_invoker = true) as
select f.*, f.adjust + coalesce(m.moved, 0) as balance
from public.funds f left join lateral (select sum(amount) as moved from public.fund_moves where fund_id = f.id) m on true;

revoke all on public.fund_moves, public.fund_balances from anon, authenticated;
grant select on public.fund_moves, public.fund_balances to authenticated, service_role;

-- As before, and a removed category's funds move with the rest.
create or replace function public.remove_category(p_id uuid, p_into uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_member() then raise exception 'not a member' using errcode = '42501'; end if;
  if p_into is null or p_id = p_into or not exists (select 1 from public.budget_categories where id = p_into) then raise exception 'choose another category'; end if;
  update public.transactions set category_id = p_into where category_id = p_id;
  update public.merchant_rules set category_id = p_into where category_id = p_id;
  update public.dated_rules set category_id = p_into where category_id = p_id;
  update public.dated_groups set one_off_category = p_into where one_off_category = p_id;
  update public.category_defaults set category_id = p_into where category_id = p_id;
  update public.bills set category_id = p_into where category_id = p_id;
  update public.funds set category_id = p_into where category_id = p_id;
  delete from public.budget_categories where id = p_id;
  if not found then raise exception 'category not found'; end if;
end $$;
