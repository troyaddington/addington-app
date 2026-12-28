-- Budget section: tables, access rules and the view that decides what counts.
-- This repository is public. Keep family names, merchants, amounts and accounts out of it;
-- starting data is loaded straight into the database.

-- Who may see the budget. Having a login is not enough: the user must also be listed here.
create table public.members (
  user_id uuid primary key references auth.users (id) on delete cascade,
  name text not null
);

-- security definer so the policies below can check membership without recursing into this table's own policy.
create function public.is_member() returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.members where user_id = (select auth.uid())) $$;

-- One row per bank login. Server-side only: the app has no access to this table at all.
create table public.plaid_items (
  id uuid primary key default gen_random_uuid(),
  item_id text not null unique,
  institution_id text,
  institution_name text,
  access_token_encrypted text not null,
  sync_cursor text,
  last_synced_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);

create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  plaid_item_id uuid references public.plaid_items (id) on delete set null,
  plaid_account_id text unique,
  institution text not null,
  name text not null,
  last4 text check (last4 ~ '^[0-9A-Za-z]{1,4}$'),
  type text,
  -- A family member's name, 'joint' or 'business'. Business accounts stay out of household totals.
  owner text,
  balance_available numeric(12,2),
  balance_current numeric(12,2),
  balance_at timestamptz,
  -- Set when the same account also appears under another login. Only the original is counted.
  duplicate_of uuid references public.accounts (id) on delete set null check (duplicate_of <> id),
  created_at timestamptz not null default now()
);

create table public.budget_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  monthly_target numeric(12,2) check (monthly_target >= 0),
  is_business boolean not null default false,
  sort_order int not null default 0
);

create table public.merchant_rules (
  id uuid primary key default gen_random_uuid(),
  pattern text not null check (length(trim(pattern)) > 0),
  -- Optional: match one exact amount, for merchants that bill many things under one name.
  amount numeric(12,2),
  category_id uuid references public.budget_categories (id) on delete set null,
  display_name text,
  flag text check (flag in ('Normal', 'Reimbursed', 'Not my money')),
  is_transfer boolean not null default false,
  is_venmo boolean not null default false,
  is_fee boolean not null default false,
  alert text,
  created_at timestamptz not null default now(),
  unique nulls not distinct (pattern, amount)
);

create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  plaid_transaction_id text unique,
  account_id uuid not null references public.accounts (id) on delete cascade,
  date date not null,
  -- Same sign as Plaid: positive is money out, negative is money in.
  amount numeric(12,2) not null,
  raw_merchant text not null default '',
  merchant text,
  category_id uuid references public.budget_categories (id) on delete set null,
  flag text not null default 'Normal' check (flag in ('Normal', 'Reimbursed', 'Not my money')),
  is_transfer boolean not null default false,
  is_venmo boolean not null default false,
  is_fee boolean not null default false,
  alert text,
  note text,
  pending boolean not null default false,
  -- A late payment can cover more than one month.
  periods_covered int not null default 1 check (periods_covered between 1 and 24),
  -- True once someone fixes it by hand, so a later sync or rule leaves it alone.
  edited boolean not null default false,
  created_at timestamptz not null default now()
);
create index transactions_date_idx on public.transactions (date desc);
create index transactions_account_idx on public.transactions (account_id);
create index transactions_category_idx on public.transactions (category_id);

-- Ties a purchase to the money someone sent to pay for it.
create table public.reimbursement_links (
  purchase_id uuid not null references public.transactions (id) on delete cascade,
  deposit_id uuid not null references public.transactions (id) on delete cascade,
  primary key (purchase_id, deposit_id),
  check (purchase_id <> deposit_id)
);
create index reimbursement_links_deposit_idx on public.reimbursement_links (deposit_id);

create table public.bills (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  amount numeric(12,2) check (amount >= 0),
  frequency text not null default 'monthly' check (frequency in ('monthly', 'every 2 weeks', 'yearly')),
  due_day int check (due_day between 1 and 31),
  -- A known due date, needed for every-2-weeks and yearly bills.
  anchor_date date,
  account_id uuid references public.accounts (id) on delete set null,
  type text not null default 'bill' check (type in ('bill', 'debt payment')),
  category_id uuid references public.budget_categories (id) on delete set null,
  active boolean not null default true
);

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  price numeric(12,2) check (price >= 0),
  frequency text not null default 'monthly' check (frequency in ('monthly', 'yearly')),
  billing_service text not null default 'direct' check (billing_service in ('direct', 'Apple', 'Amazon', 'other')),
  whose text,
  renewal_date date,
  status text not null default 'keep' check (status in ('keep', 'cancelled', 'ends on date')),
  ends_on date,
  is_business boolean not null default false,
  account_id uuid references public.accounts (id) on delete set null,
  note text
);

create table public.paychecks (
  id uuid primary key default gen_random_uuid(),
  who text not null,
  expected_amount numeric(12,2) check (expected_amount >= 0),
  -- Any known payday; the rest follow every 2 weeks.
  anchor_date date
);

create table public.paycheck_splits (
  id uuid primary key default gen_random_uuid(),
  paycheck_id uuid not null references public.paychecks (id) on delete cascade,
  account_id uuid references public.accounts (id) on delete set null,
  amount numeric(12,2) not null check (amount >= 0)
);
create index paycheck_splits_paycheck_idx on public.paycheck_splits (paycheck_id);

create table public.debts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  balance numeric(12,2) not null check (balance >= 0),
  payment numeric(12,2) check (payment >= 0),
  note text
);

-- The one place that decides what counts as household spending or income.
-- monthly_amount spreads a charge that covers several months.
create view public.household_transactions with (security_invoker = true) as
select t.*, round(t.amount / t.periods_covered, 2) as monthly_amount
from public.transactions t
join public.accounts a on a.id = t.account_id
left join public.budget_categories c on c.id = t.category_id
where a.duplicate_of is null
  and a.owner is distinct from 'business'
  and not coalesce(c.is_business, false)
  and t.flag = 'Normal'
  and not t.is_transfer
  and not t.is_venmo;

-- Access: members can read and edit everything except bank links and the member list.
alter table public.members enable row level security;
alter table public.plaid_items enable row level security;
revoke all on public.members, public.plaid_items from anon, authenticated;
grant select on public.members to authenticated;
create policy members_read on public.members for select to authenticated using ((select public.is_member()));

do $$
declare t text;
begin
  foreach t in array array['accounts','budget_categories','merchant_rules','transactions','reimbursement_links',
                           'bills','subscriptions','paychecks','paycheck_splits','debts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('create policy member_all on public.%I for all to authenticated using ((select public.is_member())) with check ((select public.is_member()))', t);
  end loop;
end $$;

revoke all on public.household_transactions from anon, authenticated;
grant select on public.household_transactions to authenticated;
grant all on all tables in schema public to service_role;
revoke execute on function public.is_member() from public, anon;
grant execute on function public.is_member() to authenticated, service_role;
