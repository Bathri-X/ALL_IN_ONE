/**
 * Owner Q90: repairs that only add classes and move nobody apply by themselves (a new student placed, a returning
 * student's old time). Run by the background worker after the re-sync queue (Netlify `resync-background`, the local
 * server) and by Schedule → Changes / the Action Center when they open. For each recent qualifying change (server/lib/
 * autoRepair.ts) the engine works the repair out; a safe one is applied as a change set in the name of the Admin who made
 * the change (audited, "auto" in the audit row, Undo on Schedule → Changes); anything else stays a proposal for the Admin.
 * Never throws for one event: the next one is tried.
 */
import type { Actor, Role } from './actor';
import { getAdmin } from './supabase';
import { applyChangeSet } from './changeSets';
import { queueResync } from './resync';
import { AUTO_MAX_AGE_HOURS, AUTO_TYPES, pickAutoRepairs } from '../lib/autoRepair';

export async function runSafeRepairs(opts: { budgetMs: number; max: number }) {
  const started = Date.now();
  const admin = getAdmin();
  const since = new Date(Date.now() - AUTO_MAX_AGE_HOURS * 3_600_000).toISOString();
  const { data: evs, error } = await admin.from('engine_events').select('id, type, actor_id, occurred_at')
    .in('type', AUTO_TYPES as unknown as string[]).gte('occurred_at', since).order('occurred_at').limit(100);
  if (error) throw new Error('Could not read the change log.');
  const ids = (evs || []).map((e: any) => e.id);
  if (!ids.length) return { applied: [], proposed: [], failed: [] };
  const [{ data: reps }, { data: people }] = await Promise.all([
    admin.from('engine_event_repairs').select('event_id').in('event_id', ids),
    admin.from('profiles').select('id, role, username, full_name').in('id', [...new Set((evs || []).map((e: any) => e.actor_id).filter(Boolean))]),
  ]);
  const actors = new Map((people || []).map((p: any) => [p.id, p]));
  const todo = pickAutoRepairs(evs as any[], new Set((reps || []).map((r: any) => r.event_id)), actors as any, new Date(), opts.max);
  const out = { applied: [] as string[], proposed: [] as string[], failed: [] as { id: string; error: string }[] };
  const { suggestRepair } = await import('../routes/engineEvents');
  for (const e of todo) {
    if (Date.now() - started > opts.budgetMs) break;
    const p: any = actors.get(e.actor_id as string);
    const actor: Actor = { id: p.id, role: p.role as Role, username: p.username || 'admin', fullName: p.full_name || '', email: '', isCoach: false, canApprove: false };
    try {
      const r = await suggestRepair(actor, e.id, null, { auto: true });
      if (r.change_set_id && r.repair.safe) {
        await applyChangeSet(actor, r.change_set_id, async (months) => { await queueResync(months, 'Repair applied by itself (Q90)'); });
        out.applied.push(e.id);
      } else if (r.change_set_id) {
        out.proposed.push(e.id);
      }
    } catch (err: any) {
      out.failed.push({ id: e.id, error: String(err?.message || err).slice(0, 200) });
    }
  }
  return out;
}
