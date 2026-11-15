import { getSupabase } from './supabase';

// ───────────────────────────── Types ─────────────────────────────
export interface CurriculumTopic {
  id: string;
  level_number: number;
  name: string;
  position: number;
}

export interface CurriculumLevel {
  level_number: number;
  name: string;
  updated_at: string;
  topics: CurriculumTopic[];
}

export interface Curriculum {
  version: number;
  updated_at: string;
  levels: CurriculumLevel[];
}

/** A topic chosen for a class ("Syllabus Covered"). */
export type ClassTopic =
  | { kind: 'curriculum'; topic_id: string | null; name: string; level_number: number; level_name: string }
  | { kind: 'manual'; name: string };

/** A class as shown in reports (no private notes). */
export interface ClassReport {
  id: string;
  coach_id: string;
  coach_name: string;
  coach_username: string;
  work_date: string;
  start_time: string;
  end_time: string;
  class_name: string;
  class_type: 'general' | 'demo';
  class_status: 'scheduled' | 'completed' | 'cancelled';
  topic: string;
  homework: string;
  updated_at: string;
  topics: ClassTopic[];
}

export const levelLabel = (n: number, name?: string) => (name ? `Level ${n} – ${name}` : `Level ${n}`);

// ───────────────────────────── Errors ─────────────────────────────
export class CurriculumConflictError extends Error {}

function friendly(error: { message?: string; code?: string }): Error {
  const msg = error.message || 'Something went wrong.';
  if (error.code === 'CU409' || error.code === '40001') return new CurriculumConflictError(msg);
  if (error.code === '42501' && /curriculum/i.test(msg)) return new Error(msg);
  if (error.code === '42501') return new Error(msg || 'You do not have permission to do this.');
  if (/Could not find the (table|function)|does not exist/i.test(msg) && /curriculum|batch_topics|class_report/i.test(msg))
    return new Error('The curriculum feature has not been set up in the database yet.');
  if (/Failed to fetch|NetworkError|network/i.test(msg)) return new Error('No internet connection. Please try again.');
  return new Error(msg);
}

const db = () => {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Not connected to the database.');
  return supabase;
};

// ───────────────────────────── Read ─────────────────────────────
/** The official curriculum: levels 1–10 with their topics in the saved order. Always fresh. */
export async function fetchCurriculum(): Promise<Curriculum> {
  const supabase = db();
  const [levels, topics, state] = await Promise.all([
    supabase.from('curriculum_levels').select('level_number, name, updated_at').order('level_number'),
    supabase.from('curriculum_topics').select('id, level_number, name, position').order('level_number').order('position'),
    supabase.from('curriculum_state').select('version, updated_at').eq('id', 1).maybeSingle(),
  ]);
  for (const r of [levels, topics, state]) if (r.error) throw friendly(r.error);
  const byLevel = new Map<number, CurriculumTopic[]>();
  for (const t of (topics.data || []) as CurriculumTopic[]) {
    if (!byLevel.has(t.level_number)) byLevel.set(t.level_number, []);
    byLevel.get(t.level_number)!.push(t);
  }
  return {
    version: (state.data as any)?.version ?? 0,
    updated_at: (state.data as any)?.updated_at ?? '',
    levels: ((levels.data || []) as Omit<CurriculumLevel, 'topics'>[]).map((l) => ({
      ...l,
      topics: byLevel.get(l.level_number) || [],
    })),
  };
}

/** Level number → level name (e.g. 3 → "Tactics Starter"). Empty if not available yet. */
export async function fetchLevelNames(): Promise<Record<number, string>> {
  const supabase = getSupabase();
  if (!supabase) return {};
  const { data, error } = await supabase.from('curriculum_levels').select('level_number, name').order('level_number');
  if (error || !data) return {};
  return Object.fromEntries((data as { level_number: number; name: string }[]).map((l) => [l.level_number, l.name]));
}

/** Just the current version number (cheap check for "has anything changed?"). */
export async function fetchCurriculumVersion(): Promise<number> {
  const { data, error } = await db().from('curriculum_state').select('version').eq('id', 1).maybeSingle();
  if (error) throw friendly(error);
  return (data as any)?.version ?? 0;
}

// ───────────────────────────── Change (Admin / Super Admin; checked by the database) ─────────────────────────────
async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await db().rpc(fn, args);
  if (error) throw friendly(error);
  return data as { ok: boolean; version?: number; unchanged?: boolean };
}

export const renameLevel = (level: number, name: string, version: number) =>
  rpc('curriculum_rename_level', { p_level: level, p_name: name, p_expected: version });
export const addTopic = (level: number, name: string, version: number) =>
  rpc('curriculum_add_topic', { p_level: level, p_name: name, p_expected: version });
export const editTopic = (topicId: string, name: string, version: number) =>
  rpc('curriculum_edit_topic', { p_topic: topicId, p_name: name, p_expected: version });
export const deleteTopic = (topicId: string, version: number) =>
  rpc('curriculum_delete_topic', { p_topic: topicId, p_expected: version });
export const reorderTopics = (level: number, topicIds: string[], version: number) =>
  rpc('curriculum_reorder_topics', { p_level: level, p_topic_ids: topicIds, p_expected: version });

// ───────────────────────────── Class topics ─────────────────────────────
/** Topics saved on one class (owner or Admin / Super Admin). */
export async function fetchClassTopics(batchId: string): Promise<ClassTopic[]> {
  const { data, error } = await db()
    .from('batch_topics')
    .select('topic_id, kind, name, level_number, level_name, position')
    .eq('batch_id', batchId)
    .order('position');
  if (error) throw friendly(error);
  return ((data || []) as any[]).map((r) =>
    r.kind === 'manual'
      ? { kind: 'manual', name: r.name }
      : { kind: 'curriculum', topic_id: r.topic_id, name: r.name, level_number: r.level_number, level_name: r.level_name || '' }
  );
}

/** Saves the "Syllabus Covered" topics of a class. Returns the summary text stored on the class. */
export async function saveClassTopics(batchId: string, topics: ClassTopic[]): Promise<string | null> {
  const payload = topics.map((t) => (t.kind === 'curriculum' && t.topic_id ? { topic_id: t.topic_id } : { name: t.name }));
  const { data, error } = await db().rpc('set_class_topics', { p_batch_id: batchId, p_topics: payload });
  if (error) throw friendly(error);
  return (data as any)?.topic ?? null;
}

export async function copyClassTopics(fromId: string, toId: string): Promise<void> {
  const { error } = await db().rpc('copy_class_topics', { p_from: fromId, p_to: toId });
  if (error) throw friendly(error);
}

/** One-line summary stored in the class's Topic field (used by the WhatsApp report, history search…). */
export function topicSummary(topics: ClassTopic[]): string {
  const s = topics.map((t) => t.name.trim()).filter(Boolean).join(', ');
  return s.length > 500 ? `${s.slice(0, 499)}…` : s;
}

// ───────────────────────────── Reports ─────────────────────────────
export async function fetchClassReports(from: string, to: string): Promise<ClassReport[]> {
  const { data, error } = await db().rpc('class_reports', { p_from: from, p_to: to });
  if (error) throw friendly(error);
  return (data || []) as ClassReport[];
}

export async function searchClassReports(query: string, limit = 30): Promise<ClassReport[]> {
  const { data, error } = await db().rpc('search_class_reports', { p_query: query, p_limit: limit });
  if (error) throw friendly(error);
  return (data || []) as ClassReport[];
}
