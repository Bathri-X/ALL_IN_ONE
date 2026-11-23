import { Batch, TrackingPeriod, TrackingStats } from '../types';
import { getSupabase, isValidUuid, generateUuid } from './supabase';
import { parseISODate } from './dateUtils';
import { apiFetch, unwrapRpcResult } from './api';
import { ClassTopic, saveClassTopics } from './curriculum';
import { BATCH_COLUMNS } from '../../shared/readColumns';

export const TRACKING_PREFERENCE_KEY = 'clevermate_tracking_view_pref';

// Offline cache is kept PER ACCOUNT so two coaches sharing a device never see each other's data.
const cacheKey = (userId: string) => `clevermate_batches_cache_${userId}`;

// Remove the single-user app's shared cache key if it is still around on this device.
try {
  localStorage.removeItem('clevermate_local_batches');
} catch {
  /* storage unavailable */
}


/**
 * Get stored tracking period preference (defaults to 'MONTHLY')
 */
export function getSavedTrackingPeriod(): TrackingPeriod {
  const saved = localStorage.getItem(TRACKING_PREFERENCE_KEY);
  if (saved === 'MONTHLY' || saved === 'YEARLY' || saved === 'SO_FAR') {
    return saved as TrackingPeriod;
  }
  return 'MONTHLY';
}

/**
 * Save tracking period preference
 */
export function saveTrackingPeriod(period: TrackingPeriod): void {
  localStorage.setItem(TRACKING_PREFERENCE_KEY, period);
}

export function getLocalCachedBatches(userId: string): Batch[] {
  try {
    const raw = localStorage.getItem(cacheKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('Failed to parse cached batches:', err);
    return [];
  }
}

export function setLocalCachedBatches(userId: string, batches: Batch[]): void {
  try {
    localStorage.setItem(cacheKey(userId), JSON.stringify(batches));
  } catch (err) {
    console.error('Failed to write cached batches:', err);
  }
}

export function clearLocalCachedBatches(userId: string): void {
  try {
    localStorage.removeItem(cacheKey(userId));
    localStorage.removeItem(`clevermate_batches_sync_${userId}`);
  } catch {
    /* ignore */
  }
}

function formatBatch(item: any): Batch {
  return {
    id: item.id,
    user_id: item.user_id,
    syllabus_id: item.syllabus_id ?? null,
    work_date: item.work_date,
    start_time: item.start_time,
    end_time: item.end_time,
    class_name: item.class_name,
    topic: item.topic,
    homework: item.homework || '',
    class_type: item.class_type as 'general' | 'demo',
    class_status: item.class_status || 'scheduled',
    notes: item.notes || '',
    created_at: item.created_at,
    updated_at: item.updated_at,
    deleted_at: item.deleted_at ?? null,
    deleted_by: item.deleted_by ?? null,
  };
}

/**
 * Changed-rows-only sync of a coach's class logs (Group H, H1b). The list grows with every class ever logged (~45 KB a
 * month per coach); downloading all of it on every open of the Workspace was one of the largest repeated reads. Now the
 * device keeps the list (it already did, for offline use) and asks only for the rows changed since the last sync
 * (the database stamps every edit and archive with its own clock), plus the number of live rows. If the numbers do not
 * add up — a class moved to another coach, a class added with a device's clock behind — everything is read again, as
 * it also is once a week and whenever this device has no sync mark yet.
 */
const syncKey = (userId: string) => `clevermate_batches_sync_${userId}`;
const SYNC_OVERLAP_MS = 2 * 60_000;
const FULL_READ_EVERY_MS = 7 * 24 * 3600_000;

interface SyncMark {
  v: 1;
  /** newest updated_at the server sent (server clock) */
  since: string;
  /** when the list was last read in full (this device's clock) */
  fullAt: number;
}

function readSyncMark(userId: string): SyncMark | null {
  try {
    const m = JSON.parse(localStorage.getItem(syncKey(userId)) || 'null');
    return m && m.v === 1 && typeof m.since === 'string' && Number.isFinite(m.fullAt) ? m : null;
  } catch {
    return null;
  }
}

function writeSyncMark(userId: string, mark: SyncMark | null): void {
  try {
    if (mark) localStorage.setItem(syncKey(userId), JSON.stringify(mark));
    else localStorage.removeItem(syncKey(userId));
  } catch {
    /* storage unavailable: the next open reads everything */
  }
}

const newest = (rows: { updated_at?: string | null }[], start = ''): string =>
  rows.reduce((max, r) => (r.updated_at && Date.parse(r.updated_at) > (Date.parse(max) || 0) ? r.updated_at : max), start);

const byDateDesc = (a: Batch, b: Batch) => (a.work_date < b.work_date ? 1 : a.work_date > b.work_date ? -1 : 0);

/** The changed rows merged into the device's list, or null when only a full read can be trusted. */
async function syncChangedBatches(supabase: NonNullable<ReturnType<typeof getSupabase>>, userId: string, cached: Batch[], mark: SyncMark) {
  const since = new Date((Date.parse(mark.since) || 0) - SYNC_OVERLAP_MS).toISOString();
  const [changed, live] = await Promise.all([
    supabase.from('batches').select(`${BATCH_COLUMNS}, deleted_at`).eq('user_id', userId).gt('updated_at', since),
    supabase.from('batches').select('id', { count: 'exact', head: true }).eq('user_id', userId).is('deleted_at', null),
  ]);
  if (changed.error || live.error || live.count == null) return null;
  const byId = new Map(cached.map((b) => [b.id, b]));
  for (const row of changed.data || []) {
    if ((row as any).deleted_at) byId.delete((row as any).id);
    else byId.set((row as any).id, formatBatch({ ...(row as any), deleted_at: null }));
  }
  if (byId.size !== live.count) return null;
  const list = [...byId.values()].sort(byDateDesc);
  setLocalCachedBatches(userId, list);
  writeSyncMark(userId, { ...mark, since: newest((changed.data || []) as any[], mark.since) });
  return list;
}

/**
 * Fetch the signed-in user's own (non-deleted) classes. Falls back to the
 * per-user offline cache when the network is unavailable.
 */
export async function fetchAllBatches(userId: string): Promise<Batch[]> {
  const supabase = getSupabase();
  const cached = getLocalCachedBatches(userId);
  if (!supabase || !isValidUuid(userId)) return cached;

  try {
    const mark = readSyncMark(userId);
    if (mark && cached.length && Date.now() - mark.fullAt < FULL_READ_EVERY_MS) {
      const synced = await syncChangedBatches(supabase, userId, cached, mark);
      if (synced) return synced;
    }
    const { data, error } = await supabase
      .from('batches')
      .select(BATCH_COLUMNS)
      .eq('user_id', userId)
      .is('deleted_at', null)
      .order('work_date', { ascending: false });

    if (error) {
      console.warn('Supabase fetch error, using cached data:', error.message);
      return cached;
    }
    const formatted = (data || []).map(formatBatch);
    setLocalCachedBatches(userId, formatted);
    writeSyncMark(userId, { v: 1, since: newest(formatted), fullAt: Date.now() });
    return formatted;
  } catch (err) {
    console.warn('Network error while fetching classes, using cached data:', err);
    return cached;
  }
}

function isNetworkError(err: any): boolean {
  return err instanceof TypeError || /fetch|network/i.test(String(err?.message || ''));
}

/**
 * Insert or update a class. `ownerId` is the coach the class belongs to (the signed-in
 * user for their own workspace; admins may pass another coach's id — RLS enforces who may).
 * Rejections from the database (e.g. permission denied) are surfaced as errors instead of
 * being silently kept only on this device.
 * `topics` (optional): the class's "Syllabus Covered" topics, saved right after the class.
 */
export async function upsertBatch(
  batch: Batch,
  ownerId: string,
  cacheForUserId?: string,
  topics?: ClassTopic[]
): Promise<Batch> {
  const supabase = getSupabase();
  const nowIso = new Date().toISOString();

  const finalBatch: Batch = {
    ...batch,
    id: isValidUuid(batch.id) ? batch.id : generateUuid(),
    user_id: ownerId,
    updated_at: nowIso,
    created_at: batch.created_at || nowIso,
  };

  const updateCache = () => {
    if (!cacheForUserId) return;
    const local = getLocalCachedBatches(cacheForUserId);
    const index = local.findIndex((b) => b.id === finalBatch.id || b.id === batch.id);
    if (index >= 0) local[index] = finalBatch;
    else local.push(finalBatch);
    setLocalCachedBatches(cacheForUserId, local);
  };

  if (!supabase) throw new Error('Not connected to the database.');

  try {
    const fields = {
      user_id: finalBatch.user_id,
      syllabus_id: finalBatch.syllabus_id || null,
      work_date: finalBatch.work_date,
      start_time: finalBatch.start_time,
      end_time: finalBatch.end_time,
      class_name: finalBatch.class_name,
      topic: finalBatch.topic,
      homework: finalBatch.homework || '',
      class_type: finalBatch.class_type,
      class_status: finalBatch.class_status || 'scheduled',
      notes: finalBatch.notes || '',
      updated_at: finalBatch.updated_at,
    };
    // Update first, insert if the class doesn't exist yet. (A single upsert would also try to
    // write the `id` column, which the database deliberately doesn't let browsers update.)
    let { data: updated, error } = await supabase.from('batches').update(fields).eq('id', finalBatch.id).select('id');
    if (!error && (!updated || updated.length === 0)) {
      ({ error } = await supabase
        .from('batches')
        .insert({ id: finalBatch.id, created_at: finalBatch.created_at, ...fields }));
    }
    if (error) {
      console.error('[Supabase] Upsert error:', error.message, error.code);
      throw new Error(
        /active coach/i.test(error.message)
          ? 'This coach is not an active coach any more. Choose an active coach for the class.'
          : error.code === '42501' ? 'You do not have permission to change this class.' : `Could not save: ${error.message}`
      );
    }
    // Requirement 3: the students by ID (the class name text stays as the readable history)
    if (Array.isArray(batch.student_ids)) {
      try {
        await apiFetch(`/api/class-logs/${finalBatch.id}/students`, { method: 'PUT', body: { student_ids: batch.student_ids } });
      } catch (linkErr: any) {
        if (isNetworkError(linkErr)) throw linkErr;
        throw new Error(`The class was saved, but its students could not be linked: ${linkErr?.message || 'unknown error'}. Please press Save again.`);
      }
    }
    if (topics) {
      try {
        const summary = await saveClassTopics(finalBatch.id, topics);
        if (summary) finalBatch.topic = summary;
      } catch (topicErr: any) {
        if (isNetworkError(topicErr)) throw topicErr;
        throw new Error(`The class was saved, but its topics could not be saved: ${topicErr?.message || 'unknown error'}. Please press Save again.`);
      }
    }
  } catch (err: any) {
    if (isNetworkError(err)) {
      // Offline: keep the change on this device so the coach does not lose work.
      console.warn('[Supabase] Offline — class kept on this device only:', err?.message);
      updateCache();
      return finalBatch;
    }
    throw err;
  }

  updateCache();
  return finalBatch;
}

/**
 * Deletes (archives) a single class after the server verifies permission and the PIN.
 * The PIN is checked inside the database against a bcrypt hash — never in the browser.
 */
export async function deleteBatchWithPin(batchId: string, pin: string, cacheForUserId?: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Not connected to the database.');
  const { data, error } = await supabase.rpc('delete_batch_with_pin', {
    p_batch_id: batchId,
    p_pin: (pin || '').trim(),
  });
  unwrapRpcResult(data, error);

  if (cacheForUserId) {
    setLocalCachedBatches(
      cacheForUserId,
      getLocalCachedBatches(cacheForUserId).filter((b) => b.id !== batchId)
    );
  }
}

/** Number of live classes in a month. coachId null = all coaches (admins only). */
export async function countMonthClasses(coachId: string | null, year: number, month: number): Promise<number> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Not connected to the database.');
  const { data, error } = await supabase.rpc('count_month_classes', {
    p_coach_id: coachId,
    p_year: year,
    p_month: month,
  });
  if (error) throw new Error(error.message);
  return Number(data) || 0;
}

export async function deleteMonthWithPin(
  coachId: string | null,
  year: number,
  month: number,
  pin: string,
  confirmText: string
): Promise<number> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Not connected to the database.');
  const { data, error } = await supabase.rpc('delete_month_with_pin', {
    p_coach_id: coachId,
    p_year: year,
    p_month: month,
    p_pin: (pin || '').trim(),
    p_confirm: confirmText,
  });
  const result = unwrapRpcResult<{ ok: boolean; deleted_count: number }>(data, error);
  return result.deleted_count;
}

/**
 * Calculates Grand, General, and Demo class counts for the selected period
 */
export function calculateTrackingStats(
  batches: Batch[],
  period: TrackingPeriod,
  referenceDateStr: string
): TrackingStats {
  const refDate = parseISODate(referenceDateStr);
  const targetYear = refDate.getFullYear();
  const targetMonth = refDate.getMonth(); // 0-indexed

  let filteredBatches = batches;

  if (period === 'MONTHLY') {
    filteredBatches = batches.filter((b) => {
      const bDate = parseISODate(b.work_date);
      return bDate.getFullYear() === targetYear && bDate.getMonth() === targetMonth;
    });
  } else if (period === 'YEARLY') {
    filteredBatches = batches.filter((b) => {
      const bDate = parseISODate(b.work_date);
      return bDate.getFullYear() === targetYear;
    });
  }
  // For 'SO_FAR', we include all batches

  let general = 0;
  let demo = 0;

  for (const b of filteredBatches) {
    if (b.class_type === 'demo') {
      demo += 1;
    } else {
      general += 1;
    }
  }

  // Grand = G + (D / 2)
  const grand = general + demo * 0.5;

  return {
    grand,
    general,
    demo,
  };
}

export { formatBatch, BATCH_COLUMNS };
