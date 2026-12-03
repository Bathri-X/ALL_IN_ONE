import React, { useEffect, useState } from 'react';
import { Type } from 'lucide-react';
import { Alert, Button, Modal, Toggle, cx, toast } from '../../components/ui';
import { apiFetch } from '../../lib/api';
import { DisplayPrefs, FontStyle, TEXT_SIZES, TextSize, applyDisplay, getCachedDisplay, setDisplay } from '../../lib/display';

const SIZE_LABEL: Record<TextSize, string> = { 100: 'Normal', 112: 'Large', 125: 'Larger', 150: 'Very large', 175: 'Largest' };
const FONTS: { id: FontStyle; label: string; hint: string }[] = [
  { id: 'standard', label: 'Standard', hint: 'The usual font of this device' },
  { id: 'easy', label: 'Easy to read', hint: 'Clear letter shapes for low vision (Atkinson Hyperlegible)' },
];

/**
 * Text size and font style for the signed-in person. Changes show at once (a live preview on the real page);
 * Save keeps them on the account, Cancel puts back what was there.
 */
export const DisplayDialog: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const [start, setStart] = useState<DisplayPrefs>(getCachedDisplay);
  const [prefs, setPrefs] = useState<DisplayPrefs>(getCachedDisplay);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    const now = getCachedDisplay();
    setStart(now);
    setPrefs(now);
    setError('');
  }, [open]);

  const change = (p: Partial<DisplayPrefs>) => {
    const next = { ...prefs, ...p };
    setPrefs(next);
    applyDisplay(next); // preview on the whole page
  };

  const cancel = () => {
    applyDisplay(start);
    onClose();
  };

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await apiFetch('/api/account/display', { method: 'PUT', body: prefs });
      setDisplay(prefs);
      toast.show('Text settings saved — they follow your account to every device.', { tone: 'success' });
      onClose();
    } catch (e: any) {
      setError(e?.message || 'Could not save the text settings.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={cancel}
      title="Text size and font"
      description="Make the words easier to read. Saved on your account, so every phone, tablet and computer you sign in on uses it."
      footer={
        <>
          <Button onClick={() => change({ text_size: 100, font: 'standard', bold: false })} disabled={busy}>
            Reset
          </Button>
          <span className="flex-1" />
          <Button onClick={cancel} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} loading={busy}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <fieldset>
          <legend className="text-sm font-medium text-fg mb-2">Text size</legend>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2" role="radiogroup" aria-label="Text size">
            {TEXT_SIZES.map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={prefs.text_size === s}
                onClick={() => change({ text_size: s })}
                className={cx(
                  'flex flex-col items-center justify-center gap-0.5 min-h-14 px-2 rounded-md border text-fg cursor-pointer',
                  prefs.text_size === s ? 'border-primary bg-primary-50 ring-2 ring-primary' : 'border-border hover:bg-surface-muted'
                )}
              >
                <span style={{ fontSize: `${s / 100}em` }} className="leading-none" aria-hidden>
                  Aa
                </span>
                <span className="text-xs text-fg-muted">
                  {SIZE_LABEL[s]} · {s}%
                </span>
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="text-sm font-medium text-fg mb-2">Font style</legend>
          <div className="grid sm:grid-cols-2 gap-2" role="radiogroup" aria-label="Font style">
            {FONTS.map((f) => (
              <button
                key={f.id}
                type="button"
                role="radio"
                aria-checked={prefs.font === f.id}
                onClick={() => change({ font: f.id })}
                className={cx(
                  'text-left p-3 rounded-md border cursor-pointer',
                  prefs.font === f.id ? 'border-primary bg-primary-50 ring-2 ring-primary' : 'border-border hover:bg-surface-muted'
                )}
              >
                <span
                  className="block text-base text-fg"
                  style={{ fontFamily: f.id === 'easy' ? '"Atkinson Hyperlegible", sans-serif' : 'ui-sans-serif, system-ui, sans-serif' }}
                >
                  {f.label} — Il1 O0 rn m
                </span>
                <span className="block text-xs text-fg-muted mt-0.5">{f.hint}</span>
              </button>
            ))}
          </div>
        </fieldset>

        <Toggle checked={prefs.bold} onChange={(bold) => change({ bold })} label="Bold text" description="Makes every word on every page heavier." />

        <div className="rounded-md border border-border bg-surface-muted p-3">
          <div className="text-xs text-fg-muted mb-1">Preview</div>
          <div className="text-fg">Tuesday 7:00 PM · Level 4 group · 6 of 8 seats taken</div>
        </div>

        {error && <Alert tone="danger">{error}</Alert>}
      </div>
    </Modal>
  );
};

/** The header button: one tap from every page, on every device. */
export const DisplayButton: React.FC = () => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className="p-2 rounded-md hover:bg-surface-muted text-fg-muted cursor-pointer"
        title="Text size and font"
        aria-label="Text size and font"
        onClick={() => setOpen(true)}
      >
        <Type className="w-4 h-4" />
      </button>
      <DisplayDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
};
