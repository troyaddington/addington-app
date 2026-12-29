-- Lets a rule cover only charges under or over an amount, so two things billed under one name can be told apart.
-- An exact amount, "under" and "over" are three choices, so a rule has at most one of them.
alter table public.merchant_rules
  add column amount_under numeric(12,2) check (amount_under > 0),
  add column amount_over numeric(12,2) check (amount_over >= 0),
  add constraint merchant_rules_one_amount check (num_nonnulls(amount, amount_under, amount_over) <= 1),
  drop constraint merchant_rules_pattern_amount_key,
  add constraint merchant_rules_match_key unique nulls not distinct (pattern, amount, amount_under, amount_over);

-- As before. When the wording is equally long, a rule with "under" or "over" comes before one for any amount.
create or replace function public.classify(p_raw text, p_amount numeric, p_category text, p_bank_merchant text)
returns table (merchant text, category_id uuid, flag text, is_transfer boolean, is_venmo boolean, is_fee boolean, alert text)
language sql stable set search_path = '' as $$
  with raw as (select ' ' || public.clean_text(p_raw) as t),
  rule as (
    select m.* from public.merchant_rules m, raw
    where m.pattern_clean <> '' and position(' ' || m.pattern_clean in raw.t) > 0 and (m.amount is null or m.amount = abs(p_amount))
      and (m.amount_under is null or abs(p_amount) < m.amount_under) and (m.amount_over is null or abs(p_amount) > m.amount_over)
    order by (m.amount is not null) desc, length(m.pattern_clean) desc, (m.amount_under is not null or m.amount_over is not null) desc, m.id limit 1
  ),
  facts as (
    select
      -- Money moved between accounts, and pay advances that are paid back, are neither spending nor income.
      coalesce((select r.is_transfer from rule r),
        p_category ~ '^TRANSFER_(IN|OUT)_(ACCOUNT_TRANSFER|SAVINGS|INVESTMENT_AND_RETIREMENT_FUNDS)$' or p_category in ('LOAN_DISBURSEMENTS_EWA', 'LOAN_PAYMENTS_EWA'), false) as transfer,
      p_amount > 0 and (raw.t ~ ' (late|retry|returned|overdraft|nsf) (fee|pymt|payment|charge)' or coalesce(p_category in
        ('BANK_FEES_OVERDRAFT_FEES', 'BANK_FEES_INSUFFICIENT_FUNDS', 'BANK_FEES_LATE_FEES'), false)) as failed
    from raw
  )
  select coalesce(r.display_name, p_bank_merchant),
    case when f.transfer then null when r.category_id is not null then r.category_id when coalesce(r.is_venmo, false) then null else
      (select d.category_id from public.category_defaults d where starts_with(p_category, d.plaid_prefix) order by length(d.plaid_prefix) desc limit 1) end,
    coalesce(r.flag, 'Normal'), f.transfer, coalesce(r.is_venmo, false),
    coalesce(r.is_fee, false) or f.failed,
    coalesce(r.alert, case when f.failed then 'Late or failed-payment fee' end)
  from facts f left join rule r on true
$$;

-- As before, except that "every one like this" changes the rule that really covers the charge, which can now be an "under" or "over" one.
create or replace function public.save_fix(p_id uuid, p_merchant text, p_category uuid, p_transfer boolean, p_periods integer, p_note text, p_remember text)
returns integer language plpgsql set search_path = '' as $$
declare
  t public.transactions;
  old public.merchant_rules;
  pat text;
begin
  if p_remember is null or p_remember not in ('no', 'merchant', 'amount') then raise exception 'bad remember value'; end if;
  update public.transactions set merchant = coalesce(nullif(trim(p_merchant), ''), bank_merchant), category_id = case when p_transfer then null else p_category end,
    is_transfer = p_transfer, periods_covered = p_periods, note = nullif(trim(p_note), ''), alert = null, edited = true
  where id = p_id returning * into t;
  if not found then raise exception 'transaction not found'; end if;
  if p_remember = 'no' then return 0; end if;

  -- Use the bank's name for the merchant if it is in the bank's text. A Venmo payment is known by the person instead.
  pat := public.clean_text(t.bank_merchant);
  if t.is_venmo or length(pat) < 3 or position(' ' || pat in ' ' || public.clean_text(t.raw_merchant)) = 0 then
    -- Otherwise the words before the first long number, which is usually a reference that changes every time.
    pat := trim(regexp_replace(public.clean_text(split_part(t.raw_merchant, ' | ', 1)), '(^| )[a-z]*[0-9]{3,}.*$', ''));
    if length(pat) < 3 then pat := public.clean_text(t.raw_merchant); end if;
  end if;
  -- A longer rule already covers this merchant, so change that one. A shorter pattern would lose to it.
  select * into old from public.merchant_rules m
  where m.amount is null and m.pattern_clean <> '' and length(m.pattern_clean) >= length(pat)
    and (m.amount_under is null or abs(t.amount) < m.amount_under) and (m.amount_over is null or abs(t.amount) > m.amount_over)
    and position(' ' || m.pattern_clean in ' ' || public.clean_text(t.raw_merchant)) > 0
  order by length(m.pattern_clean) desc, (m.amount_under is not null or m.amount_over is not null) desc, m.id limit 1;

  if p_remember = 'merchant' and old.id is not null then
    update public.merchant_rules set display_name = t.merchant, category_id = t.category_id, is_transfer = t.is_transfer where id = old.id;
    pat := old.pattern;
  else
    pat := coalesce(old.pattern, pat);
    insert into public.merchant_rules (pattern, amount, display_name, category_id, is_transfer, is_venmo, is_fee)
    values (pat, case when p_remember = 'amount' then abs(t.amount) end, t.merchant, t.category_id, t.is_transfer, t.is_venmo, t.is_fee)
    on conflict (pattern, amount, amount_under, amount_over) do update set display_name = excluded.display_name, category_id = excluded.category_id,
      is_transfer = excluded.is_transfer, alert = null;
  end if;
  return public.resort_transactions(pat);
end $$;

-- The Claude helper can now also write rules.
alter table public.helper_uses drop constraint helper_uses_action_check, add constraint helper_uses_action_check check (action in ('balance', 'research', 'ask', 'rule'));
