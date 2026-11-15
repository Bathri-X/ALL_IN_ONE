-- ♟️ Fix: when two Admins change the curriculum at the same moment, the second one must get an
-- immediate "someone else just changed it" message.
--
-- The first version used error code 40001, which the database API treats as a temporary error and
-- retries automatically — so the request kept retrying until it timed out. This uses a custom code
-- (CU409) instead, which is returned straight away. Nothing else changes; no data is touched.
-- Safe to run more than once.

create or replace function public.curriculum_publish(p_expected int, p_action text, p_summary text, p_details jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare
  v_new int;
begin
  update public.curriculum_state
     set version = version + 1, updated_by = auth.uid(), updated_at = now()
   where id = 1 and version = p_expected
  returning version into v_new;
  if v_new is null then
    raise exception 'The curriculum was just changed by someone else. It has been refreshed. Please check and try again.'
      using errcode = 'CU409';
  end if;
  insert into public.curriculum_versions (version, action, summary, details, changed_by)
  values (v_new, p_action, p_summary, coalesce(p_details, '{}'::jsonb), auth.uid());
  perform public.write_audit(auth.uid(), 'curriculum.' || p_action, 'curriculum', v_new::text,
    jsonb_build_object('summary', p_summary, 'version', v_new) || coalesce(p_details, '{}'::jsonb));
  return v_new;
end $$;

revoke execute on function public.curriculum_publish(int, text, text, jsonb) from public, anon, authenticated;

select 'curriculum conflict fix applied' as status;
