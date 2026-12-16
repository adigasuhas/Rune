/**
 * Where each event sits on Today's planner.
 *
 * Every block's top edge sits just under its start-time line, so blocks
 * line up with the hour grid and with each other. The block stops
 * EVENT_GAP_PX short of its end time, so one that ends at 12:00 and the next
 * that starts at 12:00 have a clear gap between them.
 *
 * At 64px an hour a 15-minute event still fits one line of text, so only
 * events shorter than that are drawn taller than their time. If that extra
 * height would reach into the next event, the next one starts a few pixels
 * lower (its bottom stays on its end time), so both stay full width, one under
 * the other. Only if the next event is too short to give up that room do the
 * two go side by side instead of one covering the other.
 *
 * `overlaps` only means the times really overlap; side-by-side placement
 * for a short block alone isn't flagged as a clash.
 */

/** The space between blocks that meet in time, and between side-by-side columns. */
export const EVENT_GAP_PX = 4;
/** How far a block's top sits below its start-time line, clear of the grid line. */
export const TOP_INSET_PX = 1;
/** The smallest a block is drawn: one line of small text (a 15-minute event). */
export const MIN_EVENT_PX = 12;

export interface TimelineItem {
  id: string;
  /** Minutes from the start of the day. */
  startMins: number;
  endMins: number;
}

export interface TimelineBlock extends TimelineItem {
  top: number;
  height: number;
  column: number;
  columns: number;
  overlaps: boolean;
}

export function layoutDayEvents(items: TimelineItem[], hourHeight: number): TimelineBlock[] {
  const minSpanMins = ((MIN_EVENT_PX + EVENT_GAP_PX) / hourHeight) * 60;
  const pxOf = (mins: number) => (mins / 60) * hourHeight;
  const sorted = items
    .map((it) => ({ ...it, drawnEnd: Math.max(it.endMins, it.startMins + minSpanMins), nudge: 0 }))
    .sort((a, b) => a.startMins - b.startMins || b.endMins - b.startMins - (a.endMins - a.startMins) || a.id.localeCompare(b.id));

  // A short block whose drawn height reaches into the one block after it
  // (which starts once it ends): move that block's top down instead of
  // setting the two side by side, if it can give up the room and still hold
  // a line. Its bottom stays put, so nothing further down moves.
  for (let i = 0; i < sorted.length; i++) {
    const short = sorted[i];
    if (short.drawnEnd <= short.endMins) continue;
    const reached = sorted.filter((o) => o !== short && o.startMins < short.drawnEnd && o.drawnEnd > short.startMins);
    if (reached.length !== 1) continue;
    const next = reached[0];
    if (next.startMins < short.endMins || next.nudge > 0) continue;
    // Nothing else may reach the next block's top.
    if (sorted.some((o) => o !== short && o !== next && o.startMins < next.startMins && o.drawnEnd > next.startMins)) continue;
    const nudge = MIN_EVENT_PX + EVENT_GAP_PX - pxOf(next.startMins - short.startMins);
    if (pxOf(next.endMins - next.startMins) - EVENT_GAP_PX - nudge < MIN_EVENT_PX - 1e-6) continue;
    next.nudge = nudge;
    short.drawnEnd = next.startMins;
  }

  // Clusters: runs of blocks whose drawn extents chain together.
  const clusters: (typeof sorted)[] = [];
  let current: typeof sorted = [];
  let clusterEnd = -Infinity;
  for (const item of sorted) {
    if (item.startMins >= clusterEnd) {
      if (current.length) clusters.push(current);
      current = [item];
      clusterEnd = item.drawnEnd;
    } else {
      current.push(item);
      clusterEnd = Math.max(clusterEnd, item.drawnEnd);
    }
  }
  if (current.length) clusters.push(current);

  const out: TimelineBlock[] = [];
  for (const cluster of clusters) {
    const columns: (typeof sorted)[] = [];
    const columnOf = new Map<string, number>();
    for (const item of cluster) {
      let c = 0;
      while (columns[c]?.some((o) => item.startMins < o.drawnEnd && item.drawnEnd > o.startMins)) c++;
      (columns[c] ??= []).push(item);
      columnOf.set(item.id, c);
    }
    for (const item of cluster) {
      const pxHeight = pxOf(item.endMins - item.startMins);
      out.push({
        id: item.id,
        startMins: item.startMins,
        endMins: item.endMins,
        top: pxOf(item.startMins) + TOP_INSET_PX + item.nudge,
        height: Math.max(pxHeight - EVENT_GAP_PX, MIN_EVENT_PX) - item.nudge,
        column: columnOf.get(item.id) ?? 0,
        columns: columns.length,
        overlaps: cluster.some((o) => o.id !== item.id && item.startMins < o.endMins && item.endMins > o.startMins),
      });
    }
  }
  return out;
}

/** CSS left/width for a block's column, with a gap between neighbouring columns. */
export function columnPlacement(column: number, columns: number): { left: string; width: string } {
  const share = 100 / columns;
  const inLeft = column > 0 ? EVENT_GAP_PX / 2 : 0;
  const inRight = column < columns - 1 ? EVENT_GAP_PX / 2 : 0;
  return {
    left: `calc(${share * column}% + ${inLeft}px)`,
    width: `calc(${share}% - ${inLeft + inRight}px)`,
  };
}

/**
 * Breaks and brain drain on the planner: each session clipped to the day
 * shown, in minutes from that day's midnight. `dayStart`/`dayEnd` are the
 * day's bounds as instants; `minutesOf` gives an instant's wall-clock
 * minutes in the user's zone (so blocks sit on the same grid as events,
 * DST days included). Sessions shorter than a minute on this day are left
 * out - a sliver nobody could see or point at.
 */
export interface AwayBlock {
  id: string;
  kind: 'BREAK' | 'BRAIN_DRAIN';
  startMins: number;
  endMins: number;
  running: boolean;
}

export function awayBlocksForDay(
  spans: Array<{ id: string; kind: 'BREAK' | 'BRAIN_DRAIN'; start: Date; end: Date; running: boolean }>,
  dayStart: Date,
  dayEnd: Date,
  minutesOf: (d: Date) => number,
): AwayBlock[] {
  const out: AwayBlock[] = [];
  for (const s of spans) {
    if (s.end <= dayStart || s.start >= dayEnd) continue;
    // `% 1440`: some formatters write midnight as hour 24.
    const startMins = s.start <= dayStart ? 0 : minutesOf(s.start) % (24 * 60);
    const endMins = s.end >= dayEnd ? 24 * 60 : minutesOf(s.end) % (24 * 60);
    if (endMins - startMins < 1) continue;
    out.push({ id: s.id, kind: s.kind, startMins, endMins, running: s.running });
  }
  return out.sort((a, b) => a.startMins - b.startMins);
}
