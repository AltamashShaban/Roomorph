-- New accounts get 3 free credits (3 redesigns); founding members still get 10.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  is_founding boolean;
  bonus integer;
begin
  is_founding := exists (
    select 1 from public.founding_emails f where f.email = lower(coalesce(new.email, ''))
  );
  bonus := case when is_founding then 10 else 3 end;

  insert into public.profiles (id, credits, founding) values (new.id, bonus, is_founding);
  insert into public.credit_ledger (user_id, delta, reason)
    values (new.id, bonus, case when is_founding then 'founding_bonus' else 'signup_bonus' end);
  return new;
end;
$$;
