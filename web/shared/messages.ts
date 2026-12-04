/**
 * WhatsApp coach-schedule text (the earlier scheduler's Output 1 format), built once from the engine's structured classes so the markers
 * (C · Changed · 🏆) and the name formatter apply on screen, in copy and in dispatch.
 */
import { displayCoachName } from './names';

export interface MessageClass {
  date: string;
  time_slot: string;
  coach_name: string;
  is_tournament?: boolean;
  exception_metadata?: { subtype?: string } | null;
  is_compensation?: boolean;
  /** features/05: students making up a class here (C). */
  compensation_for?: Record<string, unknown> | null;
  tournament?: { label?: string } | null;
}

export interface DayMessage {
  date: string;
  heading: string;
  slots: { time: string; coaches: string[]; markers: string[] }[];
  text: (hideMarkers: boolean) => string;
}

const slotMinutes = (slot: string) => {
  const m = /(\d{1,2}):(\d{2})\s*(AM|PM)/i.exec(slot);
  if (!m) return 0;
  return (Number(m[1]) % 12 + (m[3].toUpperCase() === 'PM' ? 12 : 0)) * 60 + Number(m[2]);
};
const start = (slot: string) => slot.split(/[–-]/)[0].trim();

export function markerOf(c: MessageClass): string[] {
  const out: string[] = [];
  if (c.is_tournament || c.tournament) out.push('🏆');
  // C = a real compensation class (features/05); the earlier scheduler's is_compensation marks every exception, so it means "Changed"
  if (c.exception_metadata?.subtype === 'compensation' || Object.keys(c.compensation_for || {}).length) out.push('C');
  else if (c.exception_metadata) out.push('Changed');
  return out;
}

export function buildDayMessages(classes: MessageClass[], opts: { changedOnly?: boolean } = {}): DayMessage[] {
  const days = new Map<string, MessageClass[]>();
  for (const c of classes) {
    if (opts.changedOnly && !c.exception_metadata) continue;
    days.set(c.date, [...(days.get(c.date) || []), c]);
  }
  return [...days.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, list]) => {
      const bySlot = new Map<string, MessageClass[]>();
      list.forEach((c) => bySlot.set(start(c.time_slot), [...(bySlot.get(start(c.time_slot)) || []), c]));
      const slots = [...bySlot.entries()]
        .sort(([a], [b]) => slotMinutes(a) - slotMinutes(b))
        .map(([time, cs]) => ({
          time,
          coaches: [...new Set(cs.map((c) => displayCoachName(c.coach_name)))],
          markers: [...new Set(cs.flatMap(markerOf))],
        }));
      const heading = new Date(`${date}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      return {
        date,
        heading,
        slots,
        text: (hideMarkers: boolean) =>
          [`📅 *${heading}*`, '---------------------------------', ...slots.map((s) => `• *${s.time}*: ${s.coaches.join(', ')}${hideMarkers || !s.markers.length ? '' : ` (${s.markers.join(', ')})`}`)].join('\n'),
      };
    });
}

export const allDaysText = (days: DayMessage[], hideMarkers: boolean) => days.map((d) => d.text(hideMarkers)).join('\n\n');
