import React, { useEffect, useRef, useState } from 'react';

/**
 * Cloudflare Turnstile ("verify you're human") widget.
 *
 * Supabase Auth checks the token on every password sign-in once CAPTCHA protection is enabled
 * in the Supabase dashboard, so the check can't be skipped by calling Supabase directly.
 * The widget only appears when VITE_TURNSTILE_SITE_KEY is set (the site key is public).
 * Tokens are single-use: bump `resetSignal` after every sign-in attempt to get a fresh one.
 */

declare global {
  interface Window {
    turnstile?: {
      render: (el: HTMLElement, opts: Record<string, unknown>) => string;
      reset: (id: string) => void;
      remove: (id: string) => void;
    };
  }
}

export const TURNSTILE_SITE_KEY: string = (import.meta.env.VITE_TURNSTILE_SITE_KEY || '').trim();

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const LOAD_TIMEOUT_MS = 20_000;
let scriptPromise: Promise<void> | null = null;

function loadTurnstile(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  if (!scriptPromise) {
    scriptPromise = new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = SCRIPT_SRC;
      s.async = true;
      const fail = () => {
        scriptPromise = null; // allow a retry
        s.remove();
        reject(new Error('Turnstile failed to load'));
      };
      const timer = window.setTimeout(fail, LOAD_TIMEOUT_MS);
      s.onload = () => {
        window.clearTimeout(timer);
        if (window.turnstile) resolve();
        else fail();
      };
      s.onerror = () => {
        window.clearTimeout(timer);
        fail();
      };
      document.head.appendChild(s);
    });
  }
  return scriptPromise;
}

type Problem = '' | 'load' | 'error' | 'unsupported';

const PROBLEM_TEXT: Record<Exclude<Problem, ''>, string> = {
  load: 'The “verify you’re human” check could not load. Check your internet connection. If you use an ad-blocker or a privacy browser (e.g. Brave), allow challenges.cloudflare.com for this site.',
  error: 'The “verify you’re human” check did not finish. Please try again.',
  unsupported: 'This browser is too old for the “verify you’re human” check. Please update it or open the link in Chrome, Safari, Edge or Firefox.',
};

export const Turnstile: React.FC<{ onToken: (token: string) => void; resetSignal?: number; action?: string }> = ({
  onToken,
  resetSignal = 0,
  action = 'login',
}) => {
  const box = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const tokenCb = useRef(onToken);
  tokenCb.current = onToken;
  const [problem, setProblem] = useState<Problem>('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setProblem('');
    loadTurnstile()
      .then(() => {
        if (cancelled || !box.current || !window.turnstile) return;
        // The full-size widget needs 300px; use the compact one on narrow phones.
        const size = box.current.clientWidth >= 300 ? 'flexible' : 'compact';
        widgetId.current = window.turnstile.render(box.current, {
          sitekey: TURNSTILE_SITE_KEY,
          action,
          theme: 'light',
          size,
          language: 'auto',
          callback: (token: string) => {
            setProblem('');
            tokenCb.current(token);
          },
          'expired-callback': () => tokenCb.current(''),
          'timeout-callback': () => {
            tokenCb.current('');
            setProblem('error');
          },
          'error-callback': () => {
            tokenCb.current('');
            setProblem('error');
            return true; // handled here; Turnstile keeps retrying on its own as well
          },
          'unsupported-callback': () => setProblem('unsupported'),
          'refresh-expired': 'auto',
          'refresh-timeout': 'auto',
          retry: 'auto',
        });
      })
      .catch(() => {
        if (!cancelled) setProblem('load');
      });
    return () => {
      cancelled = true;
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [action, attempt]);

  useEffect(() => {
    if (!resetSignal || !widgetId.current || !window.turnstile) return;
    tokenCb.current('');
    window.turnstile.reset(widgetId.current);
  }, [resetSignal]);

  return (
    <div>
      <div ref={box} id="turnstile-widget" className="min-h-[65px] w-full" />
      {problem && (
        <div className="mt-1 text-[0.6875rem] text-red-600 space-y-1">
          <p>{PROBLEM_TEXT[problem]}</p>
          {problem !== 'unsupported' && (
            <button
              type="button"
              onClick={() => {
                tokenCb.current('');
                setAttempt((n) => n + 1);
              }}
              className="underline font-semibold text-blue-700"
            >
              Try again
            </button>
          )}
        </div>
      )}
    </div>
  );
};
