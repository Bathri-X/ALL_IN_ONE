-- Text size and font style per person (owner 2026-12-03: "admin may have an eye issue, so they need a big font size and font
-- styles, customizable"). Additive; safe to run more than once.
--   * public.user_display_prefs: one row per account — text size (100–175 %), font style (standard / easy to read), bold text.
--     A table of its own (not a profiles column), so a font change never moves the accounts counter or the engine's version.
--   * read: each signed-in person reads only their own row (RLS); write: only through my_display_prefs_save, called by the web
--     server as that person, checked and audited. It follows the person to every device they sign in on.

create table if not exists public.user_display_prefs (
  user_id    uuid primary key references public.profiles(id) on delete cascade,
  text_size  smallint not null default 100 check (text_size in (100, 112, 125, 150, 175)),
  font       text not null default 'standard' check (font in ('standard', 'easy')),
  bold       boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.user_display_prefs enable row level security;
drop policy if exists user_display_prefs_own on public.user_display_prefs;
create policy user_display_prefs_own on public.user_display_prefs for select to authenticated using (user_id = auth.uid());
revoke all on public.user_display_prefs from anon, authenticated;
grant select on public.user_display_prefs to authenticated;
grant select, insert, update, delete on public.user_display_prefs to service_role;

create or replace function public.my_display_prefs_save(p_actor uuid, p_text_size smallint, p_font text, p_bold boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_before jsonb; v_row public.user_display_prefs%rowtype;
begin
  if p_actor is null or not exists (select 1 from public.profiles where id = p_actor and account_status = 'active') then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_text_size not in (100, 112, 125, 150, 175) or p_font not in ('standard', 'easy') or p_bold is null then
    return jsonb_build_object('ok', false, 'status', 422, 'message', 'Text size 100, 112, 125, 150 or 175 %; font standard or easy; bold yes or no.');
  end if;
  select to_jsonb(d) - 'user_id' - 'updated_at' into v_before from public.user_display_prefs d where user_id = p_actor;
  insert into public.user_display_prefs (user_id, text_size, font, bold, updated_at) values (p_actor, p_text_size, p_font, p_bold, now())
  on conflict (user_id) do update set text_size = excluded.text_size, font = excluded.font, bold = excluded.bold, updated_at = now()
  returning * into v_row;
  perform public.write_audit(p_actor, 'account.display_prefs_saved', 'profile', p_actor::text,
    jsonb_build_object('module', 'account', 'page', 'Text size', 'changes', jsonb_build_object('display', jsonb_build_object(
      'from', v_before, 'to', jsonb_build_object('text_size', v_row.text_size, 'font', v_row.font, 'bold', v_row.bold)))));
  return jsonb_build_object('ok', true, 'text_size', v_row.text_size, 'font', v_row.font, 'bold', v_row.bold);
end $$;

revoke execute on function public.my_display_prefs_save(uuid, smallint, text, boolean) from public, anon, authenticated;
grant execute on function public.my_display_prefs_save(uuid, smallint, text, boolean) to service_role;
