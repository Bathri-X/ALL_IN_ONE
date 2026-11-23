import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CloudOff, Loader2, RefreshCw } from 'lucide-react';
import { Alert, Button, Card, EmptyState, Skeleton } from '../../components/ui';
import { isNotConfigured, isWaking } from './engineApi';
import { invalidateShared } from '../../lib/sharedCache';

export type EngineState<T> =
  | { status: 'loading' }
  | { status: 'waking'; attempt: number }
  | { status: 'not_configured' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: T };

/**
 * Loads data from the scheduling engine. A cold engine (Render free tier) answers 503 "scheduler_waking";
 * the hook retries every 5 s (up to ~2 minutes) and the page shows "Scheduler is waking up…" meanwhile.
 */
export function useEngine<T>(load: () => Promise<T>, deps: React.DependencyList) {
  const [state, setState] = useState<EngineState<T>>({ status: 'loading' });
  // Fix round 1 (3.1): a reload keeps the old data on screen, so pages show that it is happening and when it last worked
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const alive = useRef(true);

  const run = useCallback(
    async (attempt = 0) => {
      window.clearTimeout(timer.current);
      if (attempt === 0) {
        setRefreshing(true);
        setState((s) => (s.status === 'ready' ? s : { status: 'loading' }));
      }
      try {
        const data = await load();
        if (alive.current) {
          setState({ status: 'ready', data });
          setUpdatedAt(Date.now());
          setRefreshing(false);
        }
      } catch (err) {
        if (!alive.current) return;
        if (isWaking(err) && attempt < 24) {
          setState({ status: 'waking', attempt: attempt + 1 });
          timer.current = window.setTimeout(() => run(attempt + 1), 5000);
          return;
        }
        setRefreshing(false);
        if (isNotConfigured(err)) setState({ status: 'not_configured' });
        else setState({ status: 'error', message: (err as Error).message });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    deps
  );

  useEffect(() => {
    alive.current = true;
    run(0);
    return () => {
      alive.current = false;
      window.clearTimeout(timer.current);
    };
  }, [run]);

  // Reload (a button, an own save) always fetches fresh; inside the shared refresh round all screens share one fetch
  const reload = () => {
    invalidateShared();
    return run(0);
  };
  return { state, reload, data: state.status === 'ready' ? state.data : undefined, refreshing, updatedAt };
}

/** Renders the loading / waking / not-configured / error states; children only when data is ready. */
export function EngineView<T>({ state, reload, children }: { state: EngineState<T>; reload: () => void; children: (data: T) => React.ReactNode }) {
  if (state.status === 'ready') return <>{children(state.data)}</>;
  if (state.status === 'loading')
    return (
      <Card>
        <Skeleton lines={6} />
      </Card>
    );
  if (state.status === 'waking')
    return (
      <Card>
        <EmptyState
          icon={<Loader2 className="w-5 h-5 animate-spin" />}
          title="Scheduler is waking up…"
          message={`The scheduling engine was asleep. This usually takes under a minute (attempt ${state.attempt}).`}
        />
      </Card>
    );
  if (state.status === 'not_configured')
    return (
      <Card>
        <EmptyState
          icon={<CloudOff className="w-5 h-5" />}
          title="Scheduling engine not connected"
          message="The server needs SCHEDULER_URL and SCHEDULER_TOKEN before schedule pages can load. See docs/PROGRESS.md."
        />
      </Card>
    );
  return (
    <Alert tone="danger" className="flex items-center justify-between gap-3">
      <span>{state.message}</span>
      <Button size="sm" icon={<RefreshCw className="w-3.5 h-3.5" />} onClick={reload}>
        Retry
      </Button>
    </Alert>
  );
}
