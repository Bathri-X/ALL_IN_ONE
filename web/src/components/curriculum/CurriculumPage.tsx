import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveVersion } from '../../lib/useLiveVersion';
import {
  BookOpenCheck, ChevronDown, ChevronRight, Edit3, GripVertical, ListTree, Plus, RefreshCw, Search, Trash2, Layers,
} from 'lucide-react';
import { UserProfile, isStaffRole } from '../../types';
import {
  Curriculum, CurriculumConflictError, CurriculumLevel, CurriculumTopic,
  addTopic, deleteTopic, editTopic, fetchCurriculum, renameLevel, reorderTopics,
} from '../../lib/curriculum';
import { useFlash } from '../../lib/useFlash';
import { ModalShell } from '../admin/AccountModals';

const inputCls =
  'w-full rounded-md bg-slate-50 border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:bg-white';

interface PendingChange {
  title: string;
  message: React.ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  success: string;
  run: (version: number) => Promise<unknown>;
  /** Called when the dialog is closed without a successful update (e.g. to undo a drag). */
  onAbort?: () => void;
  /** Re-open the editor (e.g. to fix a typo). */
  onBack?: () => void;
}

interface EditorState {
  kind: 'add-topic' | 'edit-topic' | 'rename-level';
  level: CurriculumLevel;
  topic?: CurriculumTopic;
  value: string;
}

const fmtWhen = (iso: string) =>
  iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

function highlight(text: string, q: string) {
  const query = q.trim();
  if (!query) return text;
  const i = text.toLowerCase().indexOf(query.toLowerCase());
  if (i < 0) return text;
  return (
    <>
      {text.slice(0, i)}
      <mark className="bg-amber-200 text-slate-900 rounded px-0.5">{text.slice(i, i + query.length)}</mark>
      {text.slice(i + query.length)}
    </>
  );
}

// ───────────────────────────── One level (with drag-and-drop for staff) ─────────────────────────────
const LevelCard: React.FC<{
  level: CurriculumLevel;
  order: string[];
  canEdit: boolean;
  onReorder: (level: CurriculumLevel, ids: string[]) => void;
  onAdd: (level: CurriculumLevel) => void;
  onEdit: (level: CurriculumLevel, topic: CurriculumTopic) => void;
  onDelete: (level: CurriculumLevel, topic: CurriculumTopic) => void;
  onRename: (level: CurriculumLevel) => void;
}> = ({ level, order, canEdit, onReorder, onAdd, onEdit, onDelete, onRename }) => {
  const listRef = useRef<HTMLOListElement>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [preview, setPreview] = useState<string[] | null>(null);
  const byId = useMemo(() => new Map(level.topics.map((t) => [t.id, t])), [level.topics]);
  // Group I, I2: "Other" is fixed, always last, never dragged, renamed or deleted
  const other = level.topics.find((t) => t.is_other);
  const regularCount = level.topics.filter((t) => !t.is_other).length;
  const shown = (preview ?? order).map((id) => byId.get(id)).filter(Boolean) as CurriculumTopic[];

  const start = (e: React.PointerEvent<HTMLButtonElement>, id: string) => {
    if (!canEdit || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragId(id);
    setPreview(order);
  };
  const move = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragId || !listRef.current) return;
    const current = preview ?? order;
    const others: HTMLElement[] = [];
    listRef.current.querySelectorAll<HTMLElement>('[data-topic-id]').forEach((el) => {
      if (el.dataset.topicId !== dragId) others.push(el);
    });
    let index = others.length;
    for (let i = 0; i < others.length; i++) {
      const r = others[i].getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) {
        index = i;
        break;
      }
    }
    const rest = current.filter((x) => x !== dragId);
    const next = [...rest.slice(0, index), dragId, ...rest.slice(index)];
    if (next.join() !== current.join()) setPreview(next);
  };
  const end = () => {
    if (!dragId) return;
    const next = preview;
    setDragId(null);
    setPreview(null);
    if (next && next.join() !== order.join()) onReorder(level, next);
  };
  const cancel = () => {
    setDragId(null);
    setPreview(null);
  };
  const keyMove = (e: React.KeyboardEvent, id: string) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const i = order.indexOf(id);
    const j = e.key === 'ArrowUp' ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    onReorder(level, next);
  };

  return (
    <section id={`level-card-${level.level_number}`} data-level-card={level.level_number} className="bg-white border border-slate-200 rounded-lg shadow-2xs scroll-mt-24">
      <header className="flex items-start justify-between gap-2 px-4 py-3 border-b border-slate-100">
        <div className="min-w-0">
          <div className="text-[0.625rem] font-bold uppercase tracking-wider text-blue-600">Level {level.level_number}</div>
          <h3 className="text-sm font-extrabold uppercase tracking-wide text-slate-900 break-words" data-level-title={level.level_number}>
            Level {level.level_number} – {level.name}
          </h3>
          <p className="text-[0.6875rem] text-slate-500">{regularCount} topic{regularCount === 1 ? '' : 's'}{other ? ' + Other' : ''}</p>
        </div>
        {canEdit && (
          <button
            type="button"
            data-rename-level={level.level_number}
            onClick={() => onRename(level)}
            className="shrink-0 p-1.5 rounded border border-slate-200 hover:bg-slate-50 text-slate-600"
            title="Rename this level"
          >
            <Edit3 className="w-3.5 h-3.5" />
          </button>
        )}
      </header>

      <ol ref={listRef} className="px-2 py-2 space-y-1" data-topic-list={level.level_number}>
        {shown.length === 0 && <li className="px-2 py-3 text-xs text-slate-400">No topics yet.</li>}
        {shown.map((t, i) => (
          <li
            key={t.id}
            data-topic-id={t.id}
            data-topic-name={t.name}
            className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors ${
              dragId === t.id ? 'bg-blue-50 ring-2 ring-blue-400 shadow-md relative z-10' : 'hover:bg-slate-50'
            }`}
          >
            {canEdit && (
              <button
                type="button"
                data-drag-handle={t.name}
                aria-label={`Drag to reorder ${t.name} (or use the arrow keys)`}
                title="Drag to reorder (or focus and use ↑ ↓)"
                onPointerDown={(e) => start(e, t.id)}
                onPointerMove={move}
                onPointerUp={end}
                onPointerCancel={cancel}
                onKeyDown={(e) => keyMove(e, t.id)}
                className="shrink-0 p-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-grab active:cursor-grabbing touch-none"
              >
                <GripVertical className="w-4 h-4" />
              </button>
            )}
            <span className="shrink-0 w-6 text-right text-xs font-bold text-slate-400">{i + 1}.</span>
            <span className="flex-1 min-w-0 break-words text-slate-800">{t.name}</span>
            {canEdit && (
              <span className="shrink-0 flex gap-1">
                <button type="button" data-edit-topic={t.name} onClick={() => onEdit(level, t)} className="p-1 rounded text-blue-600 hover:bg-blue-50" title="Edit topic">
                  <Edit3 className="w-3.5 h-3.5" />
                </button>
                <button type="button" data-delete-topic={t.name} onClick={() => onDelete(level, t)} className="p-1 rounded text-red-500 hover:bg-red-50" title="Delete topic">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </span>
            )}
          </li>
        ))}
        {other && (
          <li
            key={other.id}
            data-topic-id={other.id}
            data-topic-name="Other"
            data-topic-other
            className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm border border-dashed border-amber-300 bg-amber-50/50"
          >
            {canEdit && <span className="shrink-0 w-6" aria-hidden />}
            <span className="shrink-0 w-6 text-right text-xs font-bold text-slate-400">·</span>
            <span className="flex-1 min-w-0 break-words text-slate-800">
              Other <span className="text-[0.6875rem] text-slate-500">— fixed in every level; the coach describes what was taught; never counted in the percentage</span>
            </span>
          </li>
        )}
      </ol>

      {canEdit && (
        <div className="px-4 pb-3">
          <button
            type="button"
            data-add-topic={level.level_number}
            onClick={() => onAdd(level)}
            className="w-full py-1.5 rounded-md border border-dashed border-blue-300 text-blue-700 hover:bg-blue-50 text-xs font-bold inline-flex items-center justify-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" /> Add Topic
          </button>
        </div>
      )}
    </section>
  );
};

// ───────────────────────────── Page ─────────────────────────────
interface Props {
  profile: UserProfile;
  navbar?: React.ReactNode;
}

export const CurriculumPage: React.FC<Props> = ({ profile, navbar }) => {
  const canEdit = isStaffRole(profile.role);
  const [cur, setCur] = useState<Curriculum | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'levels' | 'entire'>('levels');
  const [toast, flash] = useFlash(4500);
  const [localOrder, setLocalOrder] = useState<Record<number, string[]>>({});
  const [pending, setPending] = useState<PendingChange | null>(null);
  const [pendingError, setPendingError] = useState('');
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorError, setEditorError] = useState('');
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<number, boolean>>({});

  const curRef = useRef<Curriculum | null>(null);
  curRef.current = cur;
  const quietRef = useRef(false);
  quietRef.current = Boolean(pending || editor || busy);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError('');
    try {
      const next = await fetchCurriculum();
      setCur(next);
      setLocalOrder({});
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Keep every screen on the latest published version: the shared refresh check reports a new curriculum version
  // (it used to run its own 30 s check). Not while this screen is in the middle of its own change.
  useLiveVersion(() => {
    if (!quietRef.current && curRef.current) load(true);
  }, ['curriculum']);

  const orderOf = (l: CurriculumLevel) => localOrder[l.level_number] ?? l.topics.filter((t) => !t.is_other).map((t) => t.id);

  // ── Confirmation (every change is confirmed before it is published) ──
  const ask = (p: PendingChange) => {
    setPendingError('');
    setPending(p);
  };
  const closePending = () => {
    if (busy) return;
    pending?.onAbort?.();
    setPending(null);
  };
  const confirm = async () => {
    if (!pending || busy || !cur) return;
    setBusy(true);
    setPendingError('');
    try {
      await pending.run(cur.version);
      const done = pending.success;
      setPending(null);
      await load(true);
      flash(done);
    } catch (err: any) {
      setPendingError(err?.message || 'The update failed. Nothing was changed.');
      // Show the saved state again (e.g. undo a drag, or pick up someone else's change).
      setLocalOrder({});
      if (err instanceof CurriculumConflictError) await load(true);
    } finally {
      setBusy(false);
    }
  };

  // ── Actions ──
  const onReorder = (level: CurriculumLevel, ids: string[]) => {
    setLocalOrder((o) => ({ ...o, [level.level_number]: ids }));
    const names = ids.map((id) => level.topics.find((t) => t.id === id)?.name || '');
    ask({
      title: 'Change topic order',
      message: (
        <>
          <p>Are you sure you want to change the topic order of <b>Level {level.level_number} – {level.name}</b>? This update will be reflected across all dashboards.</p>
          <ol className="mt-2 list-decimal pl-6 text-xs text-slate-700 space-y-0.5 max-h-48 overflow-y-auto">
            {names.map((n, i) => <li key={i}>{n}</li>)}
          </ol>
        </>
      ),
      success: `Topic order of Level ${level.level_number} updated.`,
      run: (v) => reorderTopics(level.level_number, ids, v),
      onAbort: () => setLocalOrder((o) => {
        const next = { ...o };
        delete next[level.level_number];
        return next;
      }),
    });
  };

  const onDelete = (level: CurriculumLevel, topic: CurriculumTopic) =>
    ask({
      title: 'Delete topic',
      danger: true,
      message: (
        <p>
          Are you sure you want to delete <b>“{topic.name}”</b> from <b>Level {level.level_number} – {level.name}</b>? This change will affect the
          curriculum displayed to all coaches. Class reports that already used this topic keep it.
        </p>
      ),
      success: `“${topic.name}” deleted from Level ${level.level_number}.`,
      run: (v) => deleteTopic(topic.id, v),
    });

  const openEditor = (e: EditorState) => {
    setEditorError('');
    setEditor(e);
  };

  const submitEditor = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!editor) return;
    const value = editor.value.replace(/\s+/g, ' ').trim();
    const max = editor.kind === 'rename-level' ? 80 : 200;
    if (!value) return setEditorError('Please enter a name.');
    if (value.length > max) return setEditorError(`Up to ${max} characters.`);
    const { level, topic } = editor;
    const back = () => openEditor({ ...editor, value });
    if (editor.kind === 'add-topic') {
      if (level.topics.some((t) => t.name.toLowerCase() === value.toLowerCase())) return setEditorError(`“${value}” is already in Level ${level.level_number}.`);
      setEditor(null);
      ask({
        title: 'Add topic',
        message: <p>Add <b>“{value}”</b> to the end of <b>Level {level.level_number} – {level.name}</b>? This update will be reflected across all dashboards.</p>,
        success: `“${value}” added to Level ${level.level_number}.`,
        run: (v) => addTopic(level.level_number, value, v),
        onBack: back,
      });
    } else if (editor.kind === 'edit-topic' && topic) {
      if (value === topic.name) return setEditor(null);
      if (level.topics.some((t) => t.id !== topic.id && t.name.toLowerCase() === value.toLowerCase())) return setEditorError(`“${value}” is already in Level ${level.level_number}.`);
      setEditor(null);
      ask({
        title: 'Edit topic',
        message: (
          <p>
            Rename <b>“{topic.name}”</b> to <b>“{value}”</b> in Level {level.level_number}? This update will be reflected across all dashboards.
            Class reports already submitted keep the old name.
          </p>
        ),
        success: 'Topic updated.',
        run: (v) => editTopic(topic.id, value, v),
        onBack: back,
      });
    } else if (editor.kind === 'rename-level') {
      if (value === level.name) return setEditor(null);
      setEditor(null);
      ask({
        title: 'Rename level',
        message: (
          <p>
            Rename <b>Level {level.level_number} – {level.name}</b> to <b>Level {level.level_number} – {value}</b>? The level number stays the same. This
            update will be reflected across all dashboards.
          </p>
        ),
        success: `Level ${level.level_number} renamed.`,
        run: (v) => renameLevel(level.level_number, value, v),
        onBack: back,
      });
    }
  };

  // ── Entire Curriculum search ──
  const q = query.trim().toLowerCase();
  const entire = useMemo(() => {
    if (!cur) return [];
    return cur.levels
      .map((l) => {
        const levelHit = q && `level ${l.level_number} ${l.name}`.toLowerCase().includes(q);
        const topics = !q || levelHit ? l.topics : l.topics.filter((t) => t.name.toLowerCase().includes(q));
        return { level: l, topics, show: !q || levelHit || topics.length > 0 };
      })
      .filter((x) => x.show);
  }, [cur, q]);
  const matchCount = q ? entire.reduce((n, x) => n + x.topics.length, 0) : 0;
  const totalTopics = cur ? cur.levels.reduce((n, l) => n + l.topics.filter((t) => !t.is_other).length, 0) : 0;

  return (
    <div className="flex flex-col">
      {navbar}

      <div className="w-full bg-slate-900 border-b border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-white font-extrabold tracking-wide text-sm sm:text-base uppercase">General Curriculum</h1>
            <p id="curriculum-meta" className="text-[0.6875rem] text-slate-400">
              Clevermate Chess Academy · {cur ? `${cur.levels.length} levels · ${totalTopics} topics${canEdit ? ` · version ${cur.version}` : ''}` : 'loading…'}
              {cur?.updated_at ? ` · updated ${fmtWhen(cur.updated_at)}` : ''}
              {canEdit ? '' : ' · view only'}
            </p>
          </div>
          <button onClick={() => load()} className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
        <nav className="max-w-7xl mx-auto px-4 sm:px-6 flex gap-1 overflow-x-auto">
          {([
            ['levels', 'Level Curriculum', Layers],
            ['entire', 'Entire Curriculum', ListTree],
          ] as const).map(([id, label, Icon]) => (
            <button
              key={id}
              id={`curriculum-tab-${id}`}
              onClick={() => setTab(id)}
              className={`px-3 py-2 text-xs font-bold whitespace-nowrap border-b-2 inline-flex items-center gap-1.5 ${
                tab === id ? 'border-blue-500 text-white' : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {label}
            </button>
          ))}
        </nav>
      </div>

      <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-4 space-y-3">
        {toast && <div id="curriculum-toast" className="rounded-lg bg-white border border-emerald-200 px-4 py-2.5 text-xs text-emerald-800 shadow-2xs">{toast}</div>}
        {error && <div id="curriculum-error" className="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700">{error}</div>}
        {!cur && loading && <div className="text-xs text-slate-500">Loading the curriculum…</div>}

        {cur && tab === 'levels' && (
          <>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[0.6875rem] font-semibold text-slate-500 mr-1">Jump to:</span>
              {cur.levels.map((l) => (
                <a
                  key={l.level_number}
                  href={`#level-card-${l.level_number}`}
                  onClick={(e) => {
                    e.preventDefault();
                    document.getElementById(`level-card-${l.level_number}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }}
                  title={`Level ${l.level_number} – ${l.name}`}
                  className="px-2 py-0.5 rounded-full bg-white border border-slate-200 text-[0.6875rem] font-bold text-slate-600 hover:border-blue-400"
                >
                  L{l.level_number}
                </a>
              ))}
            </div>
            {canEdit && (
              <p className="text-[0.6875rem] text-slate-500">
                Drag <GripVertical className="w-3 h-3 inline -mt-0.5" /> to reorder topics within a level. Every change asks for confirmation and is then published to everyone.
              </p>
            )}
            <div id="level-curriculum" className="grid gap-3 lg:grid-cols-2 items-start">
              {cur.levels.map((l) => (
                <LevelCard
                  key={l.level_number}
                  level={l}
                  order={orderOf(l)}
                  canEdit={canEdit}
                  onReorder={onReorder}
                  onAdd={(level) => openEditor({ kind: 'add-topic', level, value: '' })}
                  onEdit={(level, topic) => openEditor({ kind: 'edit-topic', level, topic, value: topic.name })}
                  onDelete={onDelete}
                  onRename={(level) => openEditor({ kind: 'rename-level', level, value: level.name })}
                />
              ))}
            </div>
          </>
        )}

        {cur && tab === 'entire' && (
          <>
            <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap gap-2 items-center">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  id="curriculum-search"
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search topics or levels…"
                  className={`${inputCls} pl-8`}
                  autoComplete="off"
                />
              </div>
              <button onClick={() => setCollapsed({})} className="px-2.5 py-2 rounded bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700">Expand all</button>
              <button
                onClick={() => setCollapsed(Object.fromEntries(cur.levels.map((l) => [l.level_number, true])))}
                className="px-2.5 py-2 rounded bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700"
              >
                Collapse all
              </button>
            </div>
            {q && (
              <p id="curriculum-search-count" className="text-[0.6875rem] text-slate-500">
                {matchCount} topic{matchCount === 1 ? '' : 's'} found for “{query.trim()}”.
              </p>
            )}
            <div id="entire-curriculum" className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
              {entire.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-slate-500">No topics match your search.</div>
              ) : (
                entire.map(({ level, topics }) => {
                  const open = q ? true : !collapsed[level.level_number];
                  return (
                    <section key={level.level_number} data-entire-level={level.level_number}>
                      <button
                        type="button"
                        onClick={() => setCollapsed((c) => ({ ...c, [level.level_number]: !c[level.level_number] }))}
                        className="w-full flex items-center justify-between gap-2 px-4 py-3 text-left hover:bg-slate-50"
                        aria-expanded={open}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          {open ? <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" /> : <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />}
                          <span className="text-sm font-extrabold uppercase tracking-wide text-slate-900 break-words">
                            Level {level.level_number} – {highlight(level.name, query)}
                          </span>
                        </span>
                        <span className="text-[0.6875rem] text-slate-500 shrink-0">{level.topics.length} topics</span>
                      </button>
                      {open && (
                        <ol className="pb-3 pl-12 pr-4 list-decimal space-y-1 text-sm text-slate-800 marker:text-slate-400 marker:font-bold">
                          {topics.map((t) => (
                            <li key={t.id} value={level.topics.indexOf(t) + 1} data-entire-topic={t.name}>
                              {highlight(t.name, query)}
                            </li>
                          ))}
                        </ol>
                      )}
                    </section>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>

      {/* Name editor (add topic / edit topic / rename level) */}
      {editor && (
        <ModalShell
          title={editor.kind === 'add-topic' ? `Add topic · Level ${editor.level.level_number}` : editor.kind === 'edit-topic' ? 'Edit topic' : `Rename Level ${editor.level.level_number}`}
          icon={<BookOpenCheck className="w-5 h-5 text-blue-600" />}
          onClose={() => setEditor(null)}
        >
          <form onSubmit={submitEditor} className="pt-4 space-y-3 text-sm" noValidate>
            <label className="block">
              <span className="text-xs font-semibold text-slate-600">
                {editor.kind === 'rename-level' ? `Name of Level ${editor.level.level_number}` : 'Topic name'}
              </span>
              <input
                id="curriculum-editor-input"
                autoFocus
                value={editor.value}
                maxLength={editor.kind === 'rename-level' ? 80 : 200}
                onChange={(e) => setEditor({ ...editor, value: e.target.value })}
                className={inputCls}
                placeholder={editor.kind === 'rename-level' ? 'e.g. Chess Explorer' : 'e.g. Basic forks'}
              />
            </label>
            {editorError && <div id="curriculum-editor-error" className="rounded bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{editorError}</div>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditor(null)} className="px-3 py-2 rounded bg-slate-100 hover:bg-slate-200 text-xs font-semibold">Cancel</button>
              <button id="curriculum-editor-next" type="submit" className="px-3 py-2 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold">Continue</button>
            </div>
          </form>
        </ModalShell>
      )}

      {/* Confirmation before publishing */}
      {pending && (
        <ModalShell title={pending.title} icon={<BookOpenCheck className={`w-5 h-5 ${pending.danger ? 'text-red-600' : 'text-blue-600'}`} />} onClose={closePending}>
          <div id="curriculum-confirm" className="pt-4 space-y-3 text-sm">
            {pending.message}
            {pendingError && <div id="curriculum-confirm-error" className="rounded bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{pendingError}</div>}
            <div className="flex flex-wrap justify-end gap-2">
              {pending.onBack && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    const back = pending.onBack!;
                    setPending(null);
                    back();
                  }}
                  className="px-3 py-2 rounded bg-slate-100 hover:bg-slate-200 text-xs font-semibold disabled:opacity-50"
                >
                  Back
                </button>
              )}
              <button type="button" id="curriculum-cancel" disabled={busy} onClick={closePending} className="px-3 py-2 rounded bg-slate-100 hover:bg-slate-200 text-xs font-semibold disabled:opacity-50">
                Cancel
              </button>
              <button
                type="button"
                id="curriculum-confirm-btn"
                disabled={busy}
                onClick={confirm}
                className={`px-3 py-2 rounded text-white text-xs font-bold disabled:opacity-60 ${pending.danger ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-600 hover:bg-blue-700'}`}
              >
                {busy ? 'Updating…' : pending.confirmLabel || 'Confirm Update'}
              </button>
            </div>
          </div>
        </ModalShell>
      )}
    </div>
  );
};
