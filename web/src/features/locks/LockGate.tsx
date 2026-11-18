import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import { LockedScreen, Spinner, Button } from '../../components/ui';
import { ApiError } from '../../lib/api';
import { notifyLocksChanged, relockPage, useLockStatus } from './api';
import type { LockKey } from '../../app/nav';

interface GateCtx {
  /** Call from a data loader's catch: shows the PIN screen if the server said 423 Locked. */
  handleLockError: (err: unknown) => boolean;
  page: LockKey;
}
const Ctx = createContext<GateCtx | null>(null);

/**
 * Renders children only when the page is unlocked for this session (or its lock is OFF).
 * The server enforces the same rule on every data endpoint (423 Locked with no data).
 */
export const LockGate: React.FC<{ page: LockKey; children: React.ReactNode; inline?: boolean }> = ({ page, children, inline }) => {
  const { locks, loaded, reload } = useLockStatus(true);
  const [forcedLocked, setForcedLocked] = useState(false);
  const [generation, setGeneration] = useState(0);
  const status = locks[page];
  // Any API call of this page that answers 423 (the unlock session ended) shows the PIN screen again
  useEffect(() => {
    const onLocked = (e: Event) => {
      if ((e as CustomEvent).detail === page) setForcedLocked(true);
    };
    window.addEventListener('cm:page-locked', onLocked);
    return () => window.removeEventListener('cm:page-locked', onLocked);
  }, [page]);

  const handleLockError = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 423) {
      setForcedLocked(true);
      return true;
    }
    return false;
  }, []);

  if (!loaded) return <Spinner label="Checking access…" className="p-6" />;

  const locked = forcedLocked || Boolean(status?.enabled && !status.unlocked);
  if (locked) {
    return (
      <LockedScreen
        page={page}
        inline={inline}
        onUnlocked={() => {
          setForcedLocked(false);
          setGeneration((g) => g + 1);
          reload();
        }}
      />
    );
  }

  return (
    <Ctx.Provider value={{ handleLockError, page }}>
      {status?.enabled && (
        <div className="flex justify-end mb-2">
          <Button
            size="sm"
            variant="ghost"
            icon={<Lock className="w-3.5 h-3.5" />}
            onClick={async () => {
              await relockPage(page).catch(() => undefined);
              notifyLocksChanged();
              setForcedLocked(true);
            }}
          >
            Lock now
          </Button>
        </div>
      )}
      <React.Fragment key={generation}>{children}</React.Fragment>
    </Ctx.Provider>
  );
};

export function useLockGate(): GateCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useLockGate must be used inside <LockGate>.');
  return v;
}
