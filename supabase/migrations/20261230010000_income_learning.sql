-- Paycheck amounts learned from the deposits themselves.

-- The deposit an amount was last learned from, and the day someone last typed it in. Only deposits after that day can change it.
alter table public.paycheck_splits add column amount_learned date, add column amount_set_on date;
-- The month-end extras are new, so older deposits say nothing about them.
update public.paycheck_splits set amount_set_on = date '2026-12-28' where month_end;

-- Saving a paycheck makes its lines again. An amount that did not change keeps what was known about it.
create or replace function public.save_paycheck(p_id uuid, p_who text, p_anchor date, p_match text, p_splits jsonb) returns uuid language plpgsql set search_path = '' as $$
declare
  v_id uuid := p_id;
  v_old jsonb := '[]';
  total numeric := (select sum((s ->> 'amount')::numeric) from jsonb_array_elements(p_splits) s where not coalesce((s ->> 'month_end')::boolean, false));
begin
  if total is null then raise exception 'needs at least one account'; end if;
  if p_id is null then
    insert into public.paychecks (who, expected_amount, anchor_date, match_text) values (trim(p_who), total, p_anchor, nullif(trim(p_match), '')) returning id into v_id;
  else
    update public.paychecks set who = trim(p_who), expected_amount = total, anchor_date = p_anchor, match_text = nullif(trim(p_match), '') where id = p_id;
    if not found then raise exception 'paycheck not found'; end if;
    select coalesce(jsonb_agg(to_jsonb(s)), '[]') into v_old from public.paycheck_splits s where s.paycheck_id = p_id;
    delete from public.paycheck_splits where paycheck_id = p_id;
  end if;
  insert into public.paycheck_splits (paycheck_id, account_id, amount, month_end, category_id, amount_learned, amount_set_on)
  select v_id, n.account_id, n.amount, coalesce(n.month_end, false), n.category_id, o.amount_learned,
    case when o.id is null then (now() at time zone 'America/Boise')::date else o.amount_set_on end
  from jsonb_to_recordset(p_splits) n(account_id uuid, amount numeric, month_end boolean, category_id uuid)
  left join lateral (
    select * from jsonb_to_recordset(v_old) x(id uuid, account_id uuid, amount numeric, month_end boolean, amount_learned date, amount_set_on date)
    where x.account_id = n.account_id and x.amount = n.amount and x.month_end = coalesce(n.month_end, false) limit 1
  ) o on true;
  return v_id;
end $$;
