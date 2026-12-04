import React, { useEffect, useState } from 'react';
import { X, Database, ShieldCheck, Activity } from 'lucide-react';

interface DatabaseStatusModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface Status {
  configured: boolean;
  connected: boolean;
  schemaReady: boolean;
  message: string;
}

/**
 * Read-only connection status. In the multi-coach version the database connection is fixed by
 * the server's environment variables and can't be changed from the browser.
 */
export const SupabaseSetupModal: React.FC<DatabaseStatusModalProps> = ({ isOpen, onClose }) => {
  const [status, setStatus] = useState<Status | null>(null);
  const [loading, setLoading] = useState(false);

  const load = () => {
    setLoading(true);
    fetch('/api/supabase/status')
      .then((r) => r.json())
      .then(setStatus)
      .catch(() => setStatus({ configured: false, connected: false, schemaReady: false, message: 'Server unreachable (offline?).' }))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (isOpen) load();
  }, [isOpen]);

  if (!isOpen) return null;

  const good = status?.connected && status?.schemaReady;

  return (
    <div id="supabase-setup-modal-backdrop" className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4">
      <div id="supabase-setup-container" className="w-full max-w-md rounded-lg bg-surface border border-neutral-200 p-5 sm:p-6 shadow-lg text-neutral-900">
        <div className="flex items-center justify-between pb-3 border-b border-neutral-100">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-md bg-success-50 text-success-700 border border-success-200">
              <Database className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold">Database Status</h3>
              <p className="text-xs text-neutral-500">{good ? 'Connected' : loading ? 'Checking…' : 'Needs attention'}</p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 text-neutral-400 hover:text-neutral-700 rounded hover:bg-neutral-100 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="mt-4 space-y-3 text-xs">
          <div className="p-3 rounded-md bg-neutral-50 border border-neutral-200 space-y-1.5">
            <div>{status?.message || '…'}</div>
          </div>
          <div className="p-3 rounded-md bg-success-50 border border-success-200 text-success-900 flex gap-2">
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
            <p>
              Every account only sees the data it is allowed to: coaches see only their own classes and syllabus, enforced by
              database Row Level Security. The connection is configured by the server administrator.
            </p>
          </div>
        </div>

        <div className="mt-4 pt-3 border-t border-neutral-100 flex justify-end gap-2">
          <button onClick={load} className="px-4 py-2 rounded-md bg-neutral-100 hover:bg-neutral-200 text-xs font-semibold text-neutral-700 inline-flex items-center gap-1.5 cursor-pointer">
            <Activity className="w-3.5 h-3.5" /> Re-check
          </button>
          <button onClick={onClose} className="px-4 py-2 rounded-md bg-primary hover:bg-primary-hover text-on-primary text-xs font-medium cursor-pointer">
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
