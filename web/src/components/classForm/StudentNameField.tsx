import React, { useMemo, useState } from 'react';
import { Check, UserRound } from 'lucide-react';
import { StudentIndex, currentNameToken, splitStudentNames, wordStartsWith } from '../../lib/studentNames';

interface Props {
  value: string;
  onChange: (value: string) => void;
  index: StudentIndex | null;
}

/** "Class / Student Name": free typing (as before) plus suggestions from the Students list. */
export const StudentNameField: React.FC<Props> = ({ value, onChange, index }) => {
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(0);
  const parsed = useMemo(() => splitStudentNames(value, index), [value, index]);
  const { prefix, token } = currentNameToken(value);

  const suggestions = useMemo(() => {
    if (!index || token.trim().length < 1) return [];
    const already = new Set(parsed.filter((p) => p.student).map((p) => p.student!.id));
    return index.current
      .filter((s) => !already.has(s.id) && wordStartsWith(s.full_name, token))
      .slice(0, 6);
  }, [index, token, parsed]);

  const pick = (name: string) => {
    onChange(`${prefix}${name}, `);
    setActive(0);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!focused || suggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => (a + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (a - 1 + suggestions.length) % suggestions.length);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      if (token.trim()) {
        e.preventDefault();
        pick(suggestions[Math.min(active, suggestions.length - 1)].full_name);
      }
    } else if (e.key === 'Escape') {
      setFocused(false);
    }
  };

  return (
    <div className="relative">
      <label className="block text-xs font-semibold text-slate-600 mb-1">
        Class / Student Name <span className="text-red-500">*</span>
      </label>
      <input
        id="batch-student-name"
        type="text"
        required
        autoComplete="off"
        placeholder="e.g. Arjun   or   Arjun, Kavin"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setActive(0);
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={onKeyDown}
        className="w-full rounded-md bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:bg-white placeholder:text-slate-400"
      />
      {focused && suggestions.length > 0 && (
        <ul id="student-suggestions" className="absolute z-20 left-0 right-0 mt-1 max-h-56 overflow-y-auto rounded-md border border-slate-200 bg-white shadow-lg text-sm">
          {suggestions.map((s, i) => (
            <li key={s.id}>
              <button
                type="button"
                data-student-suggestion={s.full_name}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(s.full_name);
                }}
                className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 ${i === active ? 'bg-blue-50' : 'hover:bg-slate-50'}`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <UserRound className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span className="truncate">{s.full_name}</span>
                </span>
                <span className="text-[10px] font-bold text-slate-500 whitespace-nowrap">Level {s.level}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-1 text-[11px] text-slate-500">
        Separate several students with commas, e.g. <span className="font-mono">Arjun, Kavin</span>. Names from the Students list are suggested as you type.
      </p>
      {parsed.length > 0 && (
        <div id="student-detected" className="mt-1.5 flex flex-wrap gap-1.5">
          {parsed.map((p) => (
            <span
              key={p.student ? p.student.id : p.name}
              data-detected-student={p.name}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-semibold ${
                p.student ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-slate-50 border-slate-200 text-slate-600'
              }`}
              title={p.student ? 'In the Students list' : 'Not in the Students list (saved as typed)'}
            >
              {p.student && <Check className="w-3 h-3" />}
              {p.name}
              {p.note && <span className="font-normal text-slate-500">· {p.note}</span>}
            </span>
          ))}
        </div>
      )}
    </div>
  );
};
