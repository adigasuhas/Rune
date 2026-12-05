/**
 * The one-line note under the clock on Today. It should feel like a
 * colleague's aside, not a poster: short, specific to the moment, never a
 * pep talk. Lines are chosen from what's actually true right now (time of
 * day, how much is open, overdue or done) and rotate by the hour, so the
 * same visit reads the same, but the day doesn't.
 */
export type TodayContext = {
  hour: number; // 0-23 in the user's time zone
  dayOfYear: number;
  open: number; // tasks still to do today
  done: number;
  overdue: number;
  offDay?: boolean;
  /** 0 Sunday … 6 Saturday, in the user's time zone. Optional for older callers. */
  weekday?: number;
};

export const LINES = {
  offDay: [
    'Day off. The list will keep.',
    'Nothing here needs you today.',
    'Rest counts as progress too.',
    'Off the clock. The work will still be here, and so will you, rested.',
    'A day off is part of the plan, not a gap in it.',
    'Go outside. Your experiments can’t tell what day it is.',
    'Today’s only task: don’t open the task list.',
    'Recharge. Tomorrow-you will notice.',
    'Good ideas turn up on days off. Let them.',
    'Nobody ever wrote a great paper on no sleep and no weekends.',
  ],
  allDone: [
    'Everything on today’s list is done. Rare. Enjoy it.',
    'List cleared. Anything else can be tomorrow’s problem.',
    'Done for the day, on paper at least.',
    'Every box ticked. Take the win before you find a new box.',
    'All done. That’s what a good day looks like.',
    'Clean sweep. Stop while you’re ahead.',
    'Nothing left today. You planned well and then did it.',
    'Finished. Close the tab with a clear conscience.',
    'Today’s list: handled. Go do something that isn’t on a list.',
    'That’s the lot. Proper work, properly done.',
  ],
  empty: [
    'A blank page. Pick the one thing that matters.',
    'Nothing planned yet. That’s a choice you get to make.',
    'Quiet so far. Put the hard thing in first.',
    'Empty list, full day. Decide what it’s for.',
    'Start small: one task, one hour, one result.',
    'No plan yet. Two minutes of planning saves an hour of drifting.',
    'Fresh start. What would make today count?',
    'Nothing scheduled. The most important thing is probably obvious.',
    'Plan the day before the day plans you.',
  ],
  overdue: [
    'A few things slipped. Move them, or let them go.',
    'Some of this is late. Start with the smallest one.',
    'Overdue isn’t a verdict. Reschedule and carry on.',
    'Late happens. Pick one, finish it, feel lighter.',
    'Clear one overdue thing first. The rest gets easier.',
    'Slipped tasks are information, not failure. Re-plan honestly.',
    'Give the old ones a new date or a polite goodbye.',
    'Behind is a position, not a personality. Catch up one at a time.',
  ],
  heavy: [
    'A lot on your plate. Let’s make it manageable.',
    'One thing at a time. The rest can wait.',
    'More than one day’s worth. Pick three.',
    'You’ve got this. Rune has the list.',
    'Big list. You don’t have to love it, just start it.',
    'Full day. Protect one block of deep work and the rest will follow.',
    'Plenty to do. Begin with whatever unblocks the most.',
    'Long list, steady pace. Sprinting is for the last mile.',
    'You don’t need to finish everything. Just the right things.',
    'Heavy day. Water, a short walk, then the next task.',
  ],
  momentum: [
    'You’re on a roll. Keep the streak going.',
    'Good momentum. Ride it into the next one.',
    'Already ticking things off. Look at you go.',
    'Nice pace. The list is getting shorter, not longer.',
    'Progress looks good on you. One more?',
    'Several down. The rest are outnumbered.',
    'Steady work, real results. Keep going.',
    'That’s proper progress. Take a breath and carry on.',
  ],
  morning: [
    'Coffee first. Then the difficult thing.',
    'Best hours of the day. Spend them on the hard part.',
    'Start with the thing you’ve been avoiding.',
    'Fresh mind, clear desk. Good time for deep work.',
    'Morning focus is a gift. Don’t spend it on email.',
    'Small start, big day. Open the first task.',
    'The hardest part is the first ten minutes. Begin.',
    'Good morning. Today’s a decent day to do good science.',
    'Eat the frog, then enjoy the rest of the morning.',
    'Notifications off, one task on. Let’s see what you can do.',
  ],
  mondayMorning: [
    'Monday. A whole week of chances, starting now.',
    'New week, clean slate. Pick this week’s big rock.',
    'Monday morning: plan the week, then win the day.',
    'Ease in, but start. The week rewards an early first step.',
  ],
  afternoon: [
    'Afternoon. Good time for the shallow stuff.',
    'Halfway. Check what still fits.',
    'One focused hour beats three scattered ones.',
    'Post-lunch slump? Pick a task with a clear finish line.',
    'Still plenty of day left. Make the next hour count.',
    'A short walk now buys a sharper rest of the afternoon.',
    'Quick check: is the next task the important one?',
    'Afternoon light, steady hands. Keep it moving.',
    'Tea, stretch, next task. A classic for a reason.',
    'You’re doing better than you think. Keep going.',
  ],
  fridayAfternoon: [
    'Friday afternoon. Wrap up, write down, wind down.',
    'Nearly the weekend. Leave next week a tidy start.',
    'Friday: finish one thing properly instead of starting three.',
    'End the week on a small win. You’ve earned it.',
  ],
  evening: [
    'Late one. Leave a note for tomorrow’s you.',
    'Wrap up what’s open. The rest has a slot tomorrow.',
    'Close a loop, then close the laptop.',
    'Evening. Good work today. Let it rest now.',
    'Note where you stopped. Starting tomorrow will be easier.',
    'Whatever’s left can wait for a fresher brain.',
    'Done is better than perfect, especially at this hour.',
    'You showed up today. That’s the part that compounds.',
    'Last push, or a graceful exit. Both are fine.',
  ],
  night: [
    'It’s late. Whatever this is, it can probably wait.',
    'Still here? Write it down and sleep on it.',
    'Night owl mode. Be kind to tomorrow-you.',
    'The best debugging tool is a good night’s sleep.',
    'Late-night ideas are great. Late-night edits, less so.',
    'Save your work, then save yourself. Bed.',
  ],
};

/** The pool of lines that fits the moment, most specific first. */
export function linePool(c: TodayContext): string[] {
  if (c.offDay) return LINES.offDay;
  if (c.open === 0 && c.done > 0) return LINES.allDone;
  if (c.hour >= 23 || c.hour < 5) return LINES.night;
  if (c.overdue >= 2) return LINES.overdue;
  if (c.open === 0) return LINES.empty;
  if (c.done >= 3) return LINES.momentum;
  if (c.open >= 6) return LINES.heavy;
  if (c.hour < 12) return c.weekday === 1 ? LINES.mondayMorning.concat(LINES.morning) : LINES.morning;
  if (c.hour < 18) return c.weekday === 5 && c.hour >= 14 ? LINES.fridayAfternoon.concat(LINES.afternoon) : LINES.afternoon;
  return LINES.evening;
}

/**
 * One line from that pool. It changes with the hour and the day, but a
 * reload inside the same hour reads the same - a line that changed on
 * every render would feel like noise.
 */
export function todayLine(c: TodayContext): string {
  const pool = linePool(c);
  // Step through the pool by 11 an hour - coprime with every pool size here
  // (4 to 14) - so each hour of the day lands on a different line.
  const seed = c.dayOfYear * 7 + c.hour * 11;
  return pool[seed % pool.length];
}
