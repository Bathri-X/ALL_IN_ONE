# MAP — Front-end shell (web/src outside `features/`)

Scope: `web/src/{App.tsx,main.tsx,index.css,types.ts,vite-env.d.ts}`, `app/`, `pages/`, `components/` (incl. `ui/`), `lib/`, `hooks/`, `styles/`, plus `web/package.json`, `web/vite.config.ts`, `web/index.html`, `web/public/`. `features/` is mapped elsewhere; it is referenced here only where the shell calls into it. Paths below are relative to `web/` unless stated. Snapshot 2026-12-04, branch `integration-expansion`.

Coverage note: the small and medium files (app, lib, hooks, styles, ui, coach pages, and pages up to ~200 lines) were read in full. The large legacy-port components (`components/admin/*`, `Workspace`, `BatchModal`, `CurriculumPage`, `WeeklyReportsPage`, `StudentsPage`, `TopicPicker`, …) and the pages over ~250 lines (Approvals, Messages, Attendance, StudentProfile, Fees, Achievements, Contacts, Audit) were mapped from their exports, header comments, API / Supabase calls and the class-name scans listed under Oddities. They were not read line by line, so check their internals before changing them.

---

## 1. Boot sequence

| Step | Where | What |
|---|---|---|
| HTML | `index.html:1-24` | `<body class="bg-bg text-fg">`, `theme-color #ffffff` (l.11, hard-coded), apple/PWA meta, icons `/icon.svg`, `/favicon.ico`, `/apple-touch-icon.png`. Title "Clevermate". |
| Entry | `src/main.tsx:8-9` | `applyTheme()` (lib/theme) + `applyDisplay()` (lib/display) **before** render, so there is no flash of the wrong theme or text size. StrictMode. |
| Config gate | `src/App.tsx:31-38` | `isSupabaseConfigured()` false shows `MessageScreen "Not connected"` (needs `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`). |
| Providers | `App.tsx:40-44` | `BrowserRouter` › `AuthProvider` › `AuthGate`. |
| AuthGate | `App.tsx:48-75` | spinner while `checkingSession` or the profile is loading. No session shows `LoginScreen`. `profileError` shows MessageScreen + sign out. Profile missing or `account_status!=='active'` shows "No access". `must_change_password` shows a forced `ChangePasswordScreen`. Otherwise `AppRoutes`. |

## 2. Routing (every URL → page, guard) — `src/App.tsx:94-137`

All routes except `/account/password` render inside `<AppShell/>` (layout route l.97). Guards are in `app/guards.tsx`. They are **UI only**: the server and RLS re-check (comment l.7-10).

| URL | Element | Guard | Notes |
|---|---|---|---|
| `/account/password` | `PasswordRoute` → `ChangePasswordScreen` (forced=false) | signed-in | outside the shell (App.tsx:77-92, 96) |
| `/` | `Navigate → /today` | — | |
| `/today` | `TodayPage` → `features/today/StaffToday` or `CoachToday` (pages/TodayPage.tsx:7-10) | — | |
| `/workspace` | `WorkspaceRoute` (pages/managerPages.tsx:17-34) → `components/Workspace` + `SupabaseSetupModal` | `RequireCoachRole` (coach, or staff with an active coach profile) | |
| `/curriculum` | `CurriculumRoute` → `components/curriculum/CurriculumPage` | — (coach + staff) | |
| `/class-reports` | `ClassReportsRoute` → `components/reports/WeeklyReportsPage` | — | |
| `/approvals` | `ApprovalsPage` | `RequireApprover` (staff && canApprove) | tabs `?tab=inbox|direct|reviewed` |
| `/schedule`, `/schedule/:tab` | `SchedulePage` | `RequireStaff` | 13 tabs (below) |
| `/messages` | `MessagesPage` | `RequireStaff` | `?tab=days|coach|academy|daily` |
| `/students` | `StudentsRoute` → `components/students/StudentsPage` | — (coaches get the view-only list, owner Q22, App.tsx:109) | |
| `/students/:id`, `/students/:id/:tab` | `StudentProfileRoute` (pages/CoachStudentPage.tsx:16-27) | staff get `StudentProfilePage`; coaches get `features/students/AcademicProfileView` (UUID only) | |
| `/coaches` | `CoachesRoute` → `AdminDashboard` tabs coaches/admins/overview/classes/archive + `features/coaches/CoachRules` (managerPages.tsx:64-84) | `RequireStaff` | |
| `/batches` | `BatchesPage` | `RequireStaff` | |
| `/attendance` | `AttendancePage` | `RequireStaff` | |
| `/fees` | `FeesPage` (LockGate `fees`) | `RequireStaff` | hidden in nav when `fees_module_enabled===false` |
| `/achievements` | `AchievementsPage` (LockGate `records`) | `RequireStaff` | |
| `/contacts` | `ContactsPage` (LockGate `contacts`) | `RequireStaff` | |
| `/audit` | `AuditPage` | `RequireStaff` | Security module superOnly |
| `/settings`, `/settings/:tab` | `SettingsPage` (LockGate `settings`) | `RequireStaff`; tabs `security` and `deletion` are Super Admin only (SettingsPage.tsx:31-32) | |
| `/month-end` | `MonthEndPage` | `RequireStaff` | not in the sidebar; linked from elsewhere |
| `/security/reset-pin` | `PinResetPage` | `RequireSuperAdmin` | opened from the recovery e-mail `?token=` |
| `/security/verify-email` | `VerifyEmailPage` | `RequireSuperAdmin` | |
| `/my-students` | `MyStudentsPage` | **none** | coach page; staff can open it too |
| `/more` | `MorePage` | none | |
| `/more/requests` | `MyRequestsPage` | none | also in the staff nav for non-approver coaches |
| `/more/schedule` | `MySchedulePage` | none | |
| `/more/profile` | `ProfilePage` | none | |
| `*` | `NotFoundPage` | — | `guards.tsx:36-47` |

Guards (`app/guards.tsx`): `RequireStaff` l.11, `RequireSuperAdmin` l.16, `RequireApprover` l.22 (custom message), `RequireCoachRole` l.31 (`isCoach || !isStaff`), `NotFoundPage` l.36 (EmptyState + "Go to Today").

Page titles and Back parents: `lib/navigation.ts:17-53` (`ROUTES`, `SCHEDULE_TABS`, `SETTINGS_TABS`). The tab name lists there are **out of sync**: SCHEDULE_TABS has `months/attention/full/...` but not `waiting/changes/capacity`, and lists `tournaments`. SETTINGS_TABS lacks `users`. A missing tab falls back to the generic title.

## 3. App shell — `src/app/AppShell.tsx`

- Brand (fix plan step 4): `useAcademyName()` + `useAcademyLogo()` (`src/lib/branding.ts`) + `AcademyMark` (the uploaded logo, else `BoardMark` (`src/components/BoardMark.tsx`, four board squares with the academy's initials); the product name shows under it only when the academy has its own name. Group labels are sentence case; selected item = raised square + accent mark (`--cm-nav-active-mark`); rows follow `--cm-nav-row-h`.
- State: `mobileOpen`, `searchOpen`, `collapsed` (localStorage `cm_sidebar_collapsed`, l.29-44).
- Engine wake-up: one `apiFetch('/api/schedule/status?wait=3000')` per tab for staff (l.49-53).
- `useLockStatus(isStaff)` (features/locks/api) puts a lock icon on locked nav items. `useNavCounts(isStaff)` supplies the badges.
- `usePageTitle()` and `useScrollMemory()` (lib/navigation) l.57-58. Ctrl/⌘+K opens `GlobalSearch` (features/search) l.61-70.
- Nav items filter (l.72-77): staff get `STAFF_NAV` filtered by `coachOnly` (needs isCoach), `superAdminOnly`, `approverOnly`, `notApprover`, and fees off. Coaches get `COACH_NAV`.
- Desktop sidebar `aside` l.110-131 (width `--cm-sidebar-width` or `w-16` when collapsed). Staff are grouped via `NavGroup` (collapsible groups Records/System start closed on mobile; state in localStorage `clevermate_nav_<group>`, l.217-251). Collapse toggle. `AccountBox` (name, `rolesLabel`, Password → `/account/password`, Sign out) l.279-295.
- Mobile drawer (staff only) l.134-148. Coaches have **no** drawer. They get the bottom bar.
- Top bar l.151-173: menu button (staff mobile), brand (mobile), search button, `OfflineIndicator`, `PWAInstallButton`, `DisplayButton` (features/account/DisplayDialog), `ThemeSwitch` (light → dark → system cycle, l.297-315).
- `main` l.175-180: `BackBar` (hidden on `/today`; real history first, else the route parent, l.318-332) + `StudentPanelProvider` (features/students/StudentPanel) wrapping `<Outlet/>`.
- Coach bottom bar l.183-198: `md:hidden`, 5-column grid of `COACH_NAV`, label with the "My " prefix stripped.
- `GlobalSearch`, `RecentChangesToaster` (staff, features/schedule/RecentChanges), `ToastHost aboveBottomBar={!isStaff}`.
- `SideLink` l.253-277: icon-only mode shows the count bubble `bg-danger-600 text-white animate-pulse`. Full mode shows the label, a Lock icon and a `CountBadge`.

### Navigation config — `src/app/nav.ts`
- `LockKey = contacts|records|fees|settings` l.7. `BadgeKey = approvals|attention` l.8.
- `STAFF_NAV` l.28-46, by group: Daily (Today, Approvals[approverOnly, badge], My Requests[coachOnly+notApprover], Schedule[badge attention], Messages, My Workspace[coachOnly]). People (Students, Coaches, Batches). Teaching (Class Reports, Curriculum, Attendance & Quota). Records (Fees🔒, Achievements🔒, Contacts🔒). System (Audit Log, Settings🔒). `superAdminOnly` is defined but no item uses it.
- `COACH_NAV` l.49-55 (Today, My Workspace, My Students, Curriculum, More). `COACH_MORE` l.58-64 (My Requests, All Students, Class Reports, My Schedule, Profile & password).
- `STAFF_GROUPS` l.66. `COLLAPSIBLE_GROUPS` = Records, System, l.68.

### Badge counts — `src/app/useNavCounts.ts`
Module singleton. `GET /api/nav-counts` (l.22) at most every 120 s, plus forced reloads on the live kinds `attendance` and `schedule` (l.45-47). `refreshNavCounts()` l.52 and `resetNavCounts()` l.55 (called when the account changes).

## 4. Auth context — `src/app/AuthContext.tsx`

`AuthState` l.12-31: `authUserId, checkingSession, loadingProfile, profileError, profile, coachProfile, settings, isStaff, isSuperAdmin, isCoach, canApprove, isOwner, reloadProfile, reloadSettings, signOut(notice?), loginNotice`.
- Session: `supabase.auth.getSession` + `onAuthStateChange` (l.45-59).
- `loadProfile` l.66-93 calls `fetchMyProfile` (`profiles` row, lib/api.ts:101) and `fetchMyCoachProfile` (`coach_profiles`, lib/coaches.ts:8) in parallel, then `reloadSettings` (`app_settings` id=1, l.61-64), then reads `user_display_prefs` (text_size, font, bold) and calls `setDisplay` (l.77-84).
- `useLiveVersion(['accounts'])` reloads the profile when any account changes (l.97-99).
- When the user changes: `invalidateShared()` + `resetNavCounts()` (l.101-111).
- `signOut` l.113-125: clears the cached batches, `POST /api/locks/revoke-all`, `supabase.auth.signOut`, resets the display to default, sets `loginNotice`.
- Derived values l.136-142: `isStaff=isStaffRole(role)`. `isCoach = coach_status==='active'`. `canApprove = super_admin || (admin && can_approve_attendance)`. `isOwner = profile.id === settings.recovery_owner_id`.
- `useAuth()` l.156 (throws outside the provider). `useProfile()` l.163 (throws if there is no profile).

## 5. Design tokens & CSS

`src/styles/tokens.css` (the only place colours are defined):
- Type l.17-24 (`--cm-font-sans/mono`, `--cm-text-xs…2xl`). Radius l.27-31. `--cm-space-unit` l.34 (declared but not wired into Tailwind spacing). Shadows l.37-39. Layout `--cm-sidebar-width 15rem`, `--cm-topbar-height 3.5rem`, `--cm-bottombar-height 4rem` l.42-44.
- Ramps (light) l.47-109: `--cm-white/black`, `neutral`, `primary` (blue #2f53d1 @600), `success`, `warning`, `danger`, each 50-950.
- Semantic aliases l.112-128: `--cm-bg, surface, surface-muted, border, border-strong, fg, fg-muted, fg-subtle, primary, primary-hover, on-primary, focus-ring, overlay, nav-bg, nav-fg, nav-active-bg, nav-active-fg`.
- Dark mode `:root[data-theme="dark"]` l.135-204: the ramps are mirrored. Note that `--cm-white` becomes `#14171c`, so the `text-white` / `bg-white` classes flip in dark mode.
- Display prefs l.210-219: `[data-font="easy"]` switches to Atkinson Hyperlegible. `[data-bold="true"]` makes every weight one step heavier.

`src/index.css`:
- `@theme inline` l.12-134: `--color-*: initial` removes Tailwind's default palette, so only token-backed colour classes exist. It maps semantic names (`bg-bg`, `bg-surface`, `text-fg-muted`, `bg-primary`, `text-on-primary`, `ring-focus`, `bg-overlay`, `bg-nav`, `text-nav-fg`, `bg-nav-active`, …) plus `on-solid`, `on-warning`, `surface-raised`, `nav-active-mark` and the five ramps (neutral, primary = the academy accent, success, warning, danger). Since fix plan step 4 there are **no** old palette names (slate, blue, emerald …) and no white / black.
- Base l.136-141 (body font, focus-visible outline, selection colour). Utilities: `.pb-safe`, `.hatched` (the `.bg-slate-900` contrast patch was removed with the dark panels). Base also sets tabular figures for mono / time and honours reduced motion. Print area `.cm-print-area` / `body.cm-printing` l.152-156. On touch devices form fields are forced to ≥16px font to stop iOS zooming (l.161-163).

## 6. UI kit — `src/components/ui/` (barrel `index.ts`)

| Component | File:line | Props |
|---|---|---|
| `Button` (forwardRef) | Button.tsx:30 | `variant: primary|secondary(default)|ghost|danger|success`, `size: sm|md(default)|lg|icon`, `loading`, `icon`, + native button props. `type` defaults to `button`. |
| `Card` | Card.tsx:4 | `padded=true` + div props |
| `CardHeader` | Card.tsx:15 | `title, subtitle?, action?, icon?` |
| `StatCard` | Card.tsx:34 | `label, value, hint?, icon?, tone` |
| `Badge` | Badge.tsx:14 | `tone: neutral|primary|success|warning|danger`, `className?`, `title?` |
| `CountBadge` | Badge.tsx:29 | `count?` (99+) |
| `Modal` | Modal.tsx:49 | `open, onClose, title, description?, footer?, children, size: sm|md|lg`. Bottom sheet on phones. Escape is stack-aware (l.6-29). Focuses on open. |
| `Drawer` | Modal.tsx:70 | same props, right side |
| `ConfirmDialog` | Modal.tsx:100 | `open, title, message, confirmLabel='Confirm', danger=true, busy?, onConfirm, onClose, children?`. Uses raw buttons, not `Button`. |
| `StrictConfirm` | StrictConfirm.tsx:10 | as ConfirmDialog + `word='CONFIRM'` the user must type |
| `Field` | Field.tsx:12 | `label, htmlFor?, required?, hint?, error?, children, className?` |
| `Input` / `Select` / `Textarea` | Field.tsx:39/46/57 | native props + `invalid?`. Full width unless the className contains `w-` (l.9). |
| `SearchInput` | Field.tsx:64 | input props, `max-w-xs` |
| `Alert` | Field.tsx:69 | `tone: info|success|warning|danger`, `className?` |
| `Toggle` | Misc.tsx:5 | `checked, onChange, label?, description?, disabled?, id?` (role=switch) |
| `EmptyState` | Misc.tsx:38 | `icon?, title, message?, action?, compact?` |
| `PageHeader` | Misc.tsx:53 | `title, description?, actions?, icon?` |
| `Skeleton` | Misc.tsx:71 | `className?, lines=1` |
| `Spinner` | Misc.tsx:79 | `label?, className?` |
| `Tabs<T>` | Misc.tsx:92 | `tabs: {id,label,count?,hidden?}[], value, onChange, className?` |
| `FilterBar` | Misc.tsx:117 | children |
| `ProgressBar` | Misc.tsx:122 | `value, max, tone, label?` |
| `Table<T>` | Table.tsx:20 | `columns: Column<T>[] {key, header, render, sortValue?, className?, hideOnMobile?, align?}, rows, rowKey, onRowClick?, empty?, initialSort?, rowClassName?`. Shows a table on desktop and stacked cards below `md`. |
| `LockedScreen` | LockedScreen.tsx:15 | `page: LockKey, onUnlocked, inline?`. 6-digit PIN → `unlockPage` (features/locks/api). "Forgot PIN" → `requestPinRecovery`. |
| `toast` / `ToastHost` | Toast.tsx:31/59 | `toast.show(text, {tone, detail, onUndo, undoLabel, timeout})`, `toast.dismiss(id)`. At most 4 toasts, 7 s (10 s with Undo). Host prop `aboveBottomBar`. |
| `cx` | cx.ts:2 | joins class names (no Tailwind merge) |

The kit has **no** Drawer-specific `size` mapping problem. The "Drawer" in the CLAUDE.md kit list is the one in Modal.tsx.

## 7. Pages (`src/pages/`)

| Page | Purpose | Calls |
|---|---|---|
| TodayPage.tsx | chooses StaffToday or CoachToday | features/today |
| CoachStudentPage.tsx | `/students/:id` split by role | StudentProfilePage / AcademicProfileView |
| managerPages.tsx | wrappers around the ported manager screens (negative margins `-mx-4 sm:-mx-6 -mb-5`) | Workspace, StudentsPage, CurriculumPage, WeeklyReportsPage, AdminDashboard, CoachRules, SupabaseSetupModal. `SchedulerCoachLinks` is imported but unused (l.15). |
| ApprovalsPage.tsx (374) | Inbox / Direct entry / Reviewed. Approve per student, approve matching, reject all with a reason. Keyboard shortcuts. | `attendanceApi.review/approveMatching/...`, `DirectEntry`, `ChooseApprovers`. Live kinds `attendance, schedule` (l.72) |
| SchedulePage.tsx (90) | tabs day, week, full, students, coaches, months, attention, waiting, changes, capacity, workload, tournaments, holidays. `?date`/`?month` shared through `MonthBar` + `rememberedMonth` | features/schedule/*, features/absences/* |
| MessagesPage.tsx (285) | WhatsApp texts: By day, Coach schedule, Whole academy, Daily class report | `engine.effective`, `engine.activeSchedule`, `engine.coachWhatsApp`, `DispatchDialog`, `RebuildMonthButton`. `screenMonth()` |
| AttendancePage.tsx (251) | quota per student. Exports `StudentAttendanceDrawer` and `StudentAttendancePanel` (set quota, reverse a record when `canApprove`) | `attendanceApi.quota/setQuota/reverse`. Live `attendance, schedule` |
| StudentProfilePage.tsx (284) | staff 360°: tabs overview, schedule, breaks, attendance, progress, achievements🔒, fees🔒, contact🔒. Resolves a student code to a UUID via `searchPeople` (l.47-58) | `/api/students/:id/profile`, `/api/students/:id/progress`, `/api/students/:id/sessions.ics`, `/api/contacts/students/:id`, `sessionsApi.forStudent`, LockGate inline |
| FeesPage.tsx (360) | year grid of fee cells, record or undo payments, fee plans, history. Exports `inr`, `FeeHistoryPanel` | `/api/fees/grid`, `/summary`, `/payments`, `/payments/:id/void`, `/plans`, `/history` |
| AchievementsPage.tsx (425) | tournament records. Exports `RecordsPanel`, `RecordRow`, `ordinal` | `/api/records`, `/api/records/settings`, `/api/records/fide-default`, `/api/records/:id` (DELETE), `/api/students/:id/sessions` |
| ContactsPage.tsx (335) | student and staff contacts, photo upload, emergency contacts | `/api/contacts/settings`, `/api/contacts/students`, `/api/contacts/staff`, `/api/contacts/photo-upload`, `/api/contacts/{students|staff}/:id` PUT |
| AuditPage.tsx (228) | one list over all append-only histories, by module (`MODULES` l.18-29, the lockable ones gated, Security superOnly). Exports `istTime`, `actionLabel`, `AuditEvent` | `/api/audit/events` |
| SettingsPage.tsx (79) | tabs academy (+TournamentTargets), academy-config, users (AdminDashboard admins/coaches/classes), holidays, validation, security*, deletion* (`SettingsView`), import, engine. The whole page is inside `LockGate page="settings"` | features/settings/* |
| MonthEndPage.tsx (74) | checklist of 6-7 steps, ticks saved | `GET/PUT /api/month-end` |
| BatchesPage.tsx (200) | master batches editor (engine). Filters live in the URL. Archive. `BatchForm` drawer with `PersonPicker` | `engine.batches/masterStudents/saveBatch/deleteBatch`, `useAcademyConfig`, `useCoaches` |
| PinResetPage.tsx (96) | `PinResetPage` → `POST /api/security/recover`. `VerifyEmailPage` → `POST /api/security/recovery-email/verify` | |
| coach/MorePage.tsx | list of `COACH_MORE` + Sign out | |
| coach/MyRequestsPage.tsx | my attendance requests, status filter, withdraw | `attendanceApi.requests/withdraw` |
| coach/MySchedulePage.tsx | my published classes by day, .ics download | `sessionsApi.mine`, `/api/my/sessions.ics` |
| coach/MyStudentsPage.tsx | quota table for my students | `attendanceApi.quota` |
| coach/ProfilePage.tsx | availability, work phone and e-mail, link to change password | `PATCH /api/account/profile` |

## 8. Non-kit components (`src/components/`)

| Component | Role | Data |
|---|---|---|
| LoginScreen.tsx | `LoginScreen` (username + password + Turnstile, l.33), `ChangePasswordScreen` (l.124 → `POST /api/account/password`), `MessageScreen` (l.221) | `signInWithUsername` |
| Turnstile.tsx | Cloudflare widget. Only shown when `VITE_TURNSTILE_SITE_KEY` is set (l.22) | |
| Workspace.tsx (411) | the legacy single-coach workspace: DateNavigation, BatchCard list, StatsTracker, DailyReportSection, SyllabusPanel, MyCoachCard, MonthDeleteModal, HistorySearchModal | `lib/storage.fetchAllBatches`, `PUT /api/class-logs/:id/students` |
| BatchModal.tsx (536) | form to add or edit a class log (`BatchFormData`). Uses ClassStudentsField + TopicPicker | `/api/class-logs/:id/students` |
| BatchCard, DateNavigation, StatsTracker, DailyReportSection, HistorySearchModal, MonthDeleteModal, DeletePinModal (4-digit `PinEntry`, l.6-9), SyllabusPanel, MyCoachCard | workspace parts | DailyReport → `/api/class-reports/markers` |
| SupabaseSetupModal.tsx | read-only DB status | raw `fetch('/api/supabase/status')` l.27 |
| OfflineIndicator.tsx, PWAInstallButton.tsx | top-bar widgets | `hooks/usePWAInstall` |
| admin/AdminDashboard.tsx (859) | tabs `overview|coaches|classes|admins|archive|audit|settings` (l.22). Exports `AuditLogView` (l.668, reads `audit_logs` directly) and `SettingsView` (deletion retention + delete-PIN, l.767) | `profiles`, `rpc admin_dashboard_stats`, `PATCH /api/admin/users/:id`, `POST …/delete`, `/api/settings/deletion`, `/api/settings/delete-pin` |
| admin/AccountModals.tsx | `ModalShell`, `CredentialNotice`, `UserFormModal`, `CoachProfileModal`, `ResetPasswordModal`, `RoleChangeModal`, `impactText` | `/api/admin/users…` |
| admin/AdminClasses.tsx | `AdminClasses`, `AdminArchive`, `StatusBadge` | `batches` table, `rpc restore_batches` |
| admin/coachFilter.ts | pure `coachesInView`, `coachViewCounts` (tested in server/lib/coachFilter.test.ts) | |
| classForm/ClassStudentsField, classForm/TopicPicker | student picker and curriculum topics for a class log | |
| curriculum/CurriculumPage.tsx (635) | official curriculum editor (staff) / viewer | lib/curriculum |
| reports/WeeklyReportsPage.tsx (688) | weekly reports (Sun→Sat). Exports `ReportMarker` | `/api/class-reports/markers`, `batches` |
| students/StudentsPage.tsx (419) | students list (current/past). Exports `missingDetails` | engine batch names (staff only) |
| people/PersonPicker.tsx | THE student/coach picker (IDs, never names). Also `PersonName` | features/people/api |
| people/AvailabilityEditor.tsx | weekly windows editor + `AvailabilitySummary` | academy config |

## 9. lib helpers (`src/lib/`)

| File | Exports / role |
|---|---|
| api.ts | `ApiError(status,message,code,details)` l.6. `apiFetch(path,{method,body})` l.16: Bearer token, same-origin cookies. A 423 dispatches the `cm:page-locked` window event (l.46-48). 502/503/504 without a body becomes code `timeout`. A network failure becomes code `network`. `apiSignal` (keepalive POST) l.64. `isUnanswered` l.78. `signInWithUsername` (username → auth e-mail via `shared/accounts`) l.82. `fetchMyProfile` l.101. `unwrapRpcResult` l.110 |
| supabase.ts | singleton `getSupabase()` (storageKey `clevermate_sb_auth_<url>`), `isSupabaseConfigured`, `getSupabaseCredentials`, `isValidUuid`, `generateUuid`, `cleanSupabaseUrl`. Removes the legacy `chess_work_supabase_*` localStorage keys (l.44-49) |
| useLiveVersion.ts | the single app-wide change poll: `rpc live_version` (falls back to `/api/live-version`). 30 s, backs off when idle (2 min / 5 min), also polls on focus. Kinds `schedule|config|accounts|attendance|class_logs|curriculum|audit`. `useLiveVersion(fn, kinds=['schedule','config'], enabled)`, `refreshLiveVersion()` |
| sharedCache.ts | `shared(key, load)` dedupes and caches up to 12 keys for 5 min. `invalidateShared()`, `duringRefresh()` |
| navigation.ts | `routeInfo`, `useBackNavigation`, `usePageTitle` ("<page> · Clevermate"), `useUrlState(key, default)`, `useScrollMemory` (sessionStorage `cm_scroll_v1`) |
| theme.ts | `ThemePref light|dark|system`, localStorage `clevermate_theme` (defaults to **light**), `applyTheme`, `setThemePref`, follows system changes |
| display.ts | per-person text size (100/112/125/150/175 %), font `standard|easy`, bold. localStorage `clevermate_display` + the account row `user_display_prefs` (saved by features/account/DisplayDialog through the server). `applyDisplay`, `setDisplay`, `normalizeDisplay`, `DEFAULT_DISPLAY`. Imports the Atkinson font CSS (l.11-12) |
| themes.ts | `NEUTRAL_THEME` / `getThemeForWeekday()`: compatibility shim; every weekday gets the same token classes |
| scheduleMonth.ts | `rememberedMonth`, `rememberMonth` (sessionStorage `cm_schedule_month`), `currentMonth`, `screenMonth` |
| coaches.ts | `fetchMyCoachProfile`, `listCoachProfiles` (table `coach_profiles`), `saveCoachProfile` (PUT `/api/admin/users/:id/coach`), `updateMyProfile` (PATCH `/api/account/profile`) |
| students.ts | `listStudents`, `listStudentNames` (shared cache), `listCoachDirectory` (rpc `student_coach_directory`), `addStudent`, `updateStudent` (direct table writes, RLS-guarded), `extractUsername`, chess.com/lichess URL helpers, `USERNAME_PATTERN` |
| studentNames.ts | parses free-typed class names: `buildStudentIndex`, `splitStudentNames`, `tidyClassName`, `currentNameToken`, `wordStartsWith` |
| syllabus.ts | storage bucket `syllabus-documents`. Sniffs the file type from magic bytes (`detectDocumentType`). Upload, signed URL, save and delete syllabus |
| curriculum.ts | `fetchCurriculum`, `fetchLevelNames`, topic and level edits (with version conflict handling), `topicLabel`, `topicPayload`, `levelLabel` |
| storage.ts | tracking-period pref, per-user offline batch cache, delta sync of class logs (`fetchAllBatches`) |
| reportUtils.ts | `generateDailyReport` (WhatsApp text, header `♟️ CLEVERMATE`, general classes only), `copyToClipboard`, `shareToWhatsApp` |
| dateUtils.ts | local-date helpers (`getTodayString`, `formatDateToISO`, `parseISODate` at 12:00, `to12Hour`, `to24Hour`, `timeToMinutes`, `sortBatchesByTime`, `MONTH_NAMES`, …) |
| download.ts | `downloadApiFile(url, fallbackName)` with auth |
| useFlash.ts | `useFlash(ms)` short message hook |

`hooks/usePWAInstall.ts`: `isInstallable, isInstalled, isIOS, install()` (handles `beforeinstallprompt` and `appinstalled`).

`types.ts`: `Batch`, `TrackingPeriod`, `WeekdayName`, `WeekdayThemeConfig`, `AppRole` (`super_admin|admin|coach`), `UserProfile`, `CoachProfile`, `Syllabus*`, `AppSettings`, `AuditLogEntry`, `DashboardStats`, `Student`, … plus `isStaffRole` l.146, `ROLE_LABELS` l.148, `rolesLabel` l.156, `isActiveCoach` l.160.

## 10. Display prefs (reading comfort)
1. `main.tsx:9` applies the cached prefs before the first paint.
2. `AuthContext.tsx:77-84` loads `user_display_prefs` for the account and calls `setDisplay` (cached in localStorage).
3. `signOut` resets to `DEFAULT_DISPLAY` (l.119).
4. CSS: html `font-size %` scales every rem. `data-font` and `data-bold` are handled in tokens.css l.210-219.
5. UI: `DisplayButton` in the top bar (features/account/DisplayDialog).

## 11. PWA & build
- `vite.config.ts:12-54` uses `VitePWA` with `registerType:'autoUpdate'`. Manifest: name/short_name "Clevermate", `theme_color` and `background_color` `#ffffff` (hard-coded), standalone, 192/512/maskable icons. Workbox precaches `js,css,html,ico,png,svg,woff,woff2`. `devOptions.enabled: true` (the service worker also runs in dev, producing `dev-dist/`).
- Alias `@` → `web/` root. Dev proxy `/api` → `localhost:3000`. `DISABLE_HMR` env (an AI Studio leftover comment, l.67-70, with a mojibake `â`).
- `public/`: `icon.svg` (placeholder: blue `#2f53d1` square with a white "C"), PNG icons, `_headers` (CSP with the placeholder `YOUR-PROJECT-REF.supabase.co`. `scripts/write-headers.ts` rewrites it at build).
- `package.json` scripts: dev `tsx server.ts` (Express + Vite on port 3000), build = `vite build` + write-headers + esbuild of the server, lint = `tsc --noEmit`, plus db/test/integrity scripts (see CLAUDE.md). Dependencies: React 19, react-router-dom 7, supabase-js 2, lucide-react, express 5, @fontsource/atkinson-hyperlegible. Tailwind 4 via `@tailwindcss/vite`.

---

## 12. Where to change X

| To change… | Edit |
|---|---|
| Brand colours, radius, shadows, fonts, dark palette | `src/styles/tokens.css` |
| Which Tailwind colour names exist | `src/index.css` `@theme inline` |
| Product name in the shell / tab titles | `app/AppShell.tsx:20`, `lib/navigation.ts:52,76`, `index.html`, `vite.config.ts:20-22` |
| App icon / favicon | `public/icon.svg`, `public/*.png`, `public/favicon.ico` |
| PWA theme colour | `vite.config.ts:23-24`, `index.html:11` |
| Add a page / URL | `src/App.tsx:94-137` + `lib/navigation.ts:27-45` (title and Back parent) + `app/nav.ts` (menu) |
| Who sees a route | `app/guards.tsx` (UI only). Also enforce in `server/routes/*` + RLS |
| Sidebar items, groups, lock icons, badges | `app/nav.ts`, filtering in `app/AppShell.tsx:72-77` |
| Coach bottom bar / More menu | `COACH_NAV` / `COACH_MORE` in `app/nav.ts:49-64` |
| Badge counts source | `app/useNavCounts.ts` (+ server `/api/nav-counts`) |
| Role logic (isCoach, canApprove, isOwner) | `app/AuthContext.tsx:136-142` |
| Login screen / CAPTCHA | `components/LoginScreen.tsx`, `components/Turnstile.tsx` |
| PIN lock screen | `components/ui/LockedScreen.tsx` (gate in features/locks/LockGate) |
| Toasts | `components/ui/Toast.tsx` |
| Light/dark default | `lib/theme.ts:12` |
| Text size steps / easy font | `lib/display.ts:14`, `styles/tokens.css:210-219` |
| Refresh interval / live kinds | `lib/useLiveVersion.ts:18-24, 93-96` |
| API error handling (423, timeouts) | `lib/api.ts:44-55` |
| WhatsApp daily report text | `lib/reportUtils.ts:17-52` |
| Schedule tabs | `pages/SchedulePage.tsx:21, 58-87` |
| Settings tabs | `pages/SettingsPage.tsx:18, 41-75` |
| Month-end steps | `pages/MonthEndPage.tsx:24-33` |
| Table→card mobile behaviour | `components/ui/Table.tsx` |

## 13. Oddities noticed

1. **Hard-coded colours outside the tokens**: `index.html:11` and `vite.config.ts:23-24` use `#ffffff` (theme-color does not follow dark mode). `public/icon.svg` uses `#2f53d1`/`#ffffff`. No hex or rgb appears in `.ts/.tsx` outside `features/` (scan clean).
2. **`text-white` / `bg-white` / `bg-black` are used widely** (about 170 occurrences in ~27 files, mostly the ported manager components: AdminDashboard 17, WeeklyReportsPage 14, StatsTracker 14, TopicPicker 13, AccountModals 11). They are token-backed, but `--cm-white` turns dark (`#14171c`) in dark mode (tokens.css:136). So `bg-danger-600 text-white` (CountBadge, Button danger/success, SideLink bubble) becomes dark text on light red in dark mode. Check legibility before rebranding.
3. ~~**Legacy palette names**~~ Fixed in fix plan step 4 (names moved to token ramps; dark panels → `PageBand`). Was: (`bg-slate-900`, `emerald-600`, `amber`, …) are still used in about 10 ported components (`bg-slate-900` in AccountModals, AdminDashboard, TopicPicker, CurriculumPage, DailyReportSection, PWAInstallButton, WeeklyReportsPage, StudentsPage, SupabaseSetupModal, Workspace). They work only through the alias block in index.css:60-133 plus the contrast patch l.146. These are semantic-free page colours that the rule "no page-specific colours" frowns on.
4. **Toast-like banners with their own position**: `DailyReportSection.tsx:71` and `OfflineIndicator.tsx:36` use fixed `bg-emerald-600` pills instead of the `toast` host.
5. **Leftover legacy naming**: `lib/reportUtils.ts:92` shared with the old app's title (fixed 2026-12-04: "Daily class report"), which is visible on the OS share sheet (rule 1 violation). `index.css:144` comment "Older Legacy Manager". `lib/supabase.ts:44` keys `chess_work_supabase_*` (intentional cleanup). Many code comments cite "Legacy Scheduler M0.xx" (AppShell 28/201, Toast 2, useLiveVersion 2, scheduleMonth 2, BatchesPage 2, MessagesPage 33/224/242, SchedulePage 26, StudentsPage 40/121/202/233, AvailabilityEditor 2). These are comments only, not visible text.
6. `vite.config.ts:67-70`: AI Studio `DISABLE_HMR` leftover comment with a broken character.
7. `lib/navigation.ts` `SCHEDULE_TABS` / `SETTINGS_TABS` are out of sync with the real tabs (missing waiting/changes/capacity/users, extra unused entries).
8. `app/nav.ts`: the `superAdminOnly` flag is supported but unused. `/month-end` is not in any menu.
9. `/my-students`, `/more/*` have no guard. Staff can open them, which is harmless because the API scopes by user, but it is inconsistent.
10. `pages/managerPages.tsx:15` imports `SchedulerCoachLinks` but never uses it.
11. `index.css:60` and `:63` define `--color-neutral-*` twice (harmless duplicate).
12. `ConfirmDialog` (Modal.tsx:118-130) hand-rolls its buttons instead of using `Button`, so its styling can drift from the kit.
13. `--cm-space-unit` (tokens.css:34) is declared but not wired to Tailwind, so spacing is Tailwind's default scale, not the token.
14. Two PIN systems: page-lock PIN is 6 digits (`LockedScreen`), deletion PIN is 4 digits (`DeletePinModal.tsx:6`).
15. `ApprovalsPage`, `BatchesPage`, `AuditPage` and others format times with `en-IN` / `Asia/Kolkata` hard-coded (8 places outside `features/`). That is fine for a single academy, but it is not configurable.
16. The `Tabs` labels in `StudentProfilePage.tsx:126-131` use the 🔒 emoji in label text.
17. `public/_headers` CSP holds the placeholder `YOUR-PROJECT-REF`. It relies on `scripts/write-headers.ts` at build time. A static deploy without that step would block Supabase.
