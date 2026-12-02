/**
 * Suggestion preview and manual approval (Group J, J2 — docs/features/09 §4 "Suggestion preview & manual approval").
 * Each suggestion shows date and time, level and batch type, the coach (the student's own coach, or an alternative —
 * clearly marked), the seats, and an "Existing Vacant Slot" or "New Suggested Slot" badge. The Admin ticks the classes
 * they want (the recommended ones are ticked to begin with); only those are booked. Searching never changes the schedule.
 * Replace mode: pick ONE class to take the place of a given class.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { CalendarPlus, Users } from 'lucide-react';
import { Alert, Badge, Button, Modal, Spinner, Toggle, cx } from '../../components/ui';
import { displayCoachName } from '../../../shared/names';
import { clock12, shortDate } from '../absences/api';
import { monthLabel } from '../schedule/shared';
import { Booked, CompensationRequest, ScanResult, Suggestion, compensation } from './api';
import type { FindTarget } from './RequestDialog';

const TIER_TEXT: Record<Suggestion['tier'], string> = { existing_coach: 'Own coach', other_coach: 'Another coach', fallback: 'Fallback coach' };

/** Seats: how full the class is after the student joins, or that it is a new class. */
function seatText(s: Suggestion) {
  if (s.capacity === 1) return 'New 1-on-1 class';
  return s.origin === 'existing_vacant'
    ? `Seat ${s.occupancy_after} of ${s.capacity} · ${s.seats_free_after} free after`
    : `New class · 1 of ${s.capacity} seats`;
}

export const SuggestionRow: React.FC<{
  s: Suggestion;
  checked: boolean;
  disabled?: boolean;
  radio?: boolean;
  onToggle: () => void;
}> = ({ s, checked, disabled, radio, onToggle }) => (
  <li>
    <label className={cx('flex flex-wrap items-start gap-3 rounded-md border px-3 py-2 cursor-pointer', checked ? 'border-primary bg-primary-50' : 'border-border bg-surface', disabled && 'opacity-60 cursor-not-allowed')}>
      <input type={radio ? 'radio' : 'checkbox'} name="cmp-suggestion" className="mt-1" checked={checked} disabled={disabled} onChange={onToggle}
        aria-label={`${shortDate(s.date)} ${s.start_time} with ${displayCoachName(s.coach_name)}`} />
      <div className="flex-1 min-w-48 text-sm">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium">{shortDate(s.date)}</span>
          <span className="tabular-nums">{clock12(s.start_time)} – {clock12(s.end_time)}</span>
          <Badge tone={s.origin === 'existing_vacant' ? 'success' : 'primary'}>{s.origin === 'existing_vacant' ? 'Existing Vacant Slot' : 'New Suggested Slot'}</Badge>
          {s.recommended && <Badge tone="neutral">Recommended</Badge>}
          {s.needs_ok && <Badge tone="warning" title={s.confirmation_prompt || 'One level apart — needs your OK'}>One level apart</Badge>}
        </div>
        <div className="text-fg-muted flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-0.5">
          <span>{s.level} · {s.batch_type_name}</span>
          <span className="inline-flex items-center gap-1">
            {displayCoachName(s.coach_name)}
            <Badge tone={s.coach_role === 'existing' ? 'success' : 'neutral'}>{s.coach_role === 'existing' ? 'Existing coach' : 'Alternative coach'}</Badge>
            {s.coach_role !== 'existing' && s.tier === 'fallback' && <Badge tone="warning" title="This coach is already at their monthly number of classes">{TIER_TEXT.fallback}</Badge>}
          </span>
          <span className="inline-flex items-center gap-1"><Users className="w-3.5 h-3.5" />{seatText(s)}</span>
        </div>
      </div>
    </label>
  </li>
);

export const SuggestionsDialog: React.FC<{
  target: FindTarget | null;
  onClose: () => void;
  /** After a request was saved, an approval or a replacement: what to tell the Admin, and the change set to undo it. */
  onDone: (text: string, result: Booked | null, request: CompensationRequest | null) => void;
}> = ({ target, onClose, onDone }) => {
  const [scan, setScan] = useState<ScanResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [levelApart, setLevelApart] = useState(false);

  const request = target && target.kind !== 'new' ? target.request : null;
  const replace = target?.kind === 'replace';

  useEffect(() => {
    if (!target) return;
    let live = true;
    setScan(null);
    setErr(null);
    setLevelApart(false);
    setPicked(new Set());
    setLoading(true);
    const body = target.kind === 'new' ? target.input : target.kind === 'saved' ? { request_id: target.request.id } : { request_id: target.request.id, replace_slot_id: target.slotId };
    compensation.scan(body)
      .then((r) => {
        if (!live) return;
        setScan(r);
        // The recommended classes are ticked to begin with (a replacement starts with none: the Admin chooses)
        setPicked(new Set(target.kind === 'replace' ? [] : r.recommended));
      })
      .catch((e) => live && setErr(e.message))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [target]);

  const wanted = target?.kind === 'new' ? target.input.count : request ? request.remaining_count : 0;
  const list = scan?.suggestions || [];
  const chosen = list.filter((s) => picked.has(s.key));
  const dateTaken = (s: Suggestion) => !picked.has(s.key) && chosen.some((c) => c.date === s.date);
  const full = !replace && chosen.length >= wanted;
  const apartNeeded = chosen.some((c) => c.needs_ok) && !levelApart;
  const groups = useMemo(() => {
    const by = new Map<string, Suggestion[]>();
    for (const s of list) by.set(s.date, [...(by.get(s.date) || []), s]);
    return [...by.entries()];
  }, [list]);

  const toggle = (s: Suggestion) => {
    setPicked((p) => {
      if (replace) return new Set([s.key]);
      const n = new Set(p);
      n.has(s.key) ? n.delete(s.key) : n.add(s.key);
      return n;
    });
  };
  const useRecommended = () => scan && setPicked(new Set(scan.recommended));

  const approve = async () => {
    if (!target || !chosen.length) return;
    setBusy(true);
    setErr(null);
    try {
      const keys = chosen.map((c) => c.key);
      if (target.kind === 'replace') {
        const r = await compensation.replace(target.request.id, target.slotId, keys[0], levelApart);
        return onDone(`Class moved to ${shortDate(chosen[0].date)} ${clock12(chosen[0].start_time)}.`, r, r.request);
      }
      let req = request;
      if (target.kind === 'new') req = (await compensation.create(target.input)).request; // saved first, so a refusal still leaves the request
      const r = await compensation.approve(req!.id, keys, levelApart);
      onDone(`${chosen.length} compensation class${chosen.length === 1 ? '' : 'es'} booked for ${req!.student_name}.`, r, r.request || req);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const saveOnly = async () => {
    if (target?.kind !== 'new') return;
    setBusy(true);
    try {
      const r = (await compensation.create(target.input)).request;
      onDone(`Request saved for ${r.student_name} — nothing is booked yet.`, null, r);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (!target) return null;
  const who = scan?.student.student_name || request?.student_name || (target.kind === 'new' ? '' : '');
  const cov = scan?.coverage;

  return (
    <Modal open size="lg" onClose={onClose}
      title={replace ? 'Move one compensation class' : `Suggested classes${who ? ` — ${who}` : ''}`}
      description={scan ? `${monthLabel(scan.month)} · ${replace ? `instead of ${shortDate(scan.replacing?.date)} ${clock12(scan.replacing?.start_time)}` : `${wanted} class${wanted === 1 ? '' : 'es'} wanted`} · nothing is booked until you approve` : undefined}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Close</Button>
        {target.kind === 'new' && <Button loading={busy} onClick={saveOnly}>Save without booking</Button>}
        <Button variant="success" loading={busy} disabled={!chosen.length || apartNeeded} icon={<CalendarPlus className="w-4 h-4" />} onClick={approve}>
          {replace ? 'Move the class' : `Approve ${chosen.length || ''} selected`.replace('  ', ' ')}
        </Button>
      </>}>
      <div className="space-y-3">
        {err && <Alert tone="danger">{err}</Alert>}
        {loading && <Spinner label="Looking through the month…" />}
        {scan && (
          <>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge>Level {scan.student.level.replace(/\D+/g, '') || scan.student.level}</Badge>
              <Badge tone="primary">{scan.student.batch_type_name}</Badge>
              <span className="text-fg-muted">
                {scan.student.existing_coach_name ? `Existing coach ${displayCoachName(scan.student.existing_coach_name)}` : 'No existing coach'}
                {cov && !replace && <> · {cov.options} option{cov.options === 1 ? '' : 's'} on {cov.dates} day{cov.dates === 1 ? '' : 's'}</>}
              </span>
              {!replace && <Button size="sm" variant="ghost" onClick={useRecommended}>Tick the recommended</Button>}
            </div>
            {!replace && cov && (
              <p className="text-xs text-fg-muted">
                Recommended: {cov.recommended} of {cov.requested} — {cov.existing_vacant} in an existing class with a free seat, {cov.new_slot} in a new class;
                {' '}{cov.existing_coach} with the existing coach, {cov.other_coach + cov.fallback} with another coach.
              </p>
            )}
            {scan.reasons.length > 0 && (
              <Alert tone="warning"><ul className="list-disc pl-4 space-y-0.5">{scan.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul></Alert>
            )}
            {scan.notes.map((n, i) => <Alert key={i} tone="info">{n}</Alert>)}
            {list.some((s) => s.needs_ok) && (
              <Toggle checked={levelApart} onChange={setLevelApart} label="Allow a class one level apart"
                description="Only when no class of the student’s own level fits. Needed to approve the ones marked “One level apart”." />
            )}
            {list.length === 0 && !loading && (
              <div className="text-sm text-fg-muted py-4 text-center">No class fits the times in {monthLabel(scan.month)}. Add days or times, turn on the Sunday override, or ask for fewer.</div>
            )}
            {groups.map(([date, rows]) => (
              <section key={date} aria-label={shortDate(date)} className="space-y-1.5">
                <ul className="space-y-1.5">
                  {rows.map((s) => (
                    <SuggestionRow key={s.key} s={s} radio={replace} checked={picked.has(s.key)}
                      disabled={!picked.has(s.key) && !replace && (full || dateTaken(s))} onToggle={() => toggle(s)} />
                  ))}
                </ul>
              </section>
            ))}
            {!replace && chosen.length > 0 && chosen.length < wanted && (
              <p className="text-xs text-fg-muted">{chosen.length} of {wanted} chosen — you can approve fewer now; the request stays open for the rest.</p>
            )}
            {!replace && wanted > 0 && full && <p className="text-xs text-fg-muted">All {wanted} classes are chosen. One class a day: another time on a chosen day is not offered.</p>}
          </>
        )}
      </div>
    </Modal>
  );
};
