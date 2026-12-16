/**
 * Ideas: a quick list of things worth keeping before they're tasks. Shared
 * by the API (limits) and the Ideas page (timestamps, search).
 */

export const IDEA_TITLE_MAX = 200;
export const IDEA_DESCRIPTION_MAX = 10_000;

export type Idea = { id: string; title: string; description: string; createdAt: string; updatedAt: string };

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(key: string, make: () => Intl.DateTimeFormat) {
  let f = fmtCache.get(key);
  if (!f) { f = make(); fmtCache.set(key, f); }
  return f;
}
const dayKey = (d: Date, tz: string) =>
  fmt(`ymd:${tz}`, () => new Intl.DateTimeFormat('en-CA', { timeZone: tz })).format(d);
const clock = (d: Date, tz: string) =>
  fmt(`hm:${tz}`, () => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })).format(d);

/**
 * When an idea was caught, short enough for a list row: "Today, 09:14",
 * "Yesterday, 18:02", "Mon 14 Dec, 11:30" within the week, "3 Nov, 10:00"
 * this year, "3 Nov 2025, 10:00" before that. In the owner's time zone.
 */
export function ideaTimestamp(at: string | Date, now: Date, tz: string): string {
  const d = new Date(at);
  const day = dayKey(d, tz);
  const today = dayKey(now, tz);
  const time = clock(d, tz);
  if (day === today) return `Today, ${time}`;
  const yesterday = dayKey(new Date(now.getTime() - 86_400_000), tz);
  if (day === yesterday) return `Yesterday, ${time}`;
  const daysAgo = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000;
  if (daysAgo > 0 && daysAgo < 7) {
    return `${fmt(`wdm:${tz}`, () => new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' })).format(d)}, ${time}`;
  }
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  const date = sameYear
    ? fmt(`dm:${tz}`, () => new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short' })).format(d)
    : fmt(`dmy:${tz}`, () => new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', year: 'numeric' })).format(d);
  return `${date}, ${time}`;
}

/** The full date and time, for the expanded idea and tooltips. */
export function ideaFullTimestamp(at: string | Date, tz: string): string {
  const d = new Date(at);
  const date = fmt(`full:${tz}`, () => new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })).format(d);
  return `${date} at ${clock(d, tz)}`;
}

/** Ideas whose title or description holds every word of the query. */
export function filterIdeas<T extends Pick<Idea, 'title' | 'description'>>(ideas: T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return ideas;
  return ideas.filter((i) => {
    const hay = `${i.title}\n${i.description}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
