import { Batch, TrackingPeriod, TrackingStats } from '../types';
import { getSupabase, isValidUuid, generateUuid } from './supabase';
import { parseISODate } from './dateUtils';
import { apiFetch, unwrapRpcResult } from './api';
import { ClassTopic, saveClassTopics } from './curriculum';

export const TRACKING_PREFERENCE_KEY = 'clevermate_tracking_view_pref';

// Offline cache is kept PER ACCOUNT so two coaches sharing a device never see each other's data.
const cacheKey = (userId: string) => `clevermate_batches_cache_${userId}`;

// Remove the single-user app's shared cache key if it is still around on this device.
try {
  localStorage.removeItem('clevermate_local_batches');
} catch {
  /* storage unavailable */
}

const BATCH_COLUMNS =
  'id, user_id, syllabus_id, work_date, start_time, end_time, class_name, topic, homework, class_type, class_status, notes, created_at, updated_at';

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
 * Fetch the signed-in user's own (non-deleted) classes. Falls back to the
 * per-user offline cache when the network is unavailable.
 */
export async function fetchAllBatches(userId: string): Promise<Batch[]> {
  const supabase = getSupabase();
  const cached = getLocalCachedBatches(userId);
  if (!supabase || !isValidUuid(userId)) return cached;

  try {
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
        error.code === '42501' ? 'You do not have permission to change this class.' : `Could not save: ${error.message}`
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
