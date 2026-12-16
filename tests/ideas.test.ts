import { describe, expect, it } from 'vitest';
import { filterIdeas, ideaFullTimestamp, ideaTimestamp } from '@/lib/ideas';

// Wednesday 16 December 2026, 12:20 in London.
const now = new Date('2026-12-16T12:20:00Z');
const tz = 'Europe/London';

describe('ideaTimestamp', () => {
  it('names today and yesterday, with the 24-hour time', () => {
    expect(ideaTimestamp('2026-12-16T09:14:00Z', now, tz)).toBe('Today, 09:14');
    expect(ideaTimestamp('2026-12-15T18:02:00Z', now, tz)).toBe('Yesterday, 18:02');
  });

  it('gives the weekday within the week, the date this year, and the year before that', () => {
    expect(ideaTimestamp('2026-12-14T11:30:00Z', now, tz)).toBe('Mon 14 Dec, 11:30');
    expect(ideaTimestamp('2026-11-03T10:00:00Z', now, tz)).toBe('3 Nov, 10:00');
    expect(ideaTimestamp('2025-11-03T10:00:00Z', now, tz)).toBe('3 Nov 2025, 10:00');
  });

  it('reads the day in the owner’s time zone, not UTC', () => {
    // 23:30 UTC on the 15th is already the 16th in Tokyo.
    const tokyoNow = new Date('2026-12-16T03:00:00Z');
    expect(ideaTimestamp('2026-12-15T23:30:00Z', tokyoNow, 'Asia/Tokyo')).toBe('Today, 08:30');
  });

  it('writes midnight as 00, never 24', () => {
    expect(ideaTimestamp('2026-12-16T00:05:00Z', now, tz)).toBe('Today, 00:05');
  });
});

describe('ideaFullTimestamp', () => {
  it('spells out the date and time', () => {
    expect(ideaFullTimestamp('2026-12-16T12:20:00Z', tz)).toBe('Wednesday, 16 December 2026 at 12:20');
  });
});

describe('filterIdeas', () => {
  const ideas = [
    { title: 'Strain-tuned phonons in SrTiO3', description: '' },
    { title: 'Reading group', description: 'Start with the disorder classification survey' },
  ];

  it('matches every word, in the title or the description, ignoring case', () => {
    expect(filterIdeas(ideas, 'phonons srtio3')).toEqual([ideas[0]]);
    expect(filterIdeas(ideas, 'DISORDER')).toEqual([ideas[1]]);
    expect(filterIdeas(ideas, 'phonons disorder')).toEqual([]);
  });

  it('returns everything for an empty query', () => {
    expect(filterIdeas(ideas, '  ')).toEqual(ideas);
  });
});
