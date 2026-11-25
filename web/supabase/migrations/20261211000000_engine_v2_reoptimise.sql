-- Group H, H9 upgrade 2 (07 §6 item 2; owner Q69): re-optimise students already placed within the churn budget. Additive;
-- safe to run more than once.
--   * change_sets.kind gains 'reoptimise' (a better place for a student already placed: preview → apply → Undo)
--   * its bookkeeping is the golden-hour swap's (H4): the churn budget is checked again under a lock when it is applied, the
--     move is logged in the append-only public.engine_moves, Undo frees the budget again
alter table public.change_sets drop constraint if exists change_sets_kind_v4;
alter table public.change_sets drop constraint if exists change_sets_kind_v5;
alter table public.change_sets add constraint change_sets_kind_v5 check (kind in ('absence_reschedule', 'holiday', 'holiday_compensation',
  'tournament', 'grand_tournament', 'bulk', 'student_change', 'waiting_offer', 'golden_swap', 'event_repair', 'class_reschedule', 'reoptimise'));

create or replace function public.engine_waiting_change_applied(p_actor uuid, p_id uuid, p_exception_ids text[], p_result jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_cs public.change_sets%rowtype;
  v_entry uuid;
  v_check jsonb;
  v_res jsonb;
  v_m jsonb;
  v_row jsonb;
  v_moves jsonb;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_cs from public.change_sets where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Change not found.');
  end if;
  if v_cs.kind not in ('waiting_offer', 'golden_swap', 'reoptimise') then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'Not a waiting-list change.');
  end if;
  v_entry := nullif(v_cs.plan ->> 'entry_id', '')::uuid;
  v_moves := coalesce(v_cs.plan -> 'moves', '[]'::jsonb);
  if v_cs.kind in ('golden_swap', 'reoptimise') then
    lock table public.engine_moves in share row exclusive mode;     -- two Admins can never go over the budget together
    v_check := public.engine_churn_check(v_moves);
    if (v_check ->> 'ok')::boolean is not true then
      return v_check;
    end if;
  end if;
  v_res := public.change_set_applied(p_actor, p_id, p_exception_ids, p_result);
  if (v_res ->> 'ok')::boolean is not true then
    return v_res;
  end if;
  if v_cs.kind in ('golden_swap', 'reoptimise') then
    for v_m in select * from jsonb_array_elements(v_moves) loop
      insert into public.engine_moves (student_id, month, change_set_id, entry_id, moved_by)
      values ((v_m ->> 'student_id')::uuid, v_m ->> 'month', p_id, v_entry, p_actor);
    end loop;
  end if;
  if v_entry is not null then
    update public.engine_waiting_list set status = 'placed', change_set_id = p_id, updated_by = p_actor, updated_at = now()
    where id = v_entry and status in ('waiting', 'offered');
    v_row := public.engine_waiting_row(v_entry);
    if v_row is not null then
      perform public.engine_waiting_audit(p_actor, case when v_cs.kind = 'golden_swap' then 'waiting_list.swap_applied' else 'waiting_list.placed' end,
                                          v_row, jsonb_build_object('change_set_id', p_id, 'moves', jsonb_array_length(v_moves)));
    end if;
  end if;
  return v_res || jsonb_build_object('entry', v_row);
end $$;

revoke execute on function public.engine_waiting_change_applied(uuid, uuid, text[], jsonb) from public, anon, authenticated;
grant execute on function public.engine_waiting_change_applied(uuid, uuid, text[], jsonb) to service_role;
