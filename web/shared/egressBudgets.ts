/**
 * Group H, H1b — egress budgets: the most each page's database read may send (KB of JSON, as PostgREST sends it),
 * measured at the go-live size below on a synthetic academy. Supabase bills every byte that leaves the database
 * (egress); writes are ingress and are not billed. `npm run test:db` (scripts/db/egress.test.ts) fails when a read
 * goes over its budget, so a page cannot quietly start downloading more.
 *
 * Changing a budget is a decision: write the reason in docs/DECISIONS.md and update docs/features/07_engine_v2.md §4b.
 */
export const EGRESS_SCALE = {
  students: 500,
  pastStudents: 100,
  coaches: 20,
  /** classes per coach per teaching day (Mon–Sat), one month published */
  classesPerCoachDay: 4,
  /** months of class logs already written (the coach Workspace grows with them) */
  historyMonths: 12,
};

export interface EgressBudget {
  kb: number;
  /** where the read happens (file:line) and who triggers it */
  source: string;
  page: string;
}

export const EGRESS_BUDGETS: Record<string, EgressBudget> = {
  students_full_list: {
    kb: 720, page: 'Students page',
    source: 'src/lib/students.ts listStudents() — every student, every column the Students page edits',
  },
  students_names_for_pickers: {
    kb: 140, page: 'Weekly reports, Class log form (student pickers)',
    source: 'src/lib/students.ts listStudentNames() — id, name, status, level, code, chess.com / lichess IDs; one shared copy',
  },
  student_directory: { kb: 4, page: 'Students page, search', source: 'rpc student_coach_directory()' },
  publish_lookups: { kb: 56, page: 'Publish / re-sync (server)', source: 'server/core/publish.ts — student codes + level names' },
  sessions_coach_week: { kb: 24, page: 'Coach: My classes / Today (server)', source: 'server/routes/sessions.ts loadSessions — one coach, 7 days' },
  sessions_all_one_day: { kb: 76, page: 'Staff Today (server)', source: 'server/routes/sessions.ts loadSessions — every coach, one day' },
  attendance_pending: { kb: 300, page: 'Approvals (server)', source: 'server/routes/attendance.ts list — pending, up to 200, with rosters' },
  class_reports_week: { kb: 250, page: 'Weekly reports', source: 'rpc class_reports(week) — every coach, 7 days' },
  workspace_first_open: { kb: 640, page: 'Coach Workspace, first open on a device', source: 'src/lib/storage.ts fetchAllBatches — all of one coach’s class logs' },
  workspace_reopen: { kb: 8, page: 'Coach Workspace, every later open', source: 'src/lib/storage.ts fetchAllBatches — changed rows only + a count' },
  live_version: { kb: 1, page: 'Every open tab (refresh check)', source: 'rpc live_version()' },
  admin_dashboard: { kb: 24, page: 'Coaches overview', source: 'src/components/admin/AdminDashboard.tsx — profiles + admin_dashboard_stats' },
  curriculum: { kb: 12, page: 'Curriculum, class topics', source: 'src/lib/curriculum.ts — levels + topics + version' },
  actor_lookup: { kb: 1, page: 'Every API request not cached (server)', source: 'server/core/actor.ts — the signed-in profile' },
  // Group I, I1 — the page-lock timer (08 §3: each heartbeat ≤ 1 KB, at most every third of the timer, only while shown)
  lock_heartbeat: { kb: 1, page: 'A visible locked page, every 5 / 10 / 20 s (server)', source: 'server/routes/locks.ts presence — rpc lock_presence()' },
  lock_status: { kb: 1, page: 'Each locked page opened, sidebar lock icons (server)', source: 'server/routes/locks.ts GET /api/locks — rpc lock_status()' },
  // Group I, I2 — one student's current-level syllabus (part of the ≤ 50 KB profile answer of I3a)
  student_syllabus: { kb: 16, page: 'Student Profile → Classes & curriculum (server)', source: 'server/routes/overview.ts GET /api/students/:id/syllabus — rpc student_syllabus()' },
  // Group I, I3a — the academic profile (08 §3: one call per open, the selected month only; a month change is one more)
  student_profile_open: { kb: 50, page: 'Student Profile panel / page, any student name (coaches and staff)', source: 'rpc student_academic_profile() straight from the browser (or GET /api/students/:id/academic)' },
  // Group I, I4 — the performance timeline loads only when opened
  student_timeline: { kb: 20, page: 'Student Profile → Performance timeline, when opened', source: 'rpc student_timeline() straight from the browser (or GET /api/students/:id/timeline)' },
  student_profile_month: { kb: 15, page: 'Student Profile, another month picked', source: "rpc student_academic_profile(p_parts = '{month}')" },
};
