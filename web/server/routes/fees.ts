/**
 * Fees (docs/features/04 A). Every route: staff + page lock "fees". The database refuses everything while
 * the Fees module is switched off (fees_require), and does all money math.
 */
import { HttpError, ok } from '../core/http';
import type { RouteDef } from '../core/router';
import { rpc } from '../core/supabase';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const uuid = (v: unknown, what = 'id') => {
  if (typeof v !== 'string' || !UUID.test(v)) throw new HttpError(400, `Invalid ${what}.`);
  return v;
};
const year = (v: unknown) => {
  const y = Number(v);
  if (!Number.isInteger(y) || y < 2000 || y > 2200) throw new HttpError(400, 'Invalid year.');
  return y;
};
const month = (v: unknown) => {
  const m = Number(v);
  if (!Number.isInteger(m) || m < 1 || m > 12) throw new HttpError(400, 'Invalid month.');
  return m;
};
const money = (v: unknown, allowNull = true): number | null => {
  if ((v === undefined || v === null || v === '') && allowNull) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw new HttpError(400, 'Enter an amount of 0 or more.');
  return Math.round(n * 100) / 100;
};
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) || null : null);

export const feeRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/fees/grid',
    auth: 'staff',
    page: 'fees',
    summary: 'Fee table January–December for a year',
    handler: async (ctx) => ok({ rows: await rpc('fees_year_grid', { p_actor: ctx.actor.id, p_year: year(ctx.query.get('year')) }) }),
  },
  {
    method: 'GET',
    path: '/api/fees/summary',
    auth: 'staff',
    page: 'fees',
    summary: 'Dashboard numbers (year, or one month)',
    handler: async (ctx) => {
      const m = ctx.query.get('month');
      return ok({ summary: await rpc('fees_summary', { p_actor: ctx.actor.id, p_year: year(ctx.query.get('year')), p_month: m ? month(m) : null }) });
    },
  },
  {
    method: 'POST',
    path: '/api/fees/payments',
    auth: 'staff',
    page: 'fees',
    summary: 'Mark a month paid (or add an instalment)',
    handler: async (ctx) => {
      const b = ctx.body || {};
      if (b.paid_on && !DATE.test(String(b.paid_on))) throw new HttpError(400, 'Invalid payment date.');
      const r = await rpc('fees_record_payment', {
        p_actor: ctx.actor.id, p_student: uuid(b.student_id, 'student'), p_year: year(b.year), p_month: month(b.month),
        p_amount: money(b.amount), p_paid_on: b.paid_on || null, p_remarks: text(b.remarks, 500), p_new_instalment: b.new_instalment === true,
      });
      return ok({ success: true, ...r }, 201);
    },
  },
  {
    method: 'PATCH',
    path: '/api/fees/payments/:id',
    auth: 'staff',
    page: 'fees',
    summary: 'Correct a payment (amount, date, remarks)',
    handler: async (ctx) => {
      const b = ctx.body || {};
      const fields: Record<string, string> = {};
      if ('amount' in b) fields.amount = String(money(b.amount, false));
      if ('paid_on' in b) {
        if (b.paid_on && !DATE.test(String(b.paid_on))) throw new HttpError(400, 'Invalid payment date.');
        fields.paid_on = b.paid_on || '';
      }
      if ('remarks' in b) fields.remarks = text(b.remarks, 500) || '';
      return ok({ success: true, ...(await rpc('fees_update_payment', { p_actor: ctx.actor.id, p_id: uuid(ctx.params.id, 'payment'), p_fields: fields })) });
    },
  },
  {
    method: 'POST',
    path: '/api/fees/payments/:id/void',
    auth: 'staff',
    page: 'fees',
    summary: 'Undo a payment (void with a reason; never deleted)',
    handler: async (ctx) => ok({ success: true, ...(await rpc('fees_void_payment', { p_actor: ctx.actor.id, p_id: uuid(ctx.params.id, 'payment'), p_reason: text(ctx.body?.reason, 500) })) }),
  },
  {
    method: 'POST',
    path: '/api/fees/plans',
    auth: 'staff',
    page: 'fees',
    summary: "Set a student's monthly fee from a month on (history kept)",
    handler: async (ctx) => {
      const b = ctx.body || {};
      const from = `${year(b.year)}-${String(month(b.month)).padStart(2, '0')}-01`;
      return ok({ success: true, ...(await rpc('fees_set_plan', { p_actor: ctx.actor.id, p_student: uuid(b.student_id, 'student'), p_fee: money(b.monthly_fee, false), p_from: from, p_note: text(b.note, 500) })) }, 201);
    },
  },
  {
    method: 'GET',
    path: '/api/fees/history',
    auth: 'staff',
    page: 'fees',
    summary: "A student's fee plans and payments",
    handler: async (ctx) => ok({ history: await rpc('fees_history', { p_actor: ctx.actor.id, p_student: uuid(ctx.query.get('student'), 'student') }) }),
  },
];
