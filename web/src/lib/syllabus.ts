import { getSupabase, generateUuid } from './supabase';
import type { Syllabus, SyllabusHistoryEntry } from '../types';

export const SYLLABUS_BUCKET = 'syllabus-documents';
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
export const ACCEPTED_DOCUMENT_TYPES =
  '.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt,.png,.jpg,.jpeg,.webp';

function client() {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Not connected to the database.');
  return supabase;
}

export async function listSyllabuses(coachId: string): Promise<Syllabus[]> {
  const { data, error } = await client()
    .from('syllabuses')
    .select('*')
    .eq('coach_id', coachId)
    .order('updated_at', { ascending: false });
  if (error) throw new Error(error.message);
  return (data || []) as Syllabus[];
}

export async function listSyllabusHistory(coachId: string, syllabusId?: string): Promise<SyllabusHistoryEntry[]> {
  let q = client()
    .from('syllabus_history')
    .select('id, syllabus_id, coach_id, title, content, document_name, change_type, changed_at')
    .eq('coach_id', coachId)
    .order('changed_at', { ascending: false })
    .limit(100);
  if (syllabusId) q = q.eq('syllabus_id', syllabusId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data || []) as SyllabusHistoryEntry[];
}

function safeFileName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-120) || 'document';
}

const OFFICE_ZIP: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
const OFFICE_LEGACY: Record<string, string> = {
  doc: 'application/msword',
  ppt: 'application/vnd.ms-powerpoint',
  xls: 'application/vnd.ms-excel',
};

/**
 * Works out the real file type from the file's first bytes (not its name or the browser's guess)
 * and checks it matches the extension. Returns the content type to store, or throws.
 */
export async function detectDocumentType(file: File): Promise<string> {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  const starts = (...bytes: number[]) => bytes.every((b, i) => head[i] === b);
  const ascii = (from: number, text: string) => [...text].every((c, i) => head[from + i] === c.charCodeAt(0));
  const mismatch = () => new Error('This file’s contents don’t match its type. Please upload a real PDF, Word, PowerPoint, Excel, text or image file.');

  if (ext === 'pdf') { if (ascii(0, '%PDF-')) return 'application/pdf'; throw mismatch(); }
  if (ext === 'png') { if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'; throw mismatch(); }
  if (ext === 'jpg' || ext === 'jpeg') { if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'; throw mismatch(); }
  if (ext === 'webp') { if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp'; throw mismatch(); }
  if (OFFICE_ZIP[ext]) { if (starts(0x50, 0x4b, 0x03, 0x04)) return OFFICE_ZIP[ext]; throw mismatch(); }
  if (OFFICE_LEGACY[ext]) { if (starts(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) return OFFICE_LEGACY[ext]; throw mismatch(); }
  if (ext === 'txt') {
    if (head.includes(0)) throw mismatch(); // binary data is not a text file
    return 'text/plain';
  }
  throw new Error('This file type is not allowed. Use PDF, Word, PowerPoint, Excel, text or image files.');
}

/** Uploads a document into the coach's own folder: <coachId>/<uuid>-<name>. */
export async function uploadSyllabusDocument(coachId: string, file: File): Promise<{ path: string; name: string }> {
  if (file.size > MAX_DOCUMENT_BYTES) throw new Error('File is larger than 20 MB.');
  if (file.size === 0) throw new Error('This file is empty.');
  const contentType = await detectDocumentType(file);
  const path = `${coachId}/${generateUuid()}-${safeFileName(file.name)}`;
  const { error } = await client().storage.from(SYLLABUS_BUCKET).upload(path, file, {
    upsert: false,
    contentType,
  });
  if (error) throw new Error(`Upload failed: ${error.message}`);
  return { path, name: file.name };
}

export async function removeSyllabusDocument(path: string): Promise<void> {
  await client().storage.from(SYLLABUS_BUCKET).remove([path]);
}

export async function getDocumentUrl(path: string): Promise<string> {
  const { data, error } = await client().storage.from(SYLLABUS_BUCKET).createSignedUrl(path, 60 * 10);
  if (error || !data) throw new Error(error?.message || 'Could not open document.');
  return data.signedUrl;
}

export async function saveSyllabus(
  coachId: string,
  input: { id?: string; title: string; content: string; document_path?: string | null; document_name?: string | null }
): Promise<Syllabus> {
  const row = {
    coach_id: coachId,
    title: input.title.trim(),
    content: input.content,
    document_path: input.document_path ?? null,
    document_name: input.document_name ?? null,
  };
  const supabase = client();
  const query = input.id
    ? supabase.from('syllabuses').update(row).eq('id', input.id).select().single()
    : supabase.from('syllabuses').insert(row).select().single();
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data as Syllabus;
}

export async function deleteSyllabus(s: Syllabus): Promise<void> {
  const { error } = await client().from('syllabuses').delete().eq('id', s.id);
  if (error) throw new Error(error.message);
  // The document is kept in storage so the history entry can still reference it.
}
