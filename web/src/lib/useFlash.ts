import { useCallback, useEffect, useRef, useState } from 'react';

/** A short-lived message. A newer message always gets its full time on screen. */
export function useFlash(ms = 4000): [string, (message: string) => void] {
  const [message, setMessage] = useState('');
  const timer = useRef<number | undefined>(undefined);
  const flash = useCallback(
    (m: string) => {
      setMessage(m);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setMessage(''), ms);
    },
    [ms]
  );
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return [message, flash];
}
