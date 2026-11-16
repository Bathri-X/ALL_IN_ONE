/** Coaches (with the engine's scheduling name and levels) and academy start times for the schedule forms. */
import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { useAcademyConfig } from '../academy/api';
import { clock12, startTimes } from '../../../shared/academyConfig';

export interface CoachOption {
  profile_id: string;
  full_name: string;
  engine_key: string;
  name_keep_exact: boolean;
  active: boolean;
  levels: { level: number; rank: number }[];
}

let cache: CoachOption[] | null = null;

export function useCoaches() {
  const [coaches, setCoaches] = useState<CoachOption[]>(cache || []);
  useEffect(() => {
    if (cache) return;
    apiFetch<{ coaches: CoachOption[] }>('/api/coaches/scheduling')
      .then((r) => {
        cache = r.coaches;
        setCoaches(r.coaches);
      })
      .catch(() => undefined);
  }, []);
  return coaches;
}
export const resetCoachCache = () => {
  cache = null;
};

/** "Level 3" → 3 */
export const levelNumber = (name: string | null | undefined) => {
  const m = /(\d+)\s*$/.exec(String(name || ''));
  return m ? Number(m[1]) : null;
};

/** Start times offered on a date: the academy's hours (and the morning window when on), as engine labels ("06:00 PM"). */
export function useStartTimes(date: string) {
  const { config } = useAcademyConfig();
  if (!config || !date) return [] as { label: string; value: string }[];
  const weekday = (new Date(`${date}T12:00:00`).getDay() + 6) % 7;
  return startTimes(config, weekday, true).map((t) => ({ value: t, label: clock12(t).replace(/^(\d):/, '0$1:') }));
}
