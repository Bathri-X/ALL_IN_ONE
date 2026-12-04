import React, { useEffect, useState } from 'react';
import { Copy, MessageSquare, Check, ShieldAlert, FileText } from 'lucide-react';
import { Batch, WeekdayThemeConfig } from '../types';
import { generateDailyReport, copyToClipboard, shareToWhatsApp, DailyMarker } from '../lib/reportUtils';
import { apiFetch } from '../lib/api';

interface DailyReportSectionProps {
  currentDateStr: string;
  batches: Batch[];
  theme: WeekdayThemeConfig;
}

export const DailyReportSection: React.FC<DailyReportSectionProps> = ({
  currentDateStr,
  batches,
  theme,
}) => {
  const [copied, setCopied] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string>('');

  // 🏆 / C / Absent from each class's published session (a coach gets their own classes only)
  const [markers, setMarkers] = useState<Record<string, DailyMarker>>({});
  const ids = batches.map((b) => b.id).join(',');
  useEffect(() => {
    let alive = true;
    if (!ids) return setMarkers({});
    apiFetch<{ markers: Record<string, DailyMarker> }>(`/api/class-reports/markers?from=${currentDateStr}&to=${currentDateStr}`)
      .then((r) => alive && setMarkers(r.markers))
      .catch(() => alive && setMarkers({}));
    return () => {
      alive = false;
    };
  }, [currentDateStr, ids]);

  // Generates live report text strictly excluding Demo classes
  const reportText = generateDailyReport(currentDateStr, batches, markers);

  // Count Demo and General classes for this day
  const dayBatches = batches.filter((b) => b.work_date === currentDateStr);
  const generalCount = dayBatches.filter((b) => b.class_type === 'general').length;
  const demoCount = dayBatches.filter((b) => b.class_type === 'demo').length;

  const handleCopy = async () => {
    const success = await copyToClipboard(reportText);
    if (success) {
      setCopied(true);
      setToastMessage('Daily report copied!');
      setTimeout(() => {
        setCopied(false);
        setToastMessage('');
      }, 3000);
    } else {
      setToastMessage('Failed to copy to clipboard.');
      setTimeout(() => setToastMessage(''), 3000);
    }
  };

  const handleShare = async () => {
    await shareToWhatsApp(reportText);
  };

  return (
    <section
      id="daily-whatsapp-report-section"
      className="w-full rounded-lg bg-surface border border-neutral-200 p-5"
    >
      {/* Toast alert */}
      {toastMessage && (
        <div
          id="copy-toast-alert"
          className="fixed top-20 right-4 z-50 flex items-center gap-2 rounded-lg bg-success-600 px-4 py-2 text-xs font-semibold text-on-solid shadow-lg"
        >
          <Check className="w-4 h-4" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-neutral-100">
        <div>
          <div className="flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-fg-muted" aria-hidden />
            <h3 className="text-sm font-semibold text-fg">Daily report for WhatsApp</h3>
          </div>
          <p className="text-xs text-neutral-400 mt-0.5">
            Live report of general batches · {generalCount} classes included
          </p>
        </div>

        {/* Demo exclusion note pill */}
        {demoCount > 0 && (
          <div
            id="demo-excluded-badge"
            className="flex items-center gap-1 px-2 py-0.5 rounded text-xs font-semibold bg-warning-50 border border-warning-200 text-warning-700 self-start sm:self-auto"
          >
            <ShieldAlert className="w-3 h-3 text-warning-600 shrink-0" />
            <span>{demoCount} demo not counted</span>
          </div>
        )}
      </div>

      {/* Live Preview Box */}
      <div className="mt-4 relative">
        <div
          id="daily-report-preview-text"
          className="w-full rounded-md bg-neutral-50 border border-neutral-200 p-4 font-mono text-xs text-neutral-700 whitespace-pre-wrap leading-relaxed shadow-inner max-h-80 overflow-y-auto"
        >
          {reportText}
        </div>
      </div>

      {/* Copy report · Share to WhatsApp */}
      <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <button
          id="copy-report-btn"
          onClick={handleCopy}
          className="w-full py-2.5 px-4 rounded-lg text-xs font-semibold bg-primary hover:bg-primary-hover text-on-primary border border-transparent transition-colors cursor-pointer flex items-center justify-center gap-2"
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5" />
              <span>Daily report copied</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>Copy report</span>
            </>
          )}
        </button>

        <button
          id="share-whatsapp-btn"
          onClick={handleShare}
          className="w-full py-2.5 px-4 rounded-lg text-xs font-semibold bg-success-600 hover:bg-success-700 text-on-solid transition-colors cursor-pointer flex items-center justify-center gap-2"
        >
          <MessageSquare className="w-3.5 h-3.5" />
          <span>Share to WhatsApp</span>
        </button>
      </div>
    </section>
  );
};
