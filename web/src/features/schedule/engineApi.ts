/**
 * Typed client for the scheduling engine, through the staff-only server proxy
 * (/api/schedule/engine/* → engine /api/*). Same operations as the old scheduler UI's api.js.
 * The browser never holds the engine token; coaches can't reach any of this (403 on the server).
 */
import { apiFetch, ApiError } from '../../lib/api';
import { getSupabase } from '../../lib/supabase';
import { invalidateShared, shared } from '../../lib/sharedCache';

const E = '/api/schedule/engine';
const q = (params: Record<string, string | number | boolean | null | undefined>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : '';
};
const get = <T = any>(path: string) => apiFetch<T>(`${E}${path}`);
/** A big read every schedule screen needs: one shared copy until something changes (lib/sharedCache). */
const getShared = <T = any>(path: string) => shared<T>(`engine:${path}`, () => get<T>(path));
/** Writes (and anything that may write) drop the shared copies, so the next read is fresh. */
const post = <T = any>(path: string, body: unknown = {}) => apiFetch<T>(`${E}${path}`, { method: 'POST', body }).finally(invalidateShared);
const del = <T = any>(path: string) => apiFetch<T>(`${E}${path}`, { method: 'DELETE' }).finally(invalidateShared);
/** A POST that only checks or previews (never writes): keeps the shared copies. */
const check = <T = any>(path: string, body: unknown = {}) => apiFetch<T>(`${E}${path}`, { method: 'POST', body });

export const isWaking = (err: unknown) => err instanceof ApiError && err.code === 'scheduler_waking';
export const isNotConfigured = (err: unknown) => err instanceof ApiError && err.code === 'scheduler_not_configured';

export interface EngineClass {
  class_id: string;
  date: string;
  day: string;
  time_slot: string;
  coach_name: string;
  batch_name?: string | null;
  student_level: string;
  batch_type: string;
  student_ids: string[];
  student_names: string[];
  warnings: string[];
  is_manual_override?: boolean;
  is_tournament?: boolean;
  is_compensation?: boolean;
  has_compensation?: boolean;
  /** Group D: "C" per student — the class this student makes up (features/05). */
  compensation_for?: Record<string, { case_id?: string; kind?: string; missed_date?: string; missed_time?: string; missed_label?: string }> | null;
  /** Group D: a class built or created as a tournament. */
  tournament?: { kind?: string; label?: string; levels?: string[]; duration_minutes?: number } | null;
  /** Set when an exception (the ⓒ marker) changed this class: who, when, why, what broke, and how to revert. */
  exception_metadata?: {
    exception_id: string;
    subtype?: string;
    reason?: string;
    author?: string;
    created_at?: string;
    violated_rules?: any[];
    before?: any;
    after?: any;
  } | null;
}

/** The three kinds of plan the engine offers for a student's missing classes (Same routine / Best fit / Finish soonest). */
export interface PlanOption {
  set_id: string;
  set_kind: 'A' | 'B' | 'C';
  friendly_name?: string;
  pattern_text?: string;
  classes_covered?: number;
  is_complete?: boolean;
  needs_ok?: boolean;
  badges?: string[];
  items: any[];
  notes?: string[];
  title?: string;
  coaches?: string[];
}
export interface PlanSets {
  option_sets: PlanOption[];
  recommended_set_id: string | null;
  reasons?: string[];
  levers?: any[];
}

export interface FixPreviewResult {
  ok: boolean;
  summary: string;
  changes: { action: 'join' | 'new'; date: string; when: string; text: string; classmates: string[] }[];
  problems: { text: string; can_override: boolean }[];
  before: { scheduled: number; required: number };
  after: { scheduled: number; required: number };
}

export interface EffectiveSchedule {
  month: string;
  scheduled_classes: EngineClass[];
  [k: string]: any;
}

// ── Schedule / outputs ──
export const engine = {
  health: () => get('/health'),
  config: () => get('/config'),
  updateConfig: (c: unknown) => post('/config', c),
  runSchedule: (start_date: string, end_date: string) => post('/schedule/run', { start_date, end_date }),
  effective: (month: string) => getShared<EffectiveSchedule>(`/effective-schedule${q({ month })}`),
  activeSchedule: (month: string) => getShared(`/schedule/latest/active${q({ month })}`),
  output: (scheduleId: string, n: 1 | 2 | 3 | 5, month: string) => get(`/schedule/${encodeURIComponent(scheduleId)}/output${n}${q({ month })}`),
  setStatus: (scheduleId: string, status: string) => post(`/schedule/${encodeURIComponent(scheduleId)}/status`, { status }),
  validateOverride: (scheduleId: string, data: unknown) => check(`/schedule/${encodeURIComponent(scheduleId)}/validate-override`, data),
  manualEdit: (scheduleId: string, data: unknown) => post(`/schedule/${encodeURIComponent(scheduleId)}/manual-edit`, data),
  assignStudent: (scheduleId: string, student_id: string, class_id: string) => post(`/schedule/${encodeURIComponent(scheduleId)}/assign-student`, { student_id, class_id }),
  createClassForStudent: (scheduleId: string, data: unknown) => post(`/schedule/${encodeURIComponent(scheduleId)}/create-class-for-student`, data),
  deleteClass: (scheduleId: string, classId: string) => del(`/schedule/${encodeURIComponent(scheduleId)}/class/${encodeURIComponent(classId)}`),
  createClass: (scheduleId: string, data: unknown) => post(`/schedule/${encodeURIComponent(scheduleId)}/classes`, data),
  validate: (scheduleId: string, month: string) => get(`/schedule/${encodeURIComponent(scheduleId)}/validate${q({ month })}`),
  coachWhatsApp: (scheduleId: string, coach: string, month: string) => get<{ message?: string; text?: string; whatsapp?: string }>(`/schedule/${encodeURIComponent(scheduleId)}/coach/${encodeURIComponent(coach)}/whatsapp${q({ month })}`),
  reassignBatchCoach: (data: unknown) => post('/schedule/reassign-batch-coach', data),

  // ── Exceptions (ⓒ overlay) ──
  validateException: (data: unknown) => check('/schedule/exception/validate', data),
  applyException: (data: unknown) => post('/schedule/exception/apply', data),
  revertException: (id: string, month: string) => post(`/schedule/exception/${encodeURIComponent(id)}/revert${q({ month })}`),
  exceptions: (month: string, status = 'active') => get(`/schedule/exceptions${q({ month, status })}`),

  // ── Month plans / baselines ──
  baselineStatus: (month: string) => get(`/baseline/status${q({ month })}`),
  activateBaseline: (month: string, version: number, user = 'Admin') => post('/baseline/activate', { month, version, user }),
  discardBaseline: (month: string) => post('/baseline/discard', { month }),
  generateNextMonth: (source_month: string, target_year: number, target_month: number, user = 'Admin') =>
    post('/baseline/generate-next-month', { source_month, target_year, target_month, user }),
  promoteEffective: (month: string, user = 'Admin') => post('/baseline/promote-effective', { month, user }),
  actualCompleted: (month: string, current_date?: string) => get(`/baseline/actual-completed${q({ month, current_date })}`),

  // ── Master data ──
  masterData: () => get('/master/data'),
  masterStudents: () => getShared('/master/students'),
  masterStats: () => get('/master/stats'),
  saveStudent: (s: unknown) => post('/master/students', s),
  studentBreak: (id: string, data: unknown) => post(`/master/students/${encodeURIComponent(id)}/break`, data),
  resumeBreak: (id: string, breakId: string, return_date: string) => post(`/master/students/${encodeURIComponent(id)}/break/${encodeURIComponent(breakId)}/resume`, { return_date }),
  cancelBreak: (id: string, breakId: string) => post(`/master/students/${encodeURIComponent(id)}/break/${encodeURIComponent(breakId)}/cancel`),
  markLeft: (id: string, left_date: string, reason: string) => post(`/master/students/${encodeURIComponent(id)}/leave`, { left_date, reason }),
  reactivate: (id: string) => post(`/master/students/${encodeURIComponent(id)}/reactivate`),
  leftStudents: () => get('/master/students-left'),
  deleteStudent: (id: string, scope = 'remove_from_schedule') => del(`/master/students/${encodeURIComponent(id)}${q({ scope })}`),
  saveCoach: (c: unknown) => post('/master/coaches', c),
  deleteCoach: (name: string, scope = 'remove_from_schedule') => del(`/master/coaches/${encodeURIComponent(name)}${q({ scope })}`),
  batches: () => getShared('/master/batches'),
  saveBatch: (b: unknown) => post('/master/batches', b),
  deleteBatch: (id: string, scope = 'remove_from_schedule') => del(`/master/batches/${encodeURIComponent(id)}${q({ scope })}`),
  convertBatchType: (student_id: string, new_batch_type: string, month: string) => post('/master/student/convert-batch', { student_id, new_batch_type, month }),
  changeLevel: (student_id: string, new_level: string, reason: string, month: string) => post('/master/student/change-level', { student_id, new_level, reason, month }),
  dataSummary: () => get('/data/summary'),

  // ── Coach priority matrix ──
  priorityMatrix: () => get('/master/coaches/priority-matrix'),
  movePriority: (level: string, coach_name: string, direction: 'up' | 'down') => post('/master/coaches/priority/move', { level, coach_name, direction }),
  setPriority: (level: string, coach_name: string, new_priority: number) => post('/master/coaches/priority', { level, coach_name, new_priority }),
  removePriority: (level: string, coach_name: string) => del(`/master/coaches/priority${q({ level, coach_name })}`),
  addPriority: (level: string, coach_name: string, new_priority: number | null = null) => post('/master/coaches/priority/add', { level, coach_name, new_priority }),

  // ── Engine ──
  settings: () => get('/engine/settings'),
  updateSettings: (s: unknown) => post('/engine/settings', s),
  suggestions: (student_id: string, needed_classes: number, month: string) => get(`/engine/suggestions${q({ student_id, needed_classes, month })}`),
  acceptSuggestion: (p: unknown) => post('/engine/suggestions/accept', p),
  smartBatches: (month: string) => get(`/engine/smart-batches${q({ month })}`),
  consolidation: (month: string) => get(`/engine/consolidation-advisor${q({ month })}`),
  enqueue: (task_type: string, payload: unknown = {}) => post('/engine/tasks/enqueue', { task_type, payload }),
  taskStatus: () => get('/engine/tasks/status'),
  coachAvailability: (params: Record<string, string | undefined>) => get(`/coach-availability${q(params)}`),

  // ── Records / attention / activity ──
  deletedRecords: () => get('/deleted-records'),
  restoreDeleted: (id: string) => post(`/deleted-records/${encodeURIComponent(id)}/restore`),
  attentionIssues: (month: string) => get(`/attention/issues${q({ month })}`),
  resolveIssue: (id: string, month: string, resolved_by = 'Admin') => post(`/attention/issues/${encodeURIComponent(id)}/resolve`, { month, resolved_by }),
  activity: (month?: string | null, after_id = 0, limit = 50) => get(`/activity${q({ month, after_id, limit })}`),
  /** M2.19: a change stopped by a never-overridable rule is one "Not saved" line in Recent changes. */
  logRefused: (month: string | null, title: string, detail: string) => post('/activity/refused', { month, title, detail }),
  flagReview: (id: string, note: string) => post(`/master/students/${encodeURIComponent(id)}/review`, { note }),
  resolveReview: (id: string) => post(`/master/students/${encodeURIComponent(id)}/review/resolve`, {}),
  engineAudit: (month?: string | null, limit = 100) => get(`/audit-logs${q({ month, limit })}`),

  // ── Action Center v2 (Group H, H6): the board; read-only, never from the shared cache (it follows the background solve) ──
  board: (month: string) => get<ActionBoard>(`/v2/action-center${q({ month })}`),

  // ── Action Center ──
  actionCenter: (month: string, compute = false) => (compute ? get : getShared)(`/action-center${q({ month, compute: compute ? 1 : 0 })}`),
  previewFix: (p: unknown) => check('/action-center/preview', p),
  acceptFix: (p: unknown) => post('/action-center/accept', p),
  acceptFixesBulk: (month: string, accepts: unknown[]) => post('/action-center/accept-bulk', { month, accepts }),
  undo: (month: string, done_id: string) => post('/action-center/undo', { month, done_id }),
  undoExceptions: (month: string, exception_ids: string[]) => post('/action-center/undo', { month, exception_ids }),
  plans: (student_id: string, needed: number, month: string) => get<PlanSets>(`/engine/suggestions${q({ student_id, needed_classes: needed, month })}`),
  resolveItem: (month: string, item_id: string, title: string, issue_ids: string[]) => post('/action-center/resolve', { month, item_id, title, issue_ids }),
  snoozeItem: (month: string, item_id: string, title: string) => post('/action-center/snooze', { month, item_id, title }),
  acceptBatchIdea: (p: unknown) => post('/action-center/batch-idea/accept', p),
  studentWeek: (id: string, month: string, week_start: string) => get(`/action-center/student/${encodeURIComponent(id)}/week${q({ month, week_start })}`),
  coachWeek: (coach: string, month: string, week_start: string) => get(`/action-center/coach/${encodeURIComponent(coach)}/week${q({ month, week_start })}`),
};

/** Clevermate-side scheduling actions. */
export interface MonthState {
  month: string;
  state: 'draft' | 'locked';
  level_mixing: 'straight' | 'mixed' | null;
  build_summary: BuildSummary | null;
  built_at: string | null;
  locked_at: string | null;
  published_at: string | null;
  sessions_published: number | null;
  quotas_seeded: number | null;
  synced_at: string | null;
}
export interface BuildSummary {
  protected?: boolean;
  reason?: string;
  classes?: number;
  students?: number;
  students_full?: number;
  students_short?: number;
  classes_missing?: number;
  level_mixing?: string;
}
export interface BuildResponse {
  done: boolean;
  task_id?: string;
  status?: string;
  protected?: boolean;
  reason?: string;
  summary?: BuildSummary;
}

export const scheduling = {
  status: () => apiFetch<{ configured: boolean; awake: boolean }>('/api/schedule/status'),
  publish: (month: string) =>
    apiFetch<{ sessions: number; cancelled: number; quotasSeeded: number; unmatchedStudents: string[]; unmatchedCoaches: string[] }>('/api/schedule/publish', {
      method: 'POST',
      body: { month },
    }),
  months: (from?: string, to?: string) =>
    apiFetch<{ months: MonthState[] }>(`/api/schedule/months?${new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) })}`).then((r) => r.months),
  /** No mode = the academy's default engine mode (Academy Configuration). */
  build: (month: string, mode?: 'straight' | 'mixed') => apiFetch<BuildResponse>('/api/schedule/build', { method: 'POST', body: { month, ...(mode ? { mode } : {}) } }),
  buildStatus: (taskId: string, month: string, mode?: string | null) =>
    apiFetch<BuildResponse>(`/api/schedule/build/${encodeURIComponent(taskId)}?month=${month}${mode ? `&mode=${mode}` : ''}`),
  unlock: (month: string) => apiFetch<{ month: string; state: string }>('/api/schedule/unlock', { method: 'POST', body: { month } }),
  coachLinks: () => apiFetch<{ links: { coach_name: string; profile_id: string | null; profile_name: string | null; active: boolean }[] }>('/api/schedule/coach-links'),
  linkCoach: (coach_name: string, profile_id: string | null) => apiFetch('/api/schedule/coach-links', { method: 'PUT', body: { coach_name, profile_id } }),
  async upload(target: 'master' | 'baseline', file: File, fields: Record<string, string> = {}) {
    if (file.size > 8 * 1024 * 1024) throw new Error('File is larger than 8 MB.');
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return apiFetch('/api/schedule/upload', { method: 'POST', body: { target, filename: file.name, base64: btoa(bin), fields } });
  },
};

/** Downloads a file (Excel / .ics) from the engine through the proxy and saves it. */
export async function downloadEngineFile(path: string, fallbackName: string) {
  const { data } = (await getSupabase()?.auth.getSession()) ?? { data: { session: null } };
  const res = await fetch(`${E}${path}`, { headers: data.session ? { Authorization: `Bearer ${data.session.access_token}` } : {} });
  if (!res.ok) {
    let msg = `Download failed (${res.status}).`;
    try {
      msg = (await res.json()).error || msg;
    } catch {
      /* not JSON */
    }
    throw new Error(msg);
  }
  const disp = res.headers.get('content-disposition') || '';
  const name = /filename="?([^";]+)"?/i.exec(disp)?.[1] || fallbackName;
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const engineFiles = {
  template: () => downloadEngineFile('/download-template', 'clevermate_import_template.xlsx'),
  monthlyMatrix: (scheduleId: string, month: string) => downloadEngineFile(`/schedule/${encodeURIComponent(scheduleId)}/export-monthly-excel${q({ month })}`, `schedule_${month}.xlsx`),
  coachExcel: (scheduleId: string, coach: string, month: string) => downloadEngineFile(`/schedule/${encodeURIComponent(scheduleId)}/coach/${encodeURIComponent(coach)}/export-excel${q({ month })}`, `${coach}_${month}.xlsx`),
  coachIcs: (scheduleId: string, coach: string, month: string) => downloadEngineFile(`/schedule/${encodeURIComponent(scheduleId)}/coach/${encodeURIComponent(coach)}/export-ics${q({ month })}`, `${coach}_${month}.ics`),
  studentIcs: (scheduleId: string, studentCode: string, month: string) => downloadEngineFile(`/schedule/${encodeURIComponent(scheduleId)}/student/${encodeURIComponent(studentCode)}/export-ics${q({ month })}`, `${studentCode}_${month}.ics`),
  baselineTemplate: (month: string) => downloadEngineFile(`/baseline/template${q({ month })}`, `baseline_template_${month}.xlsx`),
  activeBaseline: (month: string) => downloadEngineFile(`/baseline/export-active${q({ month })}`, `baseline_${month}.xlsx`),
};

// ── Action Center v2 board (Group H, H6) ─────────────────────────────────────
export interface FixView {
  ref: string; source: 'together' | 'plan'; kind: string | null; name: string | null; label: string; classes: number; needed: number;
  complete: boolean; needs_ok: boolean; safe: boolean; badges: string[]; first_date: string | null;
}
export interface BoardLever { kind: string; text: string; label: string; fixes: number; fixes_all: boolean; needs_ok: boolean; action: Record<string, any> }
export interface BoardCard {
  id: string; kind: string; cause: string; section: string; title: string; why: string; next?: string; detail?: string; category?: string;
  student_id?: string | null; student_name?: string | null; level?: string; batch_type?: string; coach?: string | null; date?: string | null;
  needed?: number; required?: number; scheduled?: number; urgent?: boolean; computing?: boolean; reasons?: string[];
  recommended: FixView | null; alternatives: FixView[]; levers: BoardLever[]; can_resolve?: boolean; issue_ids?: string[];
  fix?: any; messages?: string[]; group?: string;
}
export interface ActionBoard {
  month: string; month_label: string; version: number;
  health: { score: number; band: 'green' | 'amber' | 'red'; line: string };
  counts: Record<string, any>;
  sections: { id: string; label: string; hint: string; cards: BoardCard[] }[];
  levers: { kind: string; text: string; label: string; students: number; classes: number; needs_ok: boolean; student_ids: string[] }[];
  causes: Record<string, string>;
  together: { status: 'none' | 'queued' | 'running' | 'ready' | 'failed'; students: number; of: number; seconds: number | null };
  plans: { pending?: number };
  waiting_error: string | null;
  done_today: { done_id: string; title: string }[];
}

