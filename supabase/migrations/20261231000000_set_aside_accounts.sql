-- What the money in an account is already meant for. The app never suggests moving it out for other bills.
alter table public.accounts add column set_aside_for text check (length(trim(set_aside_for)) between 1 and 60);
