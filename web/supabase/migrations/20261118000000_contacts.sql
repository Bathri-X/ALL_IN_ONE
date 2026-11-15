-- Clevermate — Phase 5: Contact details (docs/features/01), behind the "contacts" page lock.
--   student_contacts / staff_contacts: separate tables, NO browser access (server + functions only)
--   names stay in students / profiles (one source of truth; renames are audited there)
--   "Enable Required Details" (app_settings.contacts_required_enabled) is read at save time;
--   formats are always checked; turning the toggle on or off changes no rows
--   audit: changed field NAMES only, never values
-- Safe to run more than once.

create table if not exists public.student_contacts (
  student_id    uuid primary key references public.students(id) on delete cascade,
  date_of_birth date,
  email         text,
  parent_phone  text,
  student_phone text,
  photo_path    text check (photo_path is null or photo_path ~ '^students/[0-9a-f-]{36}/[A-Za-z0-9_-]{8,64}\.(jpg|png|webp)$'),
  updated_by    uuid references public.profiles(id) on delete set null,
  updated_at    timestamptz not null default now(),
  academy_id    uuid default public.default_academy() references public.academies(id)
);

create table if not exists public.staff_contacts (
  profile_id         uuid primary key references public.profiles(id) on delete cascade,
  date_of_birth      date,
  email              text,
  personal_phone     text,
  emergency_contacts jsonb not null default '[]'::jsonb check (jsonb_typeof(emergency_contacts) = 'array' and jsonb_array_length(emergency_contacts) <= 5),
  photo_path         text check (photo_path is null or photo_path ~ '^staff/[0-9a-f-]{36}/[A-Za-z0-9_-]{8,64}\.(jpg|png|webp)$'),
  updated_by         uuid references public.profiles(id) on delete set null,
  updated_at         timestamptz not null default now(),
  academy_id         uuid default public.default_academy() references public.academies(id)
);

alter table public.student_contacts enable row level security;
alter table public.staff_contacts   enable row level security;
revoke all on public.student_contacts, public.staff_contacts from anon, authenticated;
-- No policies and no grants: unreachable from the browser even with a valid session.

-- Private bucket for people photos (served only as 5-minute signed URLs by the locked endpoints).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('people-photos', 'people-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
-- No storage.objects policies for this bucket: browsers can neither list, read nor write it directly.

-- ───────────────────────────── Validation (shared by both forms) ─────────────────────────────
create or replace function public.contact_phone_ok(p text)
returns boolean language sql immutable set search_path = '' as $$
  select p ~ '^\+?[0-9 ()-]+$' and char_length(regexp_replace(p, '\D', '', 'g')) between 7 and 15
$$;

/*
 * Returns {field: message} for every problem. Formats are checked whenever a value is present;
 * mandatory fields only when p_required (the toggle) is on.
 */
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
      v_err := v_err || jsonb_build_object(v_k, 'Enter a phone number with 7–15 digits (digits, spaces and + only).');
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

create or replace function public.contact_clean(p text, p_max int)
returns text language sql immutable set search_path = '' as $$
  select left(nullif(regexp_replace(btrim(coalesce(p, '')), '\s+', ' ', 'g'), ''), p_max)
$$;

-- ───────────────────────────── Save ─────────────────────────────
/* p_fields: any of full_name, date_of_birth, email, parent_phone, student_phone, photo_path (absent = keep). */
create or replace function public.contacts_save_student(p_actor uuid, p_student_id uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_s       public.students%rowtype;
  v_old     public.student_contacts%rowtype;
  v_req     boolean;
  v_merged  jsonb;
  v_err     jsonb;
  v_changed text[] := '{}';
  v_k       text;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_s from public.students where id = p_student_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  select * into v_old from public.student_contacts where student_id = p_student_id for update;
  select contacts_required_enabled into v_req from public.app_settings where id = 1;

  v_merged := jsonb_build_object(
    'full_name', coalesce(p_fields ->> 'full_name', v_s.full_name),
    'date_of_birth', case when p_fields ? 'date_of_birth' then p_fields ->> 'date_of_birth' else v_old.date_of_birth::text end,
    'email', case when p_fields ? 'email' then p_fields ->> 'email' else v_old.email end,
    'parent_phone', case when p_fields ? 'parent_phone' then p_fields ->> 'parent_phone' else v_old.parent_phone end,
    'student_phone', case when p_fields ? 'student_phone' then p_fields ->> 'student_phone' else v_old.student_phone end);
  v_err := public.contact_errors('student', v_merged, coalesce(v_req, false));
  if v_err <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422,
      'message', case when v_req then 'Some required details are missing or invalid.' else 'Some details are invalid.' end, 'details', v_err);
  end if;
  if p_fields ? 'photo_path' and p_fields ->> 'photo_path' is not null
     and p_fields ->> 'photo_path' !~ ('^students/' || p_student_id::text || '/') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Invalid photo.');
  end if;

  -- Name lives on the student (audited by its own trigger, as this actor).
  if public.contact_clean(v_merged ->> 'full_name', 120) is distinct from v_s.full_name and public.contact_clean(v_merged ->> 'full_name', 120) is not null then
    perform set_config('request.jwt.claim.sub', p_actor::text, true);
    update public.students set full_name = public.contact_clean(v_merged ->> 'full_name', 120) where id = p_student_id;
    v_changed := array_append(v_changed, 'full_name');
  end if;

  insert into public.student_contacts (student_id, date_of_birth, email, parent_phone, student_phone, photo_path, updated_by, updated_at)
  values (p_student_id, nullif(v_merged ->> 'date_of_birth', '')::date, lower(public.contact_clean(v_merged ->> 'email', 254)),
          public.contact_clean(v_merged ->> 'parent_phone', 32), public.contact_clean(v_merged ->> 'student_phone', 32),
          case when p_fields ? 'photo_path' then nullif(p_fields ->> 'photo_path', '') else v_old.photo_path end, p_actor, now())
  on conflict (student_id) do update set date_of_birth = excluded.date_of_birth, email = excluded.email,
    parent_phone = excluded.parent_phone, student_phone = excluded.student_phone, photo_path = excluded.photo_path,
    updated_by = p_actor, updated_at = now();

  foreach v_k in array array['date_of_birth', 'email', 'parent_phone', 'student_phone', 'photo_path'] loop
    if p_fields ? v_k and (to_jsonb(v_old) ->> v_k) is distinct from
       (select to_jsonb(c) ->> v_k from public.student_contacts c where c.student_id = p_student_id) then
      v_changed := v_changed || v_k;
    end if;
  end loop;
  if cardinality(v_changed) > 0 then
    perform public.write_audit(p_actor, case when v_old.student_id is null then 'contact.created' else 'contact.updated' end,
      'student_contact', p_student_id::text, jsonb_build_object('changed_fields', to_jsonb(v_changed)));
  end if;
  return jsonb_build_object('ok', true, 'changed', to_jsonb(v_changed));
end $$;

/* p_fields: any of full_name, designation, date_of_birth, email, personal_phone, emergency_contacts[], photo_path. */
create or replace function public.contacts_save_staff(p_actor uuid, p_profile_id uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_p       public.profiles%rowtype;
  v_old     public.staff_contacts%rowtype;
  v_req     boolean;
  v_merged  jsonb;
  v_err     jsonb;
  v_changed text[] := '{}';
  v_k       text;
  v_ec      jsonb;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_p from public.profiles where id = p_profile_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Account not found.');
  end if;
  if v_p.role = 'super_admin' and public.actor_role(p_actor) <> 'super_admin' and p_fields ?| array['full_name', 'designation'] then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'status', 403, 'message', 'Only a Super Admin can rename a Super Admin.');
  end if;
  select * into v_old from public.staff_contacts where profile_id = p_profile_id for update;
  select contacts_required_enabled into v_req from public.app_settings where id = 1;

  v_merged := jsonb_build_object(
    'full_name', coalesce(p_fields ->> 'full_name', v_p.full_name),
    'designation', case when p_fields ? 'designation' then p_fields ->> 'designation' else v_p.designation end,
    'date_of_birth', case when p_fields ? 'date_of_birth' then p_fields ->> 'date_of_birth' else v_old.date_of_birth::text end,
    'email', case when p_fields ? 'email' then p_fields ->> 'email' else v_old.email end,
    'personal_phone', case when p_fields ? 'personal_phone' then p_fields ->> 'personal_phone' else v_old.personal_phone end,
    'emergency_contacts', case when p_fields ? 'emergency_contacts' then p_fields -> 'emergency_contacts' else coalesce(v_old.emergency_contacts, '[]'::jsonb) end);
  v_err := public.contact_errors('staff', v_merged, coalesce(v_req, false));
  if v_err <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422,
      'message', case when v_req then 'Some required details are missing or invalid.' else 'Some details are invalid.' end, 'details', v_err);
  end if;
  if p_fields ? 'photo_path' and p_fields ->> 'photo_path' is not null
     and p_fields ->> 'photo_path' !~ ('^staff/' || p_profile_id::text || '/') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Invalid photo.');
  end if;

  if public.contact_clean(v_merged ->> 'full_name', 120) is not null and public.contact_clean(v_merged ->> 'full_name', 120) <> v_p.full_name then
    update public.profiles set full_name = public.contact_clean(v_merged ->> 'full_name', 120) where id = p_profile_id;
    v_changed := array_append(v_changed, 'full_name');
  end if;
  if p_fields ? 'designation' and public.contact_clean(v_merged ->> 'designation', 80) is distinct from v_p.designation then
    update public.profiles set designation = public.contact_clean(v_merged ->> 'designation', 80) where id = p_profile_id;
    v_changed := array_append(v_changed, 'designation');
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('name', public.contact_clean(x ->> 'name', 80),
                                               'relation', public.contact_clean(x ->> 'relation', 40),
                                               'phone', public.contact_clean(x ->> 'phone', 32))), '[]'::jsonb)
  into v_ec from jsonb_array_elements(v_merged -> 'emergency_contacts') x;

  insert into public.staff_contacts (profile_id, date_of_birth, email, personal_phone, emergency_contacts, photo_path, updated_by, updated_at)
  values (p_profile_id, nullif(v_merged ->> 'date_of_birth', '')::date, lower(public.contact_clean(v_merged ->> 'email', 254)),
          public.contact_clean(v_merged ->> 'personal_phone', 32), v_ec,
          case when p_fields ? 'photo_path' then nullif(p_fields ->> 'photo_path', '') else v_old.photo_path end, p_actor, now())
  on conflict (profile_id) do update set date_of_birth = excluded.date_of_birth, email = excluded.email,
    personal_phone = excluded.personal_phone, emergency_contacts = excluded.emergency_contacts, photo_path = excluded.photo_path,
    updated_by = p_actor, updated_at = now();

  foreach v_k in array array['date_of_birth', 'email', 'personal_phone', 'emergency_contacts', 'photo_path'] loop
    if p_fields ? v_k and (to_jsonb(v_old) -> v_k) is distinct from
       (select to_jsonb(c) -> v_k from public.staff_contacts c where c.profile_id = p_profile_id) then
      v_changed := v_changed || v_k;
    end if;
  end loop;
  if cardinality(v_changed) > 0 then
    perform public.write_audit(p_actor, case when v_old.profile_id is null then 'contact.created' else 'contact.updated' end,
      'staff_contact', p_profile_id::text, jsonb_build_object('changed_fields', to_jsonb(v_changed)));
  end if;
  return jsonb_build_object('ok', true, 'changed', to_jsonb(v_changed));
end $$;

-- ───────────────────────────── Lists (completeness, "missing required") ─────────────────────────────
create or replace function public.contacts_list_students(p_actor uuid, p_include_past boolean default false)
returns table (student_id uuid, full_name text, level smallint, status text, student_code text, photo_path text,
               date_of_birth date, email text, parent_phone text, student_phone text,
               filled int, total int, missing_required text[], updated_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare v_req boolean;
begin
  perform public.require_staff_actor(p_actor);
  select contacts_required_enabled into v_req from public.app_settings where id = 1;
  return query
  select s.id, s.full_name, s.level, s.status::text, s.student_code, c.photo_path, c.date_of_birth, c.email, c.parent_phone, c.student_phone,
         (1 + (c.photo_path is not null)::int + (c.date_of_birth is not null)::int + (c.email is not null)::int
            + (c.parent_phone is not null)::int + (c.student_phone is not null)::int),
         6,
         case when v_req then array_remove(array[
           case when c.date_of_birth is null then 'date_of_birth' end,
           case when c.email is null then 'email' end,
           case when c.parent_phone is null then 'parent_phone' end], null)
         else '{}'::text[] end,
         c.updated_at
  from public.students s left join public.student_contacts c on c.student_id = s.id
  where p_include_past or s.status = 'current'
  order by s.full_name;
end $$;

create or replace function public.contacts_list_staff(p_actor uuid)
returns table (profile_id uuid, full_name text, username text, role text, designation text, account_status text, is_coach boolean,
               photo_path text, date_of_birth date, email text, personal_phone text, emergency_contacts jsonb,
               filled int, total int, missing_required text[], updated_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare v_req boolean;
begin
  perform public.require_staff_actor(p_actor);
  select contacts_required_enabled into v_req from public.app_settings where id = 1;
  return query
  select p.id, p.full_name, p.username, p.role::text, p.designation, p.account_status::text,
         exists (select 1 from public.coach_profiles cp where cp.user_id = p.id),
         c.photo_path, c.date_of_birth, c.email, c.personal_phone, coalesce(c.emergency_contacts, '[]'::jsonb),
         (1 + (c.photo_path is not null)::int + (p.designation is not null)::int + (c.date_of_birth is not null)::int
            + (c.email is not null)::int + (c.personal_phone is not null)::int + (coalesce(jsonb_array_length(c.emergency_contacts), 0) > 0)::int),
         7,
         case when v_req then array_remove(array[
           case when p.designation is null then 'designation' end,
           case when c.date_of_birth is null then 'date_of_birth' end,
           case when c.email is null then 'email' end,
           case when c.personal_phone is null then 'personal_phone' end], null)
         else '{}'::text[] end,
         c.updated_at
  from public.profiles p left join public.staff_contacts c on c.profile_id = p.id
  order by p.full_name;
end $$;

/* Birthdays today (Today page; DOB is contact data → only through the contacts lock). */
create or replace function public.contacts_birthdays(p_actor uuid, p_day date)
returns table (kind text, id uuid, full_name text, age int)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  return query
  select 'student', s.id, s.full_name, extract(year from age(p_day, c.date_of_birth))::int
  from public.student_contacts c join public.students s on s.id = c.student_id
  where s.status = 'current' and extract(month from c.date_of_birth) = extract(month from p_day) and extract(day from c.date_of_birth) = extract(day from p_day)
  union all
  select 'staff', p.id, p.full_name, null::int
  from public.staff_contacts c join public.profiles p on p.id = c.profile_id
  where p.account_status = 'active' and extract(month from c.date_of_birth) = extract(month from p_day) and extract(day from c.date_of_birth) = extract(day from p_day);
end $$;

create or replace function public.contacts_set_required(p_actor uuid, p_on boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old boolean;
begin
  perform public.require_staff_actor(p_actor);
  select contacts_required_enabled into v_old from public.app_settings where id = 1 for update;
  update public.app_settings set contacts_required_enabled = p_on, updated_at = now(), updated_by = p_actor where id = 1;
  if v_old is distinct from p_on then
    perform public.write_audit(p_actor, 'settings.contacts_required', 'app_settings', '1', jsonb_build_object('from', v_old, 'to', p_on));
  end if;
  return jsonb_build_object('ok', true);
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.contacts_save_student(uuid, uuid, jsonb)', 'public.contacts_save_staff(uuid, uuid, jsonb)',
    'public.contacts_list_students(uuid, boolean)', 'public.contacts_list_staff(uuid)', 'public.contacts_birthdays(uuid, date)',
    'public.contacts_set_required(uuid, boolean)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
-- The validators are harmless pure functions; the web UI mirrors them for instant feedback.
grant execute on function public.contact_errors(text, jsonb, boolean), public.contact_phone_ok(text), public.contact_clean(text, int) to service_role;
