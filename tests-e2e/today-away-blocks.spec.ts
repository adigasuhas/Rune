import { test, expect, Page } from '@playwright/test';

/**
 * Breaks and brain drain show on Today's planner as citron stripes with no
 * text - the kind and times are in the label and tooltip - and never as
 * calendar events.
 */
const created: string[] = [];
test.afterAll(async ({ request }) => {
  for (const id of created) await request.delete(`/api/activity-sessions/${id}`).catch(() => {});
});

const tz = async (page: Page) => ((await (await page.request.get('/api/settings')).json()).timezone as string) || 'UTC';
const hhmm = (d: Date, timeZone: string) => new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
const ymd = (d: Date, timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

test('a break on today shows as a striped, wordless block on the planner', async ({ page }) => {
  const zone = await tz(page);
  // A 25-minute break that ended a while ago, today, clear of any other
  // session (overlaps are refused, so try a few slots).
  let made: { id: string; start: Date; end: Date } | null = null;
  for (const hoursAgo of [1.5, 3, 4.5, 6]) {
    const end = new Date(Math.floor((Date.now() - hoursAgo * 3_600_000) / 60_000) * 60_000);
    const start = new Date(end.getTime() - 25 * 60_000);
    if (ymd(start, zone) !== ymd(new Date(), zone)) break;
    const res = await page.request.post('/api/activity-sessions', { data: { kind: 'BREAK', start: start.toISOString(), end: end.toISOString() } });
    if (res.ok()) { made = { id: (await res.json()).id, start, end }; break; }
  }
  test.skip(!made, 'too early in the day for a finished break today');
  created.push(made!.id);

  await page.goto('/');
  const block = page.getByRole('img', { name: `Break, ${hhmm(made!.start, zone)} to ${hhmm(made!.end, zone)}` });
  await expect(block).toBeAttached({ timeout: 20_000 });
  await expect(block).toHaveAttribute('data-away-block', 'BREAK');
  await expect(block).toHaveAttribute('title', /^Break, /);
  expect((await block.innerText()).trim()).toBe(''); // nothing printed
  // Diagonal stripes in the away colour, which no project uses.
  const look = await block.evaluate((el) => ({ bg: getComputedStyle(el).backgroundImage, away: getComputedStyle(document.documentElement).getPropertyValue('--away').trim() }));
  expect(look.bg).toContain('repeating-linear-gradient');
  expect(look.away).toMatch(/^#[0-9a-f]{6}$/i);
  // 25 minutes tall on the 64px-an-hour grid, give or take the inset.
  const box = (await block.boundingBox())!;
  expect(box.height).toBeGreaterThan(24);
  expect(box.height).toBeLessThan(29);
  // Still not a calendar event.
  const events = await (await page.request.get('/api/calendar')).json();
  expect(events.some((e: { title: string }) => /break/i.test(e.title))).toBe(false);
});
