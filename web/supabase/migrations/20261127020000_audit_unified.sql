-- Clevermate — Step 7b (Group E): ONE Audit page over every append-only history (prompt.md requirement 12, R12, I8).
--   Sources: audit_logs (app + engine changes) · attendance_audit · fee_audit · security_audit · the engine's activity log
--   ("recent changes", saved / refused) · the engine's deleted-records ledger.
--   Each entry: who · what · where (module + page) · when (stored UTC; the page shows IST) · result (success / refused +
--   reason) · before → after. Modules: Today/Dashboard, Schedule, People, Attendance, Fees, Records, Contacts, Action
--   Center, Academy Config, Security. Nothing is copied or changed: old rows are read as they are (old audit types stay
--   readable). Staff only; Security is Super Admin only; Fees / Records / Contacts entries only for a page the server has
--   seen unlocked (p_unlocked) — otherwise only their count. Safe to run more than once.

create or replace function public.try_timestamptz(p text)
returns timestamptz language plpgsql stable set search_path = '' as $$
begin
  if p is null or btrim(p) = '' then return null; end if;
  begin
    return btrim(p)::timestamptz;                                      -- ISO, with or without zone (no zone = UTC here)
  exception when others then
    return to_timestamp(btrim(p), 'YYYY-MM-DD HH12:MI AM') at time zone 'UTC';   -- the engine's "2026-11-01 05:00 PM"
  end;
exception when others then
  return null;
end $$;

/* The module of an audit_logs row: its own metadata.module when given, otherwise from the action name. */
create or replace function public.audit_module(p_action text, p_meta jsonb)
returns text language sql immutable set search_path = '' as $$
  select case
    when lower(coalesce(p_meta ->> 'module', '')) in ('today', 'schedule', 'people', 'attendance', 'fees', 'records', 'contacts',
                                                     'action_center', 'academy_config', 'security') then lower(p_meta ->> 'module')
    when lower(coalesce(p_meta ->> 'module', '')) in ('academy', 'settings', 'curriculum') then 'academy_config'
    when p_action = 'settings.change_delete_pin' then 'security'
    else case split_part(coalesce(p_action, ''), '.', 1)
      when 'student' then 'people' when 'coach' then 'people' when 'account' then 'people' when 'demo' then 'people'
      when 'fide' then 'people' when 'request' then coalesce(nullif(p_meta ->> 'module', ''), 'today')
      when 'scheduler' then 'schedule' when 'schedule' then 'schedule' when 'month_end' then 'schedule'
      when 'holiday' then 'schedule' when 'tournament' then 'schedule'
      when 'change_set' then 'action_center' when 'ticket' then 'action_center' when 'absence' then 'action_center'
      when 'tournament_record' then 'records' when 'records' then 'records'
      when 'contact' then 'contacts' when 'contacts' then 'contacts'
      when 'security' then 'security'
      when 'academy_config' then 'academy_config' when 'settings' then 'academy_config' when 'curriculum' then 'academy_config'
      when 'export' then 'academy_config'
      when 'quota' then 'attendance' when 'attendance' then 'attendance'
      when 'fee' then 'fees'
      else 'today' end
  end
$$;

/* Every audit entry in one shape (newest first). */
create or replace function public.audit_events(p_actor uuid, p_modules text[] default null, p_unlocked text[] default '{}',
                                               p_from timestamptz default null, p_to timestamptz default null, p_q text default null,
                                               p_result text default null, p_limit int default 200, p_before timestamptz default null)
returns table (uid text, at timestamptz, actor_id uuid, actor_name text, actor_role text, module text, page text, action text,
               target_type text, target_id text, target_label text, result text, reason text, changes jsonb, details jsonb, source text)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_super boolean;
  v_from  timestamptz := coalesce(p_from, now() - interval '90 days');
  v_to    timestamptz := coalesce(p_to, now() + interval '1 day');
  v_q     text := lower(btrim(coalesce(p_q, '')));
  v_lim   int := least(greatest(coalesce(p_limit, 200), 1), 500);
begin
  perform public.require_staff_actor(p_actor);
  v_super := public.actor_role(p_actor) = 'super_admin';
  return query
  with ev as (
    select 'log:' || a.id as uid, a.action_timestamp as at, a.actor_user_id as actor_id,
           public.audit_module(a.action, a.metadata) as module,
           coalesce(nullif(a.metadata ->> 'page', ''), '') as page, a.action, a.target_type, a.target_id,
           coalesce(a.metadata ->> 'name', a.metadata ->> 'title', a.metadata ->> 'student_code', a.metadata ->> 'month', a.target_id) as target_label,
           coalesce(nullif(a.metadata ->> 'result', ''), 'success') as result, a.metadata ->> 'reason' as reason,
           case when jsonb_typeof(a.metadata -> 'changes') = 'object' then a.metadata -> 'changes'
                when a.metadata ? 'before' or a.metadata ? 'after' then jsonb_build_object('value', jsonb_build_object('from', a.metadata -> 'before', 'to', a.metadata -> 'after'))
                when a.metadata ? 'from' and a.metadata ? 'to' then jsonb_build_object('value', jsonb_build_object('from', a.metadata -> 'from', 'to', a.metadata -> 'to'))
           end as changes,
           a.metadata - array['changes', 'before', 'after', 'module', 'page', 'result', 'reason'] as details,
           coalesce(nullif(a.metadata ->> 'source', ''), 'app') as source
    from public.audit_logs a
    where a.action_timestamp >= v_from and a.action_timestamp < v_to and (p_before is null or a.action_timestamp < p_before)
    union all
    select 'att:' || x.id, x.at, x.actor_id, 'attendance', 'Approvals', 'attendance.' || x.action, 'attendance',
           coalesce(x.request_id, x.record_id)::text,
           coalesce(st.full_name || coalesce(' · ' || st.student_code, ''), x.session_key) || coalesce(' · ' || to_char(x.class_date, 'DD Mon YYYY'), ''),
           'success', x.reason,
           case when x.prev_status is not null or x.new_status is not null
                then jsonb_build_object('status', jsonb_build_object('from', x.prev_status, 'to', x.new_status)) end,
           x.meta || jsonb_build_object('session_key', x.session_key), 'app'
    from public.attendance_audit x left join public.students st on st.id = x.student_id
    where x.at >= v_from and x.at < v_to and (p_before is null or x.at < p_before)
    union all
    select 'fee:' || x.id, x.at, x.actor_id, 'fees', 'Fees', 'fee.' || x.action, 'fee', coalesce(x.payment_id::text, x.student_id::text),
           coalesce(st.full_name || coalesce(' · ' || st.student_code, ''), '') || coalesce(' · ' || x.year || '-' || lpad(x.month::text, 2, '0'), ''),
           'success', x.reason,
           case when x.before is not null or x.after is not null then jsonb_build_object('value', jsonb_build_object('from', x.before, 'to', x.after)) end,
           '{}'::jsonb, 'app'
    from public.fee_audit x left join public.students st on st.id = x.student_id
    where x.at >= v_from and x.at < v_to and (p_before is null or x.at < p_before)
    union all
    select 'sec:' || x.id, x.at, x.actor_id, 'security', 'Security', 'security.' || x.action, 'page_lock', x.page_key, x.page_key,
           case when x.action ~ '(fail|limited|lockout|denied)' then 'refused' else 'success' end, x.meta ->> 'reason', null,
           x.meta || jsonb_build_object('user_agent', x.user_agent), 'app'
    from public.security_audit x
    where v_super and x.at >= v_from and x.at < v_to and (p_before is null or x.at < p_before)
    union all
    -- The engine's own "recent changes" (MKCA activity log): saved or refused, with the reason
    select 'eng:' || x.id, public.try_timestamptz(x.created_at), null::uuid, 'schedule', 'Recent changes (engine)',
           'engine.' || lower(x.kind), 'engine', coalesce(x.student_id, x.coach), x.title,
           case when lower(x.outcome) ~ '(refus|block|fail|reject)' then 'refused' else 'success' end,
           case when lower(x.outcome) ~ '(refus|block|fail|reject)' then x.detail end, null,
           jsonb_build_object('detail', x.detail, 'month', x.month, 'student', x.student_id, 'coach', x.coach, 'outcome', x.outcome), 'scheduler'
    from scheduler.activity_log x
    where public.try_timestamptz(x.created_at) >= v_from and public.try_timestamptz(x.created_at) < v_to
      and (p_before is null or public.try_timestamptz(x.created_at) < p_before)
    union all
    -- The engine's deleted-records ledger (archived / removed, never erased — owner Q21)
    select 'del:' || x.record_id, public.try_timestamptz(x.deleted_at), null::uuid, 'schedule', 'Deleted & restored (engine)',
           'engine.' || lower(x.record_type) || '.' || lower(x.deletion_scope), lower(x.record_type), x.record_id, x.record_name, 'success', null, null,
           jsonb_build_object('notes', x.notes, 'by', x.deleted_by, 'future_classes', x.affected_future_classes, 'past_classes_kept', x.historical_classes_preserved),
           'scheduler'
    from scheduler.deleted_records x
    where public.try_timestamptz(x.deleted_at) >= v_from and public.try_timestamptz(x.deleted_at) < v_to
      and (p_before is null or public.try_timestamptz(x.deleted_at) < p_before)
  )
  select ev.uid, ev.at, ev.actor_id, pr.full_name, pr.role::text, ev.module,
         coalesce(nullif(ev.page, ''), case ev.module when 'today' then 'Today' when 'schedule' then 'Schedule' when 'people' then 'Students / Coaches'
                                                   when 'attendance' then 'Approvals' when 'fees' then 'Fees' when 'records' then 'Achievements'
                                                   when 'contacts' then 'Contacts' when 'action_center' then 'Action Center'
                                                   when 'academy_config' then 'Settings' when 'security' then 'Security' end),
         ev.action, ev.target_type, ev.target_id, ev.target_label, ev.result, ev.reason, ev.changes, ev.details, ev.source
  from ev
  left join public.profiles pr on pr.id = ev.actor_id
  where ev.at is not null
    and (p_modules is null or cardinality(p_modules) = 0 or ev.module = any(p_modules))
    and (ev.module not in ('fees', 'records', 'contacts') or ev.module = any(coalesce(p_unlocked, '{}')))
    and (ev.module <> 'security' or v_super)
    and (p_result is null or ev.result = p_result)
    and (v_q = '' or lower(concat_ws(' ', ev.action, ev.target_label, ev.target_id, ev.reason, pr.full_name, ev.page, ev.details::text)) like '%' || v_q || '%')
  order by ev.at desc, ev.uid desc
  limit v_lim;
end $$;

/* How many entries each module has in the window, and how many are hidden because its page is locked. */
create or replace function public.audit_event_counts(p_actor uuid, p_unlocked text[] default '{}', p_from timestamptz default null,
                                                     p_to timestamptz default null)
returns table (module text, total bigint, hidden bigint)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_super boolean;
  v_from  timestamptz := coalesce(p_from, now() - interval '90 days');
  v_to    timestamptz := coalesce(p_to, now() + interval '1 day');
begin
  perform public.require_staff_actor(p_actor);
  v_super := public.actor_role(p_actor) = 'super_admin';
  return query
  with m as (
    select public.audit_module(a.action, a.metadata) module from public.audit_logs a where a.action_timestamp >= v_from and a.action_timestamp < v_to
    union all select 'attendance' from public.attendance_audit x where x.at >= v_from and x.at < v_to
    union all select 'fees' from public.fee_audit x where x.at >= v_from and x.at < v_to
    union all select 'security' from public.security_audit x where v_super and x.at >= v_from and x.at < v_to
    union all select 'schedule' from scheduler.activity_log x where public.try_timestamptz(x.created_at) >= v_from and public.try_timestamptz(x.created_at) < v_to
    union all select 'schedule' from scheduler.deleted_records x where public.try_timestamptz(x.deleted_at) >= v_from and public.try_timestamptz(x.deleted_at) < v_to
  )
  select m.module, count(*)::bigint,
         count(*) filter (where m.module in ('fees', 'records', 'contacts') and not (m.module = any(coalesce(p_unlocked, '{}'))))::bigint
  from m group by m.module order by m.module;
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.audit_events(uuid, text[], text[], timestamptz, timestamptz, text, text, int, timestamptz)',
                           'public.audit_event_counts(uuid, text[], timestamptz, timestamptz)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
revoke execute on function public.try_timestamptz(text) from public, anon;
grant execute on function public.audit_module(text, jsonb) to authenticated, service_role;
