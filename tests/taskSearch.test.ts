import { describe, expect, it } from 'vitest';
import { dateQueryLabel, fullDayLabel, matchesDateQuery, parseDateQuery } from '@/lib/taskSearch';

const today = '2026-12-31';
const parse = (q: string) => parseDateQuery(q, today);

describe('parseDateQuery', () => {
  it('reads a full date however it is written', () => {
    const day = { year: 2026, month: 12, day: 16 };
    for (const q of [
      '16 Dec 2026', '16 december 2026', '16th December, 2026', 'Dec 16, 2026', 'December 16th 2026',
      'Wed 16 Dec 2026', 'Wednesday, December 16, 2026', '16-Dec-2026',
      '2026-12-16', '16/12/2026', '16.12.2026', '16/12/26', '12/16/2026', '  16  Dec  2026 ',
    ]) expect(parse(q), q).toEqual(day);
  });

  it('reads an ambiguous numeric date day first', () => {
    expect(parse('03/04/2026')).toEqual({ year: 2026, month: 4, day: 3 });
  });

  it('reads a day without a year, a month, and relative days across a year end', () => {
    expect(parse('16 Dec')).toEqual({ month: 12, day: 16 });
    expect(parse('Dec 2026')).toEqual({ year: 2026, month: 12 });
    expect(parse('today')).toEqual({ year: 2026, month: 12, day: 31 });
    expect(parse('Tomorrow')).toEqual({ year: 2027, month: 1, day: 1 });
    expect(parse('yesterday')).toEqual({ year: 2026, month: 12, day: 30 });
  });

  it('leaves ordinary words and impossible dates alone', () => {
    for (const q of ['', 'march', 'may', '16', '2026', 'Section 12', 'draft 3 figures', 'mark 16', '31 Feb 2026', '2026-13-01', '40/12/2026']) {
      expect(parse(q), q).toBeNull();
    }
  });
});

describe('matchesDateQuery', () => {
  it('matches the day, any year when none was typed, or the whole month', () => {
    expect(matchesDateQuery('2026-12-16', { year: 2026, month: 12, day: 16 })).toBe(true);
    expect(matchesDateQuery('2025-12-16', { year: 2026, month: 12, day: 16 })).toBe(false);
    expect(matchesDateQuery('2025-12-16', { month: 12, day: 16 })).toBe(true);
    expect(matchesDateQuery('2026-12-03', { year: 2026, month: 12 })).toBe(true);
    expect(matchesDateQuery('', { month: 12, day: 16 })).toBe(false);
  });
});

describe('labels', () => {
  it('spells the date out in full', () => {
    expect(fullDayLabel('2026-12-16')).toBe('Wed 16 Dec 2026');
    expect(dateQueryLabel({ year: 2026, month: 12, day: 16 })).toBe('Wed 16 Dec 2026');
    expect(dateQueryLabel({ month: 12, day: 16 })).toBe('16 December');
    expect(dateQueryLabel({ year: 2026, month: 12 })).toBe('December 2026');
  });
});
