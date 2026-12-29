-- Lets a subscription be renamed in the app and still be matched to its charges by the bank's name for it.
alter table public.subscriptions add column match_text text check (length(match_text) <= 80);
