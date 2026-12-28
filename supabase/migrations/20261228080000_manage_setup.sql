-- Lets the family manage their setup from the app: categories, where unmatched charges go, and paychecks.

-- Where charges go when no rule matches could only be read before. The bank's own types stay fixed; only the category can change.
grant update (category_id) on public.category_defaults to authenticated;
create policy members_update on public.category_defaults for update to authenticated using ((select public.is_member())) with check ((select public.is_member()));

-- Removes a category after moving everything that used it, so nothing is left without one.
-- security definer because members can't delete category_defaults or move them in bulk any other way; it checks membership itself.
create function public.remove_category(p_id uuid, p_into uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_member() then raise exception 'not a member' using errcode = '42501'; end if;
  if p_into is null or p_id = p_into or not exists (select 1 from public.budget_categories where id = p_into) then raise exception 'choose another category'; end if;
  update public.transactions set category_id = p_into where category_id = p_id;
  update public.merchant_rules set category_id = p_into where category_id = p_id;
  update public.dated_rules set category_id = p_into where category_id = p_id;
  update public.dated_groups set one_off_category = p_into where one_off_category = p_id;
  update public.category_defaults set category_id = p_into where category_id = p_id;
  update public.bills set category_id = p_into where category_id = p_id;
  delete from public.budget_categories where id = p_id;
  if not found then raise exception 'category not found'; end if;
end $$;

-- Saves the order the categories are listed in.
create function public.order_categories(p_ids uuid[]) returns void language sql set search_path = '' as $$
  update public.budget_categories c set sort_order = o.n * 10
  from unnest(p_ids) with ordinality o(id, n) where c.id = o.id and c.sort_order <> o.n * 10
$$;

-- Saves a paycheck and the accounts it lands in together. Returns its id.
create function public.save_paycheck(p_id uuid, p_who text, p_anchor date, p_match text, p_splits jsonb) returns uuid language plpgsql set search_path = '' as $$
declare v_id uuid := p_id; total numeric := (select sum((s ->> 'amount')::numeric) from jsonb_array_elements(p_splits) s);
begin
  if total is null then raise exception 'needs at least one account'; end if;
  if p_id is null then
    insert into public.paychecks (who, expected_amount, anchor_date, match_text) values (trim(p_who), total, p_anchor, nullif(trim(p_match), '')) returning id into v_id;
  else
    update public.paychecks set who = trim(p_who), expected_amount = total, anchor_date = p_anchor, match_text = nullif(trim(p_match), '') where id = p_id;
    if not found then raise exception 'paycheck not found'; end if;
    delete from public.paycheck_splits where paycheck_id = p_id;
  end if;
  insert into public.paycheck_splits (paycheck_id, account_id, amount)
  select v_id, (s ->> 'account_id')::uuid, (s ->> 'amount')::numeric from jsonb_array_elements(p_splits) s;
  return v_id;
end $$;

revoke execute on function public.remove_category(uuid, uuid), public.order_categories(uuid[]), public.save_paycheck(uuid, text, date, text, jsonb) from public, anon;
grant execute on function public.remove_category(uuid, uuid), public.order_categories(uuid[]), public.save_paycheck(uuid, text, date, text, jsonb) to authenticated, service_role;
