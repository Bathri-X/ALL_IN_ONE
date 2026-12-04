import React, { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Alert, Button, Skeleton, toast } from '../../components/ui';
import { useAuth } from '../../app/AuthContext';
import { refreshLiveVersion } from '../../lib/useLiveVersion';
import { ForceDeleteDialog } from './ForceDeleteDialog';
import { ForcePage, PagePreview, forceApi, labelFor, totalOf } from './api';

/**
 * "Force delete" on one page (owner 2026-12-04): empties that page only, for good. Shown to Super Admins only; the server
 * refuses everyone else, and without the owner's Force delete PIN nothing happens.
 */
export const ForcePageButton: React.FC<{
  page: ForcePage;
  /** One sentence: what this page's delete removes and what stays. */
  what: React.ReactNode;
  onDone?: () => void;
  className?: string;
}> = ({ page, what, onDone, className }) => {
  const { profile } = useAuth();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<PagePreview | null>(null);
  const [loadErr, setLoadErr] = useState('');
  if (profile?.role !== 'super_admin') return null;

  const start = async () => {
    setOpen(true);
    setPreview(null);
    setLoadErr('');
    try {
      setPreview(await forceApi.pagePreview(page));
    } catch (e: any) {
      setLoadErr(e.message);
    }
  };

  const accountsPage = page === 'coaches' || page === 'admins';
  const total = accountsPage ? preview?.accounts?.length ?? 0 : totalOf(preview?.counts);

  return (
    <>
      <Button variant="secondary" size="sm" icon={<Trash2 className="w-4 h-4" />} onClick={start} className={className} data-force-page={page}>
        Force delete
      </Button>
      <ForceDeleteDialog
        open={open}
        title={`Force delete: ${preview?.label || 'this page'}`}
        message={what}
        blocked={preview && total === 0 ? 'There is nothing to delete on this page.' : null}
        confirmLabel={accountsPage ? `Delete ${total} account${total === 1 ? '' : 's'}` : 'Delete everything on this page'}
        onClose={() => setOpen(false)}
        onConfirm={async (pin) => {
          const r = await forceApi.deletePage(page, pin);
          if (accountsPage) {
            const kept = r.kept?.length ? ` ${r.kept.length} kept (${r.kept.map((k) => k.name).join(', ')}).` : '';
            return `${r.label}: ${r.accounts} account${r.accounts === 1 ? '' : 's'} deleted for good.${kept}`;
          }
          return `${r.label}: ${totalOf(r.removed)} record${totalOf(r.removed) === 1 ? '' : 's'} deleted for good.`;
        }}
        onDone={(msg) => {
          setOpen(false);
          toast.show(msg, { tone: 'success' });
          refreshLiveVersion();
          onDone?.();
        }}
      >
        {loadErr && <Alert tone="danger">{loadErr}</Alert>}
        {!preview && !loadErr && <Skeleton className="h-16" />}
        {preview && !accountsPage && total > 0 && (
          <ul className="rounded-md border border-border bg-surface-muted px-3 py-2 text-sm space-y-0.5" id="force-delete-counts">
            {Object.entries(preview.counts || {})
              .filter(([, n]) => Number(n) > 0)
              .map(([t, n]) => (
                <li key={t} className="flex justify-between gap-3">
                  <span className="text-fg-muted">{labelFor(t)}</span>
                  <span className="tabular-nums font-medium">{n}</span>
                </li>
              ))}
          </ul>
        )}
        {preview && accountsPage && (
          <div className="space-y-2 text-sm">
            {total > 0 && (
              <ul className="rounded-md border border-border bg-surface-muted px-3 py-2 space-y-0.5 max-h-48 overflow-y-auto" id="force-delete-accounts">
                {preview.accounts!.map((a) => (
                  <li key={a.username} className="flex justify-between gap-3">
                    <span>{a.name} <span className="font-mono text-fg-muted">{a.username}</span></span>
                    <span className="text-fg-muted">{a.mode === 'coaching' ? 'coaching only' : 'account'}</span>
                  </li>
                ))}
              </ul>
            )}
            {!!preview.kept?.length && (
              <p className="text-fg-muted">
                Kept: {preview.kept.map((k) => `${k.name} (${k.why.replace(/\.$/, '')})`).join('; ')}.
              </p>
            )}
          </div>
        )}
      </ForceDeleteDialog>
    </>
  );
};
