-- Every use of the Claude helper, for the daily cap and the running cost shown in the app. Questions and answers are never stored.
create table public.helper_uses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete set null,
  action text not null check (action in ('balance', 'research', 'ask')),
  created_at timestamptz not null default now(),
  -- Estimated dollars, from the token counts Claude reports.
  cost numeric(10,4) not null default 0
);
create index helper_uses_created_idx on public.helper_uses (created_at);
create index helper_uses_user_idx on public.helper_uses (user_id);
alter table public.helper_uses enable row level security;
revoke all on public.helper_uses from anon, authenticated;
grant select on public.helper_uses to authenticated;
grant all on public.helper_uses to service_role;
create policy members_read on public.helper_uses for select to authenticated using ((select public.is_member()));

-- Records a use and returns its id, or null once the family has reached the cap for the last 24 hours.
create function public.start_helper_use(p_user uuid, p_action text, p_cap integer) returns uuid language plpgsql set search_path = '' as $$
declare v_id uuid;
begin
  -- One at a time, so two phones can't both take the last one.
  perform pg_advisory_xact_lock(hashtext('helper_uses'));
  if (select count(*) from public.helper_uses where created_at > now() - interval '24 hours') >= p_cap then return null; end if;
  insert into public.helper_uses (user_id, action) values (p_user, p_action) returning id into v_id;
  return v_id;
end $$;
revoke execute on function public.start_helper_use(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.start_helper_use(uuid, text, integer) to service_role;
