'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { TaskFormModal } from '@/components/TaskFormModal';
import { Modal } from '@/components/Modal';
import { announceTaskCompleted } from '@/lib/taskCompletion';
import { getCurrentDateInTimezone, getLocalDateString } from '@/lib/dateUtils';
import { SessionType, normalizeSessionType } from '@/lib/sessionType';
import { joinContexts, ownContextsByUse, parseContexts } from '@/lib/taskContext';
import { formatNumber } from '@/lib/numberFormat';
import { getOverlaps, getTimeInTimezone, validateInternalSlots } from '@/app/tasks/taskHelpers';

/**
 * The Tasks page's "Edit task" form, for any page that lists tasks (a
 * project's page, for one). Given just the task's id it loads what the form
 * needs - the task, projects, calendar slots, timezone - and saves through
 * the same PUT /api/tasks/:id, with the same slot checks.
 */

type Slot = { startTime: string; endTime: string };
interface ProjectOption { id: string; name: string; goals?: string | null }
interface CalendarEvent { id: string; title: string; start: string; end: string; taskId?: string | null }

interface Props {
  taskId: string;
  onClose: () => void;
  /** After a save; `moved` when the task was put in another project, or none. */
  onSaved: (info: { name: string; moved: boolean }) => void;
}

interface Loaded {
  task: { id: string; name: string; status: string; projectId?: string | null };
  projects: ProjectOption[];
  events: CalendarEvent[];
  timezone: string;
  allowConcurrent: boolean;
  contextSuggestions: string[];
}

function goalsOf(project: ProjectOption | undefined): Array<{ id: string; text: string }> {
  if (!project?.goals) return [];
  try {
    const parsed = JSON.parse(project.goals);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    return project.goals.split('\n').filter(Boolean).map((text, i) => ({ id: String(i), text }));
  }
  return [];
}

export function EditTaskDialog({ taskId, onClose, onSaved }: Props) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [detail, setDetail] = useState('');
  const [projectId, setProjectId] = useState('');
  const [goalId, setGoalId] = useState('');
  const [contexts, setContexts] = useState<string[]>([]);
  const [priority, setPriority] = useState('MEDIUM');
  const [estimatedTime, setEstimatedTime] = useState('');
  const [effort, setEffort] = useState('3');
  const [impact, setImpact] = useState('3');
  const [slots, setSlots] = useState<Slot[]>([{ startTime: '', endTime: '' }]);
  const [date, setDate] = useState('');
  const [sessionType, setSessionType] = useState<SessionType>(normalizeSessionType(''));
  const [status, setStatus] = useState('PENDING');
  const [notes, setNotes] = useState('');

  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const [taskRes, projectsRes, settingsRes, calendarRes, tasksRes] = await Promise.all([
          fetch(`/api/tasks/${taskId}`),
          fetch('/api/projects'),
          fetch('/api/settings'),
          fetch('/api/calendar'),
          fetch('/api/tasks'),
        ]);
        if (!taskRes.ok) throw new Error(taskRes.status === 404 ? 'You can’t edit this task.' : 'Couldn’t open the task. Try again.');
        const task = await taskRes.json();
        const settings = settingsRes.ok ? await settingsRes.json() : {};
        const timezone: string = settings.timezone || 'UTC';
        const events: CalendarEvent[] = calendarRes.ok ? await calendarRes.json() : [];
        const projects: ProjectOption[] = projectsRes.ok ? await projectsRes.json() : [];
        const allTasks = tasksRes.ok ? await tasksRes.json() : [];
        if (!live) return;

        setName(task.name);
        setDetail(task.detail || '');
        setProjectId(task.projectId || '');
        setGoalId(task.linkedGoalId || '');
        setContexts(parseContexts(task.context));
        setPriority(task.priority || 'MEDIUM');
        setEstimatedTime(formatNumber(task.estimatedTime ?? 0));
        setEffort(String(task.effort ?? 3));
        setImpact(String(task.impact ?? 3));
        setDate(task.date ? getLocalDateString(task.date, timezone) : getCurrentDateInTimezone(timezone));
        setSessionType(normalizeSessionType(task.sessionType));
        // The form can't show Blocked or Cancelled (their own dialogs set
        // those); it shows To do, and a save leaves a block in place.
        setStatus(task.status === 'BLOCKED' || task.status === 'CANCELLED' ? 'PENDING' : task.status);
        setNotes(task.notes || '');
        const own = events.filter((e) => e.taskId === task.id)
          .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime())
          .map((e) => ({ startTime: getTimeInTimezone(e.start, timezone), endTime: getTimeInTimezone(e.end, timezone) }));
        setSlots(own.length ? own : [{ startTime: task.startTime || '', endTime: task.endTime || '' }]);

        setLoaded({
          task: { id: task.id, name: task.name, status: task.status, projectId: task.projectId },
          projects,
          events,
          timezone,
          allowConcurrent: settings.allowConcurrentTasks === true,
          contextSuggestions: ownContextsByUse(Array.isArray(allTasks) ? allTasks : []),
        });
      } catch (err) {
        if (live) setLoadError(err instanceof Error ? err.message : 'Couldn’t open the task. Try again.');
      }
    })();
    return () => { live = false; };
  }, [taskId]);

  const goals = useMemo(() => goalsOf(loaded?.projects.find((p) => p.id === projectId)), [loaded, projectId]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loaded || !name.trim()) return;
    setFormError(null);
    const { task, events, timezone, allowConcurrent } = loaded;

    const validSlots = slots.filter((s) => s.startTime && s.endTime);
    if (validSlots.length > 0) {
      const invalid = validateInternalSlots(validSlots);
      if (invalid) { setFormError(invalid); return; }
      const overlaps = getOverlaps(validSlots, date, events, timezone, task.id);
      if (overlaps.length > 0 && !allowConcurrent) {
        setFormError(`These time slots overlap with existing events or tasks: ${overlaps.map((o) => `${o.title} (${o.startStr}–${o.endStr})`).join(', ')}`);
        return;
      }
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          detail,
          projectId: projectId || null,
          linkedGoalId: goalId || null,
          priority,
          date,
          sessionType,
          estimatedTime: Number(estimatedTime),
          context: joinContexts(contexts),
          effort: Number(effort),
          impact: Number(impact),
          // Leave a block as it is: only the block dialog clears it.
          status: task.status === 'BLOCKED' ? undefined : status,
          notes,
          startTime: slots[0]?.startTime || null,
          endTime: slots[0]?.endTime || null,
          slots: validSlots,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setFormError(data.error || 'Couldn’t save the task. Try again.');
        return;
      }
      if (status === 'COMPLETED' && task.status !== 'BLOCKED') announceTaskCompleted({ id: task.id, name: name.trim() }, task.status);
      onSaved({ name: name.trim(), moved: (projectId || null) !== (task.projectId || null) });
    } catch {
      setFormError('Network error. Check your connection and try again.');
    } finally {
      setSaving(false);
    }
  };

  if (!loaded) {
    return (
      <Modal onClose={onClose} size="sm">
        <Modal.Header title="Edit task" onClose={onClose} />
        {loadError ? (
          <p role="alert" className="text-[13.5px] text-danger">{loadError}</p>
        ) : (
          <p role="status" className="flex items-center gap-2 py-6 text-[13.5px] text-ink-secondary">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Opening the task…
          </p>
        )}
      </Modal>
    );
  }

  return (
    <TaskFormModal
      title="Edit task"
      submitLabel="Save changes"
      submittingLabel="Saving…"
      onClose={onClose}
      onSubmit={submit}
      isSubmitting={saving}
      errorMessage={formError}
      projects={loaded.projects}
      selectedProjGoals={goals}
      name={name} onNameChange={setName}
      detail={detail} onDetailChange={setDetail}
      projectId={projectId} onProjectChange={(v) => { setProjectId(v); setGoalId(''); }}
      goalId={goalId} onGoalChange={setGoalId}
      contexts={contexts} onContextsChange={setContexts}
      contextSuggestions={loaded.contextSuggestions}
      priority={priority} onPriorityChange={setPriority}
      estimatedTime={estimatedTime} onEstimatedTimeChange={setEstimatedTime}
      effort={effort} onEffortChange={setEffort}
      impact={impact} onImpactChange={setImpact}
      slots={slots} onSlotsChange={setSlots}
      date={date} onDateChange={setDate}
      sessionType={sessionType} onSessionTypeChange={setSessionType}
      status={status} onStatusChange={setStatus}
      notes={notes} onNotesChange={setNotes}
    />
  );
}
