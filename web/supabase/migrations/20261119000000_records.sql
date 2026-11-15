-- Clevermate — Phase 6: tournament & achievement records (docs/features/02), behind the "records" lock.
-- No browser access; all writes through the functions below (service role, explicit actor, audited).
-- Safe to run more than once.

create table if not exists public.tournament_records (
  id              uuid primary key default gen_random_uuid(),
  student_id      uuid references public.students(id) on delete restrict,   -- nullable: drafts when the toggle is OFF
  tournament_name text check (tournament_name is null or char_length(tournament_name) <= 200),
  location        text check (location is null or char_length(location) <= 200),
  category        text check (category is null or category in ('district', 'state', 'fide')),
  fide_format     text check (fide_format is null or fide_format in ('classical', 'rapid', 'blitz')),
  fide_id         text check (fide_id is null or fide_id ~ '^[0-9]{3,12}$'),
  fide_rating     int check (fide_rating is null or fide_rating between 0 and 3500),
  position        int check (position is null or position between 1 and 10000),
  awards          text[] not null default '{}' check (awards <@ array['trophy', 'medal', 'certificate']::text[]),
  evidence_url    text check (evidence_url is null or (char_length(evidence_url) <= 1000 and evidence_url ~ '^https://')),
  tournament_date date,
  notes           text check (notes is null or char_length(notes) <= 2000),
  created_by      uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_by      uuid references public.profiles(id) on delete set null,
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  deleted_by      uuid references public.profiles(id) on delete set null,
  academy_id      uuid default public.default_academy() references public.academies(id),
  constraint tournament_records_fide_only check (category = 'fide' or (fide_format is null and fide_id is null and fide_rating is null))
);
create index if not exists tournament_records_student_idx on public.tournament_records (student_id, tournament_date desc) where deleted_at is null;
create index if not exists tournament_records_date_idx on public.tournament_records (tournament_date desc) where deleted_at is null;

-- Latest FIDE ID per student (offered as default on the next FIDE record). Kept here, not on students,
-- so it is only reachable through the records lock.
create table if not exists public.student_fide_ids (
  student_id uuid primary key references public.students(id) on delete cascade,
  fide_id    text not null check (fide_id ~ '^[0-9]{3,12}$'),
  updated_at timestamptz not null default now()
);

alter table public.tournament_records enable row level security;
alter table public.student_fide_ids   enable row level security;
revoke all on public.tournament_records, public.student_fide_ids from anon, authenticated;

create or replace function public.records_errors(p_f jsonb, p_required boolean)
returns jsonb language plpgsql stable set search_path = '' as $$
declare v_err jsonb := '{}'::jsonb; v_cat text := nullif(p_f ->> 'category', ''); v_a text;
begin
  if nullif(p_f ->> 'student_id', '') is not null and not exists (select 1 from public.students where id = (p_f ->> 'student_id')::uuid) then
    v_err := v_err || jsonb_build_object('student_id', 'Choose a student from the list.');
  end if;
  if char_length(coalesce(p_f ->> 'tournament_name', '')) > 200 then v_err := v_err || jsonb_build_object('tournament_name', 'Too long (max 200).'); end if;
  if char_length(coalesce(p_f ->> 'location', '')) > 200 then v_err := v_err || jsonb_build_object('location', 'Too long (max 200).'); end if;
  if v_cat is not null and v_cat not in ('district', 'state', 'fide') then v_err := v_err || jsonb_build_object('category', 'Choose District, State or FIDE.'); end if;
  if v_cat = 'fide' and nullif(p_f ->> 'fide_format', '') is not null and p_f ->> 'fide_format' not in ('classical', 'rapid', 'blitz') then
    v_err := v_err || jsonb_build_object('fide_format', 'Choose Classical, Rapid or Blitz.');
  end if;
  if v_cat = 'fide' and nullif(p_f ->> 'fide_id', '') is not null and p_f ->> 'fide_id' !~ '^[0-9]{3,12}$' then
    v_err := v_err || jsonb_build_object('fide_id', 'A FIDE ID is 3–12 digits.');
  end if;
  if v_cat = 'fide' and nullif(p_f ->> 'fide_rating', '') is not null and (p_f ->> 'fide_rating' !~ '^[0-9]{1,4}$' or (p_f ->> 'fide_rating')::int > 3500) then
    v_err := v_err || jsonb_build_object('fide_rating', 'Rating must be 0–3500.');
  end if;
  if nullif(p_f ->> 'position', '') is not null and (p_f ->> 'position' !~ '^[0-9]{1,5}$' or (p_f ->> 'position')::int < 1) then
    v_err := v_err || jsonb_build_object('position', 'Position is a number from 1.');
  end if;
  if jsonb_typeof(p_f -> 'awards') = 'array' then
    for v_a in select * from jsonb_array_elements_text(p_f -> 'awards') loop
      if v_a not in ('trophy', 'medal', 'certificate') then v_err := v_err || jsonb_build_object('awards', 'Awards: Trophy, Medal, Certificate.'); end if;
    end loop;
  end if;
  if nullif(btrim(coalesce(p_f ->> 'evidence_url', '')), '') is not null and btrim(p_f ->> 'evidence_url') !~ '^https://[^\s]+$' then
    v_err := v_err || jsonb_build_object('evidence_url', 'Paste a full https:// link.');
  end if;
  if nullif(p_f ->> 'tournament_date', '') is not null then
    begin
      perform (p_f ->> 'tournament_date')::date;
    exception when others then
      v_err := v_err || jsonb_build_object('tournament_date', 'Enter a valid date.');
    end;
  end if;
  if p_required then
    if nullif(p_f ->> 'student_id', '') is null and not v_err ? 'student_id' then v_err := v_err || jsonb_build_object('student_id', 'Required.'); end if;
    if nullif(btrim(coalesce(p_f ->> 'tournament_name', '')), '') is null then v_err := v_err || jsonb_build_object('tournament_name', 'Required.'); end if;
    if nullif(btrim(coalesce(p_f ->> 'location', '')), '') is null then v_err := v_err || jsonb_build_object('location', 'Required.'); end if;
    if v_cat is null and not v_err ? 'category' then v_err := v_err || jsonb_build_object('category', 'Required.'); end if;
    if v_cat = 'fide' and nullif(p_f ->> 'fide_format', '') is null and not v_err ? 'fide_format' then
      v_err := v_err || jsonb_build_object('fide_format', 'Required for FIDE tournaments.');
    end if;
  end if;
  return v_err;
end $$;

/* Create (p_id null) or update one record. Returns warnings (e.g. evidence not on Google Drive). */
create or replace function public.records_save(p_actor uuid, p_id uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_old     public.tournament_records%rowtype;
  v_req     boolean;
  v_m       jsonb;
  v_err     jsonb;
  v_cat     text;
  v_id      uuid;
  v_warn    text[] := '{}';
  v_changed text[] := '{}';
  v_k       text;
  v_awards  text[];
begin
  perform public.require_staff_actor(p_actor);
  if p_id is not null then
    select * into v_old from public.tournament_records where id = p_id and deleted_at is null for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Record not found.');
    end if;
  end if;
  select records_required_enabled into v_req from public.app_settings where id = 1;
  -- Merge: absent keys keep the stored value.
  v_m := coalesce(case when p_id is null then '{}'::jsonb else to_jsonb(v_old) end, '{}'::jsonb)
         - array['id', 'created_by', 'created_at', 'updated_by', 'updated_at', 'deleted_at', 'deleted_by', 'academy_id'];
  v_m := v_m || coalesce(p_fields, '{}'::jsonb);
  v_err := public.records_errors(v_m, coalesce(v_req, false));
  if v_err <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422,
      'message', case when v_req then 'Some required details are missing or invalid.' else 'Some details are invalid.' end, 'details', v_err);
  end if;
  v_cat := nullif(v_m ->> 'category', '');
  if nullif(btrim(coalesce(v_m ->> 'evidence_url', '')), '') is not null
     and btrim(v_m ->> 'evidence_url') !~ '^https://(drive|docs)\.google\.com/' then
    v_warn := v_warn || 'The evidence link is not a Google Drive link. Saved anyway.'::text;
  end if;
  select coalesce(array_agg(distinct a order by a), '{}') into v_awards
  from jsonb_array_elements_text(case when jsonb_typeof(v_m -> 'awards') = 'array' then v_m -> 'awards' else '[]'::jsonb end) a;

  if p_id is null then
    insert into public.tournament_records (student_id, tournament_name, location, category, fide_format, fide_id, fide_rating,
                                           position, awards, evidence_url, tournament_date, notes, created_by, updated_by)
    values (nullif(v_m ->> 'student_id', '')::uuid, public.contact_clean(v_m ->> 'tournament_name', 200), public.contact_clean(v_m ->> 'location', 200),
            v_cat,
            case when v_cat = 'fide' then nullif(v_m ->> 'fide_format', '') end,
            case when v_cat = 'fide' then nullif(btrim(coalesce(v_m ->> 'fide_id', '')), '') end,
            case when v_cat = 'fide' then nullif(v_m ->> 'fide_rating', '')::int end,
            nullif(v_m ->> 'position', '')::int, v_awards, nullif(btrim(coalesce(v_m ->> 'evidence_url', '')), ''),
            nullif(v_m ->> 'tournament_date', '')::date, public.contact_clean(v_m ->> 'notes', 2000), p_actor, p_actor)
    returning id into v_id;
  else
    update public.tournament_records set
      student_id = nullif(v_m ->> 'student_id', '')::uuid,
      tournament_name = public.contact_clean(v_m ->> 'tournament_name', 200),
      location = public.contact_clean(v_m ->> 'location', 200),
      category = v_cat,
      fide_format = case when v_cat = 'fide' then nullif(v_m ->> 'fide_format', '') end,
      fide_id = case when v_cat = 'fide' then nullif(btrim(coalesce(v_m ->> 'fide_id', '')), '') end,
      fide_rating = case when v_cat = 'fide' then nullif(v_m ->> 'fide_rating', '')::int end,
      position = nullif(v_m ->> 'position', '')::int,
      awards = v_awards,
      evidence_url = nullif(btrim(coalesce(v_m ->> 'evidence_url', '')), ''),
      tournament_date = nullif(v_m ->> 'tournament_date', '')::date,
      notes = public.contact_clean(v_m ->> 'notes', 2000),
      updated_by = p_actor, updated_at = now()
    where id = p_id;
    v_id := p_id;
    foreach v_k in array array['student_id', 'tournament_name', 'location', 'category', 'fide_format', 'fide_id', 'fide_rating', 'position', 'awards', 'evidence_url', 'tournament_date', 'notes'] loop
      if (to_jsonb(v_old) -> v_k) is distinct from (select to_jsonb(r) -> v_k from public.tournament_records r where r.id = p_id) then
        v_changed := array_append(v_changed, v_k);
      end if;
    end loop;
  end if;

  if v_cat = 'fide' and nullif(btrim(coalesce(v_m ->> 'fide_id', '')), '') is not null and nullif(v_m ->> 'student_id', '') is not null then
    insert into public.student_fide_ids (student_id, fide_id, updated_at) values ((v_m ->> 'student_id')::uuid, btrim(v_m ->> 'fide_id'), now())
    on conflict (student_id) do update set fide_id = excluded.fide_id, updated_at = now();
  end if;

  if p_id is null or cardinality(v_changed) > 0 then
    perform public.write_audit(p_actor, case when p_id is null then 'tournament_record.created' else 'tournament_record.updated' end,
      'tournament_record', v_id::text,
      jsonb_build_object('student_id', v_m ->> 'student_id', 'category', v_cat) ||
      case when p_id is null then '{}'::jsonb else jsonb_build_object('changed_fields', to_jsonb(v_changed)) end);
  end if;
  return jsonb_build_object('ok', true, 'id', v_id, 'warnings', to_jsonb(v_warn));
end $$;

create or replace function public.records_delete(p_actor uuid, p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_r public.tournament_records%rowtype;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_r from public.tournament_records where id = p_id and deleted_at is null for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Record not found.');
  end if;
  update public.tournament_records set deleted_at = now(), deleted_by = p_actor where id = p_id;
  perform public.write_audit(p_actor, 'tournament_record.deleted', 'tournament_record', p_id::text,
    jsonb_build_object('student_id', v_r.student_id, 'tournament_name', v_r.tournament_name));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.records_list(p_actor uuid, p_student uuid default null)
returns table (id uuid, student_id uuid, student_name text, student_level smallint, tournament_name text, location text,
               category text, fide_format text, fide_id text, fide_rating int, "position" int, awards text[], evidence_url text,
               tournament_date date, notes text, updated_at timestamptz, updated_by_name text)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  return query
  select r.id, r.student_id, s.full_name, s.level, r.tournament_name, r.location, r.category, r.fide_format, r.fide_id, r.fide_rating,
         r.position, r.awards, r.evidence_url, r.tournament_date, r.notes, r.updated_at, p.full_name
  from public.tournament_records r
  left join public.students s on s.id = r.student_id
  left join public.profiles p on p.id = r.updated_by
  where r.deleted_at is null and (p_student is null or r.student_id = p_student)
  order by r.tournament_date desc nulls last, r.created_at desc;
end $$;

create or replace function public.records_default_fide(p_actor uuid, p_student uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  return (select fide_id from public.student_fide_ids where student_id = p_student);
end $$;

create or replace function public.records_set_required(p_actor uuid, p_on boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old boolean;
begin
  perform public.require_staff_actor(p_actor);
  select records_required_enabled into v_old from public.app_settings where id = 1 for update;
  update public.app_settings set records_required_enabled = p_on, updated_at = now(), updated_by = p_actor where id = 1;
  if v_old is distinct from p_on then
    perform public.write_audit(p_actor, 'settings.records_required', 'app_settings', '1', jsonb_build_object('from', v_old, 'to', p_on));
  end if;
  return jsonb_build_object('ok', true);
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.records_errors(jsonb, boolean)', 'public.records_save(uuid, uuid, jsonb)', 'public.records_delete(uuid, uuid)',
    'public.records_list(uuid, uuid)', 'public.records_default_fide(uuid, uuid)', 'public.records_set_required(uuid, boolean)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
