/** Minimal RFC 5545 calendar for class sessions (times are the academy's local time, floating). */
export interface IcsEvent {
  uid: string;
  date: string; // YYYY-MM-DD
  start: string; // HH:MM[:SS]
  end?: string | null;
  summary: string;
  description?: string;
}

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const stamp = (date: string, time: string) => `${date.replace(/-/g, '')}T${time.replace(/:/g, '').padEnd(6, '0').slice(0, 6)}`;
const fold = (line: string) => {
  const out: string[] = [];
  let rest = line;
  while (rest.length > 74) {
    out.push(rest.slice(0, 74));
    rest = ' ' + rest.slice(74);
  }
  out.push(rest);
  return out.join('\r\n');
};

export function buildIcs(name: string, events: IcsEvent[], now = new Date()): string {
  const dtstamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Clevermate//Schedule//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${esc(name)}`];
  for (const e of events) {
    const end = e.end || (() => {
      const [h, m] = e.start.split(':').map(Number);
      const t = Math.min(h * 60 + m + 60, 23 * 60 + 59);
      return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}:00`;
    })();
    lines.push(
      'BEGIN:VEVENT',
      `UID:${esc(e.uid)}@clevermate.invalid`,
      `DTSTAMP:${dtstamp}`,
      `DTSTART:${stamp(e.date, e.start)}`,
      `DTEND:${stamp(e.date, end)}`,
      fold(`SUMMARY:${esc(e.summary)}`),
      ...(e.description ? [fold(`DESCRIPTION:${esc(e.description)}`)] : []),
      'END:VEVENT'
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}
