# Feature 09 — Compensation Management & Vacant Batch Management (owner request 2026-12-02)

> The owner's brief, pasted word for word, is reproduced in full as **§4 and §5** below (nothing of it is dropped).
> This file's job is to point every part of it at the real Clevermate code it must reuse, flag where it already
> overlaps something built, and set the owner's defaults for the few things the brief leaves open — per CLAUDE.md
> rule 10 (no business rule guessed).

**Built in Clevermate (`ALL_IN_ONE`) only.** Multi-Branch Clevermate never gets this directly — see §6.

**Not in scope / already covered elsewhere:** the whole-class Reschedule the owner asked for on 2026-11-23 is Engine
v2 phases H5–H6 (`07_engine_v2.md`), not this. The per-absence Reschedule button in Action Center → Absences
(`05_absence_and_holidays.md`) stays exactly as it is — Feature 1 below is a second, independent entry point that
happens to call the same engine machinery.

---

## 1. What this must reuse — read before writing a line of code

The brief's own rule is "reuse first, never duplicate business logic, never create parallel schedule stores." Here is
exactly what that means in this codebase:

| The brief asks for | Already exists as | Use it, don't rebuild it |
|---|---|---|
| Level 1–10 isolation, ±-adjacent mixing, batch capacities (Individual 1 / Squad 4 / Group 7–8) | **Academy Configuration**, read into `SystemConfig` by `scheduler/app/clevermate_config.py` — `batch_types` (codes `G`/`L`/`I`; `L` **is** "Squad," already named that), `isolated_levels`, `level_mixing` | Read these at runtime. Never hardcode `7`, `8`, `4`, or `1` — the academy can change them in Settings. |
| Coach qualification / availability / workload / monthly-quota / same-day-duplicate / Sunday-tournament checks | The engine's rule book — `option_builder.py`, `rule_engine.py`, `validator.py` (v1) and Engine v2's `engine_v2/rules/` | Call these. A second copy of any hard rule is the one thing the brief explicitly forbids. |
| "Existing coach first, then partial coverage, then fallback" slot-finding | Already built for the single-absence Reschedule: `option_builder.py` builds exactly this ranking with `missing=1` (`05_absence_and_holidays.md` §A) | Feature 1 (§2) calls the **same function with `missing=N`** (1–10) instead of a new matcher. |
| Finding a vacant seat and a quota-deficient student to fill it | Engine v2's `waiting.py` (waiting lists / auto-offers, H4) and `reoptimise.py` (H9 upgrade 2, "Into a group" — a lonely Group/Squad student moved into another class with room) | Feature 2 (§2) reuses this matching logic. It is genuinely new as a *standing, admin-facing list of every vacancy* — today's logic acts from one student's side, not as a browsable board. |
| Action Center cards, change sets, Undo, "fix all," background re-sync | `engine_v2/action_center.py`, `server/core/changeSets.ts`, the resync/autoRepair system (H6, H9 upgrade 2) | Both new sections are two more card types on the same board, committed the same way. No parallel notification system. |
| "Single source of truth, zero stale caches, codebase-wide sync" | This is just how Clevermate already works: one Supabase database, the existing resync/change-set system invalidates every consumer | Confirming this still holds for the two new features is §2's J5 — it is a verification step, not new architecture. |
| Manual admin override of auto-suggestions | The existing manual seating/override handler used elsewhere in scheduling | Call it; don't write a second "manually add a student" path. |

**Phase 0 of the brief** ("full codebase & dependency discovery") is folded into J1's "before coding" step below
rather than a standalone phase — a whole phase that changes nothing is pure overhead (the same lesson from the
Multi-Branch rescale). The map still gets written and reported; it just isn't its own stop-and-wait round trip.

## 2. The two features, in Clevermate's own terms

### Feature 1 — Compensation Management (new, admin-initiated, reuses the engine's slot-finder)

Unlike the existing per-absence Reschedule (reactive: one detected absence → one proposed slot), this is **proactive
and bulk**: an admin picks a student, asks for 1–10 compensation classes at once with day-wise availability, and gets
a ranked, dry-run set of suggestions across the whole month before anything is written. It is a new entry point into
the same ranking logic, not a new ranking logic.

New table: `compensation_requests` (§4's "Persistent Compensation Data Storage" — kept as the brief specifies).

**Built 2026-12-02 (J1, backend)** (report: `docs/PROGRESS.md` "Group J — phase J1"; decisions: `DECISIONS.md` 2026-12-02 Group J).
- Engine `app/engine/compensation_request.py` (read-only): `compensation.candidate_units` — new, shared with the absence
  Reschedule's `single_class_options` — wraps `option_builder.gather_units`; the Admin's times go in as the student's own
  availability (`student_day_starts`: the whole class inside a time; other days Not Available; Sunday only with the override);
  ranking: needs-OK last · Group / Squad seats before new classes · existing coach → other coaches → coaches at their monthly
  number · date · time · coach priority; recommended = the best class of each date until the count. Endpoints (router
  `clevermate.py`): `POST /api/plans/compensation-request` (dry run; `release_class_ids` frees the student's own class when one
  is replaced; a past or unbuilt month → 409), `…/context` (form prefill), `…/classes` (the request's classes in the schedule
  now, by marker).
- Web: migration `20261214000000_compensation_requests.sql` (table, staff-only RLS, change set kind `compensation_request`,
  `compensation_request_create / _update / _cancel`, `compensation_change_applied / _undo_check / _undone`, every write audited
  in its transaction); `server/routes/compensationRequests.ts` (10 routes, staff); `server/lib/compensation.ts` (the input checks);
  `server/core/changeSets.ts` (the new kind's bookkeeping and Undo check).
- The booked classes are ordinary C classes: `compensation_for[code] = {kind: "request", request_id, slot_id, ref, missed_label}`.
- Answered 2026-12-02: Q93 free seats first, then the same coach; Q94 compensation classes are an explicit separate factor, not the monthly quota.

**Built 2026-12-02 (J2, screens)** (`web/src/features/compensation/`): `CompensationSection.tsx` (Action Center → Compensation: empty state, request cards, given classes with their live state, Move / Remove / Edit / Cancel, Undo toast), `RequestDialog.tsx` (student, month, count 1–10, day-wise times, Sunday override, note; the student's level, batch type, count, coach and own times are fetched at once), `SuggestionsDialog.tsx` (preview with the origin badge, coach role, seats; tick to approve; replace mode), `api.ts`; `shared/compensationTimings.ts`. The shared `AvailabilityEditor` gained an optional `lockedDays` prop.

### Feature 2 — Vacant Batch Management (mostly reuse, genuinely new as a standing board)

A persistent Action Center section listing every Group/Squad batch with an open seat (Individual excluded — the
brief is explicit), each with the quota-deficient students who'd fit, built from the same compatibility and
vacancy-matching logic as `waiting.py`/`reoptimise.py`, plus the explicit manual-override path for adding a
quota-complete student anyway, visually distinguished from auto-suggestions.

**Built 2026-12-02 (J3, backend)** (decisions: `DECISIONS.md` 2026-12-02 Group J, J3).
- Engine `app/engine_v2/vacancies.py` (read-only), on `waiting._Board` (+ `verdict_added`): `vacant_board(month)` — batches = weekly
  Group / Squad classes (weekday, start, coach) from tomorrow, listed while a date has a seat free, open seats every date / some dates /
  per date, the roster, ≤ 8 targeted students each; `fill_plan(month, key, student, mode, dates)` — apply-many ops, `suggested` (only
  while classes are needed, at most that many) or `override` (any student; only the quota filter lifted). Endpoints
  `POST /api/v2/vacant-batches/board`, `POST /api/v2/vacant-batches/plan`.
- Web: migration `20261215000000_vacant_batches.sql` (change set kind `vacant_batch`; `vacant_batch_change_applied` — audit
  `vacant_batch.filled` / `vacant_batch.override_added`, an override needs a reason; `vacant_batch_undo_check` / `_change_undone` —
  refused once attended); `server/routes/vacantBatches.ts` (`GET /api/vacant-batches`, `POST /api/vacant-batches/assign`, staff);
  `server/core/changeSets.ts` (the kind's bookkeeping and Undo).
- Answered 2026-12-02: Q95 a suggested fill is permanent, an override is this month only; Q96 an override may go outside the student's times when the Admin acknowledges it.

**Built 2026-12-02 (J4, screens)** (`web/src/features/vacantBatches/`): `VacantBatchesSection.tsx` (Action Center → Vacant batches: batch cards, per-date free seats, suggested students with Add, Manual override, the month's fills with Undo, empty states), `api.ts`.

## 3. Owner decisions (defaults — build these; CLAUDE.md rule 10)

| # | Question | Default |
|---|---|---|
| CQ1 | Does Compensation Management replace the Absences → Reschedule button? | No. They stay independent and both write the same kind of "C" compensation class, so they never conflict. |
| CQ2 | Exact Group/Squad capacity numbers | Read live from Academy Configuration, never hardcoded (confirmed: Group defaults 7–8, Squad defaults 4, both are editable in Settings). |
| CQ3 | Can a compensation request span two months? | No — one request, one target month, matching the brief's "scheduling_month" field; a student needing more spans next month gets a second request. |
| CQ4 | Does declining all suggestions cancel the request? | No — it stays `pending` until the admin explicitly cancels or approves a (possibly empty-for-now) subset; re-running the scan later picks up new vacancies. |
| CQ5 | Who can see Vacant Batch Management / Compensation Management? | Admin + Super Admin, same as every other Action Center section; Coaches don't decide either (matches the brief, matches `05`). |

## 4. The owner's brief — domain rules and feature spec (verbatim)

> *(Preserved in full from the owner's message; this is the authority for every rule number cited above and below.)*

### CLEVERMATE DOMAIN INVARIANTS (strictly enforced in both features)

**1. Level system (straight numeric, Level 1 to Level 10):** Level 1 matches only Level 1; Level 2 matches only
Level 2 (never mixed with each other or anything else); Levels 3–8 follow the existing ± compatibility rules (never
crossing down into 1 or 2); Levels 9–10 follow the existing configured rules.

**2. Batch types & capacities (strict isolation):** Individual max 1; Squad max 4; Group max 7–8 (exact configured
value); never mix batch types.

### Feature 1 — Compensation Management (Action Center)

Standalone section, idle until the admin initiates a request.

- **Input form:** student selector (auto-fetches level, batch type, monthly quota, completed/scheduled counts,
  current coach, constraints); compensation count, integer, hard-capped 1–10, enforced on both ends; day-wise
  availability windows for every day Sunday–Saturday; an explicit Sunday-tournament-override toggle.
- **Monthly schedule analysis (read-only dry run):** scans the target month without mutating anything and returns
  ranked suggestions enforcing: level & batch isolation; timing strictly inside the entered windows; coach priority
  (existing coach first, then partial coverage for the remainder, then fallback — always respecting qualifications,
  workload/utilization limits, availability, zero conflicts; for Individual, student availability and existing-coach
  preference first); slot discovery order (Group/Squad: search the whole month for vacant seats first, only then
  propose new slots from overlapping availability; Individual: always a new 1-on-1 slot, never combined with
  Group/Squad); integrity guards (never over capacity, never double-book a coach, never break same-day-duplicate
  rules).
- **Suggestion preview & manual approval:** each suggestion shows date/time, level & batch type, assigned coach
  (existing vs. alternative, clearly marked), available seating, and an "Existing Vacant Slot" vs. "New Suggested
  Slot" badge. Generating suggestions never touches the live schedule; only admin-approved suggestions commit
  transactionally to the schedule and the compensation store.

### Feature 2 — Vacant Batch Management (Action Center)

Separate, independent section.

- **Scope & detection:** Group and Squad only (Individual fully excluded). Shows every batch with
  `current_students < max_capacity` and the exact open-seat count; full batches never appear. Updates in real time
  on any student deletion/leave/break/removal, any seating change, or a batch filling up (zero stale entries).
  Produces no clutter when there's nothing to show.
- **Targeted suggestions:** never the full roster — only students with `remaining_needed > 0` against their monthly
  quota, whose availability matches the slot, whose level and batch type are compatible, and who have no
  conflicting/duplicate booking that day.
- **Manual admin override:** an admin can always add any student to a vacant batch, even one who's already met
  quota, via the existing manual seating/override path — never blocked by the automatic quota filter. Auto-suggested
  (quota-needed) and manual-override additions are visually and structurally distinguished.

### Persistent compensation data storage

A dedicated, indexed table (Clevermate's own DB conventions), isolated from transient UI state, preserved across
schedule regenerations and month transitions. Fields: `id`; `scheduling_month` (`YYYY-MM`); `student_id` + name,
level, batch_type, existing_coach_id; `requested_count` (1–10); `approved_count`; `available_timings` (structured
Sun–Sat + `sunday_override` flag); `assigned_slots` (date, time, coach, batch/slot reference, existing-vacant vs.
new-slot); `batch_type`; `level`; `status` (`pending`/`approved`/`modified`/`cancelled`); `created_at`/`updated_at`.
Lifecycle transitions handled cleanly; nothing lost across a month's regeneration.

### Complete codebase-wide page synchronization

All schedule/academy pages read from the single authoritative schedule source — never a disconnected per-page copy.
Every approve/edit/reassign-coach/change-seating/cancel/remove on a compensation class or vacant-batch assignment
propagates atomically to every discovered page: Student Schedule, Training, Coach Schedule, Today's Page, Full
Schedule, Students Page, Coaches Page, Student Details, Coach Details, and any other linked view. Student data
(class details, assigned schedules, completed/remaining counts, monthly quotas), coach data (assigned classes,
workload, utilization), batch/seating data (occupied/vacant/full status), and every schedule/training view update
immediately — zero hard refreshes, zero duplicates, zero stale caches.

## 5. Execution & verification plan (the owner's checklist, kept in full)

1. Discovery first — present the architectural map (reused functions, schema changes, new modular files, every
   discovered page/hook) before editing code.
2. Backend first — compensation persistence schema/migration, modular compensation & vacant-batch services,
   transactional approval/assignment/edit/remove endpoints, authoritative sync hooks.
3. Frontend next — the two Action Center sections matching Clevermate's existing design system, centralized
   state/cache invalidation across every discovered view, existing Action Center sections preserved untouched.
4. End-to-end verification — run and confirm every item:
   - [x] Compensation cap rejects `> 10`; Sunday override permits Sunday slots only when explicitly toggled on.
   - [x] Level 1 matches only Level 1; Level 2 matches only Level 2; Levels 3–8 follow existing ± rules; Levels 9–10
         follow existing rules.
   - [x] Individual (1), Squad (4), Group (7–8, exact configured value) stay strictly isolated and capacity-correct.
   - [x] Existing coach ranks first; partial coverage and fallback coaches respect qualifications, workload, zero
         conflicts.
   - [x] Group/Squad checks existing vacant slots before proposing new ones; Individual always proposes a new 1-on-1
         slot.
   - [x] Unapproved compensation previews make zero DB or schedule mutations.
   - [x] Vacant Batches includes only Group and Squad, updates immediately on every triggering change, hides full
         batches immediately.
   - [x] Vacant Batches suggests only quota-deficient compatible students; Manual Override permits quota-complete
         students and labels them clearly.
   - [x] Approve → Edit → Reassign Coach → Remove sync immediately across every discovered page with accurate quotas
         and coach utilization.
   - [x] Compensation records persist across reloads and month changes; the regular scheduling engine is completely
         untouched.

**Verified 2026-12-02 (J5)** — every item above, with its proof: `docs/PROGRESS.md` "Group J — phase J5" (the table maps each item to the tests that prove it). Owner Q94 built in J5: an attended class from a compensation request brings its own allowance (migration `20261216000000`), so it never reads as "over quota".

## 6. Build order & models

| Phase | What it does | Model · effort |
|---|---|---|
| J1 | Discovery (folded in) + Compensation Management backend: `compensation_requests` table, the dry-run suggestion service calling `option_builder` with `missing=N`, day-wise availability, Sunday override, approval/commit endpoints | **Opus 5.5 · xhigh** |
| J2 | Compensation Management screens: the input form, suggestion preview with origin badges, manual approval, Action Center section | **Sonnet 5.5 · high** (→ Opus after 2 fails) |
| J3 | Vacant Batch Management backend: real-time vacancy detection (Group/Squad only), targeted quota-deficient matching reusing `waiting.py`/`reoptimise.py`, manual-override endpoint reusing the existing override handler | **Opus 5.5 · xhigh** |
| J4 | Vacant Batch Management screens: the vacancies list, auto-suggested vs. manual-override students clearly distinguished, empty state | **Sonnet 5.5 · high** (→ Opus after 2 fails) |
| J5 | Prove it: the full verification checklist (§5) run and confirmed, codebase-wide sync checked on every discovered page, existing Action Center sections untouched, full regression | **Opus 5.5 · high** |

## 7. Rules for every phase

- No business rule is guessed — §3's defaults are it; anything else gets written down with a default in
  `docs/OPEN_QUESTIONS.md` and building continues.
- Nothing is deleted; cancelling a compensation request keeps its history (`status = cancelled`), never a row
  removed.
- Every phase ends with: files changed, tests added, numbers, what to click to see it, next phase/model/send-line —
  same reporting style as every other Group.
- `npm run lint`, `npm run build`, `npm run test:offline`, `npm run test:security`, scheduler pytest, and
  `npm run check:integrity` stay green at the end of every phase.
- Never test or benchmark against the live Supabase project — local Postgres or a data copy only.
- Commit only when the owner asks.
