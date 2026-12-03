import React, { useEffect, useMemo, useState } from 'react';
import { Search, PenLine, X, Check, Plus, RefreshCw } from 'lucide-react';
import { topicLabel, type ClassTopic, type Curriculum } from '../../lib/curriculum';

interface Props {
  curriculum: Curriculum | null;
  curriculumError: string;
  onRetry: () => void;
  value: ClassTopic[];
  onChange: (topics: ClassTopic[]) => void;
  /** Level of the student(s) in this class, if known — opened first for convenience. */
  suggestedLevel?: number | null;
  disabled?: boolean;
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * "Syllabus Covered": pick official curriculum topics (default) or describe what was taught under "Other".
 * Group I, I2: each official topic has a "Finished" tick (on by default; untick when it continues next class), and
 * "Other" is a fixed item of every level that needs a description (it never counts in a student's percentage).
 */
export const TopicPicker: React.FC<Props> = ({ curriculum, curriculumError, onRetry, value, onChange, suggestedLevel, disabled }) => {
  const [mode, setMode] = useState<'search' | 'manual'>('search');
  const [query, setQuery] = useState('');
  const [level, setLevel] = useState<number | null>(null);
  const [manual, setManual] = useState('');
  const [manualError, setManualError] = useState('');
  const [otherLevel, setOtherLevel] = useState<number | null>(null);
  const otherTopic = (n: number | null) =>
    n === null ? undefined : curriculum?.levels.find((l) => l.level_number === n)?.topics.find((t) => t.is_other);
  const hasOther = Boolean(curriculum?.levels.some((l) => l.topics.some((t) => t.is_other)));
  const otherLevelNow = otherLevel ?? suggestedLevel ?? level ?? curriculum?.levels[0]?.level_number ?? null;

  useEffect(() => {
    if (suggestedLevel && level === null && !query) setLevel(suggestedLevel);
    // only as a starting point; the coach can pick another level
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggestedLevel]);

  const selectedIds = useMemo(
    () => new Set(value.filter((t) => t.kind === 'curriculum' && t.topic_id).map((t) => (t as any).topic_id as string)),
    [value]
  );

  const results = useMemo(() => {
    if (!curriculum) return [];
    const q = norm(query);
    const words = q.split(' ').filter(Boolean);
    const rows: { id: string; name: string; level_number: number; level_name: string }[] = [];
    for (const l of curriculum.levels) {
      if (!q && level !== l.level_number) continue;
      const levelText = norm(`level ${l.level_number} ${l.name}`);
      for (const t of l.topics) {
        if (t.is_other) continue; // chosen in the "Other" tab, with a description
        if (q) {
          const hay = `${norm(t.name)} ${levelText}`;
          if (!words.every((w) => hay.includes(w))) continue;
        }
        rows.push({ id: t.id, name: t.name, level_number: l.level_number, level_name: l.name });
      }
    }
    return rows.slice(0, 60);
  }, [curriculum, query, level]);

  const toggle = (r: { id: string; name: string; level_number: number; level_name: string }) => {
    if (selectedIds.has(r.id)) {
      onChange(value.filter((t) => !(t.kind === 'curriculum' && t.topic_id === r.id)));
    } else {
      if (value.length >= 30) return;
      onChange([...value, { kind: 'curriculum', topic_id: r.id, name: r.name, level_number: r.level_number, level_name: r.level_name, finished: true }]);
    }
  };

  const addManual = () => {
    const name = manual.replace(/\s+/g, ' ').trim();
    setManualError('');
    if (!name) return setManualError('Describe what was taught first.');
    if (value.length >= 30) return setManualError('Up to 30 topics per class.');
    const other = otherTopic(otherLevelNow);
    if (other && otherLevelNow !== null) {
      if (name.length > 300) return setManualError('Up to 300 characters.');
      if (value.some((t) => t.kind === 'curriculum' && t.topic_id === other.id && norm(t.description || '') === norm(name)))
        return setManualError('This is already added.');
      const lv = curriculum?.levels.find((l) => l.level_number === otherLevelNow);
      onChange([...value, { kind: 'curriculum', topic_id: other.id, name: 'Other', level_number: otherLevelNow, level_name: lv?.name || '', description: name, is_other: true, finished: true }]);
    } else {
      // Before the curriculum has "Other" (the I2 migration): the old free-text topic
      if (name.length > 200) return setManualError('Up to 200 characters.');
      if (value.some((t) => norm(t.name) === norm(name))) return setManualError('This topic is already added.');
      onChange([...value, { kind: 'manual', name }]);
    }
    setManual('');
  };
  const setFinished = (i: number, finished: boolean) =>
    onChange(value.map((t, idx) => (idx === i && t.kind === 'curriculum' ? { ...t, finished } : t)));

  const remove = (i: number) => onChange(value.filter((_, idx) => idx !== i));

  const tab = (active: boolean) =>
    `flex-1 py-2 px-2 rounded text-[0.6875rem] sm:text-xs font-bold transition-all inline-flex items-center justify-center gap-1.5 ${
      active ? 'bg-white text-blue-700 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
    }`;

  return (
    <div id="topic-picker" className={disabled ? 'opacity-60 pointer-events-none' : ''}>
      <label className="block text-xs font-semibold text-slate-600 mb-1">
        Syllabus Covered <span className="text-red-500">*</span>
      </label>

      <div className="flex gap-1 p-1 rounded-md bg-slate-100 border border-slate-200">
        <button type="button" id="topic-mode-search" onClick={() => setMode('search')} className={tab(mode === 'search')}>
          <Search className="w-3.5 h-3.5" /> Search Curriculum
        </button>
        <button type="button" id="topic-mode-manual" onClick={() => setMode('manual')} className={tab(mode === 'manual')}>
          <PenLine className="w-3.5 h-3.5" /> Other – describe it
        </button>
      </div>

      {mode === 'search' ? (
        <div className="mt-2 rounded-md border border-slate-200 bg-white">
          {curriculumError ? (
            <div className="p-3 text-xs text-red-700 flex items-center justify-between gap-2">
              <span>{curriculumError}</span>
              <button type="button" onClick={onRetry} className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold inline-flex items-center gap-1">
                <RefreshCw className="w-3 h-3" /> Retry
              </button>
            </div>
          ) : !curriculum ? (
            <div className="p-3 text-xs text-slate-500">Loading the curriculum…</div>
          ) : (
            <>
              <div className="p-2 border-b border-slate-100">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="topic-search"
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
                    placeholder="Search topics, e.g. fork, castling, rook…"
                    autoComplete="off"
                    className="w-full rounded-md bg-slate-50 border border-slate-200 pl-8 pr-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:bg-white"
                  />
                </div>
                <div className="mt-2 flex gap-1 overflow-x-auto pb-0.5" role="tablist" aria-label="Levels">
                  {curriculum.levels.map((l) => (
                    <button
                      key={l.level_number}
                      type="button"
                      data-level-chip={l.level_number}
                      title={`Level ${l.level_number} – ${l.name}`}
                      onClick={() => {
                        setLevel(level === l.level_number ? null : l.level_number);
                        setQuery('');
                      }}
                      className={`shrink-0 px-2 py-1 rounded-full border text-[0.6875rem] font-bold ${
                        !query && level === l.level_number
                          ? 'bg-blue-600 border-blue-600 text-white'
                          : 'bg-white border-slate-200 text-slate-600 hover:border-blue-400'
                      }`}
                    >
                      L{l.level_number}
                    </button>
                  ))}
                </div>
              </div>
              <ul id="topic-results" className="max-h-52 overflow-y-auto divide-y divide-slate-50">
                {!query && level === null ? (
                  <li className="px-3 py-3 text-xs text-slate-500">Type to search all levels, or pick a level above.</li>
                ) : results.length === 0 ? (
                  <li className="px-3 py-3 text-xs text-slate-500">No matching topics. Use “Others” to enter it manually.</li>
                ) : (
                  <>
                    {!query && level !== null && (
                      <li className="px-3 py-1.5 text-[0.625rem] font-bold uppercase tracking-wider text-slate-500 bg-slate-50">
                        Level {level} – {curriculum.levels.find((l) => l.level_number === level)?.name}
                      </li>
                    )}
                    {results.map((r) => {
                      const on = selectedIds.has(r.id);
                      return (
                        <li key={r.id}>
                          <button
                            type="button"
                            data-topic-option={r.name}
                            onClick={() => toggle(r)}
                            className={`w-full text-left px-3 py-2 flex items-center gap-2 text-sm ${on ? 'bg-blue-50' : 'hover:bg-slate-50'}`}
                          >
                            <span className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${on ? 'bg-blue-600 border-blue-600 text-white' : 'border-slate-300 bg-white'}`}>
                              {on && <Check className="w-3 h-3" />}
                            </span>
                            <span className="flex-1 min-w-0">
                              <span className="block truncate text-slate-900">{r.name}</span>
                              {query && <span className="block text-[0.6875rem] text-slate-500 truncate">Level {r.level_number} – {r.level_name}</span>}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </>
                )}
              </ul>
            </>
          )}
        </div>
      ) : (
        <div className="mt-2 rounded-md border border-slate-200 bg-white p-2">
          {hasOther && curriculum && (
            <div className="mb-2 flex gap-1 overflow-x-auto pb-0.5" role="radiogroup" aria-label="Level of this Other">
              {curriculum.levels.map((l) => (
                <button
                  key={l.level_number}
                  type="button"
                  role="radio"
                  aria-checked={otherLevelNow === l.level_number}
                  data-other-level={l.level_number}
                  title={`Other – Level ${l.level_number} – ${l.name}`}
                  onClick={() => setOtherLevel(l.level_number)}
                  className={`shrink-0 px-2 py-1 rounded-full border text-[0.6875rem] font-bold ${
                    otherLevelNow === l.level_number ? 'bg-amber-600 border-amber-600 text-white' : 'bg-white border-slate-200 text-slate-600 hover:border-amber-400'
                  }`}
                >
                  L{l.level_number}
                </button>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <input
              id="topic-manual-input"
              type="text"
              value={manual}
              maxLength={hasOther ? 300 : 200}
              onChange={(e) => setManual(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addManual();
                }
              }}
              placeholder="What was taught, e.g. Zugzwang"
              className="flex-1 min-w-0 rounded-md bg-slate-50 border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:bg-white"
            />
            <button type="button" id="topic-manual-add" onClick={addManual} className="px-3 py-2 rounded-md bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold inline-flex items-center gap-1">
              <Plus className="w-3.5 h-3.5" /> Add
            </button>
          </div>
          {manualError && <p className="mt-1 text-[0.6875rem] text-red-600">{manualError}</p>}
          <p className="mt-1 text-[0.6875rem] text-slate-500">
            {hasOther
              ? `Saved as "Other" of Level ${otherLevelNow ?? ''} with your description. It shows in the student's profile and never counts in the syllabus percentage.`
              : 'Saved with this class only. It does not change the official curriculum.'}
          </p>
        </div>
      )}

      <div className="mt-2">
        <div className="text-[0.6875rem] font-semibold text-slate-500 mb-1">Selected ({value.length})</div>
        {value.length === 0 ? (
          <p className="text-[0.6875rem] text-slate-400">No topics selected yet.</p>
        ) : (
          <ul id="topic-selected" className="flex flex-wrap gap-1.5">
            {value.map((t, i) => {
              const other = t.kind === 'manual' || Boolean(t.is_other || t.description);
              return (
              <li
                key={t.kind === 'curriculum' ? `c-${t.topic_id}-${i}` : `m-${t.name}`}
                data-selected-topic={t.name}
                className={`inline-flex items-center gap-1 max-w-full pl-2 pr-1 py-0.5 rounded-full border text-[0.6875rem] font-semibold ${
                  !other ? 'bg-blue-50 border-blue-200 text-blue-800' : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
              >
                <span className="shrink-0 text-[0.625rem] font-bold opacity-70">{t.kind === 'curriculum' ? `L${t.level_number}` : 'Other'}</span>
                <span className="truncate">{t.kind === 'curriculum' && other ? topicLabel(t) : t.name}</span>
                {t.kind === 'curriculum' && !other && (
                  <label className="shrink-0 inline-flex items-center gap-1 pl-1 border-l border-blue-200 cursor-pointer" title="Untick when the topic continues next class">
                    <input type="checkbox" data-topic-finished={t.name} checked={t.finished !== false} onChange={(e) => setFinished(i, e.target.checked)} className="w-3 h-3" />
                    <span className="text-[0.625rem] font-bold">{t.finished === false ? 'continuing' : 'Finished'}</span>
                  </label>
                )}
                <button
                  type="button"
                  data-remove-topic={t.name}
                  onClick={() => remove(i)}
                  className="p-0.5 rounded-full hover:bg-black/10"
                  aria-label={`Remove ${t.name}`}
                >
                  <X className="w-3 h-3" />
                </button>
              </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
};
