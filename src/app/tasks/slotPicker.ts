// The "Mark time slots done" dialog for a task scheduled across several
// slots. Ticks are staged locally and saved together when the dialog's
// button is pressed, so the task's status is worked out once, from the
// final selection. (Saving each tick as it was clicked let quick clicks race
// and each see a stale copy of the slots, leaving a task whose every slot
// was ticked stuck "In progress".)

export type PickerSlot = { id: string; completed?: boolean | null };
export type SlotTaskStatus = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';

/**
 * What the dialog opens with. The task's circle means "mark done", so an
 * unfinished task starts with every slot ticked: press the button and it's
 * done, or untick a slot that didn't happen first. A finished task (the
 * circle reads "Reopen") shows the slots as they stand.
 */
export function initialSlotSelection(slots: PickerSlot[], taskStatus: string): Record<string, boolean> {
  const finished = taskStatus === 'COMPLETED';
  return Object.fromEntries(slots.map(s => [s.id, finished ? !!s.completed : true]));
}

/** The task status that a number of ticked slots stands for. */
export function statusForSlots(done: number, total: number): SlotTaskStatus {
  if (done <= 0) return 'PENDING';
  return done >= total ? 'COMPLETED' : 'IN_PROGRESS';
}

/** Which slots change, and the status the task ends up with. */
export function slotSelectionPlan(slots: PickerSlot[], selected: Record<string, boolean>) {
  const changes = slots
    .filter(s => !!selected[s.id] !== !!s.completed)
    .map(s => ({ id: s.id, completed: !!selected[s.id] }));
  const done = slots.filter(s => !!selected[s.id]).length;
  return { changes, done, total: slots.length, status: statusForSlots(done, slots.length) };
}
