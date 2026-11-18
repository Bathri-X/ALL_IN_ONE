/**
 * MKCA M0.02 — one month that every scheduling page follows. The month on screen is kept in the URL (?month=) and
 * remembered for this browser tab, so Schedule, Messages, Settings ("rebuild the month on screen") and the Students
 * page's "Re-run engine" all work on the same month.
 */
const KEY = 'cm_schedule_month';
const MONTH = /^\d{4}-\d{2}$/;

export function rememberedMonth(): string | null {
  try {
    const v = sessionStorage.getItem(KEY);
    return v && MONTH.test(v) ? v : null;
  } catch {
    return null;
  }
}

export function rememberMonth(month: string) {
  if (!MONTH.test(month)) return;
  try {
    sessionStorage.setItem(KEY, month);
  } catch {
    /* storage off: pages fall back to the current month */
  }
}

export function currentMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** The month on screen: the remembered one, else this month. */
export const screenMonth = () => rememberedMonth() || currentMonth();
