import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, Plus, FileText, Edit3, Trash2, History, Upload, X, ExternalLink, RefreshCw } from 'lucide-react';
import type { Syllabus, SyllabusHistoryEntry } from '../types';
import {
  listSyllabuses,
  listSyllabusHistory,
  saveSyllabus,
  deleteSyllabus,
  uploadSyllabusDocument,
  getDocumentUrl,
  ACCEPTED_DOCUMENT_TYPES,
} from '../lib/syllabus';

interface SyllabusPanelProps {
  coachId: string;
  readOnly?: boolean;
  onChanged?: (list: Syllabus[]) => void;
}

const fmt = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export const SyllabusPanel: React.FC<SyllabusPanelProps> = ({ coachId, readOnly, onChanged }) => {
  const [items, setItems] = useState<Syllabus[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Partial<Syllabus> | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<SyllabusHistoryEntry[] | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const list = await listSyllabuses(coachId);
      setItems(list);
      onChangedRef.current?.(list);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [coachId]);

  useEffect(() => {
    load();
  }, [load]);

  const openDoc = async (path: string) => {
    try {
      window.open(await getDocumentUrl(path), '_blank', 'noopener');
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing?.title?.trim()) return setError('Please enter a syllabus title.');
    setSaving(true);
    setError('');
    try {
      let document_path = editing.document_path ?? null;
      let document_name = editing.document_name ?? null;
      if (file) {
        const up = await uploadSyllabusDocument(coachId, file);
        document_path = up.path;
        document_name = up.name;
      }
      await saveSyllabus(coachId, {
        id: editing.id,
        title: editing.title,
        content: editing.content || '',
        document_path,
        document_name,
      });
      setEditing(null);
      setFile(null);
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (s: Syllabus) => {
    if (!window.confirm(`Delete syllabus "${s.title}"? A copy stays in your syllabus history.`)) return;
    try {
      await deleteSyllabus(s);
      await load();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const toggleHistory = async () => {
    if (history) return setHistory(null);
    try {
      setHistory(await listSyllabusHistory(coachId));
    } catch (e: any) {
      setError(e.message);
    }
  };

  return (
    <div id="syllabus-panel" className="bg-surface border border-neutral-200 p-5 rounded-lg space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-neutral-500">
          <BookOpen className="w-4 h-4 text-primary-600" />
          <span>{readOnly ? 'Syllabus' : 'My Syllabus'} ({items.length})</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button onClick={load} title="Refresh" className="p-1.5 rounded text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 cursor-pointer">
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          <button onClick={toggleHistory} className="px-2.5 py-1 rounded text-xs font-semibold bg-neutral-100 hover:bg-neutral-200 text-neutral-700 border border-neutral-200 inline-flex items-center gap-1 cursor-pointer">
            <History className="w-3.5 h-3.5" /> {history ? 'Hide history' : 'History'}
          </button>
          {!readOnly && (
            <button
              id="add-syllabus-btn"
              onClick={() => {
                setEditing({ title: '', content: '' });
                setFile(null);
              }}
              className="px-2.5 py-1 rounded text-xs font-semibold bg-primary-600 hover:bg-primary-700 text-on-primary inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add
            </button>
          )}
        </div>
      </div>

      {error && <div className="p-2.5 rounded-md bg-danger-50 border border-danger-200 text-xs text-danger-700">{error}</div>}

      {editing && !readOnly && (
        <form onSubmit={handleSave} className="p-3 rounded-md bg-neutral-50 border border-neutral-200 space-y-2.5 text-xs">
          <div className="flex items-center justify-between font-semibold text-neutral-800">
            <span>{editing.id ? 'Edit syllabus' : 'New syllabus'}</span>
            <button type="button" onClick={() => setEditing(null)} className="text-neutral-400 hover:text-neutral-700"><X className="w-4 h-4" /></button>
          </div>
          <input
            id="syllabus-title-input"
            placeholder="Title, e.g. Beginner Level 1 — Term 1"
            value={editing.title || ''}
            onChange={(e) => setEditing({ ...editing, title: e.target.value })}
            className="w-full rounded-md bg-surface border border-neutral-200 px-3 py-2 text-sm focus:outline-none focus:border-primary-600"
          />
          <textarea
            id="syllabus-content-input"
            rows={6}
            placeholder="Syllabus outline: week-by-week topics, goals, puzzles…"
            value={editing.content || ''}
            onChange={(e) => setEditing({ ...editing, content: e.target.value })}
            className="w-full rounded-md bg-surface border border-neutral-200 px-3 py-2 text-sm focus:outline-none focus:border-primary-600 resize-y"
          />
          <div className="flex flex-wrap items-center gap-2">
            <label className="px-2.5 py-1.5 rounded bg-surface border border-neutral-300 hover:bg-neutral-100 font-semibold text-neutral-700 inline-flex items-center gap-1.5 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>{editing.document_path || file ? 'Replace document' : 'Upload document'}</span>
              <input id="syllabus-file-input" type="file" accept={ACCEPTED_DOCUMENT_TYPES} className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
            </label>
            <span className="text-neutral-500 truncate max-w-[220px]">
              {file ? file.name : editing.document_name || 'PDF, Word, PowerPoint, Excel, text or image · max 20 MB'}
            </span>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={() => setEditing(null)} className="px-3 py-1.5 rounded bg-neutral-200 hover:bg-neutral-300 font-semibold text-neutral-700">Cancel</button>
            <button id="syllabus-save-btn" type="submit" disabled={saving} className="px-4 py-1.5 rounded bg-primary-600 hover:bg-primary-700 disabled:opacity-50 font-semibold text-on-primary">
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <p className="text-xs text-neutral-500">Loading syllabus…</p>
      ) : items.length === 0 ? (
        <p className="text-xs text-neutral-500">
          {readOnly ? 'This coach has not added a syllabus yet.' : 'No syllabus yet. Click Add to create one and upload your documents.'}
        </p>
      ) : (
        <ul className="space-y-2">
          {items.map((s) => (
            <li key={s.id} className="p-3 rounded-md border border-neutral-200 bg-neutral-50/60 text-xs">
              <div className="flex items-start justify-between gap-2">
                <button onClick={() => setExpanded(expanded === s.id ? null : s.id)} className="text-left">
                  <div className="font-semibold text-neutral-900 text-sm">{s.title}</div>
                  <div className="text-xs text-neutral-500">Updated {fmt(s.updated_at)}</div>
                </button>
                {!readOnly && (
                  <div className="flex items-center gap-1 shrink-0">
                    <button onClick={() => { setEditing(s); setFile(null); }} className="p-1 rounded text-primary-600 hover:bg-primary-50" title="Edit"><Edit3 className="w-3.5 h-3.5" /></button>
                    <button onClick={() => handleDelete(s)} className="p-1 rounded text-danger-500 hover:bg-danger-50" title="Delete"><Trash2 className="w-3.5 h-3.5" /></button>
                  </div>
                )}
              </div>
              {s.document_path && (
                <button onClick={() => openDoc(s.document_path!)} className="mt-2 inline-flex items-center gap-1 text-primary-700 hover:underline font-semibold">
                  <FileText className="w-3.5 h-3.5" /> {s.document_name || 'Document'} <ExternalLink className="w-3 h-3" />
                </button>
              )}
              {expanded === s.id && s.content && (
                <pre className="mt-2 whitespace-pre-wrap font-sans text-neutral-700 bg-surface border border-neutral-200 rounded p-2 max-h-64 overflow-y-auto">{s.content}</pre>
              )}
            </li>
          ))}
        </ul>
      )}

      {history && (
        <div className="pt-2 border-t border-neutral-100">
          <div className="text-xs font-semibold text-neutral-400 mb-1.5">Syllabus history (previous versions)</div>
          {history.length === 0 ? (
            <p className="text-xs text-neutral-500">No previous versions yet.</p>
          ) : (
            <ul className="space-y-1 max-h-60 overflow-y-auto text-xs">
              {history.map((h) => (
                <li key={h.id} className="p-2 rounded bg-neutral-50 border border-neutral-200">
                  <span className="font-semibold text-neutral-800">{h.title}</span>{' '}
                  <span className={h.change_type === 'delete' ? 'text-danger-600' : 'text-neutral-500'}>
                    · {h.change_type === 'delete' ? 'deleted' : 'edited'} {fmt(h.changed_at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
