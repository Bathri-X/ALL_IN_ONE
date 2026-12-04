/**
 * The earlier scheduler's Coach dispatch (M3.07 / M6.08): send a coach their month in one go — the Excel timetable (+ roster), the calendar
 * file (.ics) and the WhatsApp text (opens WhatsApp with a note about the two files) — with the text editable first,
 * Copy text, and Print / save as PDF.
 */
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Calendar, Check, Copy, FileSpreadsheet, MessageSquare, Printer, Send } from 'lucide-react';
import { Alert, Button, Modal, Skeleton, Textarea, cx } from '../../components/ui';
import { copyToClipboard } from '../../lib/reportUtils';
import { displayCoachName } from '../../../shared/names';
import { engine, engineFiles } from './engineApi';
import { monthLabel } from './shared';
import { AcademyName } from '../../components/AcademyName';

const NOTE = '📎 Note: your Excel timetable (.xlsx) and calendar file (.ics) are attached — open the .ics to add every class to Google or Apple Calendar.';

export const DispatchDialog: React.FC<{ open: boolean; onClose: () => void; coach: string; scheduleId: string | null; month: string }> = ({ open, onClose, coach, scheduleId, month }) => {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [excel, setExcel] = useState(true);
  const [ics, setIcs] = useState(true);
  const [wa, setWa] = useState(true);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const [copied, setCopied] = useState(false);
  const [printing, setPrinting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setText(null);
    setError('');
    setDone('');
    if (!scheduleId) {
      setError('No schedule for this month yet (Schedule → Month plans).');
      return;
    }
    engine
      .coachWhatsApp(scheduleId, coach, month)
      .then((r: any) => setText(r.message || r.text || r.whatsapp || r.whatsapp_text || ''))
      .catch((e) => setError(`Could not load the WhatsApp text: ${e.message}`));
  }, [open, coach, scheduleId, month]);

  useEffect(() => {
    if (!printing) return;
    document.body.classList.add('cm-printing');
    const t = window.setTimeout(() => {
      window.print();
      document.body.classList.remove('cm-printing');
      setPrinting(false);
    }, 50);
    return () => window.clearTimeout(t);
  }, [printing]);

  const name = displayCoachName(coach);
  const dispatch = async () => {
    if (!scheduleId) return;
    setBusy(true);
    setError('');
    const sent: string[] = [];
    try {
      if (excel) {
        await engineFiles.coachExcel(scheduleId, coach, month);
        sent.push('Excel');
      }
      if (ics) {
        await new Promise((r) => setTimeout(r, 400)); // a short gap so the browser allows the second download
        await engineFiles.coachIcs(scheduleId, coach, month);
        sent.push('.ics');
      }
      if (wa && text) {
        await copyToClipboard(text);
        window.open(`https://wa.me/?text=${encodeURIComponent(`${text}\n\n${excel || ics ? NOTE : ''}`.trim())}`, '_blank', 'noopener');
        sent.push('WhatsApp');
      }
      setDone(`Done: ${sent.join(' + ')}${wa && text ? ' (the text is also copied)' : ''}. Attach the downloaded file${excel && ics ? 's' : ''} in WhatsApp.`);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const chosen = [excel && 'Excel', ics && '.ics calendar', wa && 'WhatsApp'].filter(Boolean) as string[];

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        size="lg"
        title={`Send ${name} their ${monthLabel(month)} schedule`}
        description="Choose the formats, check the text, then send them all at once."
        footer={<Button variant="secondary" onClick={onClose}>Close</Button>}
      >
        <div className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-3">
            <Choice checked={excel} onChange={setExcel} icon={<FileSpreadsheet className="w-4 h-4" />} title="Excel timetable" hint="Timetable + roster (.xlsx)" />
            <Choice checked={ics} onChange={setIcs} icon={<Calendar className="w-4 h-4" />} title="Calendar sync" hint="Every class as an .ics file" />
            <Choice checked={wa} onChange={setWa} icon={<MessageSquare className="w-4 h-4" />} title="WhatsApp text" hint="Opens WhatsApp with the text" />
          </div>
          <Button variant="success" icon={<Send className="w-4 h-4" />} loading={busy} disabled={!chosen.length || !scheduleId || (wa && text === null)} onClick={dispatch}>
            Send selected ({chosen.join(' + ') || 'nothing chosen'})
          </Button>
          {done && <Alert tone="success">{done}</Alert>}
          {error && <Alert tone="danger">{error}</Alert>}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
              <label htmlFor="dispatch-text" className="text-sm font-medium">WhatsApp text (you can edit it before sending)</label>
              <div className="flex gap-2">
                <Button size="sm" icon={copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />} disabled={!text}
                  onClick={async () => { if (text && (await copyToClipboard(text))) { setCopied(true); setTimeout(() => setCopied(false), 2500); } }}>
                  {copied ? 'Copied' : 'Copy text'}
                </Button>
                <Button size="sm" icon={<Printer className="w-3.5 h-3.5" />} disabled={!text} onClick={() => setPrinting(true)}>Print / PDF</Button>
              </div>
            </div>
            {text === null && !error ? <Skeleton lines={8} /> : (
              <Textarea id="dispatch-text" rows={14} className="font-mono text-xs" value={text || ''} onChange={(e) => setText(e.target.value)} />
            )}
          </div>
        </div>
      </Modal>
      {open && text && createPortal(
        <div className="cm-print-area">
          <h1 style={{ fontSize: '18pt', margin: '0 0 4pt' }}><AcademyName /> · {monthLabel(month)} schedule</h1>
          <h2 style={{ fontSize: '13pt', margin: '0 0 12pt', fontWeight: 600 }}>Coach {name}</h2>
          <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'ui-monospace, monospace', fontSize: '10pt' }}>{text}</pre>
          <p style={{ fontSize: '8pt', marginTop: '16pt' }}>Printed {new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</p>
        </div>,
        document.body
      )}
    </>
  );
};

const Choice: React.FC<{ checked: boolean; onChange: (v: boolean) => void; icon: React.ReactNode; title: string; hint: string }> = ({ checked, onChange, icon, title, hint }) => (
  <label className={cx('flex items-start gap-2 rounded-md border px-3 py-2 cursor-pointer', checked ? 'border-primary bg-primary-50' : 'border-border bg-surface')}>
    <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    <span>
      <span className="flex items-center gap-1.5 text-sm font-medium">{icon} {title}</span>
      <span className="block text-xs text-fg-muted">{hint}</span>
    </span>
  </label>
);
