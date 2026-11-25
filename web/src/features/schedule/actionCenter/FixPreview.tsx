/**
 * Preview before apply (MKCA M5.08–M5.09): exactly what a plan changes, checked by the engine, nothing saved.
 * A rule problem the admin may override offers "Accept anyway…": a kind and a reason are required, and the change is
 * saved as an approved exception (the Changed marker). Enter saves.
 */
import React, { useEffect, useState } from 'react';
import { displayStudentName } from '../../../../shared/names';
import { AlertTriangle, Check, PlusCircle, Users } from 'lucide-react';
import { Alert, Button, Field, Modal, Skeleton, Textarea, cx } from '../../../components/ui';
import type { FixPreviewResult } from '../engineApi';
import { StudentName } from '../../students/StudentPanel';

export const EXCEPTION_KINDS = [
  { id: 'rule_exception', label: 'Rule exception', desc: 'You allow this rule to be broken for this one time' },
  { id: 'compensation', label: 'Compensation', desc: 'Make-up for a missed class' },
  { id: 'manual', label: 'Manual change', desc: 'A deliberate one-off change' },
] as const;
export type ExceptionKind = (typeof EXCEPTION_KINDS)[number]['id'];

export const FixPreview: React.FC<{
  title: string;
  preview: FixPreviewResult | null;
  loading: boolean;
  error?: string | null;
  saving: boolean;
  onClose: () => void;
  onSave: (override: { subtype: ExceptionKind; reason: string; violated_rules: string[] } | null) => void;
}> = ({ title, preview, loading, error, saving, onClose, onSave }) => {
  const [override, setOverride] = useState(false);
  const [kind, setKind] = useState<ExceptionKind>('rule_exception');
  const [reason, setReason] = useState('');
  const problem = preview?.problems?.[0];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.shiftKey && preview?.ok && !saving && (e.target as HTMLElement).tagName !== 'TEXTAREA') {
        e.preventDefault();
        onSave(null);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [preview, saving, onSave]);

  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          {preview?.ok && (
            <Button variant="success" icon={<Check className="w-4 h-4" />} loading={saving} onClick={() => onSave(null)}>Save</Button>
          )}
          {problem?.can_override && !override && <Button variant="danger" onClick={() => setOverride(true)}>Accept anyway…</Button>}
          {override && problem && (
            <Button variant="primary" loading={saving} disabled={reason.trim().length < 5}
              onClick={() => onSave({ subtype: kind, reason: reason.trim(), violated_rules: [problem.text.slice(0, 300)] })}>
              Save as an exception
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-3 text-sm">
        {loading && <Skeleton lines={4} />}
        {error && <Alert tone="danger">{error}</Alert>}
        {preview && (
          <>
            <p>{preview.summary}</p>
            <p>
              Classes this month: <strong>{preview.before.scheduled} of {preview.before.required}</strong> →{' '}
              <strong>{preview.after.scheduled} of {preview.after.required}</strong>
            </p>
            <ul className="divide-y divide-border rounded-md border border-border" aria-label="Changes">
              {preview.changes.map((c, i) => (
                <li key={`${c.date}-${i}`} className="flex items-start gap-2 px-3 py-2">
                  {c.action === 'new' ? <PlusCircle className="w-4 h-4 mt-0.5 text-primary shrink-0" /> : <Users className="w-4 h-4 mt-0.5 text-fg-muted shrink-0" />}
                  <span className="font-medium w-36 shrink-0">{c.when}</span>
                  <span className="text-fg">
                    {c.text}
                    {c.classmates?.length ? ` · with ${c.classmates.slice(0, 4).join(', ')}${c.classmates.length > 4 ? ` +${c.classmates.length - 4}` : ''}` : ''}
                  </span>
                </li>
              ))}
            </ul>
            {problem && (
              <Alert tone="danger">
                <span className="flex items-start gap-2"><AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> {problem.text}</span>
              </Alert>
            )}
            {override && (
              <div className="space-y-2">
                <div role="radiogroup" aria-label="Kind of exception" className="flex flex-wrap gap-1.5">
                  {EXCEPTION_KINDS.map((k) => (
                    <button key={k.id} type="button" role="radio" aria-checked={kind === k.id} title={k.desc} onClick={() => setKind(k.id)}
                      className={cx('h-8 px-3 rounded-md border text-xs font-medium cursor-pointer', kind === k.id ? 'bg-primary text-on-primary border-primary' : 'bg-surface border-border')}>
                      {k.label}
                    </button>
                  ))}
                </div>
                <Field label="Reason (required)" htmlFor="fp-reason" required>
                  <Textarea id="fp-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this exception is OK" />
                </Field>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
};

/** One combined preview for "Accept all recommended". */
export const BulkPreview: React.FC<{
  entries: { id: string; student_name: string; label: string; classes: number }[];
  saving: boolean;
  onClose: () => void;
  onSave: () => void;
}> = ({ entries, saving, onClose, onSave }) => {
  const total = entries.reduce((n, e) => n + e.classes, 0);
  return (
    <Modal
      open
      onClose={onClose}
      title={`Use the recommended plan for ${entries.length} student${entries.length === 1 ? '' : 's'}`}
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="success" icon={<Check className="w-4 h-4" />} loading={saving} disabled={!entries.length} onClick={onSave}>
            Save all ({total} classes)
          </Button>
        </>
      }
    >
      <p className="text-sm mb-3">Every plan is checked again when you save; a plan that no longer fits is skipped and listed. One Undo reverses all of them.</p>
      <ul className="divide-y divide-border rounded-md border border-border text-sm max-h-80 overflow-auto">
        {entries.map((e) => (
          <li key={e.id} className="flex gap-2 px-3 py-2">
            <Check className="w-4 h-4 mt-0.5 text-success-600 shrink-0" />
            <span className="font-medium w-40 shrink-0"><StudentName code={e.student_id}>{displayStudentName(e.student_name)}</StudentName></span>
            <span>{e.label}</span>
          </li>
        ))}
      </ul>
    </Modal>
  );
};
