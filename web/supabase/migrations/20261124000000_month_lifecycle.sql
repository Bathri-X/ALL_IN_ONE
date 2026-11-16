-- Clevermate — Step 3: the month lifecycle (Build → review → Publish = lock + sessions + quotas → changes through
-- exceptions, re-synced into the published sessions). One row per month in schedule_months; the engine keeps its own
-- Draft / Finalized flag on the month's run (a Finalized month is never rebuilt, and its classes are the next month's
-- pattern). Safe to run more than once.

create table if not exists public.schedule_months (
  month              char(7) primary key check (month ~ '^\d{4}-\d{2}$'),
  state              text not null default 'draft' check (state in ('draft', 'locked')),
  level_mixing       text check (level_mixing in ('straight', 'mixed')),
  build_summary      jsonb,
  build_task_id      text check (build_task_id is null or char_length(build_task_id) <= 80),
  built_at           timestamptz,
  built_by           uuid references public.profiles(id) on delete set null,
  locked_at          timestamptz,
  locked_by          uuid references public.profiles(id) on delete set null,
  published_at       timestamptz,
  published_by       uuid references public.profiles(id) on delete set null,
  sessions_published int,
  quotas_seeded      int,
  synced_at          timestamptz,
  updated_at         timestamptz not null default now(),
  academy_id         uuid default public.default_academy() references public.academies(id)
);
create index if not exists schedule_months_built_by_idx on public.schedule_months (built_by);
create index if not exists schedule_months_locked_by_idx on public.schedule_months (locked_by);
create index if not exists schedule_months_published_by_idx on public.schedule_months (published_by);
create index if not exists schedule_months_academy_idx on public.schedule_months (academy_id);

alter table public.schedule_months enable row level security;
revoke all on public.schedule_months from anon, authenticated;
grant select on public.schedule_months to authenticated;
drop policy if exists schedule_months_select on public.schedule_months;
create policy schedule_months_select on public.schedule_months for select to authenticated using (public.is_staff());

-- Sessions remember which classes an exception changed (MKCA's ⓒ "Changed" marker) and which exception did it.
alter table public.class_sessions add column if not exists change_marker text check (change_marker is null or change_marker in ('changed'));
alter table public.class_sessions add column if not exists exception_id text check (exception_id is null or char_length(exception_id) <= 120);

/* A finished build (summary from the engine). Refused for a locked month. Audited. */
create or replace function public.schedule_month_record_build(p_actor uuid, p_month text, p_mixing text, p_summary jsonb, p_task_id text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_row public.schedule_months%rowtype;
begin
  perform public.require_staff_actor(p_actor);
  if p_month !~ '^\d{4}-\d{2}$' then raise exception 'Month must be YYYY-MM.' using errcode = '22023'; end if;
  select * into v_row from public.schedule_months where month = p_month for update;
  if found and v_row.build_task_id is not distinct from p_task_id and p_task_id is not null then
    return jsonb_build_object('ok', true, 'recorded', false);   -- the same build reported twice (polling)
  end if;
  if found and v_row.state = 'locked' then
    return jsonb_build_object('ok', false, 'error', 'locked', 'status', 409,
      'message', format('%s is published and locked; it was not rebuilt.', p_month));
  end if;
  insert into public.schedule_months (month, state, level_mixing, build_summary, build_task_id, built_at, built_by, updated_at)
  values (p_month, 'draft', nullif(p_mixing, ''), p_summary, p_task_id, now(), p_actor, now())
  on conflict (month) do update set level_mixing = excluded.level_mixing, build_summary = excluded.build_summary,
    build_task_id = excluded.build_task_id, built_at = now(), built_by = p_actor, updated_at = now();
  perform public.write_audit(p_actor, 'schedule.built', 'schedule_month', p_month,
    jsonb_build_object('module', 'schedule', 'page', 'Schedule · Month plans', 'month', p_month, 'level_mixing', p_mixing,
                       'summary', p_summary - 'schedule_id'));
  return jsonb_build_object('ok', true, 'recorded', true);
end $$;

/* Lock + publish (p_locked true, with the publish counts) or unlock (false). Audited. */
create or replace function public.schedule_month_set_locked(p_actor uuid, p_month text, p_locked boolean, p_publish jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old text;
begin
  perform public.require_staff_actor(p_actor);
  if p_month !~ '^\d{4}-\d{2}$' then raise exception 'Month must be YYYY-MM.' using errcode = '22023'; end if;
  select state into v_old from public.schedule_months where month = p_month for update;
  insert into public.schedule_months (month, state, locked_at, locked_by, published_at, published_by, sessions_published, quotas_seeded, synced_at, updated_at)
  values (p_month, case when p_locked then 'locked' else 'draft' end,
          case when p_locked then now() end, case when p_locked then p_actor end,
          case when p_locked then now() end, case when p_locked then p_actor end,
          (p_publish ->> 'sessions')::int, (p_publish ->> 'quotas_seeded')::int, case when p_locked then now() end, now())
  on conflict (month) do update set
    state = excluded.state,
    locked_at = case when p_locked then now() else public.schedule_months.locked_at end,
    locked_by = case when p_locked then p_actor else public.schedule_months.locked_by end,
    published_at = case when p_locked then now() else public.schedule_months.published_at end,
    published_by = case when p_locked then p_actor else public.schedule_months.published_by end,
    sessions_published = coalesce((p_publish ->> 'sessions')::int, public.schedule_months.sessions_published),
    quotas_seeded = coalesce((p_publish ->> 'quotas_seeded')::int, public.schedule_months.quotas_seeded),
    synced_at = case when p_locked then now() else public.schedule_months.synced_at end,
    updated_at = now();
  perform public.write_audit(p_actor, case when p_locked then 'schedule.published' else 'schedule.unlocked' end, 'schedule_month', p_month,
    jsonb_build_object('module', 'schedule', 'page', 'Schedule · Month plans', 'month', p_month,
                       'from', coalesce(v_old, 'none'), 'to', case when p_locked then 'locked' else 'draft' end) || coalesce(p_publish, '{}'::jsonb));
  return jsonb_build_object('ok', true);
end $$;

/* After a change to a published month: the sessions were re-published from the engine (no extra audit row: the change
   itself is audited by the proxy and publish_class_sessions writes its own). */
create or replace function public.schedule_month_mark_synced(p_month text, p_sessions int)
returns void language sql security definer set search_path = '' as $$
  update public.schedule_months set synced_at = now(), sessions_published = coalesce(p_sessions, sessions_published), updated_at = now()
  where month = p_month
$$;

revoke execute on function public.schedule_month_record_build(uuid, text, text, jsonb, text),
  public.schedule_month_set_locked(uuid, text, boolean, jsonb), public.schedule_month_mark_synced(text, int) from public, anon, authenticated;
grant execute on function public.schedule_month_record_build(uuid, text, text, jsonb, text),
  public.schedule_month_set_locked(uuid, text, boolean, jsonb), public.schedule_month_mark_synced(text, int) to service_role;

-- publish_class_sessions v2: + the "Changed" marker and the exception id (everything else unchanged).
create or replace function public.publish_class_sessions(p_month text, p_sessions jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_s        jsonb;
  v_id       uuid;
  v_keys     text[] := '{}';
  v_upserted int := 0;
  v_cancel   int := 0;
begin
  if p_month !~ '^\d{4}-\d{2}$' then
    raise exception 'Month must be YYYY-MM.' using errcode = '22023';
  end if;
  for v_s in select * from jsonb_array_elements(coalesce(p_sessions, '[]'::jsonb)) loop
    if to_char((v_s ->> 'date')::date, 'YYYY-MM') <> p_month then
      continue;
    end if;
    insert into public.class_sessions as cs (session_key, class_date, start_time, end_time, coach_id, coach_name,
                                             batch_id, batch_label, batch_type, level, level_name, kind, source, status, published_at,
                                             change_marker, exception_id)
    values (v_s ->> 'session_key', (v_s ->> 'date')::date, (v_s ->> 'start_time')::time, nullif(v_s ->> 'end_time', '')::time,
            nullif(v_s ->> 'coach_id', '')::uuid, v_s ->> 'coach_name', v_s ->> 'batch_id', v_s ->> 'batch_label',
            nullif(v_s ->> 'batch_type', ''), nullif(v_s ->> 'level', '')::smallint, v_s ->> 'level_name',
            coalesce(nullif(v_s ->> 'kind', ''), 'regular'), 'scheduler', 'scheduled', now(),
            nullif(v_s ->> 'change_marker', ''), nullif(v_s ->> 'exception_id', ''))
    on conflict (session_key) do update set
      class_date = excluded.class_date, start_time = excluded.start_time, end_time = excluded.end_time,
      coach_id = excluded.coach_id, coach_name = excluded.coach_name, batch_id = excluded.batch_id,
      batch_label = excluded.batch_label, batch_type = excluded.batch_type, level = excluded.level,
      level_name = excluded.level_name, kind = excluded.kind, status = 'scheduled', published_at = now(),
      change_marker = excluded.change_marker, exception_id = excluded.exception_id
    returning cs.id into v_id;
    v_keys := v_keys || (v_s ->> 'session_key');
    v_upserted := v_upserted + 1;

    delete from public.class_session_students where session_id = v_id;
    insert into public.class_session_students (session_id, student_id)
    select v_id, x::uuid from jsonb_array_elements_text(coalesce(v_s -> 'student_ids', '[]'::jsonb)) x
    where exists (select 1 from public.students st where st.id = x::uuid)
    on conflict do nothing;
  end loop;

  update public.class_sessions set status = 'cancelled'
  where month = p_month and source = 'scheduler' and status = 'scheduled' and not (session_key = any(v_keys));
  get diagnostics v_cancel = row_count;

  perform public.write_audit(null, 'scheduler.sessions_published', 'class_sessions', p_month,
    jsonb_build_object('month', p_month, 'sessions', v_upserted, 'cancelled', v_cancel, 'source', 'scheduler', 'module', 'schedule'));
  return jsonb_build_object('ok', true, 'sessions', v_upserted, 'cancelled', v_cancel);
end $$;
revoke execute on function public.publish_class_sessions(text, jsonb) from public, anon, authenticated;
grant execute on function public.publish_class_sessions(text, jsonb) to service_role;
