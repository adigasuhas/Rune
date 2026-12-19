/**
 * Finding a task by its name or its date, from the one search box on Tasks.
 * A query that reads as a date ("16 Dec 2026", "Dec 16, 2026", "2026-12-16",
 * "16/12/2026", "tomorrow") matches the tasks scheduled then; any query also
 * matches the words of a task's name and notes.
 */

/** A date as typed. Without a year it means that day in any year; without a day, the whole month. */
export interface DateQuery {
  year?: number;
  month: number;
  day?: number;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const WEEKDAY = /^(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+(?=\S*\d|[a-z]+\s+\d)/;

function monthNumber(word: string): number | null {
  if (word === 'sept') return 9;
  if (word.length < 3) return null;
  const i = MONTHS.findIndex((m) => m === word || m.slice(0, 3) === word);
  return i < 0 ? null : i + 1;
}

const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

/** The date if it exists on a calendar (no 31 February), else null. */
function real(d: DateQuery): DateQuery | null {
  if (d.month < 1 || d.month > 12) return null;
  if (d.day === undefined) return d;
  // Without a year, 29 February is allowed: some years have it.
  const last = new Date(Date.UTC(d.year ?? 2024, d.month, 0)).getUTCDate();
  return d.day >= 1 && d.day <= last ? d : null;
}

const fromKey = (key: string): DateQuery => {
  const [year, month, day] = key.split('-').map(Number);
  return { year, month, day };
};

/** The date a query names, or null when it's just words. `todayKey` is the account's YYYY-MM-DD. */
export function parseDateQuery(query: string, todayKey: string): DateQuery | null {
  const q = query.toLowerCase().replace(/,/g, ' ').replace(/\s+/g, ' ').trim().replace(WEEKDAY, '');

  const offset = q === 'today' ? 0 : q === 'tomorrow' ? 1 : q === 'yesterday' ? -1 : null;
  if (offset !== null) {
    const d = new Date(`${todayKey}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + offset);
    return fromKey(d.toISOString().slice(0, 10));
  }

  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(q);
  if (m) return real({ year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) });

  // Day first; month first only when that's the one reading that works (12/16/2026).
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})$/.exec(q);
  if (m) {
    const [a, b, year] = [Number(m[1]), Number(m[2]), fullYear(m[3])];
    return real({ year, month: b, day: a }) ?? real({ year, month: a, day: b });
  }

  // "16 Dec 2026", "16th December", "16-Dec-2026"
  m = /^(\d{1,2})(?:st|nd|rd|th)?[ -]?([a-z]+)\.?(?:[ -](\d{4}))?$/.exec(q);
  if (m) {
    const month = monthNumber(m[2]);
    return month ? real({ month, day: Number(m[1]), ...(m[3] ? { year: Number(m[3]) } : {}) }) : null;
  }

  // "Dec 16 2026", "December 16th", and "Dec 2026" for the month
  m = /^([a-z]+)\.? (\d{4})$/.exec(q);
  if (m) {
    const month = monthNumber(m[1]);
    return month ? { month, year: Number(m[2]) } : null;
  }
  m = /^([a-z]+)\.? (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}))?$/.exec(q);
  if (m) {
    const month = monthNumber(m[1]);
    return month ? real({ month, day: Number(m[2]), ...(m[3] ? { year: Number(m[3]) } : {}) }) : null;
  }
  return null;
}

/** Whether a scheduled day (YYYY-MM-DD) is the one, or in the month, the query names. */
export function matchesDateQuery(dayKey: string, date: DateQuery): boolean {
  if (!dayKey) return false;
  const d = fromKey(dayKey);
  return d.month === date.month
    && (date.day === undefined || d.day === date.day)
    && (date.year === undefined || d.year === date.year);
}

/** "Wed 16 Dec 2026" for a YYYY-MM-DD day. */
export function fullDayLabel(dayKey: string): string {
  const d = new Date(`${dayKey}T12:00:00Z`);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace(/,/g, '');
}

/** How a typed date was understood: "Wed 16 Dec 2026", "16 December", "December 2026". */
export function dateQueryLabel(date: DateQuery): string {
  const month = MONTHS[date.month - 1].replace(/^./, (c) => c.toUpperCase());
  if (date.day === undefined) return `${month} ${date.year}`;
  if (date.year === undefined) return `${date.day} ${month}`;
  const pad = (n: number) => String(n).padStart(2, '0');
  return fullDayLabel(`${String(date.year).padStart(4, '0')}-${pad(date.month)}-${pad(date.day)}`);
}
