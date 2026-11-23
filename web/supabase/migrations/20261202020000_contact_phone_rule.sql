-- Manual test 2026-11-23: a 9-digit phone number was accepted ("7–15 digits" was the only rule).
-- Phone numbers now follow the same rule as the form (shared/contactRules.ts): digits, spaces, brackets, dashes and a
-- leading +; without + → 10 digits, or 11 starting with 0, or 12 starting with 91; +91 → 10 digits after it; any other
-- country code (students abroad) → 8–15 digits in all. Applies to parent / student / personal phones and emergency
-- contacts. Existing numbers are not changed; a record with an old number that breaks the rule asks for it to be
-- corrected the next time it is saved. Only the phone rule and its message differ from 20261118000000_contacts.sql.

create or replace function public.contact_phone_ok(p text)
returns boolean language sql immutable set search_path = '' as $$
  with x as (select btrim(coalesce(p, '')) as raw, regexp_replace(coalesce(p, ''), '\D', '', 'g') as n)
  select x.raw ~ '^\+?[0-9 ()-]+$' and case
    when x.raw like '+%' then
      case when x.n like '91%' then char_length(x.n) = 12 else char_length(x.n) between 8 and 15 end
    else char_length(x.n) = 10
      or (char_length(x.n) = 11 and x.n like '0%')
      or (char_length(x.n) = 12 and x.n like '91%')
  end
  from x
$$;

create or replace function public.contact_errors(p_kind text, p_f jsonb, p_required boolean)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_err jsonb := '{}'::jsonb;
  v_dob date;
  v_ec jsonb;
  v_i int := 0;
  v_req text[];
  v_k text;
begin
  -- formats
  if nullif(btrim(coalesce(p_f ->> 'full_name', '')), '') is not null and char_length(btrim(p_f ->> 'full_name')) > 120 then
    v_err := v_err || jsonb_build_object('full_name', 'Name is too long (max 120 characters).');
  end if;
  if nullif(p_f ->> 'date_of_birth', '') is not null then
    begin
      v_dob := (p_f ->> 'date_of_birth')::date;
      if v_dob > (now() at time zone 'Asia/Kolkata')::date then
        v_err := v_err || jsonb_build_object('date_of_birth', 'Date of birth cannot be in the future.');
      elsif v_dob < date '1900-01-01' then
        v_err := v_err || jsonb_build_object('date_of_birth', 'Check the year of birth.');
      end if;
    exception when others then
      v_err := v_err || jsonb_build_object('date_of_birth', 'Enter a valid date.');
    end;
  end if;
  if nullif(btrim(coalesce(p_f ->> 'email', '')), '') is not null
     and (char_length(p_f ->> 'email') > 254 or btrim(p_f ->> 'email') !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$') then
    v_err := v_err || jsonb_build_object('email', 'Enter a valid e-mail address.');
  end if;
  foreach v_k in array array['parent_phone', 'student_phone', 'personal_phone'] loop
    if nullif(btrim(coalesce(p_f ->> v_k, '')), '') is not null and not public.contact_phone_ok(btrim(p_f ->> v_k)) then
      v_err := v_err || jsonb_build_object(v_k, 'Enter a 10-digit phone number, or + and the country code for a number abroad.');
    end if;
  end loop;
  if nullif(btrim(coalesce(p_f ->> 'designation', '')), '') is not null and char_length(btrim(p_f ->> 'designation')) > 80 then
    v_err := v_err || jsonb_build_object('designation', 'Designation is too long (max 80 characters).');
  end if;
  if p_kind = 'staff' and p_f ? 'emergency_contacts' then
    if jsonb_typeof(p_f -> 'emergency_contacts') <> 'array' or jsonb_array_length(p_f -> 'emergency_contacts') > 5 then
      v_err := v_err || jsonb_build_object('emergency_contacts', 'Up to 5 emergency contacts.');
    else
      for v_ec in select * from jsonb_array_elements(p_f -> 'emergency_contacts') loop
        v_i := v_i + 1;
        if nullif(btrim(coalesce(v_ec ->> 'phone', '')), '') is null or not public.contact_phone_ok(btrim(v_ec ->> 'phone')) then
          v_err := v_err || jsonb_build_object('emergency_contacts', format('Emergency contact %s needs a valid phone number.', v_i));
        elsif nullif(btrim(coalesce(v_ec ->> 'name', '')), '') is null then
          v_err := v_err || jsonb_build_object('emergency_contacts', format('Emergency contact %s needs a name.', v_i));
        end if;
      end loop;
    end if;
  end if;
  -- mandatory (toggle ON)
  if p_required then
    v_req := case when p_kind = 'student' then array['full_name', 'date_of_birth', 'email', 'parent_phone']
                  else array['full_name', 'designation', 'date_of_birth', 'email', 'personal_phone'] end;
    foreach v_k in array v_req loop
      if nullif(btrim(coalesce(p_f ->> v_k, '')), '') is null and not v_err ? v_k then
        v_err := v_err || jsonb_build_object(v_k, 'Required.');
      end if;
    end loop;
  end if;
  return v_err;
end $$;
