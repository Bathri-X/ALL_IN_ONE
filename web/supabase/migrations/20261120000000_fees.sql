-- Clevermate — Phase 7: Fees (docs/features/04 A), behind the "fees" lock; optional module.
--   fee for month M = latest fee_plan with effective_from ≤ first day of M (history kept, never overwritten)
--   collected = sum of ACTUAL amounts paid; pending = each student's OWN fee − paid, per enrolled month
--   one payment per student+month unless recorded as a further instalment (partial unique index)
--   the grid and the dashboard come from ONE function (fees_month_status) so they can never disagree
--   all money math in the database; every change → fee_audit (append-only)
-- Safe to run more than once.

create table if not exists public.fee_plans (
  id             uuid primary key default gen_random_uuid(),
  student_id     uuid not null references public.students(id) on delete restrict,
  monthly_fee    numeric(12,2) not null check (monthly_fee between 0 and 10000000),
  currency       text not null default 'INR' check (currency ~ '^[A-Z]{3}$'),
  effective_from date not null check (extract(day from effective_from) = 1),
  note           text check (note is null or char_length(note) <= 500),
  created_by     uuid references public.profiles(id) on delete set null,
  created_at     timestamptz not null default now(),
  academy_id     uuid default public.default_academy() references public.academies(id)
);
create index if not exists fee_plans_student_idx on public.fee_plans (student_id, effective_from desc, created_at desc);

create table if not exists public.fee_payments (
  id            uuid primary key default gen_random_uuid(),
  student_id    uuid not null references public.students(id) on delete restrict,
  year          int not null check (year between 2000 and 2200),
  month         int not null check (month between 1 and 12),
  instalment_no int not null default 1 check (instalment_no between 1 and 50),
  amount        numeric(12,2) check (amount is null or amount between 0 and 10000000),
  paid_on       date,
  remarks       text check (remarks is null or char_length(remarks) <= 500),
  status        text not null default 'active' check (status in ('active', 'voided')),
  voided_reason text check (voided_reason is null or char_length(voided_reason) <= 500),
  voided_by     uuid references public.profiles(id) on delete set null,
  voided_at     timestamptz,
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_by    uuid references public.profiles(id) on delete set null,
  updated_at    timestamptz not null default now(),
  academy_id    uuid default public.default_academy() references public.academies(id),
  constraint fee_payments_void check ((status = 'voided') = (voided_at is not null))
);
create unique index if not exists fee_payments_once
  on public.fee_payments (student_id, year, month, instalment_no) where status = 'active';
create index if not exists fee_payments_period_idx on public.fee_payments (year, month) where status = 'active';
create index if not exists fee_payments_student_idx on public.fee_payments (student_id, year, month);

create table if not exists public.fee_audit (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  actor_id   uuid references public.profiles(id) on delete set null,
  actor_role text,
  action     text not null,
  student_id uuid,
  year       int,
  month      int,
  payment_id uuid,
  before     jsonb,
  after      jsonb,
  reason     text
);
create index if not exists fee_audit_time_idx on public.fee_audit (at desc);
create index if not exists fee_audit_student_idx on public.fee_audit (student_id, at desc);
drop trigger if exists fee_audit_append_only on public.fee_audit;
create trigger fee_audit_append_only before update or delete on public.fee_audit
  for each row execute function public.forbid_audit_change();

alter table public.fee_plans    enable row level security;
alter table public.fee_payments enable row level security;
alter table public.fee_audit    enable row level security;
revoke all on public.fee_plans, public.fee_payments, public.fee_audit from anon, authenticated;
revoke update, delete, truncate on public.fee_audit from service_role;

-- ───────────────────────────── Helpers ─────────────────────────────
create or replace function public.fee_log(p_actor uuid, p_action text, p_student uuid, p_year int, p_month int, p_payment uuid,
                                          p_before jsonb, p_after jsonb, p_reason text)
returns void language sql security definer set search_path = '' as $$
  insert into public.fee_audit (actor_id, actor_role, action, student_id, year, month, payment_id, before, after, reason)
  values (p_actor, (select role::text from public.profiles where id = p_actor), p_action, p_student, p_year, p_month, p_payment, p_before, p_after, p_reason);
$$;

create or replace function public.fee_for_month(p_student uuid, p_year int, p_month int)
returns numeric language sql stable security definer set search_path = '' as $$
  select p.monthly_fee from public.fee_plans p
  where p.student_id = p_student and p.effective_from <= make_date(p_year, p_month, 1)
  order by p.effective_from desc, p.created_at desc limit 1
$$;

create or replace function public.fees_require(p_actor uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  if not coalesce((select fees_module_enabled from public.app_settings where id = 1), true) then
    raise exception 'The Fees module is turned off.' using errcode = '42501';
  end if;
end $$;

/*
 * THE single source for the grid and the dashboard: one row per student per month of p_year.
 * state: not_enrolled (before joining / after leaving) · no_fee · free (fee 0) · paid · partial · unpaid
 */
create or replace function public.fees_month_status(p_year int)
returns table (student_id uuid, "month" int, fee numeric, paid numeric, payments int, state text, pending numeric)
language sql stable security definer set search_path = '' as $$
  with months as (select generate_series(1, 12) m),
  base as (
    select s.id sid, m.m,
           make_date(p_year, m.m, 1) mstart,
           (make_date(p_year, m.m, 1) + interval '1 month - 1 day')::date mend,
           s.joining_date, s.left_at,
           public.fee_for_month(s.id, p_year, m.m) fee
    from public.students s cross join months m
  ),
  pay as (
    select fp.student_id sid, fp.month m, sum(coalesce(fp.amount, 0)) paid, count(*)::int n
    from public.fee_payments fp where fp.year = p_year and fp.status = 'active' group by 1, 2
  )
  select b.sid, b.m, b.fee, coalesce(p.paid, 0), coalesce(p.n, 0),
         case
           when (b.joining_date > b.mend or (b.left_at is not null and b.left_at::date < b.mstart)) and coalesce(p.n, 0) = 0 then 'not_enrolled'
           when b.fee is null then case when coalesce(p.n, 0) > 0 then 'paid' else 'no_fee' end
           when b.fee = 0 then 'free'
           when coalesce(p.paid, 0) >= b.fee then 'paid'
           when coalesce(p.paid, 0) > 0 then 'partial'
           else 'unpaid'
         end,
         case
           when (b.joining_date > b.mend or (b.left_at is not null and b.left_at::date < b.mstart)) and coalesce(p.n, 0) = 0 then 0
           when b.fee is null or b.fee = 0 then 0
           else greatest(b.fee - coalesce(p.paid, 0), 0)
         end
  from base b left join pay p on p.sid = b.sid and p.m = b.m
$$;

-- ───────────────────────────── Plans & payments ─────────────────────────────
create or replace function public.fees_set_plan(p_actor uuid, p_student uuid, p_fee numeric, p_from date, p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old numeric; v_from date := date_trunc('month', p_from)::date; v_id uuid;
begin
  perform public.fees_require(p_actor);
  if p_fee is null or p_fee < 0 or p_fee > 10000000 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Enter a monthly fee of 0 or more.');
  end if;
  if not exists (select 1 from public.students where id = p_student) then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  v_old := public.fee_for_month(p_student, extract(year from v_from)::int, extract(month from v_from)::int);
  insert into public.fee_plans (student_id, monthly_fee, effective_from, note, created_by)
  values (p_student, round(p_fee, 2), v_from, left(nullif(btrim(coalesce(p_note, '')), ''), 500), p_actor)
  returning id into v_id;
  perform public.fee_log(p_actor, 'plan_set', p_student, extract(year from v_from)::int, extract(month from v_from)::int, null,
    jsonb_build_object('monthly_fee', v_old), jsonb_build_object('monthly_fee', round(p_fee, 2), 'effective_from', v_from), p_note);
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

/*
 * Mark a month paid. Without p_new_instalment a second active payment for the same month is refused
 * ("no duplicate payment unless recorded as a separate instalment"). Amount defaults to that month's fee.
 */
create or replace function public.fees_record_payment(
  p_actor uuid, p_student uuid, p_year int, p_month int, p_amount numeric, p_paid_on date, p_remarks text, p_new_instalment boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_fee numeric; v_amount numeric := p_amount; v_n int; v_id uuid; v_exists int;
begin
  perform public.fees_require(p_actor);
  if p_year not between 2000 and 2200 or p_month not between 1 and 12 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Invalid month.');
  end if;
  if not exists (select 1 from public.students where id = p_student) then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  if p_paid_on is not null and p_paid_on > (now() at time zone 'Asia/Kolkata')::date + 1 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'The payment date cannot be in the future.');
  end if;
  -- Serialise payments of one student (two admins clicking the same cell).
  perform 1 from public.students where id = p_student for update;
  select count(*) into v_exists from public.fee_payments where student_id = p_student and year = p_year and month = p_month and status = 'active';
  if v_exists > 0 and not coalesce(p_new_instalment, false) then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409,
      'message', 'This month already has a payment. Record it as a further instalment, or edit the existing payment.');
  end if;
  v_fee := public.fee_for_month(p_student, p_year, p_month);
  if v_amount is null then
    if v_fee is null then
      return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Enter the amount (no monthly fee is set for this student).');
    end if;
    v_amount := case when v_exists > 0 then greatest(v_fee - coalesce((select sum(amount) from public.fee_payments where student_id = p_student and year = p_year and month = p_month and status = 'active'), 0), 0) else v_fee end;
  end if;
  if v_amount < 0 or v_amount > 10000000 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Enter an amount of 0 or more.');
  end if;
  select coalesce(max(instalment_no), 0) + 1 into v_n from public.fee_payments where student_id = p_student and year = p_year and month = p_month and status = 'active';
  insert into public.fee_payments (student_id, year, month, instalment_no, amount, paid_on, remarks, created_by, updated_by)
  values (p_student, p_year, p_month, v_n, round(v_amount, 2), coalesce(p_paid_on, (now() at time zone 'Asia/Kolkata')::date),
          left(nullif(btrim(coalesce(p_remarks, '')), ''), 500), p_actor, p_actor)
  returning id into v_id;
  perform public.fee_log(p_actor, 'payment_recorded', p_student, p_year, p_month, v_id, null,
    jsonb_build_object('amount', round(v_amount, 2), 'paid_on', coalesce(p_paid_on, (now() at time zone 'Asia/Kolkata')::date), 'instalment_no', v_n), null);
  return jsonb_build_object('ok', true, 'id', v_id, 'instalment_no', v_n, 'amount', round(v_amount, 2));
end $$;

create or replace function public.fees_update_payment(p_actor uuid, p_id uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old public.fee_payments%rowtype; v_new public.fee_payments%rowtype;
begin
  perform public.fees_require(p_actor);
  select * into v_old from public.fee_payments where id = p_id for update;
  if not found or v_old.status <> 'active' then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Payment not found.');
  end if;
  begin
    update public.fee_payments set
      amount  = case when p_fields ? 'amount' then round(nullif(p_fields ->> 'amount', '')::numeric, 2) else amount end,
      paid_on = case when p_fields ? 'paid_on' then nullif(p_fields ->> 'paid_on', '')::date else paid_on end,
      remarks = case when p_fields ? 'remarks' then left(nullif(btrim(coalesce(p_fields ->> 'remarks', '')), ''), 500) else remarks end,
      updated_by = p_actor, updated_at = now()
    where id = p_id returning * into v_new;
  exception when invalid_text_representation or check_violation or datetime_field_overflow or invalid_datetime_format then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Check the amount and date.');
  end;
  perform public.fee_log(p_actor, 'payment_updated', v_old.student_id, v_old.year, v_old.month, p_id,
    jsonb_build_object('amount', v_old.amount, 'paid_on', v_old.paid_on, 'remarks', v_old.remarks),
    jsonb_build_object('amount', v_new.amount, 'paid_on', v_new.paid_on, 'remarks', v_new.remarks), null);
  return jsonb_build_object('ok', true);
end $$;

/* "Unticking" = void with a reason (never delete). */
create or replace function public.fees_void_payment(p_actor uuid, p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old public.fee_payments%rowtype;
begin
  perform public.fees_require(p_actor);
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Give a reason for undoing the payment.');
  end if;
  select * into v_old from public.fee_payments where id = p_id for update;
  if not found or v_old.status <> 'active' then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Payment not found or already undone.');
  end if;
  update public.fee_payments set status = 'voided', voided_reason = left(btrim(p_reason), 500), voided_by = p_actor, voided_at = now(),
         updated_by = p_actor, updated_at = now()
  where id = p_id;
  perform public.fee_log(p_actor, 'payment_voided', v_old.student_id, v_old.year, v_old.month, p_id,
    jsonb_build_object('amount', v_old.amount, 'paid_on', v_old.paid_on, 'status', 'active'), jsonb_build_object('status', 'voided'), btrim(p_reason));
  return jsonb_build_object('ok', true);
end $$;

-- ───────────────────────────── Reads ─────────────────────────────
/* Year grid: one row per student (current, or with activity / enrolment in the year). */
create or replace function public.fees_year_grid(p_actor uuid, p_year int)
returns table (student_id uuid, full_name text, status text, level smallint, joining_date date, current_fee numeric, months jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.fees_require(p_actor);
  return query
  with st as (select * from public.fees_month_status(p_year)),
  pays as (
    select fp.student_id sid, fp.month m,
           jsonb_agg(jsonb_build_object('id', fp.id, 'instalment_no', fp.instalment_no, 'amount', fp.amount, 'paid_on', fp.paid_on, 'remarks', fp.remarks) order by fp.instalment_no) list
    from public.fee_payments fp where fp.year = p_year and fp.status = 'active' group by 1, 2
  )
  select s.id, s.full_name, s.status::text, s.level, s.joining_date,
         public.fee_for_month(s.id, extract(year from now())::int, extract(month from now())::int),
         jsonb_agg(jsonb_build_object('month', st.month, 'fee', st.fee, 'paid', st.paid, 'state', st.state, 'pending', st.pending,
                                      'payments', coalesce(p.list, '[]'::jsonb)) order by st.month)
  from public.students s
  join st on st.student_id = s.id
  left join pays p on p.sid = s.id and p.m = st.month
  group by s.id
  having s.status = 'current' or bool_or(st.state <> 'not_enrolled')
  order by s.full_name;
end $$;

/* Dashboard numbers for a year, or one month of it — from the same fees_month_status rows as the grid. */
create or replace function public.fees_summary(p_actor uuid, p_year int, p_month int default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  perform public.fees_require(p_actor);
  with st as (select * from public.fees_month_status(p_year) where p_month is null or month = p_month),
  billable as (select * from st where state in ('paid', 'partial', 'unpaid')),
  per_student as (
    select student_id, bool_and(state = 'paid') all_paid from billable group by student_id
  ),
  monthly as (
    select m.m as month,
           coalesce((select sum(coalesce(fp.amount, 0)) from public.fee_payments fp where fp.year = p_year and fp.month = m.m and fp.status = 'active'), 0) collected,
           coalesce((select sum(s2.pending) from public.fees_month_status(p_year) s2 where s2.month = m.m), 0) pending,
           (select count(*) from public.fees_month_status(p_year) s3 where s3.month = m.m and s3.state = 'paid')::int paid_count,
           (select count(*) from public.fees_month_status(p_year) s4 where s4.month = m.m and s4.state in ('partial', 'unpaid'))::int unpaid_count
    from generate_series(1, 12) m(m)
  )
  select jsonb_build_object(
    'year', p_year, 'month', p_month,
    'total_students', (select count(*) from per_student),
    'paid_students', (select count(*) from per_student where all_paid),
    'pending_students', (select count(*) from per_student where not all_paid),
    'collected', coalesce((select sum(coalesce(fp.amount, 0)) from public.fee_payments fp
                            where fp.year = p_year and fp.status = 'active' and (p_month is null or fp.month = p_month)), 0),
    'pending_amount', coalesce((select sum(pending) from st), 0),
    'currency', 'INR',
    'monthly', (select jsonb_agg(to_jsonb(monthly) order by month) from monthly)
  ) into v;
  return v;
end $$;

create or replace function public.fees_history(p_actor uuid, p_student uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.fees_require(p_actor);
  return jsonb_build_object(
    'plans', (select coalesce(jsonb_agg(jsonb_build_object('monthly_fee', p.monthly_fee, 'effective_from', p.effective_from, 'note', p.note,
                                                          'created_at', p.created_at, 'by', (select full_name from public.profiles where id = p.created_by))
                                        order by p.effective_from desc, p.created_at desc), '[]'::jsonb)
              from public.fee_plans p where p.student_id = p_student),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'year', f.year, 'month', f.month, 'instalment_no', f.instalment_no,
                                                             'amount', f.amount, 'paid_on', f.paid_on, 'remarks', f.remarks, 'status', f.status,
                                                             'voided_reason', f.voided_reason)
                                           order by f.year desc, f.month desc, f.instalment_no), '[]'::jsonb)
                 from public.fee_payments f where f.student_id = p_student));
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.fee_log(uuid, text, uuid, int, int, uuid, jsonb, jsonb, text)', 'public.fee_for_month(uuid, int, int)', 'public.fees_require(uuid)',
    'public.fees_month_status(int)', 'public.fees_set_plan(uuid, uuid, numeric, date, text)',
    'public.fees_record_payment(uuid, uuid, int, int, numeric, date, text, boolean)', 'public.fees_update_payment(uuid, uuid, jsonb)',
    'public.fees_void_payment(uuid, uuid, text)', 'public.fees_year_grid(uuid, int)', 'public.fees_summary(uuid, int, int)',
    'public.fees_history(uuid, uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
