/**
 * Client copy of the database's contact_errors() rules for instant feedback. The server/database check
 * is authoritative (it reads the toggle at save time); these only save a round trip.
 */
import { phoneProblem } from '../../../shared/contactRules';

export { emailSuggestion } from '../../../shared/contactRules';
export type ContactKind = 'student' | 'staff';
export interface EmergencyContact {
  name: string;
  relation: string;
  phone: string;
}

export const REQUIRED: Record<ContactKind, string[]> = {
  student: ['full_name', 'date_of_birth', 'email', 'parent_phone'],
  staff: ['full_name', 'designation', 'date_of_birth', 'email', 'personal_phone'],
};

export const FIELD_LABELS: Record<string, string> = {
  full_name: 'Name',
  date_of_birth: 'Date of birth',
  gender: 'Gender',
  email: 'E-mail',
  parent_phone: "Parent's phone",
  student_phone: "Student's phone",
  personal_phone: 'Personal phone',
  designation: 'Designation',
  emergency_contacts: 'Emergency contacts',
  photo_path: 'Photo',
};

const phoneOk = (p: string) => phoneProblem(p) === null;

export function contactErrors(kind: ContactKind, f: Record<string, any>, required: boolean): Record<string, string> {
  const e: Record<string, string> = {};
  const val = (k: string) => String(f[k] ?? '').trim();
  if (val('full_name').length > 120) e.full_name = 'Name is too long (max 120 characters).';
  if (val('date_of_birth')) {
    const d = new Date(`${val('date_of_birth')}T12:00:00`);
    if (isNaN(d.getTime())) e.date_of_birth = 'Enter a valid date.';
    else if (d > new Date()) e.date_of_birth = 'Date of birth cannot be in the future.';
    else if (d.getFullYear() < 1900) e.date_of_birth = 'Check the year of birth.';
  }
  if (val('email') && (val('email').length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val('email')))) e.email = 'Enter a valid e-mail address.';
  for (const k of ['parent_phone', 'student_phone', 'personal_phone']) {
    const problem = val(k) ? phoneProblem(val(k)) : null;
    if (problem) e[k] = problem;
  }
  if (val('designation').length > 80) e.designation = 'Designation is too long (max 80 characters).';
  if (kind === 'staff' && Array.isArray(f.emergency_contacts)) {
    const list = f.emergency_contacts as EmergencyContact[];
    if (list.length > 5) e.emergency_contacts = 'Up to 5 emergency contacts.';
    list.forEach((c, i) => {
      if (!c.phone?.trim() || !phoneOk(c.phone.trim())) e.emergency_contacts = `Emergency contact ${i + 1} needs a valid phone number.`;
      else if (!c.name?.trim()) e.emergency_contacts = `Emergency contact ${i + 1} needs a name.`;
    });
  }
  if (required) for (const k of REQUIRED[kind]) if (!val(k) && !e[k]) e[k] = 'Required.';
  return e;
}

/** Resizes an image so its longest side is at most `max` px, as JPEG (photos ≤ 800 px, features/01). */
export async function resizeImage(file: File, max = 800): Promise<Blob> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Photos must be JPG, PNG or WebP.');
  if (file.size > 5 * 1024 * 1024) throw new Error('Photos must be 5 MB or smaller.');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('That file is not a readable image.'));
      i.src = url;
    });
    const scale = Math.min(1, max / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not process the photo.'))), 'image/jpeg', 0.85));
  } finally {
    URL.revokeObjectURL(url);
  }
}
