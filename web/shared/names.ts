/**
 * The ONE name formatter (prompt.md requirement 4): coach names in UPPERCASE (PRAKASH), student names in Title Case
 * (Rajagopalan, Sharwin). Display only — stored names never change. A person with "keep exact spelling" is shown
 * exactly as stored (R. K. Arjun, McDonald). Used by the UI, WhatsApp texts, .ics, exports and the audit view.
 */

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Title Case each word; letters after a hyphen, apostrophe or dot also start a word ("o'neil-ray" → "O'Neil-Ray"). */
export function titleCase(name: string): string {
  return squash(name)
    .toLowerCase()
    .replace(/(^|[\s\-'’.(,])(\p{L})/gu, (_m, sep: string, ch: string) => sep + ch.toUpperCase());
}

export function displayStudentName(name: string | null | undefined, keepExact = false): string {
  if (!name) return '';
  return keepExact ? squash(name) : titleCase(name);
}

export function displayCoachName(name: string | null | undefined, keepExact = false): string {
  if (!name) return '';
  return keepExact ? squash(name) : squash(name).toUpperCase();
}

export type PersonKind = 'student' | 'coach';

export function displayName(kind: PersonKind, name: string | null | undefined, keepExact = false): string {
  return kind === 'coach' ? displayCoachName(name, keepExact) : displayStudentName(name, keepExact);
}

/** "Rajagopalan, Sharwin · CM00012" — the label used wherever a student is picked or listed with an ID. */
export function studentLabel(name: string | null | undefined, code?: string | null, keepExact = false): string {
  const n = displayStudentName(name, keepExact);
  return code ? `${n} · ${code}` : n;
}
