import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import { LockedScreen, Spinner, Button } from '../../components/ui';
import { ApiError } from '../../lib/api';
import { notifyLocksChanged, relockPage, sendLeft, sendPresence, useLockStatus } from './api';
import type { LockKey } from '../../app/nav';
import { heartbeatMs } from '../../../shared/lockTimer';
import { createPresence } from '../../../shared/lockPresence';

interface GateCtx {
  /** Call from a data loader's catch: shows the PIN screen if the server said 423 Locked. */
  handleLockError: (err: unknown) => boolean;
  page: LockKey;
}
const Ctx = createContext<GateCtx | null>(null);

/**
 * Group I, I1 — the page-lock timer (docs/features/08 §2 L1–L6). While this gate shows its page, it tells the server the
 * page is shown: at once, then every third of the timer while the tab is visible. It also says when the page stops
 * being shown: another Clevermate page, another tab or app, minimised, or closed. The server locks the page once it was
 * left for longer than its timer (lock_presence / lock_check answer 423). Coming back in time keeps it open, and other
 * pages never reset the countdown. Another tab still showing the same page keeps it open; the server decides that,
 * because any tab's heartbeat counts.
 */
function usePagePresence(page: LockKey, leaveSeconds: number | null, proof: string | null, active: boolean, onLocked: () => void, setChecking: (v: boolean) => void) {
  useEffect(() => {
    if (!active || heartbeatMs(leaveSeconds) === null || leaveSeconds === null) return;
    const p = createPresence({
      leaveSeconds,
      beat: () => sendPresence(page, proof),
      // hidden / closing: keepalive through the web server; another Clevermate page: an ordinary heartbeat call
      left: (closing) => (closing || !proof ? sendLeft(page) : void sendPresence(page, proof).catch(() => undefined)),
      onLocked,
      setChecking,
      isVisible: () => document.visibilityState === 'visible',
    });
    const onVisibility = () => p.visibility(document.visibilityState === 'visible');
    const onPageHide = () => p.pageHide();
    const onPageShow = (e: PageTransitionEvent) => p.pageShow(e.persisted);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    p.start();
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      p.stop(); // another Clevermate page (or the gate locked): the countdown starts now
    };
  }, [page, leaveSeconds, proof, active, onLocked, setChecking]);
}

/**
 * Renders children only when the page is unlocked for this session (or its lock is OFF).
 * The server enforces the same rule on every data endpoint (423 Locked with no data).
 */
export const LockGate: React.FC<{ page: LockKey; children: React.ReactNode; inline?: boolean }> = ({ page, children, inline }) => {
  const { locks, loaded, reload } = useLockStatus(true);
  const [forcedLocked, setForcedLocked] = useState(false);
  const [checking, setChecking] = useState(false);
  // Just unlocked: wait for the fresh lock status (and its new heartbeat proof) before the heartbeat starts
  const [settling, setSettling] = useState(false);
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

  const lockedByServer = useCallback(() => {
    setChecking(false);
    setForcedLocked(true);
    notifyLocksChanged();
  }, []);

  const locked = forcedLocked || Boolean(status?.enabled && !status.unlocked);
  usePagePresence(page, status?.leave_seconds ?? null, status?.proof ?? null, loaded && !locked && !settling && Boolean(status?.enabled), lockedByServer, setChecking);

  if (!loaded) return <Spinner label="Checking access…" className="p-6" />;

  if (locked) {
    return (
      <LockedScreen
        page={page}
        inline={inline}
        onUnlocked={() => {
          setForcedLocked(false);
          setChecking(false);
          setGeneration((g) => g + 1);
          setSettling(true);
          void reload().finally(() => setSettling(false));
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
      {checking && <Spinner label="Checking access…" className="p-6" />}
      {/* Hidden (not removed) while checking, so a half-filled form is still there when the page stays open */}
      <div className={checking ? 'hidden' : 'contents'} aria-hidden={checking || undefined}>
        <React.Fragment key={generation}>{children}</React.Fragment>
      </div>
    </Ctx.Provider>
  );
};

export function useLockGate(): GateCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useLockGate must be used inside <LockGate>.');
  return v;
}
