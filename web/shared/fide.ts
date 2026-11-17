/**
 * FIDE details (owner Q47, docs/features/06 A2): three formats, Classical · Rapid · Blitz, each with its OWN FIDE ID and
 * rating. A missing rating is shown as "Unrated" everywhere (form, lists, profile, Records, Today, exports) — never 0,
 * "—", null or blank. Used by the UI, exports and messages (one formatter, like names.ts).
 */
export type FideFormat = 'classical' | 'rapid' | 'blitz';

export const FIDE_FORMATS: FideFormat[] = ['classical', 'rapid', 'blitz'];
export const FIDE_LABELS: Record<FideFormat, string> = { classical: 'Classical', rapid: 'Rapid', blitz: 'Blitz' };
export const UNRATED = 'Unrated';

/** A rating for display: a whole number 1–3500, otherwise "Unrated". */
export function formatFideRating(rating: number | string | null | undefined): string {
  if (rating === null || rating === undefined) return UNRATED;
  const n = typeof rating === 'number' ? rating : Number(String(rating).trim());
  if (!String(rating).trim() || !Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 3500) return UNRATED;
  return String(n);
}

/** The ID + rating pairs of a person record (students / profiles columns fide_<format>_id + fide_<format>). */
export interface FideRecord {
  fide_classical_id?: string | null;
  fide_classical?: number | null;
  fide_rapid_id?: string | null;
  fide_rapid?: number | null;
  fide_blitz_id?: string | null;
  fide_blitz?: number | null;
}

export function fideOf(r: FideRecord | null | undefined, f: FideFormat): { id: string | null; rating: number | null } {
  const x = (r || {}) as Record<string, any>;
  return { id: x[`fide_${f}_id`] || null, rating: x[`fide_${f}`] ?? null };
}

/** "Classical 1650 · Rapid Unrated · Blitz Unrated" (or "Unrated" when no format has a rating). */
export function fideSummary(r: FideRecord | null | undefined): string {
  const parts = FIDE_FORMATS.map((f) => `${FIDE_LABELS[f]} ${formatFideRating(fideOf(r, f).rating)}`);
  return FIDE_FORMATS.some((f) => fideOf(r, f).rating) ? parts.join(' · ') : UNRATED;
}

/** Form validation (the database checks the same): ID 3–12 digits; rating 1–3500; 0 refused. */
export function fideFieldErrors(values: Record<string, string>): Record<string, string> {
  const err: Record<string, string> = {};
  for (const f of FIDE_FORMATS) {
    const id = (values[`fide_${f}_id`] || '').trim();
    const r = (values[`fide_${f}`] || '').trim();
    if (id && !/^\d{3,12}$/.test(id)) err[`fide_${f}_id`] = 'A FIDE ID is 3–12 digits.';
    if (r) {
      if (!/^\d{1,4}$/.test(r) || Number(r) > 3500) err[`fide_${f}`] = 'A rating is a whole number from 1 to 3500.';
      else if (Number(r) === 0) err[`fide_${f}`] = 'Leave it empty for Unrated (0 is not a rating).';
    }
  }
  return err;
}
