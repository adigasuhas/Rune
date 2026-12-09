import { describe, expect, it } from 'vitest';
import { initialSlotSelection, slotSelectionPlan, statusForSlots } from '@/app/tasks/slotPicker';

const slots = [
  { id: 'a', completed: false },
  { id: 'b', completed: true },
  { id: 'c', completed: false },
];

describe('initialSlotSelection', () => {
  it('ticks every slot of an unfinished task, so circle then button marks it done', () => {
    expect(initialSlotSelection(slots, 'PENDING')).toEqual({ a: true, b: true, c: true });
    expect(initialSlotSelection(slots, 'IN_PROGRESS')).toEqual({ a: true, b: true, c: true });
  });

  it('shows a finished task’s slots as they stand', () => {
    expect(initialSlotSelection(slots, 'COMPLETED')).toEqual({ a: false, b: true, c: false });
  });
});

describe('statusForSlots', () => {
  it('derives the task status from the ticked count', () => {
    expect(statusForSlots(0, 3)).toBe('PENDING');
    expect(statusForSlots(1, 3)).toBe('IN_PROGRESS');
    expect(statusForSlots(3, 3)).toBe('COMPLETED');
  });
});

describe('slotSelectionPlan', () => {
  it('completes the task when every slot is ticked, saving only the slots that changed', () => {
    const plan = slotSelectionPlan(slots, { a: true, b: true, c: true });
    expect(plan.status).toBe('COMPLETED');
    expect(plan.changes).toEqual([{ id: 'a', completed: true }, { id: 'c', completed: true }]);
  });

  it('reads the whole selection, not one click at a time', () => {
    // The old dialog saved each click against a stale copy of the slots, so
    // two quick ticks each counted one slot and the task stayed In progress.
    const twoSlots = [{ id: 'x', completed: false }, { id: 'y', completed: false }];
    expect(slotSelectionPlan(twoSlots, { x: true, y: true }).status).toBe('COMPLETED');
  });

  it('keeps a partly ticked task In progress and can reopen one', () => {
    expect(slotSelectionPlan(slots, { a: true, b: true, c: false }).status).toBe('IN_PROGRESS');
    const reopened = slotSelectionPlan(slots, {});
    expect(reopened.status).toBe('PENDING');
    expect(reopened.changes).toEqual([{ id: 'b', completed: false }]);
  });

  it('has nothing to change when the selection matches, but still names the status', () => {
    const allDone = slots.map(s => ({ ...s, completed: true }));
    const plan = slotSelectionPlan(allDone, { a: true, b: true, c: true });
    expect(plan.changes).toEqual([]);
    expect(plan.status).toBe('COMPLETED');
  });
});
