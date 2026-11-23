/**
 * Group I, I2 — the current level's syllabus of one student, in the Admin Student Profile (Classes & curriculum tab):
 * every official topic with its status (done in any order, waiting for approval, continuing, missed, remaining), extra
 * topics, "Other" with descriptions, topics later removed from the syllabus, and the Admin "Mark as learned" with Undo.
 * Everything is computed by the database from the records (student_syllabus); this card only shows it. Part I3b turns it
 * into the profile panel with the pie chart.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Undo2 } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, Field, Input, Modal, ProgressBar, Select, Skeleton } from '../../components/ui';
import type { BadgeTone } from '../../components/ui/Badge';
import { apiFetch } from '../../lib/api';
import { Curriculum, fetchCurriculum } from '../../lib/curriculum';

interface Topic { topic_id: string; name: string; position: number; status: 'done' | 'waiting' | 'continuing' | 'missed' | 'remaining'; done_on: string | null; done_by: string | null; missed_on: string | null }
interface Mark { id: string; topic_id: string | null; concept: string; level: number; other: boolean; marked_on: string; note: string | null; by: string | null; at: string; undone_at: string | null; undone_by: string | null; undo_reason: string | null }
interface Syllabus {
  current_level: number; level_name: string; level_since: string | null; joining_date: string | null; today: string;
  total: number; done: number; topics: Topic[];
  extra: { topic_id: string; name: string; level: number; done_on: string; removed: boolean }[];
  other: { description: string; on: string; level: number; source: string; by: string | null }[];
  removed: { name: string; level: number; done_on: string }[];
  marks: Mark[];
}

const dmy = (d?: string | null) => (d ? new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const STATUS: Record<Topic['status'], { label: string; tone: BadgeTone }> = {
  done: { label: 'Done', tone: 'success' },
  waiting: { label: 'Waiting for approval', tone: 'warning' },
  continuing: { label: 'Continuing', tone: 'primary' },
  missed: { label: 'Missed', tone: 'danger' },
  remaining: { label: 'Remaining', tone: 'neutral' },
};

export const SyllabusCard: React.FC<{ studentId: string }> = ({ studentId }) => {
  const [s, setS] = useState<Syllabus | null>(null);
  const [error, setError] = useState('');
  const [marking, setMarking] = useState(false);
  const [undo, setUndo] = useState<Mark | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(() => {
    setError('');
    apiFetch<{ syllabus: Syllabus }>(`/api/students/${studentId}/syllabus`).then((r) => setS(r.syllabus)).catch((e) => setError(e.message));
  }, [studentId]);
  useEffect(load, [load]);

  if (error) return <Alert tone="danger">{error} <button type="button" className="underline" onClick={load}>Try again</button></Alert>;
  if (!s) return <Card><Skeleton lines={5} /></Card>;
  const pct = s.total ? Math.round((100 * s.done) / s.total) : 0;
  const remaining = s.topics.filter((t) => t.status !== 'done');
  const activeMarks = s.marks.filter((m) => !m.undone_at);
  return (
    <Card>
      <CardHeader
        title={`Syllabus · Level ${s.current_level} – ${s.level_name}`}
        subtitle={`${s.done} of ${s.total} topics done (${pct}%)${s.level_since ? ` · at this level since ${dmy(s.level_since)}` : ''} · any order · “Other” never counts`}
        action={<Button size="sm" icon={<CheckCircle2 className="w-4 h-4" />} onClick={() => setMarking(true)}>Mark as learned</Button>}
      />
      {msg && <Alert tone="success" className="mb-3">{msg}</Alert>}
      <ProgressBar value={s.done} max={s.total || 1} tone={pct >= 80 ? 'success' : 'primary'} />
      {s.topics.length === 0 ? (
        <EmptyState compact title="No topics in this level yet" />
      ) : (
        <ul className="mt-3 divide-y divide-border text-sm" aria-label="Topics of the current level">
          {s.topics.map((t) => (
            <li key={t.topic_id} className="py-1.5 flex flex-wrap items-center justify-between gap-2">
              <span className={t.status === 'done' ? 'text-fg' : 'text-fg-muted'}>{t.name}</span>
              <span className="flex items-center gap-2 text-xs text-fg-muted">
                {t.status === 'done' && t.done_on && <span>{dmy(t.done_on)}{t.done_by === 'mark' ? ' · marked by an Admin' : ''}</span>}
                {t.status === 'missed' && t.missed_on && <span>absent {dmy(t.missed_on)}</span>}
                <Badge tone={STATUS[t.status].tone}>{STATUS[t.status].label}</Badge>
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-xs text-fg-muted">Remaining: {remaining.length ? remaining.map((t) => t.name).join(', ') : 'nothing — every topic of this level is done'}.</p>

      {s.extra.length > 0 && (
        <Section title="Extra topics (from other levels; not in the %)">
          {s.extra.map((x) => <li key={x.topic_id}>{x.name} <span className="text-fg-muted">· Level {x.level} · {dmy(x.done_on)}{x.removed ? ' · removed from syllabus' : ''}</span></li>)}
        </Section>
      )}
      {s.other.length > 0 && (
        <Section title="Other">
          {s.other.map((o, i) => <li key={i}>{o.description} <span className="text-fg-muted">· {dmy(o.on)}{o.source === 'mark' ? ` · marked by ${o.by || 'an Admin'}` : ''}</span></li>)}
        </Section>
      )}
      {s.removed.length > 0 && (
        <Section title="Learned, later removed from the syllabus">
          {s.removed.map((x, i) => <li key={i}>{x.name} <span className="text-fg-muted">· Level {x.level} · {dmy(x.done_on)}</span></li>)}
        </Section>
      )}
      {s.marks.length > 0 && (
        <Section title="Marked learned by an Admin">
          {s.marks.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-2">
              <span className={m.undone_at ? 'line-through text-fg-subtle' : ''}>
                {m.other ? `Other: ${m.concept}` : m.concept} <span className="text-fg-muted">· Level {m.level} · marked learned by {m.by || 'an Admin'}, {dmy(m.marked_on)}{m.note ? ` · “${m.note}”` : ''}</span>
                {m.undone_at && <span className="text-fg-muted no-underline"> · undone by {m.undone_by || 'an Admin'}{m.undo_reason ? ` (${m.undo_reason})` : ''}</span>}
              </span>
              {!m.undone_at && <Button size="sm" variant="ghost" icon={<Undo2 className="w-3.5 h-3.5" />} onClick={() => setUndo(m)}>Undo</Button>}
            </li>
          ))}
        </Section>
      )}

      {marking && (
        <MarkDialog
          s={s}
          studentId={studentId}
          activeTopicIds={new Set(activeMarks.map((m) => m.topic_id || ''))}
          onClose={() => setMarking(false)}
          onSaved={(text) => {
            setMarking(false);
            setMsg(text);
            load();
          }}
        />
      )}
      <ConfirmDialog
        open={Boolean(undo)}
        title="Undo this mark?"
        message={undo ? `“${undo.other ? `Other: ${undo.concept}` : undo.concept}” goes back to how the classes show it. The mark stays in the history as undone.` : ''}
        confirmLabel="Undo the mark"
        busy={busy}
        onClose={() => setUndo(null)}
        onConfirm={async () => {
          if (!undo) return;
          setBusy(true);
          try {
            await apiFetch(`/api/students/${studentId}/syllabus/marks/${undo.id}/undo`, { method: 'POST', body: {} });
            setMsg('The mark was undone.');
            setUndo(null);
            load();
          } catch (e: any) {
            setError(e.message);
          } finally {
            setBusy(false);
          }
        }}
      />
    </Card>
  );
};

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="mt-4 border-t border-border pt-3">
    <div className="text-xs font-medium text-fg-muted mb-1">{title}</div>
    <ul className="text-sm space-y-0.5">{children}</ul>
  </div>
);

/** Admin "Mark as learned": an official topic of any level, or a free concept (goes to "Other" with its description). */
export const MarkDialog: React.FC<{ s: Syllabus; studentId: string; activeTopicIds: Set<string>; onClose: () => void; onSaved: (msg: string) => void }> = ({ s, studentId, activeTopicIds, onClose, onSaved }) => {
  const [cur, setCur] = useState<Curriculum | null>(null);
  const [level, setLevel] = useState(s.current_level);
  const [topic, setTopic] = useState('');
  const [concept, setConcept] = useState('');
  const [date, setDate] = useState(s.today);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    fetchCurriculum().then(setCur).catch((e) => setError(e.message));
  }, []);
  const options = useMemo(() => {
    const l = cur?.levels.find((x) => x.level_number === level);
    const done = new Set(level === s.current_level ? s.topics.filter((t) => t.status === 'done').map((t) => t.topic_id) : []);
    return (l?.topics || []).filter((t) => !t.is_other && !activeTopicIds.has(t.id) && !done.has(t.id));
  }, [cur, level, s, activeTopicIds]);
  const free = topic === 'free';
  const save = async () => {
    setError('');
    if (!topic) return setError('Pick a topic, or "Something else".');
    if (free && !concept.trim()) return setError('Describe what was learned.');
    setBusy(true);
    try {
      await apiFetch(`/api/students/${studentId}/syllabus/marks`, {
        method: 'POST',
        body: free ? { concept: concept.trim(), date, note: note.trim() || null } : { topic_id: topic, date, note: note.trim() || null },
      });
      onSaved(free ? `“${concept.trim()}” was added under Other.` : `${options.find((o) => o.id === topic)?.name || 'The topic'} was marked learned.`);
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title="Mark as learned"
      description="For a topic the student learned without a class. It shows as “Marked learned by you” and can be undone; both are on the Audit page."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={save}>Mark as learned</Button></>}
    >
      <div className="space-y-3">
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Level" htmlFor="mark-level">
            <Select id="mark-level" value={String(level)} onChange={(e) => { setLevel(Number(e.target.value)); setTopic(''); }}>
              {(cur?.levels || [{ level_number: s.current_level, name: s.level_name }]).map((l) => (
                <option key={l.level_number} value={l.level_number}>Level {l.level_number} – {l.name}{l.level_number === s.current_level ? ' (current)' : ''}</option>
              ))}
            </Select>
          </Field>
          <Field label="Topic" htmlFor="mark-topic">
            <Select id="mark-topic" value={topic} onChange={(e) => setTopic(e.target.value)} disabled={!cur}>
              <option value="">{cur ? 'Choose a topic' : 'Loading the curriculum…'}</option>
              {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              <option value="free">Something else (goes to “Other”)</option>
            </Select>
          </Field>
        </div>
        {free && (
          <Field label="What was learned" htmlFor="mark-concept" required>
            <Input id="mark-concept" value={concept} maxLength={300} onChange={(e) => setConcept(e.target.value)} placeholder="Describe the concept" />
          </Field>
        )}
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Date" htmlFor="mark-date" hint={s.joining_date ? `Not before the joining date (${dmy(s.joining_date)})` : undefined}>
            <Input id="mark-date" type="date" value={date} min={s.joining_date || undefined} max={s.today} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Note (optional)" htmlFor="mark-note">
            <Input id="mark-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="Why it is marked learned" />
          </Field>
        </div>
      </div>
    </Modal>
  );
};
