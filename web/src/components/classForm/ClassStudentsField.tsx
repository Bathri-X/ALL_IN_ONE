import React, { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { PersonPicker } from '../people/PersonPicker';
import type { PersonOption } from '../../features/people/api';

/**
 * Requirement 3 — the students of a class are chosen in the shared picker (by name or Clevermate ID). The class log
 * stores their record IDs (batch_students); its name text is written from the chosen students, so the WhatsApp report,
 * history search and Weekly Class Reports keep reading it as before. Names typed earlier (old class logs) are kept exactly
 * as typed, and a demo class may name a trial student who is not registered yet — typing never creates a record.
 */
interface Props {
  ids: string[];
  onIds: (ids: string[], people: PersonOption[]) => void;
  /** Names kept as typed (not in the Students list). */
  others: string[];
  onOthers: (names: string[]) => void;
  /** Demo class: a trial student who is not registered yet may be named. */
  allowTyped: boolean;
  invalid?: boolean;
}

export const ClassStudentsField: React.FC<Props> = ({ ids, onIds, others, onOthers, allowTyped, invalid }) => {
  const [typed, setTyped] = useState('');
  const addTyped = () => {
    const name = typed.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!name || others.some((o) => o.toLowerCase() === name.toLowerCase())) return setTyped('');
    onOthers([...others, name]);
    setTyped('');
  };
  return (
    <div>
      <label className="block text-xs font-semibold text-neutral-600 mb-1" htmlFor="class-students-picker">
        Students <span className="text-danger-500">*</span>
      </label>
      <PersonPicker id="class-students-picker" kind="student" multiple value={ids} onChange={onIds} invalid={invalid} placeholder="Pick students by name or Clevermate ID" aria-label="Students of this class" />
      {others.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5" id="class-typed-names">
          {others.map((n) => (
            <span key={n} data-typed-student={n} title="Kept as typed — not a student in the Students list"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border bg-neutral-50 border-neutral-200 text-xs font-semibold text-neutral-600">
              {n} <span className="font-normal text-neutral-400">· typed</span>
              <button type="button" aria-label={`Remove ${n}`} className="p-0.5 rounded-full hover:bg-danger-50 hover:text-danger-600" onClick={() => onOthers(others.filter((o) => o !== n))}>
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      {allowTyped && (
        <div className="mt-1.5 flex gap-1.5">
          <input
            id="class-trial-name"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addTyped();
              }
            }}
            placeholder="Trial student not registered yet (demo only)"
            maxLength={80}
            className="flex-1 rounded-md bg-neutral-50 border border-neutral-200 px-3 py-1.5 text-xs text-neutral-900 focus:outline-none focus:border-primary-600"
          />
          <button type="button" onClick={addTyped} className="px-2 py-1 rounded border border-neutral-200 hover:bg-neutral-50 text-xs font-semibold text-neutral-700 inline-flex items-center gap-1">
            <Plus className="w-3 h-3" /> Add
          </button>
        </div>
      )}
      <p className="mt-1 text-xs text-neutral-500">
        Pick each student from the Students list. {allowTyped ? 'A demo class may also name a trial student who is not registered yet.' : 'Names typed in older classes stay as they were typed.'}
      </p>
    </div>
  );
};
