# MAP — Clevermate database (final state of `web/supabase/migrations/`)

Generated 2026-12-04 from the 67 migration files (16,623 lines), read in filename order. `file:line` = migration file (prefix dropped where obvious) and line number. "SD" = `SECURITY DEFINER`, "SR" = EXECUTE granted to `service_role` only (the server calls it with an explicit `p_actor` and the function re-checks the role from `profiles`), "AUTH" = EXECUTE granted to `authenticated` (the browser may call it directly).

Coverage note: the core security, money, quota, lock, purge and mail files were read body by body. The long engine and lifecycle bodies (`student_lifecycle`, `engine_v2_*`, `compensation_*`, `syllabus_groundwork`) were read at the level of signature, grants, audit calls and policies. If you need exact branch logic from those files, open them.

---

## 1. Security model in one screen

| Layer | Rule | Where |
|---|---|---|
| Roles | `profiles.role` ∈ `super_admin / admin / coach` (`app_role` enum). "Coach" also means having a row in `coach_profiles` (multi-role). Active = `account_status='active'`. | 103000000:18,34; 103020000:15 |
| Browser helpers | `current_app_role()`, `is_staff()`, `is_active_user()`, `is_active_coach(uuid)`: SD, AUTH | 103000000:56-70; 103020000:41 |
| Server helpers | `actor_role(p_actor)`, `actor_is_staff`, `require_staff_actor`: SD, SR. **This is the pattern for every Clevermate business function: SR only, explicit `p_actor`, role re-checked.** | 115020000:8-27 |
| Approvers | `profiles.can_approve_attendance`, `actor_can_approve`, `require_approver`. Super Admin always approves; up to 3 chosen Admins. | 128000000:132-230 |
| Owner account | `app_settings.recovery_owner_id`. It can never change (`guard_owner_setting` trigger). The owner profile cannot be deleted, re-roled or deactivated (`guard_owner_profile`, rewritten 128040000:12). | 128000000:24-61 |
| Account writes | `account_action_check(actor,target,action,new_role)` returns an error text or null. The server asks it before every account write. | 128000000:83-130 |
| Table access | `revoke all … from anon, authenticated`, then per-table `grant select` + RLS. Almost every write goes through SD functions. | every file |
| Append-only | `forbid_audit_change()` trigger on the audit tables. The only bypasses are FK set-null (`pg_trigger_depth()>1`) and `clevermate.purge='on'`. `forbid_history_change()` covers the history tables. | 116000000:12; 220000000:36-57; 127000000:42 |
| Engine role | DB role `scheduler_engine` (nologin by default) has full access to schema `scheduler` only. It has no UPDATE/DELETE on `scheduler.audit_logs`. | 115010000:16-20,303-316 |
| Actor for triggers | `set_config('request.jwt.claim.sub', actor)` (`finish_class`, `settings_call`) and `clevermate.actor` / `clevermate.source` GUCs, read by `students_audit` and by the engine's audit view. | 116010000:25; 128000000:252 |

---

## 2. Tables (final state)

RLS is enabled on every table listed. Unless the table is noted as having a policy or grant, it has **no browser access**: it is reached only through SD/SR functions.

### Accounts and settings
| Table | Key columns / purpose | Browser SELECT (RLS) | Writes |
|---|---|---|---|
| `profiles` | id=auth.users, username, full_name, role, account_status, must_change_password, contact_email, phone, availability, designation, academy_id, fide_* (+`_id` per format), name_keep_exact, is_demo, can_approve_attendance | own row or staff (103000000:260) | Server (service role) + `update_my_profile` (AUTH, **not audited**) |
| `coach_profiles` | user_id PK, coach_status, specialization, experience | own or staff (103020000:35) | Server only. The trigger `profiles_ensure_coach_profile` auto-creates it for role=coach. |
| `app_settings` (1 row) | coach_can_delete_classes/month, archive_retention_days, contacts/records_required_enabled, fees_module_enabled, academy_name, academy_logo_path, recovery_owner_id | active users (103000000:265) | `settings_call` (SR) → the 5 settings functions |
| `app_secrets` | `delete_pin` bcrypt hash | none | `set_delete_pin` (SR) / `change_delete_pin` |
| `pin_attempts` | user_id, success, page_key (null = delete PIN), ip_hash | none | PIN functions |
| `recovery_contacts` | Super Admin recovery e-mail + verify token hash | none | `recovery_set_email` / `recovery_verify_email` |
| `academies` | single row `0000…0001` = `default_academy()` | active | — |
| `academy_batch_types`, `academy_hours`, `academy_settings` (has `version`, `tournaments_auto_from`) | academy configuration | active (123000000:131-137) | `academy_config_save` (SR) |
| `academy_config_versions` | config snapshots, append-only | none | `academy_config_save` |
| `level_names` | legacy level name ↔ 1–10 | active | migration only |
| `live_counters` | name → version (accounts / attendance / class_logs) | none | triggers `bump_accounts_version`, `bump_live_counter` |
| `user_display_prefs` | per-user text size / font / bold | own row (219000000:18) | `my_display_prefs_save` (SR, audited) |
| `mail_settings` (1 row) | provider resend/brevo, from_address, api_key_enc (AES-GCM done by the server), key_hint | none (service_role select only) | `mail_settings_save` (SR, Super Admin, audits the provider/sender and `api_key_changed`, never the key) (221000000:10-55) |

### Page locks and security
| Table | Purpose | Notes |
|---|---|---|
| `page_locks` | page_key ∈ contacts / records / fees / settings; enabled, pin_hash (bcrypt 6-digit), leave_seconds | 117000000:12; settings added 128000000:241; timer 203000000:19 |
| `page_unlock_sessions` | sha256 token hash, 30 min idle, 8 h max, last_shown_at, revoked_* | 117000000:23 |
| `pin_recovery_tokens` | single-use reset token, 30 min, owner-only | 117000000:43 |
| `security_audit` | **append-only** audit of locks, PINs and recovery | 117000000:54-76 |

### Students and people
| Table | Purpose | Browser SELECT | Writes |
|---|---|---|---|
| `students` | One student list. full_name, student_code (+previous_codes), level 1–10, level_unresolved, batch_type I/S/G, batch_id, assigned_coach_id, preferred_coach_id, status current/past, left_at/left_on, joining_date, start_date, time_preference, availability jsonb, chesscom/lichess, fide_* + `_id`, notes (admin), standing_exceptions, linked_student_id, replan_from, is_demo, region_timezone, tournament_pref | **every column except `notes`** for any active user (212000000; policy 108000000:143) | Insert/update policy is staff-only (108000000:147-152). Column grants are still open to authenticated, except `status` (revoked 127000000:1125). The normal path is `student_save` (SR). Triggers: `students_before_write`, `students_audit` → `audit_logs`, `students_level_history`, `students_joining_date_guard`, `bump_data_version*`. |
| `student_contacts`, `staff_contacts` | DOB, e-mail, phones, emergency contacts, gender, photo_path | none (118000000:33-36) | `contacts_save_*` (SR, audits field **names** only) |
| `student_id_counters` | per batch-type + level code counters | none | `next_clevermate_id(text,int)` |
| `student_code_reissues` | one-off CM-code reissue log | none | 127010000 |
| `student_credits` | per-student class credit | none | `student_save` (audit `student.credit_changed`) |
| `fide_rating_history` | **append-only** FIDE rating history (`forbid_history_change`) | none | `fide_history_add` (audits `fide.rating_recorded`) |
| `student_break_details` | append-only break history | none | lifecycle functions |
| `student_preference_requests` | pending availability changes (one open per student) | none | `student_preference_save/decide/due` |
| `student_action_tickets` | Action Center tickets (one open per student+kind+ref) | none | `student_ticket_*` |
| `student_level_history` | level over time (trigger + backfill) | none | trigger `students_level_history` |
| `student_topic_marks` | syllabus "learned" marks | none | `syllabus_mark_learned/undo` (audited) |
| `student_time_prefs` | Engine v2 ranked start times / strictness | none | `student_time_prefs_save` (audited) |
| `student_fide_ids` | latest FIDE ID per student (records lock) | none | records functions |
| `lifecycle_requests` | idempotency keys for Convert / Left / Break | none | `lifecycle_request_*` (not audited, by design) |
| `coach_scheduling` | engine_key, capacity, levels, max_in_a_row, max_per_week … | staff or own (123010000:379) | `coach_scheduling_save`, `coach_max_*_save` (audited) |
| `coach_level_priority` | coach order per level | all active (123010000:382) | `coach_priority_set` (audited) |

### Classes, curriculum, attendance, quota
| Table | Purpose | Browser SELECT | Writes |
|---|---|---|---|
| `batches` | **coach class log** (legacy name). Soft delete `deleted_at` | staff all; coach own live rows | coach/staff **direct** insert/update (column grants exclude deleted_*) (103000000:247-310) and `finish_class`. Delete only via the PIN RPCs. **Edits are not audited.** |
| `batch_topics` | topics per class log, snapshots + `finished`, `description` | same rule as the class | `set_class_topics` / `copy_class_topics` (AUTH) |
| `batch_students` | class log ↔ students | staff or owner of the log | `link_batch_students` (SR) |
| `syllabuses`, `syllabus_history` | coach's own syllabus docs and history (trigger) | own or staff | coach direct (own rows) |
| `curriculum_levels/topics/state/versions` | General Curriculum 1–10; topics include `is_other`; versions are optimistic-locked | active (versions: staff) | `curriculum_*` RPCs (AUTH, staff check, `curriculum_publish` → audit) |
| `class_sessions` (+`class_session_students`) | **published schedule**: session_key, date, month (generated), coach, batch, kind, status, change_marker, exception_id, cancel_reason, holiday_id, is_compensation, tournament | staff or own coach | `publish_class_sessions` (SR) only |
| `schedule_months` | month lifecycle (built / locked) + resync queue columns | staff | `schedule_month_*`, `schedule_resync_*` |
| `attendance_requests` + `_students` | coach submission → review | staff or own coach | `attendance_submit/withdraw/review…` |
| `attendance_records` | **official attendance**; `UNIQUE(student_id, session_key) WHERE active` (116000000:89) | staff | review / direct / reverse / correct |
| `monthly_quotas` | quota per student+month, source scheduler/manual | staff | `set_monthly_quota`, `seed_monthly_quotas` |
| `attendance_audit` | **append-only** | staff | `att_audit` |
| `absence_cases` | detected absences → hold/cancel/reschedule | staff, own coach, or assigned coach | `absence_*` (att_audit) |
| `change_sets` | engine change plans (absence_reschedule, holiday, tournament, compensation, golden_swap, reoptimise, vacant…) | staff | `change_set_*` |
| `holidays`, `tournaments`, `tournament_students` | — | staff | `change_set_applied`, `tournament_applied/undone` |
| `compensation_requests` | Group J compensation | staff (214000000:104) | `compensation_request_*` (audited) |
| `month_end_progress` | month-end checklist | none | `month_end_set_step` (audited) |
| `level_tournament_targets` | academic profile targets | none | `tournament_targets_save` (audited) |

### Money (fees module)
| Table | Notes |
|---|---|
| `fee_plans` | monthly_fee numeric(12,2), effective_from = 1st of a month. History is never overwritten (120000000:9). |
| `fee_payments` | year/month/instalment_no/amount/paid_on, status active/voided; `UNIQUE (student,year,month,instalment_no) WHERE active` (120000000:42). There is no delete: a payment is voided with a reason. |
| `fee_audit` | **append-only** (before/after jsonb). service_role has no UPDATE/DELETE/TRUNCATE (120000000:47-71). |

### Engine v2 and Action Center
`engine_waiting_list` (one open entry per student+weekday+start), `engine_moves` (append-only by grants), `engine_events` (**append-only**, filled by triggers on `audit_logs` and `attendance_audit`, 209000000:16-192), `engine_event_repairs`, `schedule_clash_cards`, `engine_policy`. None of them is visible to the browser.

### Schema `scheduler` (engine; not exposed through the Data API)
Tables ported 1:1 from SQLite: `schedules, batches, active_metadata, absolute_baselines, exception_records, assignments_layer, deleted_records, activity_log, historical_coaches, student_prefs (required_classes), coach_rules, data_version, engine_shadow_runs (+proposal_json)`.
Views:
- `students` (over `public.students`, with INSTEAD OF write-back; "delete" = move to Past)
- `coaches` (over `coach_scheduling`/`profiles` since 123020000)
- `audit_logs` (over `public.audit_logs`, insert-only)
- `clevermate_config`, `engine_policy`, `engine_waiting_list`, `engine_moves`, `engine_join_history`, `engine_decision_history`, `engine_offer_history`

`bump_data_version` statement triggers on the engine tables and on the relevant columns of `students`/`profiles`/`holidays`/prefs (115010000:336; 124020000; 128020000).

### Private
`app_private.purge_snapshots`: copies made before any purge. No grants at all, not even service_role (220000000:24-33).

---

## 3. Audit tables

| Table | Written by | Append-only how |
|---|---|---|
| `public.audit_logs` (actor_user_id, action, target_type/id, metadata) | `write_audit()` (SD, SR) from ~all business functions; triggers `students_audit`; engine via the `scheduler.audit_logs` view | trigger `audit_logs_append_only` + truncate revoked (116000000:23-27) |
| `attendance_audit` | `att_audit()` | trigger + service_role has no upd/del/trunc |
| `fee_audit` | `fee_log()` | same |
| `security_audit` | `sec_audit()` | same |
| `engine_events` | `engine_event_insert` / capture triggers | trigger |
| `academy_config_versions`, `fide_rating_history`, `student_break_details` | own functions | trigger |

**Unified reader:** `audit_events(p_actor, modules, p_unlocked, …)` and `audit_event_counts`. Both are SR and staff-only. They merge every source and map each row to a module with `audit_module()`. `p_unlocked` (the pages the caller has unlocked) **is passed in by the server** (127020000:24-176).

---

## 4. Page locks and PINs

- **Delete PIN** (legacy): 4 digits, bcrypt in `app_secrets`. `check_delete_pin` locks after 5 failures in 15 min and audits `security.pin_lockout`. It counts only attempts where `page_key is null` (117000000:79). It is used by `delete_batch_with_pin`, `delete_month_with_pin` (AUTH; `class.delete`, `class.delete_month`) and by `change_delete_pin` (now only via `settings_call`).
- **Page locks**: 4 pages (contacts, records, fees, settings). Each has its own 6-digit bcrypt PIN. `lock_pin_ok` rejects repeated digits and straight runs. `lock_store_pin` refuses a PIN equal to another page's PIN and revokes that page's sessions (117000000:121-154).
- **Session**: the server stores sha256(cookie). `lock_check(user,page,hash)` returns `open/ok/locked`. It slides the 30-minute idle timer and enforces the 8 h cap. Since 203000000 it also enforces "left too long" (`leave_seconds`, default 30), using `last_shown_at`, `lock_presence` and `lock_end_left` (audits `left_timeout`).
- **Browser heartbeat**: `lock_heartbeat(page, proof)` (AUTH). The proof is sha256("cm-presence:"||token_hash). It never unlocks and never moves the idle timer (203010000).
- **Unlock**: `lock_unlock` (SR). Rate limits are 5 failures per user per page in 15 min, and 20 per IP per hour. Writes `unlock_success / unlock_failed / rate_limited` to `security_audit`.
- **Revocation**: `lock_relock`, `lock_revoke_all` (sign-out; neither is audited). The trigger `profiles_revoke_unlocks` revokes on any role or status change.
- **Super Admin admin**: `lock_set_enabled`, `lock_set_pin` (needs the current PIN or a password check done by the server), `lock_set_leave_timer`, `security_overview`.
- **Recovery**: `recovery_set_email` (the first Super Admin to set it becomes owner), then `recovery_verify_email`. `lock_recovery_request` can be called by any staff member, is limited to 3 per page per hour, and the link goes only to the owner's verified address. `lock_recovery_consume` must be called by the owner while signed in, and the token is single-use.
- **Settings lock**: the 5 old browser-callable settings RPCs were revoked from authenticated. The server calls `settings_call(actor, fn, args)` behind the Settings PIN. It impersonates the actor through `request.jwt.claim.sub` (128000000:248-272).
- **What the database actually enforces**: Contacts, records and fees functions only check `require_staff_actor`. **The database does not check the lock.** The lock is enforced by the server route calling `lock_check` (CLAUDE.md "page" on routes).

---

## 5. Money and quota math (all in the DB)

### Fees (120000000)
- **Fee for a month**: `fee_for_month(student, y, m)` returns the latest plan with `effective_from ≤ first day of the month` (:81).
- **One status function for the grid and the dashboard**: `fees_month_status(year)`. It gives one row per student × month, with the state not_enrolled / no_fee / free / paid / partial / unpaid and `pending = max(fee − paid, 0)` (:101-132). `fees_year_grid` and `fees_summary` read from it.
- **Recording a payment** (`fees_record_payment`, :159):
  - locks the student row first (`for update` on students, :175);
  - returns 409 if an active payment already exists, unless `p_new_instalment`;
  - an empty amount defaults to the fee, or to the remainder for a further instalment;
  - instalment number = max + 1;
  - audits `payment_recorded`.
- **Correcting a payment**: `fees_update_payment` keeps before/after in the audit. `fees_void_payment` needs a reason of at least 3 characters. There is no delete.
- **Guard**: `fees_require` = staff check + `fees_module_enabled`.

### Attendance and quota (116000000)
- **Remaining classes are computed, never stored**: `quota − count(active attendance_records in the month)`.
- **No double counting**: the partial unique index on `attendance_records`, plus `on conflict do nothing`. A duplicate is reported back as `already_counted`.
- **Review**: `attendance_review` locks the request row (`for update`). A second reviewer gets "already reviewed". Every student must be either approved or rejected, and a rejection needs a reason. Since 128000000 only approvers can review (self-approval is allowed).
- **Correction**: `attendance_correct` = reverse + direct entry in one transaction. It raises an error (rolling everything back) if the new entry would be a duplicate.
- **Quota writes**:
  - `set_monthly_quota` (manual; quota 0–200, row locked, `att_audit quota_set`);
  - `seed_monthly_quotas` (from the engine; **never overwrites a manual quota**, audits `quota_seeded`).
- **Quota read**: `attendance_quota_rows`, last redefined in 216000000. A compensation class counts **outside** the quota.
- **Joining-date rule**: the triggers `dated_entry_guard` (129020000) refuse attendance, requests, absences, records, FIDE history or fee payments dated before the student's joining date.

---

## 6. Purge and clear-all (220000000)

- **`data_clear_all(actor)`** (SR; the database checks Super Admin; the server checks the Settings PIN and a typed confirmation):
  - takes the advisory lock `clevermate.purge`;
  - snapshots every table in `purge_tables()` ∪ `purge_all_only()` into `app_private.purge_snapshots`;
  - sets `clevermate.purge='on'` (transaction-local), which lets `forbid_*` allow deletes;
  - deletes all student-linked data, plus `audit_logs`, `engine_events`, `attendance_audit`, `fee_audit`, `security_audit`;
  - bumps the live counters and `data_version`;
  - writes one `data.cleared_all` row.
  - **Kept**: accounts, coach rules, curriculum, settings, holidays, PINs.
- **Force delete (227000000)** replaces `coach_purge` / `coach_purge_preview` (dropped) and redefines `data_clear_all(actor, pin)`. Every public function is service_role only and starts with `app_private.force_gate(actor, pin)`: 42501 for a non-Super-Admin, else a jsonb refusal (`not_configured` 409, `locked` 429, `invalid_pin` 403) that commits the failed try (`force_pin_attempts`, 5 / 15 min), or null when the PIN is right.
  - PIN: `force_pin_status`, `force_pin_set` (owner only, 4–8 digits, no trivial PIN, never the deletion PIN; bcrypt in `app_secrets.force_delete_pin`; audit `security.force_pin_set`).
  - Accounts: `account_force_preview`, `account_force_delete` (audit `account.force_deleted`) → `app_private.account_purge_one(actor, target, keep_account)`; refusals in `account_purge_refusal` (self, owner, Super Admin unless the owner) and `coaching_purge_refusal`. Students stay (FK set null); classes, class logs, attendance taken, rules, syllabus, the profile and its audit lines go. Keep-account mode (Admin + Coach on the Coaches page) removes only the coaching.
  - Students: `students_force_delete(actor, pin, ids[])` (1–5000; also non-tournament sessions left with only them; audit `students.force_deleted`).
  - Pages: `force_page_preview`, `force_delete_page(actor, pin, page)`; tables per page in `app_private.page_tables(page)`; accounts per page in `page_accounts`. The audit page writes `audit.cleared` after the wipe, the others `data.page_force_deleted`.
  - `public.purged_identities` (coach engine names / student codes) feeds the engine forget step and the publish guard (`purged_identities_list`, `purged_identities_done`).
  - `purge_all_only()` now also has holidays and the curriculum; `curriculum_reset()` keeps the levels as "Level N"; `purge_touch()` bumps every live counter and `data_version`. Clear all also deletes the engine's `action_%`, `attention_%` and `latest_schedule_%` metadata.
- **Older deletes**: `account_delete` / `coach_delete` (128040000) delete an inactive account and audit `account.deleted` / `coach.deleted`.
- **Archived class logs**: `purge_deleted_batches` was disabled in 124010000 (returns 0) and its cron job was unscheduled.
- **Demo data**: `demo_remove` removes rows flagged `is_demo` (`demo.removed`).

---

## 7. Functions/RPCs callable by the browser (AUTH) — final list

| Function | Check inside | Audit |
|---|---|---|
| `current_app_role`, `is_staff`, `is_active_user`, `is_active_coach` | — | — |
| `delete_batch_with_pin`, `delete_month_with_pin`, `count_month_classes`, `restore_batches` | role + coach setting + delete PIN (restore: staff) | `class.*` |
| `update_my_profile` | active user | **none** |
| `admin_dashboard_stats` | staff or service JWT | — |
| `student_coach_directory` | active | — |
| `can_edit_class`, `set_class_topics`, `copy_class_topics` | owner or staff | **none** |
| `curriculum_rename_level/add/edit/delete/reorder_topics` | staff | `curriculum.*` via `curriculum_publish` |
| `class_reports`, `search_class_reports` | active (all coaches' reports, no private notes) | — |
| `level_from_name/to_name`, `academy_config_json`, `academy_config_errors`, `academy_time_ok`, `hhmm`, `availability_errors`, `student_missing_fields`, `audit_module`, `ist_today`, `is_time_zone` | pure | — |
| `live_version` | active | — |
| `lock_heartbeat` | auth.uid + proof | `left_timeout` |
| `student_academic_profile`, `student_timeline` | any active role (coach view hides admin-only parts) | — |

Everything else (≈250 functions) is **SR**. Each of them takes `p_actor`, checks it with `require_staff_actor` / `actor_role` / `require_approver` / `lock_require_super` / `fees_require`, and writes its audit row in the same transaction.

### Main SR functions and their audit actions

| Area | Functions | Audit actions |
|---|---|---|
| Attendance | `attendance_submit/withdraw/review/approve_matching/direct/reverse/correct`, `finish_class` (class log + request in one transaction) | `att_audit`: submitted, approved, rejected, reversed, corrected, direct_entry … |
| Contacts | `contacts_save_student/staff` | `contact.created/updated` |
| Contacts settings | `contacts_set_required` | `settings.contacts_required` |
| Records | `records_save/delete/list/link_session` | `tournament_record.*`, `records.session_linked` |
| People | `student_save` | via trigger `student.*`, plus `student.credit_changed` |
| Coaches | `coach_scheduling_save`, `coach_priority_set`, `coach_max_in_a_row_save`, `coach_max_per_week_save` | `coach.*` |
| Lifecycle | `student_break_recorded/changed`, `student_left_recorded`, `student_reactivated`, `student_converted` | `student.break_* / left / reactivated / converted` |
| Preferences and tickets | `student_preference_*`, `student_ticket_*` | `student.preference_* / ticket.*` |
| FIDE | `fide_history_add` | `fide.rating_recorded` |
| Schedule | `schedule_month_record_build`, `schedule_month_set_locked`, `publish_class_sessions` | `schedule.built/published/unlocked`, `scheduler.sessions_published` |
| Resync queue | `schedule_resync_request/claim/finish/status` | `schedule.resync_requested` |
| Change sets | `change_set_create/applied/undone`, `tournament_applied/undone`, `compensation_*`, `vacant_batch_*`, `engine_waiting_*`, `engine_event_*`, `schedule_clash_*` | the matching actions in `audit_logs` |
| Academy config | `academy_config_save` | `academy_config.updated` + versions row |
| Engine policy | `engine_policy_save` | `settings.engine_policy_saved` |
| Tournament targets | `tournament_targets_save` | `settings.tournament_targets_saved` |
| Accounts | `owner_change_login`, `account_delete`, `coach_delete`, `link_scheduler_coach` | `account.*`, `coach.*`, `scheduler.coach_linked` |
| Approvers | `attendance_set_approvers` | `attendance.approvers_changed` |
| Mail | `mail_settings_save` | `settings.mail_saved` |

---

## 8. Triggers

| Trigger | Table | Function | Purpose |
|---|---|---|---|
| `*_touch` | `profiles`, `syllabuses`, `batches`, `coach_profiles` | `touch_updated_at` | sets `updated_at` |
| `profiles_guard_super_admin` | `profiles` | — | the last active Super Admin cannot be demoted, deactivated or deleted |
| `profiles_guard_owner` | `profiles` | — | protects the owner account |
| `app_settings_guard_owner` | `app_settings` | — | the owner id never changes once set |
| `profiles_ensure_coach_profile` | `profiles` | — | role=coach gets a `coach_profiles` row |
| `coach_profiles_scheduling_row` | `coach_profiles` | — | creates the `coach_scheduling` row |
| `profiles_approver_flag` | `profiles` | — | approver flag follows the role (audits `attendance.approver_removed`) |
| `profiles_revoke_unlocks` | `profiles` | `lock_revoke_on_role_change` | revokes unlock sessions on a role or status change |
| `bump_accounts_version` | `profiles`, `coach_profiles` | — | live counter for open screens |
| `bump_data_version*` | `profiles`, `students`, engine tables, `holidays`, prefs, `engine_policy` | `scheduler.bump_data_version` / `bump_if_coach_account` | engine cache invalidation |
| `syllabuses_history` | `syllabuses` | `capture_syllabus_history` | keeps syllabus history |
| `batches_guard_instructor` | `batches` | `guard_class_instructor` | a class may only be assigned to an active coach |
| `students_before_write` | `students` | — | tidies input, sets codes, protects history columns |
| `students_audit` | `students` | — | writes `student.*` to `audit_logs` |
| `students_level_history` | `students` | — | records level changes |
| `students_joining_date_guard` | `students` | — | joining-date rule |
| `*_joining_guard` | 6 dated tables | `dated_entry_guard` | refuses entries dated before joining |
| `absence_detect_records`, `absence_detect_requests` | `attendance_records`, `attendance_requests` | `absence_detect_trigger` | detects absences |
| `audit_logs_engine_events`, `attendance_audit_engine_events` | `audit_logs`, `attendance_audit` | — | feed `engine_events` |
| `*_append_only` | audit and history tables | `forbid_audit_change` / `forbid_history_change` | append-only |
| INSTEAD OF | `scheduler.students`, `scheduler.coaches`, `scheduler.audit_logs` | — | engine write-back |

---

## 9. Per-migration changelog

1. `20261103000000_multi_coach_schema`: profiles, app_settings, secrets, pin_attempts, syllabuses + history, batches (class log), audit_logs, write_audit, delete PIN, delete/restore RPCs, syllabus storage bucket, pg_cron purge.
2. `…103010000_fix_coach_account_delete`: syllabus history skips deleted accounts.
3. `…103020000_multi_role_coach_profiles`: coach_profiles, is_active_coach, class-instructor guard, dashboard stats v2.
4. `…108000000_students`: students table, before-write and audit triggers, staff-only writes, coach directory.
5. `…108010000_students_fix_account_delete`: lets the FK set-null cleanup pass the trigger.
6. `…109000000_curriculum_and_weekly_reports`: curriculum tables and RPCs (versioned), batch_topics, class report RPCs.
7. `…109010000_curriculum_conflict_code`: conflict error code 40001 → CU409.
8. `…115000000_clevermate_core`: academies, recovery_contacts, level_names, student scheduler columns, settings columns, class_sessions + publish.
9. `…115010000_scheduler_schema`: `scheduler` schema, engine tables, view bridge to students / coaches / audit, data_version.
10. `…115020000_scheduler_bridge`: actor_* helpers, coach link RPCs, required_classes.
11. `…116000000_attendance`: requests, records, quotas, attendance_audit, forbid_audit_change, all attendance RPCs.
12. `…116010000_finish_class`: class log + attendance request in one transaction.
13. `…117000000_page_locks`: locks, unlock sessions, recovery tokens, security_audit, lock RPCs.
14. `…118000000_contacts`: student/staff contacts, people-photos bucket, contact RPCs.
15. `…119000000_records`: tournament_records, student_fide_ids, records RPCs.
16. `…120000000_fees`: fee_plans, fee_payments, fee_audit, fee RPCs.
17. `…121000000_profile_and_month_end`: student_progress, month_end_progress.
18. `…122000000_fk_indexes`: indexes on every unindexed foreign key.
19. `…123000000_academy_config`: batch types, hours, academy_settings, config versions, config save / impact.
20. `…123010000_people_model`: CM IDs; student/coach scheduling fields; coach_scheduling, level priority, batch_students, gender; student_save, people_search.
21. `…123020000_engine_sync`: engine views rebuilt over Clevermate data; engine_config_json; live_version.
22. `…123030000_demo_data`: demo_seed / demo_remove.
23. `…124000000_month_lifecycle`: schedule_months, build / publish / lock, publish v2.
24. `…124010000_step4_people_rules`: purge disabled; coach_scheduling_save v2.
25. `…124020000_engine_version_triggers`: data_version bumps only on relevant columns.
26. `…124030000_coach_stats_sessions`: dashboard counts from class_sessions.
27. `…124040000_demo_assist_coaches`: demo assistant coaches.
28. `…125000000_absences_holidays`: change_sets, holidays, absence_cases, compensation columns, absence RPCs, quota rows v2.
29. `…126000000_tournaments`: tournaments, tournament_students, apply / undo, records ↔ session link.
30. `…126010000_records_session`: records_list gains the session label.
31. `…127000000_student_lifecycle`: lifecycle, FIDE per format + history, credits, breaks, tickets, preference requests, people_search v2; status update revoked from the browser.
32. `…127010000_reissue_student_ids`: one-off code reissue (audited by direct insert).
33. `…127020000_audit_unified`: audit_events / audit_event_counts / audit_module.
34. `…128000000_roles_approvers_settings_lock`: owner guard, account_action_check, approvers, settings lock + settings_call, approver-gated review.
35. `…128010000_coach_delete`: coach_delete.
36. `…128020000_coach_engine_links`: any coaching account change bumps the engine.
37. `…128030000_accounts_live_version`: live_counters + accounts version.
38. `…128040000_account_delete_owner_login`: account_delete, owner_change_login.
39. `…129000000_resync_queue_lifecycle_keys`: resync queue, lifecycle idempotency keys, lifecycle functions v2.
40. `…129010000_lifecycle_joining_date`: lifecycle dates may not be before joining.
41. `…129020000_joining_date_records`: dated_entry_guard on 6 tables + students guard.
42. `…129030000_coach_counts`: coach_state, inactive coach count fix.
43. `…130000000_engine_v2_preferences`: student_time_prefs, engine_policy, max_in_a_row.
44. `…201000000_engine_v2_shadow`: engine_shadow_runs.
45. `…202000000_shared_refresh`: one live_version for the browser (AUTH).
46. `…202010000_publish_only_changes`: publish writes only changed sessions.
47. `…202020000_contact_phone_rule`: stricter phone validation.
48. `…203000000_page_lock_timer`: leave_seconds, presence check, lock_status v2.
49. `…203010000_lock_heartbeat_direct`: browser heartbeat with proof.
50. `…204000000_syllabus_groundwork`: "Other" topic, finished / description on topics, level history, topic marks, student_syllabus.
51. `…205000000_student_academic_profile`: tournament targets, coach-safe profile JSON (AUTH).
52. `…206000000_student_timeline`: monthly timeline (AUTH).
53. `…207000000_engine_v2_proposals`: proposal_json.
54. `…208000000_engine_v2_waiting_lists`: waiting list, engine_moves, churn check.
55. `…209000000_engine_v2_events`: engine_events (append-only), repairs, capture triggers.
56. `…210000000_action_center_clash_cards`: clash cards.
57. `…211000000_engine_v2_reoptimise`: change-set kind `reoptimise`.
58. `…212000000_students_notes_private`: `students.notes` hidden from browser SELECT.
59. `…213000000_engine_v2_forecast`: view engine_join_history.
60. `…214000000_compensation_requests`: compensation_requests + RPCs.
61. `…215000000_vacant_batches`: vacant-batch apply / undo.
62. `…216000000_compensation_outside_quota`: quota rows exclude compensation.
63. `…217000000_engine_v2_learning`: decision / offer history views.
64. `…218000000_coach_fairness`: max_per_week.
65. `…219000000_display_prefs`: user_display_prefs.
66. `…220000000_purge`: data_clear_all, coach_purge, purge_snapshots, purge bypass flag.
67. `…221000000_mail_settings`: mail_settings + save.
- Later: `…228000000_owner_pin_reset`: owner_pin_resets (Forgot PIN links for the Force delete / deletion PIN), force_pin_problem / delete_pin_problem (one set of rules; the two PINs never equal), owner_pin_reset_request / _consume.
- Later: `…227000000_force_delete`: Force delete PIN, account / student / page force deletes, purged_identities, data_clear_all(actor, pin); coach_purge dropped.

---

## 10. Where to change X

| To change… | Edit / add a migration redefining |
|---|---|
| Who counts as staff / coach | `actor_role`, `is_staff`, `is_active_coach` (103000000, 103020000, 115020000) |
| Account rules (owner, roles) | `account_action_check`, `guard_owner_profile` (128000000, 128040000) |
| Attendance approval rules | `attendance_review`, `require_approver` (latest in 128000000) |
| Quota math / dashboard | `attendance_quota_rows` (latest 216000000), `seed_monthly_quotas`, `set_monthly_quota` (116000000) |
| Fee status / pending math | `fees_month_status`, `fee_for_month` (120000000) |
| Page lock timings / limits | `lock_check`, `lock_unlock` (117000000 / 203000000), `leave_seconds` |
| A new locked page | `page_locks_page_key_check` (128000000:241) + seed row + server route `page` |
| A new settings action behind the PIN | `settings_call` CASE (128000000:248) |
| What Clear all / an account force delete removes | `app_private.purge_tables`, `purge_all_only` (227000000) |
| What a page's Force delete removes | `app_private.page_tables`, `page_accounts` (227000000) |
| Student validation / codes | `students_before_write` (latest 127000000:118), `student_save` (127000000:508), `next_clevermate_id` |
| Coach-visible student columns | the column grant in 212000000 (new columns stay private by default) |
| Coach academic profile content | `student_header_json`, `syllabus_json`, `student_month_json` (205000000) |
| Engine view of students / coaches | `scheduler.students` (latest 130000000:59), `scheduler.coaches` (latest 218000000:12) |
| Published schedule writes | `publish_class_sessions` (latest 202010000) |
| Audit page modules / sources | `audit_module`, `audit_events` (127020000) |
| Mail settings | `mail_settings_save` (221000000) |
| Curriculum edits | `curriculum_*` (latest 204000000) |

---

## 11. Oddities and risks

1. **The DB does not enforce page locks.** `contacts_*`, `records_*` and `fees_*` only check staff. The PIN is enforced only by server routes (`lock_check`). A server route that forgets `page:` exposes locked data. The offline registry test is the only guard.
2. **Admins can read `audit_logs` directly** (`audit_logs_select` = is_staff, 103000000:313) without any PIN. That bypasses the `p_unlocked` filter of `audit_events`. Contact, record and fee-adjacent metadata in `audit_logs` (field names, tournament names, `settings.mail_saved` sender changes) can be read by an Admin without unlocking. `attendance_audit` is staff-readable in the same way. (`fee_audit` and `security_audit` have no browser grant.)
3. **`students` is still directly writable by staff from the browser**: insert/update column grants plus a staff policy (108000000:137-152; 115000000:92-95). That bypasses `student_save` validation, code issuing and engine sync. Only `status` was revoked (127000000:1125). The audit trigger still fires.
4. **Class log edits are not audited.** Coaches update `batches` directly. `set_class_topics` and `copy_class_topics` write no audit, and neither does `update_my_profile` (phone / e-mail).
5. **The coach academic profile has no per-student scope.** `student_academic_profile` (AUTH) and `student_timeline` let any active coach read any student's academic profile (205000000:315-374). This matches the owner's 2026-11-23 decision ("any student"), but confirm it is intended. All `students` columns except `notes` are also readable by every coach, including `availability`, `standing_exceptions`, `region_timezone`, `linked_student_id` and `is_demo`.
6. **`class_reports` / `search_class_reports`** let any coach see every coach's class reports (topics and homework; notes are excluded). This is by design, but it is wide.
7. **`settings_call` and `finish_class` impersonate the actor** through `set_config('request.jwt.claim.sub', …, true)`. This is safe only because both are SR. `settings_call` resets the value afterwards and `finish_class` does not (it is transaction-local anyway).
8. **Some functions are left at the default PUBLIC EXECUTE.** `level_from_name`, `level_to_name` and `try_timestamptz` were revoked from public and anon. But several pure helpers in later files rely only on `revoke … from public, anon` or have no revoke at all; the bridge functions and `hhmm` were explicitly granted. `default_academy()`, `att_today()`'s cousins `ist_today` and `try_date`, and `lock_pin_ok` sit in the revoke loop. Worth running `\df+` on live to list functions that `anon` can still execute (any SD function created without a revoke inherits PUBLIC EXECUTE).
9. **`delete_batch_with_pin` / `delete_month_with_pin` are still AUTH** (the 4-digit delete PIN). `change_delete_pin` moved behind the Settings lock, but the delete RPCs themselves bypass the server.
10. **`lock_relock`, `lock_revoke_all` and the `lifecycle_request_*` functions are not audited.** This is minor.
11. **The purge allows SQL in `app_private.purge_rows`** (`format('%s', p_where)`). It is safe because the function is private and its inputs come from a constant list, but never expose it.
12. **`data_clear_all` empties all five audit stores**, while CLAUDE.md rule 6 names only "audit rows". A hidden snapshot exists, but it is readable only by the DB owner. There is no retention or cleanup for `purge_snapshots` (it grows with full-database copies).
13. **`publish_class_sessions` audit rows have a null actor** (`write_audit(null, …)`). The same holds for `seed_monthly_quotas`, the ticket sync and the `purge_deleted_batches` remnant. They are attributed to "system".
14. **`check_delete_pin` / `pin_attempts` grow unbounded**, as do `page_unlock_sessions` and `pin_recovery_tokens`. Nothing cleans them up.
15. **`scheduler_engine` is a nologin role.** If someone grants it LOGIN with a weak password, it has full DML on `scheduler.*`, including `student_prefs.required_classes`, the quota seed source.
16. **`app_settings.archive_retention_days` is now meaningless**, because the purge is disabled (124010000).
