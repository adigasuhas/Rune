import { describe, it, expect } from 'vitest';
import { awayBlocksForDay, columnPlacement, layoutDayEvents, EVENT_GAP_PX, MIN_EVENT_PX, TOP_INSET_PX } from '@/lib/dayTimeline';

const H = 64; // px per hour, as on Today's planner
const at = (h: number, m = 0) => h * 60 + m;
const bottom = (b: { top: number; height: number }) => b.top + b.height;

describe('Today planner layout', () => {
  it('leaves a clear gap between an event ending at 12:00 and one starting at 12:00', () => {
    const [a, b] = layoutDayEvents([
      { id: 'a', startMins: at(11), endMins: at(12) },
      { id: 'b', startMins: at(12), endMins: at(13) },
    ], H);
    expect(b.top - bottom(a)).toBe(EVENT_GAP_PX);
    expect(a.columns).toBe(1);
    expect(b.columns).toBe(1);
    expect(a.overlaps || b.overlaps).toBe(false);
  });

  it('keeps the gap for half-hour events, which used to touch', () => {
    const [a, b] = layoutDayEvents([
      { id: 'a', startMins: at(11, 30), endMins: at(12) },
      { id: 'b', startMins: at(12), endMins: at(12, 30) },
    ], H);
    expect(b.top - bottom(a)).toBe(EVENT_GAP_PX);
    expect(a.columns).toBe(1);
  });

  it('starts every block on its start-time line', () => {
    const [a, b] = layoutDayEvents([
      { id: 'a', startMins: at(9), endMins: at(9, 30) },
      { id: 'b', startMins: at(9, 30), endMins: at(10, 15) },
    ], H);
    expect(a.top).toBe(9 * H + TOP_INSET_PX);
    expect(b.top).toBe(9.5 * H + TOP_INSET_PX);
  });

  it('keeps a 15-minute event full width, in line with the rest', () => {
    const blocks = layoutDayEvents([
      { id: 'a', startMins: at(12), endMins: at(13) },
      { id: 'b', startMins: at(13), endMins: at(13, 15) },
      { id: 'c', startMins: at(13, 15), endMins: at(14) },
    ], H);
    for (const b of blocks) expect(b).toMatchObject({ column: 0, columns: 1, overlaps: false });
    const [, b, c] = blocks;
    expect(b.height).toBe(H / 4 - EVENT_GAP_PX);
    expect(c.top - bottom(b)).toBe(EVENT_GAP_PX);
  });

  it('keeps an event shorter than 15 minutes full width, nudging the next one down', () => {
    // 10:20–10:30 then 10:30–10:50, as on a real planner.
    const [a, b] = layoutDayEvents([
      { id: 'a', startMins: at(10, 20), endMins: at(10, 30) },
      { id: 'b', startMins: at(10, 30), endMins: at(10, 50) },
    ], H);
    expect(a).toMatchObject({ column: 0, columns: 1, height: MIN_EVENT_PX, overlaps: false });
    expect(b).toMatchObject({ column: 0, columns: 1, overlaps: false });
    // A clear gap under the short one, and the next one still ends on its line.
    expect(b.top - bottom(a)).toBeCloseTo(EVENT_GAP_PX);
    expect(bottom(b)).toBeCloseTo((at(10, 50) / 60) * H + TOP_INSET_PX - EVENT_GAP_PX);
    expect(b.height).toBeGreaterThanOrEqual(MIN_EVENT_PX - 1e-6);
  });

  it('moves only the next block, never the ones after it', () => {
    const [, b, c] = layoutDayEvents([
      { id: 'a', startMins: at(13), endMins: at(13, 10) },
      { id: 'b', startMins: at(13, 10), endMins: at(13, 45) },
      { id: 'c', startMins: at(13, 45), endMins: at(14, 30) },
    ], H);
    expect(c.top).toBeCloseTo((at(13, 45) / 60) * H + TOP_INSET_PX);
    expect(c.top - bottom(b)).toBeCloseTo(EVENT_GAP_PX);
  });

  it('puts a short event beside the next one when that one is too short to give up room', () => {
    const [a, b] = layoutDayEvents([
      { id: 'a', startMins: at(13), endMins: at(13, 10) },
      { id: 'b', startMins: at(13, 10), endMins: at(13, 25) },
    ], H);
    expect(a.height).toBe(MIN_EVENT_PX);
    expect([a.column, b.column].sort()).toEqual([0, 1]);
    expect(a.columns).toBe(2);
    // Side by side for room, but their times don't clash.
    expect(a.overlaps || b.overlaps).toBe(false);
  });

  it('flags events whose times really overlap', () => {
    const blocks = layoutDayEvents([
      { id: 'a', startMins: at(9), endMins: at(10) },
      { id: 'b', startMins: at(9, 30), endMins: at(10, 30) },
      { id: 'c', startMins: at(11), endMins: at(12) },
    ], H);
    const byId = Object.fromEntries(blocks.map((b) => [b.id, b]));
    expect(byId.a.overlaps && byId.b.overlaps).toBe(true);
    expect(byId.a.column).not.toBe(byId.b.column);
    expect(byId.c).toMatchObject({ overlaps: false, columns: 1, column: 0 });
  });

  it('never draws a block over another in the same column', () => {
    const items = [
      { id: '1', startMins: at(8), endMins: at(8, 10) },
      { id: '2', startMins: at(8, 10), endMins: at(8, 20) },
      { id: '3', startMins: at(8, 20), endMins: at(9) },
      { id: '4', startMins: at(9), endMins: at(10) },
      { id: '5', startMins: at(9, 45), endMins: at(10, 15) },
    ];
    const blocks = layoutDayEvents(items, H);
    for (const a of blocks) for (const b of blocks) {
      if (a.id >= b.id || a.column !== b.column) continue;
      const apart = bottom(a) + EVENT_GAP_PX <= b.top + 1e-9 || bottom(b) + EVENT_GAP_PX <= a.top + 1e-9;
      expect(apart, `${a.id} and ${b.id}`).toBe(true);
    }
  });

  it('spaces side-by-side columns apart', () => {
    expect(columnPlacement(0, 1)).toEqual({ left: 'calc(0% + 0px)', width: 'calc(100% - 0px)' });
    expect(columnPlacement(0, 2)).toEqual({ left: 'calc(0% + 0px)', width: `calc(50% - ${EVENT_GAP_PX / 2}px)` });
    expect(columnPlacement(1, 2)).toEqual({ left: `calc(50% + ${EVENT_GAP_PX / 2}px)`, width: `calc(50% - ${EVENT_GAP_PX / 2}px)` });
  });
});

describe('awayBlocksForDay', () => {
  // A UTC day, so wall-clock minutes are plain UTC minutes.
  const dayStart = new Date('2026-12-04T00:00:00Z');
  const dayEnd = new Date('2026-12-05T00:00:00Z');
  const minutesOf = (d: Date) => (d.getUTCHours() || 24) * 60 + d.getUTCMinutes(); // writes midnight as 24, like en-US h23-less output
  const at = (hhmm: string, day = '2026-12-04') => new Date(`${day}T${hhmm}:00Z`);
  const span = (id: string, a: Date, b: Date, kind: 'BREAK' | 'BRAIN_DRAIN' = 'BREAK', running = false) => ({ id, kind, start: a, end: b, running });

  it('places each session on the day, in order', () => {
    const blocks = awayBlocksForDay([span('b', at('15:00'), at('15:20'), 'BRAIN_DRAIN'), span('a', at('11:30'), at('11:45'))], dayStart, dayEnd, minutesOf);
    expect(blocks.map((b) => [b.id, b.kind, b.startMins, b.endMins])).toEqual([['a', 'BREAK', 690, 705], ['b', 'BRAIN_DRAIN', 900, 920]]);
  });

  it('clips sessions that cross midnight to the day shown', () => {
    const late = span('x', at('23:40', '2026-12-03'), at('00:20'));
    const night = span('y', at('23:50'), at('00:15', '2026-12-05'));
    expect(awayBlocksForDay([late, night], dayStart, dayEnd, minutesOf).map((b) => [b.startMins, b.endMins])).toEqual([[0, 20], [1430, 1440]]);
  });

  it('reads a start just after midnight as the top of the day, not 24:xx', () => {
    expect(awayBlocksForDay([span('m', at('00:10'), at('00:30'))], dayStart, dayEnd, minutesOf)[0]).toMatchObject({ startMins: 10, endMins: 30 });
  });

  it('leaves out other days and slivers under a minute', () => {
    const blocks = awayBlocksForDay([
      span('other', at('10:00', '2026-12-03'), at('10:30', '2026-12-03')),
      span('sliver', at('10:00'), new Date(at('10:00').getTime() + 20_000)),
    ], dayStart, dayEnd, minutesOf);
    expect(blocks).toEqual([]);
  });

  it('marks a running session', () => {
    expect(awayBlocksForDay([span('r', at('09:00'), at('09:25'), 'BREAK', true)], dayStart, dayEnd, minutesOf)[0].running).toBe(true);
  });
});

describe('the away colour', () => {
  it('is a hue no project colour uses', async () => {
    const fs = await import('node:fs');
    const { PROJECT_COLORS } = await import('@/lib/colors');
    const css = fs.readFileSync('src/app/globals.css', 'utf8');
    const aways = [...css.matchAll(/--away:\s*(#[0-9a-f]{6})/gi)].map((m) => m[1]);
    expect(aways).toHaveLength(2); // light and dark
    const hsl = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
      const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
      const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
      const h = d === 0 ? 0 : max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
      return { h: (h + 360) % 360, s };
    };
    for (const away of aways) {
      expect(PROJECT_COLORS.map((c) => c.value.toLowerCase())).not.toContain(away.toLowerCase());
      for (const c of PROJECT_COLORS) {
        const p = hsl(c.value);
        if (p.s < 0.2) continue; // greys
        const dh = Math.abs(hsl(away).h - p.h);
        expect(Math.min(dh, 360 - dh), `${away} vs ${c.name}`).toBeGreaterThanOrEqual(15);
      }
    }
  });
});
