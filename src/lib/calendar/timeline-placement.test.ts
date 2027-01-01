import { describe, expect, it } from 'vitest';

import { ongoingTasks, taskInSection, tasksInSection, timelineSections } from './timeline';

/** Anchor = today = 2026-09-27 (local), matching timeline.test.ts's capture day. */
const TODAY = new Date(2026, 8, 27);
const sections = timelineSections({ anchor: TODAY, today: TODAY });
const daySection = (day: number) =>
  sections.find((section) => section.kind === 'day' && section.date.getDate() === day)!;
// Seven day sections run Sep 27–Oct 3, so the rest of October collapses into
// one range section and November is the first month section.
const octoberSection = sections.find((section) => section.kind === 'range')!;
const monthSection = sections.find((section) => section.kind === 'month')!;

const at = (month: number, day: number, hour = 9) => new Date(2026, month, day, hour).toISOString();
const task = (over: Record<string, unknown>) => ({
  id: 't',
  scheduleDate: null,
  dueDate: null,
  isCompleted: false,
  status: 'todo',
  ...over,
});

describe('timeline task placement (schedule + deadline, like the month grid)', () => {
  it('shows a deadline-only task in its deadline day section', () => {
    const deadlineOnly = task({ id: 'due', dueDate: at(8, 29, 18) });
    expect(tasksInSection([deadlineOnly], daySection(29)).map((row) => row.id)).toEqual(['due']);
    expect(tasksInSection([deadlineOnly], daySection(28))).toEqual([]);
  });

  it('places a task with both dates in both sections, once per section', () => {
    const both = task({ id: 'both', scheduleDate: at(8, 28), dueDate: at(8, 30, 18) });
    expect(taskInSection(daySection(28), both)).toBe(true);
    expect(taskInSection(daySection(30), both)).toBe(true);
    expect(taskInSection(daySection(29), both)).toBe(false);
  });

  it('does not duplicate a task whose two dates fall in the same collapsed section', () => {
    // The rest of October is one collapsed section; both dates land inside it.
    const both = task({ id: 'both', scheduleDate: at(9, 5), dueDate: at(9, 20, 18) });
    expect(tasksInSection([both], octoberSection).map((row) => row.id)).toEqual(['both']);
  });

  it('places a task with neither date nowhere', () => {
    expect(tasksInSection([task({})], daySection(27))).toEqual([]);
    expect(taskInSection(monthSection, task({}))).toBe(false);
  });

  it('orders a section by the date that placed each task there', () => {
    const rows = tasksInSection(
      [
        task({ id: 'due-late', dueDate: at(9, 20, 18) }),
        task({ id: 'scheduled-early', scheduleDate: at(9, 5) }),
        // Scheduled in September, due in October: in the October section it
        // sorts by its deadline, not by the September schedule date.
        task({ id: 'due-mid', scheduleDate: at(8, 28), dueDate: at(9, 10, 18) }),
      ],
      octoberSection,
    );
    expect(rows.map((row) => row.id)).toEqual(['scheduled-early', 'due-mid', 'due-late']);
  });

  it('ignores an unparseable date instead of hiding the task', () => {
    const row = task({ id: 'x', scheduleDate: 'not-a-date', dueDate: at(8, 29, 18) });
    expect(tasksInSection([row], daySection(29)).map((entry) => entry.id)).toEqual(['x']);
  });
});

describe('ongoing section with deadlines', () => {
  it('collects a past deadline-only unfinished task', () => {
    const rows = ongoingTasks([task({ id: 'due', dueDate: at(8, 25, 18) })], TODAY);
    expect(rows.map((row) => row.id)).toEqual(['due']);
  });

  it('does not duplicate an overdue task that is scheduled in the future', () => {
    // The future schedule date already places it in that day's section;
    // 「进行中」 is the exclusive shelter for tasks with no landing today or later.
    const overdue = task({ id: 'overdue', scheduleDate: at(8, 30), dueDate: at(8, 25, 18) });
    expect(ongoingTasks([overdue], TODAY)).toEqual([]);
    expect(tasksInSection([overdue], daySection(30)).map((row) => row.id)).toEqual(['overdue']);
  });

  it('does not duplicate a past-scheduled task whose deadline is in the future', () => {
    const lateStart = task({ id: 'late-start', scheduleDate: at(8, 25), dueDate: at(9, 10, 18) });
    expect(ongoingTasks([lateStart], TODAY)).toEqual([]);
    expect(tasksInSection([lateStart], octoberSection).map((row) => row.id)).toEqual(['late-start']);
  });

  it('does not duplicate a task landing today, whichever date is past', () => {
    const rows = ongoingTasks(
      [
        task({ id: 'due-today', scheduleDate: at(8, 25), dueDate: at(8, 27, 18) }),
        task({ id: 'scheduled-today', scheduleDate: at(8, 27), dueDate: at(8, 25, 18) }),
      ],
      TODAY,
    );
    expect(rows).toEqual([]);
  });

  it('still collects a task whose both dates are in the past', () => {
    const rows = ongoingTasks(
      [task({ id: 'both-past', scheduleDate: at(8, 24), dueDate: at(8, 25, 18) })],
      TODAY,
    );
    expect(rows.map((row) => row.id)).toEqual(['both-past']);
  });

  it('leaves finished and future deadline-only tasks out, oldest first', () => {
    const rows = ongoingTasks(
      [
        task({ id: 'newer', dueDate: at(8, 26, 18) }),
        task({ id: 'done', dueDate: at(8, 20, 18), isCompleted: true }),
        task({ id: 'cancelled', dueDate: at(8, 21, 18), status: 'cancelled' }),
        task({ id: 'future', dueDate: at(9, 1, 18) }),
        task({ id: 'older', scheduleDate: at(8, 22) }),
      ],
      TODAY,
    );
    expect(rows.map((row) => row.id)).toEqual(['older', 'newer']);
  });
});
