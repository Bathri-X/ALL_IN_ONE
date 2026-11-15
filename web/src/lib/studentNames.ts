import type { Student } from '../types';

/**
 * Coaches type the student name(s) of a class freely, e.g.
 *   "Arjun"   "Arjun, Kavin"   "Arjun & Kavin"   "Arjun Kavin"   "Vedh - VS"
 * These helpers split that text into individual students and recognise names that are in the
 * Students list (by full name, a unique first name, or a chess.com / lichess ID).
 *
 * Rules (safe for full names such as "Arjun Kumar"):
 *   1. Split on commas, semicolons, "/", "|", "&", "+", new lines and the word "and".
 *   2. A part that matches a student (whole text, or the text before " - note" / "(note)") is that student.
 *   3. A part with spaces is split on spaces ONLY when every word is a different known student.
 *   4. Anything else is kept exactly as typed (one student).
 */

export interface ParsedStudent {
  /** Display name: the Students-list name when recognised, otherwise what the coach typed. */
  name: string;
  /** The text the coach typed for this student. */
  typed: string;
  /** Extra text after the name, e.g. "VS" in "Vedh - VS". */
  note: string;
  student: Student | null;
}

export interface StudentIndex {
  match: (text: string) => Student | null;
  current: Student[];
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

export function buildStudentIndex(students: Student[]): StudentIndex {
  const byFull = new Map<string, Student>();
  const byFirst = new Map<string, Student | null>(); // null = ambiguous
  const byHandle = new Map<string, Student>();
  // Current students win over past students with the same name.
  const ordered = [...students].sort((a, b) =>
    a.status === b.status ? a.full_name.localeCompare(b.full_name) : a.status === 'current' ? -1 : 1
  );
  for (const s of ordered) {
    const full = norm(s.full_name);
    if (!byFull.has(full)) byFull.set(full, s);
    const first = full.split(' ')[0];
    if (first) {
      const existing = byFirst.get(first);
      if (existing === undefined) byFirst.set(first, s);
      else if (existing && existing.id !== s.id && existing.status === s.status) byFirst.set(first, null);
    }
    for (const handle of [s.chesscom_username, s.lichess_username]) {
      if (handle && !byHandle.has(handle.toLowerCase())) byHandle.set(handle.toLowerCase(), s);
    }
  }
  return {
    current: ordered.filter((s) => s.status === 'current'),
    match(text: string) {
      const t = norm(text);
      if (!t) return null;
      return byFull.get(t) || byFirst.get(t) || byHandle.get(t) || null;
    },
  };
}

const SEPARATORS = /\s*(?:,|;|\/|\||&|\+|\n|\band\b)\s*/i;

export function splitStudentNames(raw: string, index?: StudentIndex | null): ParsedStudent[] {
  const parts = (raw || '').split(SEPARATORS).map((p) => p.trim()).filter(Boolean);
  const out: ParsedStudent[] = [];
  const seen = new Set<string>();
  const push = (p: ParsedStudent) => {
    const key = p.student ? `id:${p.student.id}` : `n:${norm(p.name)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(p);
  };

  for (const part of parts) {
    const whole = index?.match(part) || null;
    if (whole) {
      push({ name: whole.full_name, typed: part, note: '', student: whole });
      continue;
    }
    const withNote = part.match(/^(.+?)\s*(?:[-–—]\s*(.+)|\((.+)\))$/);
    if (withNote && index) {
      const base = index.match(withNote[1]);
      if (base) {
        push({ name: base.full_name, typed: part, note: (withNote[2] || withNote[3] || '').trim(), student: base });
        continue;
      }
    }
    const words = part.split(/\s+/);
    if (index && words.length > 1) {
      const hits = words.map((w) => index.match(w));
      if (hits.every(Boolean) && new Set(hits.map((h) => h!.id)).size === hits.length) {
        hits.forEach((h, i) => push({ name: h!.full_name, typed: words[i], note: '', student: h! }));
        continue;
      }
    }
    push({ name: part, typed: part, note: '', student: null });
  }
  return out;
}

/** Removes stray separators at the end ("Arjun, Kavin, " → "Arjun, Kavin"). */
export const tidyClassName = (raw: string) => raw.replace(/[\s,;/|&+]+$/g, '').replace(/^[\s,;/|&+]+/g, '').trim();

/** The name being typed after the last separator (for suggestions). */
export function currentNameToken(raw: string): { prefix: string; token: string } {
  const m = raw.match(/^(.*(?:,|;|\/|\||&|\+|\band\b)\s*)?([^,;/|&+]*)$/i);
  const prefix = m?.[1] ?? '';
  return { prefix, token: (m?.[2] ?? raw).trimStart() };
}

/** Does any word of `text` start with `query`? (case-insensitive) */
export const wordStartsWith = (text: string, query: string) => {
  const q = norm(query);
  if (!q) return false;
  const t = norm(text);
  return t.startsWith(q) || t.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(q)) || t.includes(` ${q}`);
};
