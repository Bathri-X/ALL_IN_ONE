# Map: web/src/features/ (front-end feature modules)

Generated 2026-12-04 from a line-by-line read of every file under `web/src/features/`. Paths are relative to `web/src/features/`; `:N` = line number. Roles: SA = Super Admin, A = Admin, C = Coach. "Locked" = page-lock (PIN) via `locks/LockGate`; the server answers 423 and the UI shows the PIN screen. Every mutation is checked again on the server (see `web/server/routes/*`). Hiding a button here never enforces anything.

## Shared patterns (used across folders)
- **HTTP**: `apiFetch` (`lib/api`) -> `/api/*`. Some reads go straight to Supabase under RLS:
  - `students` / `profiles` selects (search, DirectEntry, studentRef, SchedulerCoachLinks)
  - RPCs `student_coach_directory`, `lock_heartbeat`, `student_academic_profile`, `student_timeline`
- **Change sets**: preview -> `/api/change-sets/:id/apply` -> toast with Undo (`/undo`); closing the dialog calls `/discard`.
  - Used by absences, holidays, tournaments, Action Center, waiting lists, engine-event repairs and clashes.
- **Live refresh**: `useLiveVersion(reload)` re-fetches when anyone changes the schedule. `invalidateShared` / `refreshNavCounts` refresh the badges.
- **Engine reads**: `schedule/useEngine.tsx`. It returns `{state, reload}`; `EngineView` renders spinner, "engine waking up", error with Retry, then the children.
  - Engine proxy: `schedule/engineApi.ts:10` `E='/api/schedule/engine'`.
- **Typed confirmations**: `StrictConfirm` makes the user type a word: UNDO, APPLY, CONFIRM, LEFT, CLEAR, the month (unlock). Every force delete uses `features/forceDelete/ForceDeleteDialog.tsx` instead: the Force delete PIN plus DELETE.
- **Idempotent saves**: `students/lifecycle.ts` `saveSafely` adds a `request_id`, so retrying a timed-out save does not apply it twice.
- **URL state**: filters live in the URL via `useUrlState` (`lib/navigation`).
- **Dates**: shown in IST (`toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})`).

---

## absences/
| File | Screens / dialogs | Role | API |
|---|---|---|---|
| AbsenceSections.tsx | Action Center sections `absences`, `on_hold`, `holiday`. Contains: Hold dialog; Cancel dialog (reasons `CANCEL_REASONS` :21); bulk-select bar :145-153; holiday groups with "Reschedule all suggested"; Undo holiday (StrictConfirm UNDO) | A/SA | `api.ts` absences.* and holidays.compensatePreview, then changeSets.apply |
| HolidaysPanel.tsx | Holiday table :85-98. "Add holiday" accepts one day, a range or several dates, for the whole academy or only some coaches. Preview, then StrictConfirm APPLY, then Undo | A/SA | `/api/holidays`, `/api/holidays/preview` |
| RescheduleDialog.tsx | Absence reschedule: slot options with a "next month" toggle and manual slot entry. Preview, then apply; discard on close | A/SA | `/api/absences/:id/options`, `/api/absences/reschedule/preview` |
| TournamentsPanel.tsx | Tournaments for the month, plus TournamentForm (manual or grand). Steps: plan, preview, StrictConfirm CONFIRM (`danger={false}`), apply. Undo through the change set | A/SA | `/api/tournaments?month`, `/plan`, `/preview` |
| api.ts | The client for these screens | | `/api/absences` (list, hold, cancel, reopen, :id/options, reschedule/preview); `/api/my/absences` (C); `/api/class-statuses`; `/api/change-sets/*`; `/api/holidays*` (list, preview, :id/compensate/preview); `/api/tournaments*`. Helpers `clock12`, `shortDate` |

- State: local `busy` / `msg`, plus toasts with Undo. Hold and cancel can be reopened.

## academy/api.ts
- Config cache with listeners:
  - `loadAcademyConfig` reads the config; the `useAcademyConfig` hook exposes it.
  - `previewAcademyConfig` -> POST `/api/academy-config/preview`.
  - `saveAcademyConfig` -> PUT `/api/academy-config` with `{version, confirm_hash, reason}`.
  - `listConfigVersions` lists past versions.
- Odd: a try/catch that only rethrows (:61-64).

## account/DisplayDialog.tsx
- Text size and font, with a live preview. PUT `/api/account/display`.
- `DisplayButton` sits in the header. All roles (it only sets the user's own preference).

## attendance/
- **ChooseApprovers.tsx**: GET/PUT `/api/attendance/approvers`. Only SA can edit; the number of approvers is capped.
- **DirectEntry.tsx**: A/SA record attendance directly (`attendanceApi.direct`). Students come straight from Supabase. Odd: the `addId` state is unused (:26).
- **FinishClassForm.tsx**: coach drawer that saves the class log and attendance together (POST `/api/attendance/finish`). Odd: `addId` / `addStudent` are dead code left from before the PersonPicker.
- **api.ts**: endpoints under `/api/attendance/`:
  - status-summary, finish, direct, history, quota (GET/PUT)
  - requests: list, `:id/withdraw` (C), `:id/review` (A), approve-matching
  - records `:id/reverse|correct`
  - `STATUS_TONE` / `STATUS_LABEL` maps.

## audit/, records/
- Both folders are empty. Achievements live in pages/; the lock label `records` is "Achievements" (`locks/api.ts`).

## coaches/
- The old CoachPurgeDialog is gone; see `forceDelete/` below.

## forceDelete/ (Super Admin only; the server and DB refuse everyone else)
- **api.ts**: `forceApi` for `/api/force-delete/*` and Clear all; `TABLE_LABELS` names the tables a page delete reports.
- **ForceDeleteDialog.tsx**: the one confirm step (what goes, PIN, DELETE; a `blocked` reason disables it).
- **AccountForceDelete.tsx**: one account (Coaches and Admins tables, trash button on rows that are not the owner or you).
- **ForcePageButton.tsx**: a page's Force delete (Coaches page tabs, Class reports, Curriculum, Attendance & quota, Month-end close, Fees, Achievements, Contacts, Audit).
- Students page: tick boxes, Select all and a per-row delete, using `forceApi.deleteStudents`.
- `settings/ForcePinSettings.tsx`: the owner creates / changes the PIN; other Super Admins see whether it is set.
- **CoachRules.tsx**: scheduling rules per coach. GET `/api/coaches/scheduling`, shown as a table with a drawer form.
  - Saves with PATCH `/api/coaches/:id/scheduling`, then **separate** PUTs for max-in-a-row and max-per-week (not atomic).
  - Default caps `[4,4,4,4,4,5,2]`.
  - Odd: `c.levels.sort` mutates state while rendering (:92).
- **SchedulerCoachLinks.tsx**: links engine coach names to Clevermate profiles (`scheduling.coachLinks` / `linkCoach` -> `/api/schedule/coach-links`). Profiles are read from Supabase.

## compensation/
- **CompensationSection.tsx**: request list with filters. RequestCard shows the live slots, with Remove / Move / Cancel.
- **RequestDialog.tsx**: student; month (up to 6 months ahead); count 1-10; availability; Sunday override.
- **SuggestionsDialog.tsx**: scan, tick suggestions, approve or replace. New requests are created before approving.
- **api.ts**: `/api/compensation-requests`:
  - list, student/:id, :id, create (POST), update (PUT), scan
  - `:id/approve`, `:id/classes/replace`, `:id/classes/remove`, `:id/cancel`
- Roles: A/SA.

## contacts/validation.ts
- `contactErrors` and the `REQUIRED` fields list.
- `resizeImage`: at most 800px, 5MB input limit, jpeg/png/webp only.
- Used by the locked Contacts page (Locked: `contacts`).

## fees/PaidPendingDonut.tsx
- SVG donut for paid vs pending, coloured with tokens.
- The fee table itself is in `pages/FeesPage` (Locked: `fees`).

## locks/
- **LockGate.tsx**: wraps locked pages.
  - On 423 it shows the PIN screen.
  - Sends a presence heartbeat (rpc `lock_heartbeat`).
  - Listens for the `cm:page-locked` window event and has a "Lock now" button.
- **api.ts**: `/api/locks`, `/api/locks/:page/unlock|lock|presence|forgot`.
  - `LOCK_LABELS`: contacts, records = "Achievements", fees, settings.

## people/api.ts
- `/api/people/search`, `/api/people/lookup`.
- `createStudent` POST `/api/students`; `saveStudent` PATCH `/api/students/:id`.

## search/GlobalSearch.tsx
- Opens with Ctrl+K. Searches students with Supabase `ilike`; coaches are listed only for staff.
- Quick actions, e.g. `/fees?student=`.
- Odd: when the Supabase client is null, people results are never cleared or shown, and nothing tells the user.

## sessions/api.ts
- `/api/my/sessions` (C), `/api/sessions`, `/api/students/:id/sessions`.
- `rosterName` adds the "(C)" compensation marker.

## settings/  (Settings page is Locked: `settings`; many sections are SA only)
| File | What | API |
|---|---|---|
| AcademyConfigSettings.tsx | Edit a draft, check the changes, save. StrictConfirm when the server says `needs_confirm`; handles `stale`. Sticky save bar; history list | academy/api.ts |
| AcademySettings.tsx | Academy fields. Fees-module toggle (SA) | PUT `/api/settings/academy`, `/api/settings/fees-module` |
| EngineExplained.tsx | Rule registry, read only | engine.config |
| EnginePolicySettings.tsx | Engine policy. Shadow sections need the `ENGINE_V2_SHADOW` / `ENGINE_V2_APPLY` flags | GET/PUT `/api/settings/engine-policy`; `/api/engine/shadow`, `/shadow/run`, `/shadow/runs/:id` (polls 100x3s), `/shadow/apply` (polls 60x3s); `/api/engine/switchover`, `/preferences/infer`, `/rule-book` |
| EngineSettings.tsx | Engine settings in a generic JSON form; rebuilds the month after saving. PriorityMatrix keeps paused coaches last | engine.updateSettings; PUT `/api/coach-priority/:level` |
| ImportSettings.tsx | Excel master upload and template. **Clear all data** (SA, Force delete PIN + DELETE) | `scheduling.upload('master')`; POST `/api/admin/data/clear-all` |
| LearningSuggestions.tsx | Applies learned weights | `/api/engine/learning`; engine.updateSettings or the student's time-preferences PUT |
| MailSettings.tsx | Mail service, sender, API key (write only); test e-mail | GET/PUT `/api/security/mail`, POST `/api/security/mail/test` |
| SecuritySettings.tsx | Per lock: on/off, timer, PIN. Recovery e-mail. Export | `/api/security/overview`, PUT `/api/security/locks/:page`, `/locks/:page/timer`, POST `/locks/:page/pin`, `/api/security/recovery-email`, `/api/admin/export` |
| TournamentTargetsSettings.tsx | Tournament targets (SA) | GET/PUT `/api/settings/tournament-targets` |
| ValidationSettings.tsx | Validation rules | PUT `/api/settings/validation` |

## students/
- **AcademicProfileView.tsx**: the coach-safe profile. Shows:
  - header, syllabus donut, attendance for the month, tournaments, timeline
  - staff only: "Mark as learned" / Undo (POST `/api/students/:id/syllabus/marks`, `marks/:id/undo`)
- **academicProfile.ts**: rpc `student_academic_profile` / `student_timeline`, falling back to `/api/students/:id/academic` and `/timeline`. Shared cache.
- **FideHistoryCard.tsx**: tries `/fide-history/records`, then falls back to `/fide-history`.
- **PreferredTimes.tsx**: ranked start times and a copyable WhatsApp question. Odd: calls `navigator.clipboard` directly instead of `copyToClipboard`.
- **StudentActions.tsx**: dialogs for Convert, Edit, Change preference, Break, Left, Reactivate. Uses `useSafeSave` (request ids) and PlanChooser.
- **StudentChangesSection.tsx**: student tickets. PlanDialog, ExtendDialog, RejectDialog, LeftFromTicket (typed LEFT).
- **StudentForm.tsx**: drawer form.
  - Time preferences are saved by a separate PUT after the main save (not atomic).
  - Credit is sent only when it changed. `TIME_ZONES` list.
- **StudentPanel.tsx**: the provider plus `StudentName`, `StudentNames`, `StudentProfileButton`; links to `/students/:id/progress`.
- **StudentSchedulePanel.tsx**: actions, break history, level change (`engine.changeLevel`).
- **SyllabusCard.tsx**: GET `/api/students/:id/syllabus` and MarkDialog. It duplicates the syllabus section of AcademicProfileView.
- **lifecycle.ts**: endpoints:
  - `/api/students/status`, `/past`
  - `/api/students/:id/`: lifecycle, fide-history, convert/preview, convert, preference, break (+ extend / resume / cancel), leave, reactivate
  - `/api/student-tickets`: plans, preview, decide, undo
  - helpers `saveSafely`, `istToday`, `niceDate`
- **studentRef.ts**: turns a student code into an id via Supabase, including `previous_codes`.

## today/
- **CoachToday.tsx** (C):
  - sessions for the last 7 days; requests for the last 21 days
  - "Finish class" and "Log a class" (`?log=1`)
- **StaffToday.tsx** (A/SA): `/api/today/staff`.
  - The fees, records and birthdays cards go through `useLocked`; a 423 shows "Locked".
  - `approveMatching`.
  - Odd: `todayStr` is computed by hand in local time, not IST.
  - Odd: imports `inr` from `pages/FeesPage` (a feature importing from a page).
- **MonthHealth.tsx**: engine.actionCenter plus activeSchedule.
  - Retries while the engine wakes up (12x5s).
  - "Needs you" shows the top 5. Also shows ResyncNotice.
- **ScheduleCard.tsx**: `scheduling.months`.

## vacantBatches/
- **VacantBatchesSection.tsx**: batch cards with SuggestedDialog and ManualDialog.
  - A manual override needs a reason of at least 3 characters.
  - The ack / level-apart switches appear only once the server's error text matches a regex (fragile).
- **api.ts**: GET `/api/vacant-batches?month`, POST `/api/vacant-batches/assign` (`confirm:true`).

## schedule/  (the Legacy Scheduler screens, rebuilt; all A/SA except the read-only views)
**Engine and API layer**
- **engineApi.ts**: the `engine.*` proxy to `/api/schedule/engine/*` (:10), covering:
  - effective, activeSchedule, validate, baseline*, generateNextMonth, promoteEffective
  - actionCenter, board, previewFix / acceptFix / acceptFixesBulk / acceptBatchIdea, undo
  - exceptions, revertException, applyException / validateException
  - coachWhatsApp, studentWeek / coachWeek, deletedRecords / restoreDeleted, smartBatches, consolidation
  - attentionIssues / resolveIssue, plans, actualCompleted, changeLevel, config, updateSettings
- `scheduling.*` (non-engine calls):
  - status `/api/schedule/status`
  - months `/api/schedule/months` :243
  - build and buildStatus `/api/schedule/build[/:task]` :245-247
  - unlock :248, publish
  - coachLinks / linkCoach :250
  - upload `/api/schedule/upload` (base64 in JSON :253-256)
- `engineFiles.*`: Excel and .ics downloads (`downloadEngineFile` :261).

**Hooks and helpers**
- **useEngine.tsx**: loader plus `EngineView` (exhaustive-deps disabled :52).
- **shared.tsx**: `monthLabel`, `addMonths`, `slotMinutes`, `batchLabel`, `weekStart`, violation helpers.
- **lookups.ts**: `useCoaches` -> `/api/coaches/scheduling` :22.
- **timetables.ts**: `splitTimetables`, `timetableRows`.
- **changes.ts**: Proposal model (`moveProposal`, …).
  - `checkChange` = `engine.validateException` :115; `saveChange` = `engine.applyException` :142.
- **rebuild.ts**: build, then poll `buildStatus` :21-24.

**Month-level screens**
- **MonthBar.tsx**: banner shared by every scheduling page.
  - Previous / This month / Next month / month picker; status badge (Published·locked / Built·draft / Not built) :76-78.
  - Figures: classes, quotas met, seats, unresolved :79-91; "Out of date" when stale :127.
  - Compact mode saved in localStorage `cm_monthbar_compact` :26.
  - Build button opens BuildScheduleDialog :143.
- **MonthPlans.tsx**: build and publish, plus the protected schedule (baseline).
  - Build / Build again :97; **Publish & lock** :102 (ConfirmDialog :240-259, `scheduling.publish`).
  - Publish again :107; **Unlock** via StrictConfirm typed month :261-279, with an Undo toast that locks again.
  - Upload Excel (asks first if a schedule is already active :207); Template; Export active; Generate from previous month :144-152; Save effective as new version (promote :230).
  - Draft Activate is disabled while there are blocking problems :165-167; Discard :198.
  - PlanContents :305: tabs for roster, timetable and validation report. Shows at most 500 / 600 rows.
  - SoFarThisMonth :420: completed classes plus attendance (`engine.actualCompleted` and `attendanceApi.statusSummary`).
- **BuildScheduleDialog.tsx**: Straight / Mixed build, polls every 2s, shows a locked state. Also exports `BuildSummaryCard`.
- **RebuildMonthButton.tsx**: disabled when the month is locked (:22).
- **ResyncNotice.tsx**: published months that are re-syncing or failed.
  - GET `/api/schedule/resync`. If no worker picks a month up, the page itself drives `/resync/run` (:62).
  - Retry calls `/resync/retry` :98.

**Viewing and editing classes**
- **FullSchedule.tsx**: month matrix.
  - Filters in the URL :25-31: q, coach, level, from, to, sort, view.
  - Excel export; Validate shows "Valid (0 violations)" plus historical problems :39-53.
  - Matrix shows at most 600 rows :127,141. Board view (cards by date, at most 31 days :163) supports drag-onto-class, then ChangeDialog :72-81.
  - Edit opens ClassEditor.
- **DayPlanner.tsx**: day ribbon with drag and drop.
  - Uses a module-level `dragging` variable; day statuses from `absences.statuses`; changes go through ChangeDialog.
- **WeekView.tsx**: read-only grid of coaches x days; `engine.effective` for every month the week touches :14.
- **PersonSchedule.tsx**: Student and Coach schedule.
  - Student side: BreakBanner :32-56 (paused pattern from lifecycle.info); `StatusBadge` / `useClassStatuses` :58-80 (`absences.statuses`).
  - The .ics download is locked until 100% of the quota is scheduled; staff can still "Download anyway".
  - Data from `engine.effective` + `activeSchedule` (:93, :178).
- **ClassEditor.tsx**: drawer with modes edit / new / add_student. CancelClass; candidates come from engine.effective.
- **ChangeDialog.tsx**: checkChange, then saveChange. A reason of 5+ characters is needed when an exception is required.
- **RuleProblems.tsx**: hard / soft violations. Blocking rules stop the save; others need a kind (Rule exception / Compensation / Manual change) and a reason. The class is then marked Changed.
- **ClassMarkers.tsx**: C / Changed / 🏆 markers. Revert calls `engine.revertException`.
- **RescheduleDialog.tsx** (schedule/): POST `/api/schedule/reschedule/options` :47, then `/preview` :62, then the change set.

**Coach-facing output and history**
- **CoachWorkload.tsx**: per-coach load and "held" (attendance statusSummary). Excel, .ics and Dispatch.
- **DispatchDialog.tsx**: WhatsApp text (`engine.coachWhatsApp`), Excel / ics, wa.me link, print portal. Print CSS is hard-coded.
- **EngineChanges.tsx**: change log `/api/engine-events?month`.
  - Ask for a repair: `/api/engine-events/:id/repair…`, then apply or undo the change set :228-237.
  - Dismiss needs a reason of 3+ characters :246-253 (POST `/:id/dismiss`).
  - "Coach away" dialog posts `/api/engine-events/coach-away`. Runs auto repairs.
- **RecentChanges.tsx**: one app-wide store; GET `/api/recent-changes?limit=40&since=` :53.

**Waiting lists**
- **WaitingLists.tsx**:
  - `/api/waiting-lists?all=1` :65; board `/board?month` :71
  - prepare :91 -> change set; status :94
  - re-optimise `/reoptimise?month` :235, then `/reoptimise/prepare` :241
  - add an entry POST `/api/waiting-lists` :294

**Action Center** (`ActionCenter.tsx` and `actionCenter/`)
- **ActionCenter.tsx**: tabs `SECTIONS` :38-48; advanced view at `?view=advanced`.
  - Keys: J / K / Enter / U / "/".
  - Fix actions: previewFix, acceptFix, acceptFixesBulk, acceptBatchIdea, reassignBatchCoach.
  - Item actions: resolveItem, snoozeItem, undo, undoExceptions.
  - Polls every 10s, at most 48 times.
- **ActionCenterBoard.tsx**: `engine.board`.
  - FixDialog: `/api/action-center/fix/preview`, then apply.
  - Runs auto repairs on mount; polls 4s x 45.
- **actionCenter/BoardExtras.tsx**:
  - Fix all: `/api/action-center/fix-all/preview` :29.
  - Clashes: `/api/action-center/clashes?month` :100; `/:id/options` :106; `/:id/preview` :115; `/:id/dismiss` :168.
  - Auto `/api/engine-events/auto` :182.
- **actionCenter/MoreSections.tsx**:
  - coach availability :47; deleted records and restore :97-101; exceptions and revert :142-146
  - smart batches :186; consolidation :214
  - bulk quota fixes (actionCenter, then plans, then acceptFixesBulk, with undo) :257-314
  - attention issues and resolve :343-352
- **actionCenter/FixPreview.tsx**: preview of a fix; `EXCEPTION_KINDS`.
- **actionCenter/ItemCard.tsx**: one issue card.
- **actionCenter/OptionSets.tsx**: alternative fix sets.
- **actionCenter/SingleClassDialog.tsx**: one make-up class. `/api/schedule/single/options` :41, then `/preview` :60.
- **actionCenter/WeekDrawer.tsx**: a student's or coach's week (`engine.studentWeek` / `coachWeek` :27).

**Capacity planning**
- **CapacityPanel.tsx**:
  - `/api/planning/capacity`, `/smallest-change`, `/sandbox`
  - what-if / hiring / horizon / forecast tasks, polled via `/api/planning/tasks/:id`
  - `/api/coaches/scheduling`

---

## Where to change X
| X | File:line |
|---|---|
| Approve attendance request / approve all matching | `attendance/api.ts` (requests review, approve-matching); button in `today/StaffToday.tsx` |
| Finish class (coach) form | `attendance/FinishClassForm.tsx` |
| Fee table / fee formatting `inr` | `pages/FeesPage` (not in features); donut `fees/PaidPendingDonut.tsx` |
| PIN / locked screen, lock names | `locks/LockGate.tsx`, `locks/api.ts` (`LOCK_LABELS`) |
| Lock PIN / timer settings | `settings/SecuritySettings.tsx` |
| Publish & lock / Unlock a month | `schedule/MonthPlans.tsx:102,240-279` |
| Build schedule dialog / modes | `schedule/BuildScheduleDialog.tsx`; month banner `schedule/MonthBar.tsx:114,137` |
| Month status badge text | `schedule/MonthBar.tsx:76-78`, `schedule/MonthPlans.tsx:80-81` |
| Full schedule columns / 600-row cap | `schedule/FullSchedule.tsx:124-141` |
| Rule violation override kinds | `schedule/RuleProblems.tsx`, `actionCenter/FixPreview.tsx` (`EXCEPTION_KINDS`) |
| Reason-length rules | ChangeDialog (5), EngineChanges dismiss (3) `:248`, VacantBatches manual (3) |
| Action Center tabs / shortcuts | `schedule/ActionCenter.tsx:38-48` |
| Holiday add / undo | `absences/HolidaysPanel.tsx`, `absences/AbsenceSections.tsx` |
| Cancel-class reasons | `absences/AbsenceSections.tsx:21` |
| Coach caps defaults | `coaches/CoachRules.tsx` (`[4,4,4,4,4,5,2]`) |
| Delete an account / students / a page for good | `forceDelete/*`, `students/StudentsPage.tsx` |
| Force delete PIN | `settings/ForcePinSettings.tsx` |
| Clear all data | `settings/ImportSettings.tsx` |
| Mail service settings | `settings/MailSettings.tsx` |
| Student convert / break / left dialogs | `students/StudentActions.tsx`, `students/lifecycle.ts` |
| Student form fields / time zones | `students/StudentForm.tsx` |
| Coach-visible academic profile | `students/AcademicProfileView.tsx`, `students/academicProfile.ts` |
| WhatsApp coach schedule / print | `schedule/DispatchDialog.tsx` |
| Waiting list | `schedule/WaitingLists.tsx` |
| Global search (Ctrl+K) | `search/GlobalSearch.tsx` |
| Text size / font | `account/DisplayDialog.tsx` |
| Engine API URL map | `schedule/engineApi.ts:10,236-256` |

## Oddities / possible bugs
1. `coaches/CoachRules.tsx:92`: `c.levels.sort` mutates state while rendering. Use `[...c.levels].sort()`.
2. `coaches/CoachRules.tsx`: a save is three requests (PATCH plus two PUTs). If one fails partway, the coach is left half-saved. `students/StudentForm.tsx` has the same problem with the time-preferences PUT.
3. `attendance/DirectEntry.tsx:26` and `attendance/FinishClassForm.tsx`: unused `addId` / `addStudent` state (dead code).
4. `academy/api.ts:61-64`: a try/catch that only rethrows.
5. `search/GlobalSearch.tsx`: with no Supabase client, people results silently never appear.
6. `today/StaffToday.tsx`: `todayStr` uses the browser's local date, not IST, so it can be off by a day outside India. It also imports from `pages/FeesPage` (layering).
7. `settings/ImportSettings.tsx`: the Clear-all confirm button is enabled before CLEAR is typed; clicking it does nothing, with no message. The server still requires the confirm.
8. `settings/SecuritySettings.tsx`: uses `window.confirm` instead of the shared ConfirmDialog.
9. `students/PreferredTimes.tsx`: uses `navigator.clipboard` directly; this fails on insecure contexts, whereas `copyToClipboard` has a fallback.
10. `vacantBatches/VacantBatchesSection.tsx`: whether the acknowledge switches appear depends on a regex over the server's error text (fragile). Use an error code.
11. `schedule/ActionCenter.tsx`: the keydown effect has no deps array, so the listener is re-bound on every render.
12. `schedule/DayPlanner.tsx`: the drag state lives in a module-level variable shared by every instance.
13. `settings/AcademyConfigSettings.tsx`: `useEffect(()=>setPreview(null),[draft])`, so any edit after "Check changes" drops the preview. This is intended but easy to trip over.
14. `students/SyllabusCard.tsx` duplicates the syllabus section of `AcademicProfileView.tsx`; the two can drift apart.
15. `schedule/engineApi.ts:253-256`: uploads are base64 inside JSON, about 1.33x the file size, so large Excel files may hit the function body limit.
16. `schedule/ResyncNotice.tsx:62`: if no worker picks up a re-sync, the browser runs it itself (`/resync/run`); several open tabs could each trigger it.
17. `useEngine.tsx:52` and `actionCenter/BoardExtras.tsx:101`: exhaustive-deps is disabled, so stale-closure risk.
18. Emoji in the UI (🏆 in `absences/HolidaysPanel.tsx:188`, `schedule/ClassMarkers.tsx`), and print CSS in `schedule/DispatchDialog.tsx` is hard-coded rather than taken from tokens. Both go against the tokens-only rule.
19. Polling loops have fixed caps (Action Center 48x10s, Board 45x4s, Shadow 100x3s, MonthHealth 12x5s). Once a cap is reached, the screen stops updating without telling the user.
20. `schedule/MonthPlans.tsx:362`: falls back to `required_classes || 12`, a hard-coded default quota on the client.
21. The `audit/` and `records/` feature folders are empty.
