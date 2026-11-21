/**
 * MKCA M0.06 — runs started from other pages (Settings save, Excel upload, Students & coaches, Coach messages) build the
 * month on screen and show the outcome as a message. A published (locked) month is never rebuilt: the message says so
 * and changes reach it through the Action Center / Day Planner instead.
 */
import { toast } from '../../components/ui';
import { refreshLiveVersion } from '../../lib/useLiveVersion';
import { screenMonth } from '../../lib/scheduleMonth';
import { scheduling } from './engineApi';
import { monthLabel } from './shared';

/** What a run did (Fix round 1, 3.1: the page that started it reloads its list and can say it too). */
export type RebuildOutcome = 'built' | 'locked' | 'still_building' | 'failed';
let running: Promise<RebuildOutcome> | null = null;

export function rebuildMonth(month: string = screenMonth()): Promise<RebuildOutcome> {
  if (running) return running;
  const label = monthLabel(month);
  running = (async (): Promise<RebuildOutcome> => {
    try {
      let r = await scheduling.build(month);
      for (let i = 0; !r.done && i < 90; i++) {
        await new Promise((res) => setTimeout(res, 2000));
        r = await scheduling.buildStatus(r.task_id!, month, null);
      }
      refreshLiveVersion();
      if (!r.done) {
        toast.show(`${label} is still building — check Month plans in a minute.`, { tone: 'info' });
        return 'still_building';
      }
      if (r.protected) {
        toast.show(r.reason || `${label} is locked, so it was not rebuilt.`, { tone: 'info', timeout: 10_000 });
        return 'locked';
      }
      const s = r.summary || {};
      toast.show(`${label} is built: ${s.classes ?? 0} classes${s.students_short ? ` · ${s.students_short} need you` : ''}.`, {
        detail: 'Check the Action Center, then publish it on Month plans.',
      });
      return 'built';
    } catch (e: any) {
      if (e?.code === 'locked') {
        toast.show(`${label} is published, so it is locked and was not rebuilt. Changes reach it through the Action Center and the Day Planner.`, { tone: 'info', timeout: 10_000 });
        return 'locked';
      }
      toast.show(`Couldn't build ${label}: ${e?.message || 'unknown error'}`, { tone: 'danger' });
      return 'failed';
    } finally {
      running = null;
    }
  })();
  return running;
}
