'use client';

import { announceTaskCompleted } from '@/lib/taskCompletion';
import React, { useState, useEffect, useRef } from 'react';
import { LoadError } from '@/components/LoadError';
import { getLocalDateString, getCurrentDateInTimezone } from '@/lib/dateUtils';
import { useSession } from '@/context/SessionContext';
import { useNotifications } from '@/context/NotificationContext';
import { ObjectChat } from '@/components/ObjectChat';
import { useConfirm, usePrompt } from '@/components/ConfirmDialog';
import { ClockTimePicker } from '@/components/ClockTimePicker';
import { TaskFormModal } from '@/components/TaskFormModal';
import { SessionType, normalizeSessionType } from '@/lib/sessionType';
import { getPostponeCount, calculateOccupiedHoursFromItems } from '@/lib/analyticsUtils';
import { dayKind, nextWorkingDay, parseDayEntries, workdayHours, formatHours } from '@/lib/timeOff';
import { generateTaskPdfReport } from '@/lib/taskReport';
import { parsePostponeHistory, formatPostponeDay, tasksPostponedFrom } from '@/lib/postpone';
import { sortByManualOrder, planReorder } from '@/lib/taskOrder';
import { dateQueryLabel, fullDayLabel, matchesDateQuery, parseDateQuery } from '@/lib/taskSearch';
import { ReorderableTaskList } from '@/components/tasks/ReorderableTaskList';
import { InProgressLabel, InProgressStrip } from '@/components/tasks/InProgressIndicator';
import { ElapsedHoursBadge, PlannedHoursBadge, WorkedHoursBadge } from '@/components/tasks/SectionHours';
import {
  CheckSquare,
  Plus,
  Search,
  Trash2,
  Copy,
  Edit3,
  CheckCircle2,
  Circle,
  CircleDot,
  Calendar as CalendarIcon,
  List as ListIcon,
  Flame,
  Brain,
  X,
  ChevronLeft,
  ChevronRight,
  Download,
  Ban,
  Check,
  MessageSquare,
  CircleSlash,
  RotateCcw,
} from 'lucide-react';
import { Button, EmptyState, PageHeader, SectionHeader } from '@/components/ui';
import { CancelTaskDialog } from '@/components/tasks/CancelTaskDialog';
import { withoutCancelled, isCancelled } from '@/lib/taskCancel';
import { DEFAULT_CONTEXTS, contextsText, hasContext, joinContexts, ownContextsByUse, parseContexts } from '@/lib/taskContext';
import { BlockTaskDialog } from '@/components/BlockTaskDialog';
import type { Goal, Project, AssignableMember, Task } from './types';
import { getTaskElapsed, formatElapsedMinutes, getTaskSlotIntervals, currentSlot, formatSlotWindow, suggestEndTime } from '@/lib/taskElapsed';
import { TaskCalendar, type DayInfo } from '@/components/tasks/TaskCalendar';
import { DayAgenda } from '@/components/tasks/DayAgenda';
import { groupTasksByDay, monthGrid, monthOf, taskPlanHours } from './taskCalendar';
import { initialSlotSelection, slotSelectionPlan } from './slotPicker';
import { anchorForToday, getHourInTimezone, getTimeInTimezone, validateInternalSlots, getOverlaps, tasksOnDate, countByStatusTab } from './taskHelpers';
import { formatNumber } from '@/lib/numberFormat';

export default function TasksPage() {
  const { user } = useSession();
  const { toast } = useNotifications();
  const confirm = useConfirm();
  const prompt = usePrompt();
  const [discussingTask, setDiscussingTask] = useState<Task | null>(null);
  // Every task as loaded. Cancelled ones are kept apart: the page's plans,
  // counts and calendar work from `tasks`; the Cancelled tab from
  // `cancelledAll`.
  const [allTasks, setTasks] = useState<Task[]>([]);
  const tasks = React.useMemo(() => withoutCancelled(allTasks), [allTasks]);
  const cancelledAll = React.useMemo(() => allTasks.filter(isCancelled), [allTasks]);
  // Contexts of the writer's own, from any task, most used first - offered
  // as quick picks in the task form.
  const contextSuggestions = React.useMemo(() => ownContextsByUse(allTasks), [allTasks]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  // The parts of Settings the calendar colours days by (Settings -> Schedule and time off).
  const [schedule, setSchedule] = useState({ workingDays: '', workStart: '08:00', workEnd: '18:00', availableFrom: null as string | null, availableUntil: null as string | null });
  const [allowConcurrentTasks, setAllowConcurrentTasks] = useState(false);
  const [taskNotificationsEnabled, setTaskNotificationsEnabled] = useState(true);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [userTimezone, setUserTimezone] = useState<string>(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch (e) {
      return 'UTC';
    }
  });

  // Search & Filter States
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'BLOCKED' | 'POSTPONED' | 'CANCELLED'>('ALL');
  const [blockingTask, setBlockingTask] = useState<Task | null>(null);
  const [cancellingTask, setCancellingTask] = useState<Task | null>(null);
  const [priorityFilter, setPriorityFilter] = useState<string>('ALL');
  const [contextFilter] = useState<string>('ALL');
  const [projectFilter, setProjectFilter] = useState<string>('ALL');
  const sortBy: 'date' | 'priority' | 'estimatedTime' | 'impact' | 'effort' = 'date';
  const [expandedPostponeTaskIds, setExpandedPostponeTaskIds] = useState<Record<string, boolean>>({});

  // List (the week strip) or a month calendar. Remembered per browser; the
  // page always renders as a list first so the server and client agree.
  const [view, setView] = useState<'list' | 'calendar'>('list');
  const [calendarMonth, setCalendarMonth] = useState<string | null>(null);
  // Calendar only: the month collapsed to the picked day's week, with that
  // day's agenda below it.
  const [calendarCollapsed, setCalendarCollapsed] = useState(false);
  useEffect(() => {
    try {
      if (window.localStorage.getItem('rune-tasks-view') === 'calendar') setView('calendar');
    } catch { /* storage blocked: stay on the list */ }
  }, []);
  const chooseView = (next: 'list' | 'calendar') => {
    setView(next);
    try { window.localStorage.setItem('rune-tasks-view', next); } catch { /* not remembered, still switches */ }
  };

  // Mini Calendar States
  const [selectedDate, setSelectedDate] = useState<string | null>(() => {
    try {
      return getLocalDateString(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
    } catch (e) {
      return new Date().toLocaleDateString('en-CA');
    }
  });
  const [calendarCenter, setCalendarCenter] = useState<Date>(() =>
    anchorForToday(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')
  );

  // Modal States
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);

  // Form States
  const [taskName, setTaskName] = useState('');
  const [taskDetail, setTaskDetail] = useState('');
  const [taskProject, setTaskProject] = useState('');
  const [taskAssigneeId, setTaskAssigneeId] = useState('');
  const [assignableMembers, setAssignableMembers] = useState<AssignableMember[]>([]);
  const [taskGoalId, setTaskGoalId] = useState('');
  const [taskPriority, setTaskPriority] = useState<'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'>('MEDIUM');
  const [taskDate, setTaskDate] = useState(() => {
    try {
      return getLocalDateString(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
    } catch (e) {
      return new Date().toISOString().split('T')[0];
    }
  });
  const [taskSessionType, setTaskSessionType] = useState<SessionType>('REGULAR');
  const [taskEst, setTaskEst] = useState('1');
  const [taskContexts, setTaskContexts] = useState<string[]>(DEFAULT_CONTEXTS);
  const [taskEffort, setTaskEffort] = useState('5');
  const [taskImpact, setTaskImpact] = useState('5');
  const [taskStatus, setTaskStatus] = useState<'PENDING' | 'IN_PROGRESS' | 'COMPLETED'>('PENDING');
  const [taskNotes, setTaskNotes] = useState('');
  const [taskStartTime, setTaskStartTime] = useState('');
  const [taskEndTime, setTaskEndTime] = useState('');
  const [taskSlots, setTaskSlots] = useState<Array<{ startTime: string; endTime: string }>>([{ startTime: '', endTime: '' }]);

  const [completeTaskModal, setCompleteTaskModal] = useState<{
    isOpen: boolean;
    task: Task | null;
    slots: Array<{ startTime: string; endTime: string }>;
  }>({
    isOpen: false,
    task: null,
    slots: [{ startTime: '', endTime: '' }]
  });

  // For tasks scheduled across multiple calendar time slots: lets the user
  // check off which specific slot(s) were actually done instead of only
  // being able to complete/reopen the task as a single all-or-nothing unit.
  // Ticks are staged in `selected` and saved together by the dialog's button
  // (see ./slotPicker).
  const [slotPickerModal, setSlotPickerModal] = useState<{
    isOpen: boolean; task: Task | null; selected: Record<string, boolean>; saving: boolean;
  }>({ isOpen: false, task: null, selected: {}, saving: false });
  const closeSlotPicker = () => setSlotPickerModal({ isOpen: false, task: null, selected: {}, saving: false });

  // Export Modal States
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [exportStartDate, setExportStartDate] = useState(() => {
    try {
      return getLocalDateString(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
    } catch (e) {
      return new Date().toISOString().split('T')[0];
    }
  });
  const [exportEndDate, setExportEndDate] = useState(() => {
    try {
      return getLocalDateString(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
    } catch (e) {
      return new Date().toISOString().split('T')[0];
    }
  });
  const [exportProjectIds, setExportProjectIds] = useState<Record<string, boolean>>({});
  const [exportStatus, setExportStatus] = useState<'ALL' | 'COMPLETED' | 'UNFINISHED' | 'POSTPONED'>('ALL');
  const [exportPriority, setExportPriority] = useState<string>('ALL');

  // Move Modal States
  const [isMoveModalOpen, setIsMoveModalOpen] = useState(false);
  const [movingTask, setMovingTask] = useState<Task | null>(null);
  const [moveDate, setMoveDate] = useState('');
  const [moveReason, setMoveReason] = useState('');
  // The same date dialog serves "Move" and "Duplicate". A copy starts on the
  // next working day (editable), never on the original's stored timestamp.
  const [moveMode, setMoveMode] = useState<'move' | 'copy'>('move');

  const [dataLoading, setDataLoading] = useState(true);

  const [loadFailed, setLoadFailed] = useState(false);
  // The account's timezone re-anchors "today" once, on first load. Later
  // refreshes (after a move, edit, delete...) must keep the day the user is
  // looking at - re-anchoring then threw them back to today mid-task.
  const tzAnchoredRef = useRef(false);
  useEffect(() => {
    const fetchData = async () => {
      try {
        const [tasksRes, projectsRes, settingsRes, calendarRes] = await Promise.all([
          fetch('/api/tasks'),
          fetch('/api/projects'),
          fetch('/api/settings'),
          fetch('/api/calendar')
        ]);
        setLoadFailed(![tasksRes, projectsRes].every((r) => r.ok));
        if (tasksRes.ok) setTasks(await tasksRes.json());
        if (projectsRes.ok) setProjects(await projectsRes.json());
        if (calendarRes.ok) setEvents(await calendarRes.json());
        if (settingsRes.ok) {
          const s = await settingsRes.json();
          if (s.timezone) {
            setUserTimezone(s.timezone);
            if (!tzAnchoredRef.current) {
              tzAnchoredRef.current = true;
              setSelectedDate(prev => prev ? getCurrentDateInTimezone(s.timezone) : null);
              setCalendarCenter(anchorForToday(s.timezone));
            }
          }
          setAllowConcurrentTasks(s.allowConcurrentTasks === true);
          setTaskNotificationsEnabled(s.taskNotificationsEnabled !== false);
          setSchedule({
            workingDays: s.workingDays || '',
            workStart: s.workStart || '08:00',
            workEnd: s.workEnd || '18:00',
            availableFrom: s.availableFrom ?? null,
            availableUntil: s.availableUntil ?? null,
          });
        }
      } catch (err) {
        setLoadFailed(true);
        console.error(err);
      } finally {
        setDataLoading(false);
      }
    };
    fetchData();
  }, [refreshTrigger]);

  // A task changed outside this page (e.g. "Start task" on a reminder):
  // reload so its new status shows here straight away.
  useEffect(() => {
    const onChanged = () => setRefreshTrigger(prev => prev + 1);
    window.addEventListener('rune-tasks-changed', onChanged);
    return () => window.removeEventListener('rune-tasks-changed', onChanged);
  }, []);

  // "Create task" from the command palette (Cmd/Ctrl+K), which can fire from
  // any page. Already on /tasks: a direct window event opens the modal with
  // no navigation. From elsewhere: CommandPalette stashes a flag here and
  // navigates, and this effect (once data has loaded) picks it up - same
  // handoff shape as the notification deep-link below.
  useEffect(() => {
    const handler = () => openCreateModal();
    window.addEventListener('rune-open-new-task', handler);
    return () => window.removeEventListener('rune-open-new-task', handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (dataLoading) return;
    let shouldOpen = false;
    try { shouldOpen = sessionStorage.getItem('rune-deep-link-open-new-task') === 'true'; } catch { /* private mode */ }
    if (!shouldOpen) return;
    try { sessionStorage.removeItem('rune-deep-link-open-new-task'); } catch { /* ignore */ }
    openCreateModal();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataLoading]);

  // Deep-link from a notification bell click ("assigned you a task", etc.) —
  // NotificationBell stashes the target id here (no query-param/Suspense
  // wiring needed) rather than a URL param.
  useEffect(() => {
    if (dataLoading) return;
    let deepLinkId: string | null = null;
    try { deepLinkId = sessionStorage.getItem('rune-deep-link-task-id'); } catch { /* private mode */ }
    if (!deepLinkId) return;
    try { sessionStorage.removeItem('rune-deep-link-task-id'); } catch { /* ignore */ }
    if (!tasks.some(t => t.id === deepLinkId)) return;
    const id = deepLinkId;
    setExpandedPostponeTaskIds(p => ({ ...p, [id]: true }));
    requestAnimationFrame(() => {
      document.getElementById(`task-row-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }, [dataLoading, tasks]);

  const openMoveModal = (task: Task) => {
    setMoveMode('move');
    setMovingTask(task);
    setMoveDate(task.date ? getLocalDateString(task.date, userTimezone) : getCurrentDateInTimezone(userTimezone));
    setMoveReason('');
    setIsMoveModalOpen(true);
  };

  const handleMoveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!movingTask || !moveDate) return;
    if (moveMode === 'copy') {
      await createCopy(movingTask, moveDate);
      return;
    }

    // The server logs the postponement (against the day the task is moved
    // FROM, read from its stored date) - see /api/tasks/[id] `postpone`.
    try {
      const res = await fetch(`/api/tasks/${movingTask.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: moveDate,
          postpone: { reason: moveReason || null }
        })
      });

      if (res.ok) {
        setIsMoveModalOpen(false);
        setRefreshTrigger(prev => prev + 1);
        // A search by date no longer lists it, so say where it went.
        if (moveDate !== getLocalDateString(movingTask.date, userTimezone)) {
          toast('Date changed', `“${movingTask.name}” is now on ${fullDayLabel(moveDate)}.`, 'success');
        }
      } else {
        toast('Date not changed', 'Try again.', 'error');
      }
    } catch (err) {
      console.error('Failed to move task:', err);
      toast('Date not changed', 'Check your connection and try again.', 'error');
    }
  };

  // Assignment only ever applies to a team project the current user can
  // edit (Owner, or a Team Leader who's a collaborator on it) - matches the
  // /api/tasks POST permission check exactly, so the picker never offers a
  // choice the server would reject.
  const handleTaskProjectChange = async (projectId: string) => {
    setTaskProject(projectId);
    setTaskGoalId('');
    setTaskAssigneeId('');
    const project = projects.find(p => p.id === projectId);
    if (project?.teamId && project.canEdit) {
      try {
        const res = await fetch(`/api/teams/${project.teamId}`);
        if (res.ok) {
          const data = await res.json();
          setAssignableMembers(data.members || []);
        } else {
          setAssignableMembers([]);
        }
      } catch (err) {
        console.error('Error fetching team members for assignment:', err);
        setAssignableMembers([]);
      }
    } else {
      setAssignableMembers([]);
    }
  };

  const openCreateModal = () => {
    setEditingTask(null);
    setTaskName('');
    setTaskDetail('');
    setTaskProject('');
    setTaskAssigneeId('');
    setAssignableMembers([]);
    setTaskGoalId('');
    setTaskPriority('MEDIUM');
    setTaskDate(selectedDate || getCurrentDateInTimezone(userTimezone));
    setTaskSessionType('REGULAR');
    setTaskEst('1');
    setTaskContexts([...DEFAULT_CONTEXTS]);
    setTaskEffort('5');
    setTaskImpact('5');
    setTaskStatus('PENDING');
    setTaskNotes('');
    setTaskStartTime('');
    setTaskEndTime('');
    setTaskSlots([{ startTime: '', endTime: '' }]);
    setIsModalOpen(true);
  };

  const openEditModal = async (task: Task) => {
    setEditingTask(task);
    setTaskName(task.name);
    setTaskDetail(task.detail || '');
    setTaskProject(task.projectId || '');
    // Reassignment isn't supported from the edit flow yet - only at
    // creation, matching the /api/tasks POST scope - so this stays cleared.
    setTaskAssigneeId('');
    setAssignableMembers([]);
    setTaskGoalId(task.linkedGoalId || '');
    setTaskPriority(task.priority);
    setTaskDate(task.date ? getLocalDateString(task.date, userTimezone) : getCurrentDateInTimezone(userTimezone));
    setTaskSessionType(normalizeSessionType(task.sessionType));
    setTaskEst(formatNumber(task.estimatedTime));
    
    setTaskContexts(parseContexts(task.context));
    
    setTaskEffort(String(task.effort));
    setTaskImpact(String(task.impact));
    // The edit form doesn't carry the BLOCKED state (that's set via the
    // dedicated block dialog); show it as PENDING here so a save from the
    // form doesn't silently clobber the block - the user unblocks explicitly.
    setTaskStatus(task.status === 'BLOCKED' || task.status === 'CANCELLED' ? 'PENDING' : task.status);
    setTaskNotes(task.notes || '');
    setTaskStartTime((task as any).startTime || '');
    setTaskEndTime((task as any).endTime || '');

    let slots: Array<{ startTime: string; endTime: string }> = [];
    try {
      const calendarRes = await fetch('/api/calendar');
      if (calendarRes.ok) {
        const events = await calendarRes.json();
        const taskEvents = events.filter((e: any) => e.taskId === task.id);
        if (taskEvents.length > 0) {
          slots = taskEvents.map((event: any) => {
            const startD = new Date(event.start);
            const endD = new Date(event.end);
            const startHrs = String(getHourInTimezone(event.start, userTimezone, startD.getHours())).padStart(2, '0');
            const startMins = String(startD.getMinutes()).padStart(2, '0');
            const endHrs = String(getHourInTimezone(event.end, userTimezone, endD.getHours())).padStart(2, '0');
            const endMins = String(endD.getMinutes()).padStart(2, '0');
            return {
              startTime: `${startHrs}:${startMins}`,
              endTime: `${endHrs}:${endMins}`
            };
          });
        }
      }
    } catch (err) {
      console.error('Error fetching calendar events for task editing slots:', err);
    }

    if (slots.length === 0) {
      slots = [{
        startTime: (task as any).startTime || '',
        endTime: (task as any).endTime || ''
      }];
    }
    setTaskSlots(slots);
    setIsModalOpen(true);
  };

  const handleOpenExportModal = () => {
    const defaultDate = selectedDate || getCurrentDateInTimezone(userTimezone);
    setExportStartDate(defaultDate);
    setExportEndDate(defaultDate);
    
    // Set all projects to checked by default
    const projMap: Record<string, boolean> = {};
    projects.forEach(p => {
      projMap[p.id] = true;
    });
    setExportProjectIds(projMap);
    setExportStatus('ALL');
    setExportPriority('ALL');
    setIsExportModalOpen(true);
  };

  const handleGeneratePdfReport = () => {
    generateTaskPdfReport({
      tasks,
      projects,
      userTimezone,
      startDate: exportStartDate,
      endDate: exportEndDate,
      projectIds: exportProjectIds,
      status: exportStatus,
      priority: exportPriority,
    });
    setIsExportModalOpen(false);
  };

  const [isSavingTask, setIsSavingTask] = useState(false);
  const [taskFormError, setTaskFormError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskName) return;
    setTaskFormError(null);

    const validSlots = taskSlots.filter(s => s.startTime && s.endTime);
    if (validSlots.length > 0) {
      const internalValidationError = validateInternalSlots(validSlots);
      if (internalValidationError) {
        setTaskFormError(internalValidationError);
        return;
      }
      const overlaps = getOverlaps(validSlots, taskDate, events, userTimezone, editingTask?.id);
      if (overlaps.length > 0 && !allowConcurrentTasks) {
        setTaskFormError(
          `These time slots overlap with existing events or tasks: ` +
          overlaps.map(o => `${o.title} (${o.startStr}–${o.endStr})`).join(', ')
        );
        return;
      }
    }

    const body = {
      name: taskName,
      detail: taskDetail,
      projectId: taskProject || null,
      linkedGoalId: taskGoalId || null,
      priority: taskPriority,
      date: taskDate,
      sessionType: taskSessionType,
      estimatedTime: Number(taskEst),
      context: joinContexts(taskContexts),
      effort: Number(taskEffort),
      impact: Number(taskImpact),
      // Preserve an existing block: the edit form can't represent BLOCKED, so
      // omit status entirely when editing a blocked task (the block dialog is
      // the only place that clears it).
      status: editingTask?.status === 'BLOCKED' ? undefined : taskStatus,
      notes: taskNotes,
      startTime: taskSlots.length > 0 ? taskSlots[0].startTime : null,
      endTime: taskSlots.length > 0 ? taskSlots[0].endTime : null,
      slots: validSlots,
      assigneeUserId: !editingTask && taskAssigneeId ? taskAssigneeId : undefined
    };

    setIsSavingTask(true);
    try {
      let res;
      if (editingTask) {
        res = await fetch(`/api/tasks/${editingTask.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
      } else {
        res = await fetch('/api/tasks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
      }

      if (res.ok) {
        setIsModalOpen(false);
        setRefreshTrigger(prev => prev + 1);
        if (editingTask && body.status === 'COMPLETED') announceTaskCompleted({ id: editingTask.id, name: taskName }, editingTask.status);
        if (!editingTask) {
          setTimeout(() => {
            toast('Task created', `“${taskName}” was added.`, 'success');
          }, 50);
        }
      } else {
        const data = await res.json().catch(() => ({}));
        setTaskFormError(data.error || 'Couldn’t save the task. Try again.');
      }
    } catch (err) {
      console.error(err);
      setTaskFormError('Network error. Check your connection and try again.');
    } finally {
      setIsSavingTask(false);
    }
  };


  // A cancelled task back on the plan, as To do (its reason is dropped).
  const restoreTask = async (task: Task) => {
    try {
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'PENDING' })
      });
      if (res.ok) { setRefreshTrigger(prev => prev + 1); toast('Task restored', 'It’s back in To do. Give it a new time if it needs one.', 'success'); }
      else toast('Not restored', 'Try again.', 'error');
    } catch { toast('Not restored', 'Check your connection and try again.', 'error'); }
  };

  const onTaskCancelled = (updated: Task, wasCancelled: boolean) => {
    setRefreshTrigger(prev => prev + 1);
    if (wasCancelled) { toast('Reason saved', 'It shows with the task under Cancelled.', 'success'); return; }
    toast('Task cancelled', `“${updated.name}” is under Cancelled, with your reason.`, 'success', {
      id: `cancelled-${updated.id}`,
      actions: [
        { label: 'Undo', primary: true, onClick: () => restoreTask(updated) },
        { label: 'Show', onClick: () => { setStatusFilter('CANCELLED'); setExpandedPostponeTaskIds(p => ({ ...p, [updated.id]: true })); } },
      ],
    });
  };

  const toggleTaskStatus = async (task: Task) => {
    // A cancelled task's marker restores it.
    if (task.status === 'CANCELLED') { await restoreTask(task); return; }
    // A blocked task's marker is a quick "unblock" back to the active list.
    if (task.status === 'BLOCKED') {
      try {
        const res = await fetch(`/api/tasks/${task.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'PENDING' })
        });
        if (res.ok) { setRefreshTrigger(prev => prev + 1); toast('Task unblocked', 'Back on your active list.', 'success'); }
        else toast('Not saved', 'Try again.', 'error');
      } catch { toast('Not saved', 'Check your connection and try again.', 'error'); }
      return;
    }

    const taskEvents = events.filter((e: any) => e.taskId === task.id);

    // Multiple scheduled slots: "complete"/"reopen" isn't well-defined for the
    // task as a single unit, so let the user pick exactly which slot(s) were
    // done instead of forcing all-or-nothing.
    if (taskEvents.length > 1) {
      setSlotPickerModal({ isOpen: true, task, selected: initialSlotSelection(taskEvents, task.status), saving: false });
      return;
    }

    const nextStatus = task.status === 'COMPLETED' ? 'PENDING' : 'COMPLETED';
    if (nextStatus === 'COMPLETED') {
      const initialSlots: Array<{ startTime: string; endTime: string }> = [];

      if (taskEvents.length > 0) {
        taskEvents.forEach((evt: any) => {
          const startTime = getTimeInTimezone(evt.start, userTimezone);
          const endTime = getTimeInTimezone(evt.end, userTimezone);
          initialSlots.push({ startTime, endTime });
        });
      }

      if (initialSlots.length === 0) {
        const defaultStart = (task as any).startTime || '09:00';
        const defaultEnd = (task as any).endTime || '10:00';
        initialSlots.push({ startTime: defaultStart, endTime: defaultEnd });
      }

      setCompleteTaskModal({
        isOpen: true,
        task,
        slots: initialSlots
      });
    } else {
      try {
        const res = await fetch(`/api/tasks/${task.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'PENDING' })
        });
        if (res.ok) {
          setRefreshTrigger(prev => prev + 1);
        }
      } catch (e) {
        console.error(e);
      }
    }
  };

  // Saves the slot dialog: every slot whose tick changed, then the task's
  // status, worked out once from the final selection.
  const saveSlotSelection = async () => {
    const task = slotPickerModal.task;
    if (!task || slotPickerModal.saving) return;
    const slots = events.filter((e: any) => e.taskId === task.id);
    const plan = slotSelectionPlan(slots, slotPickerModal.selected);
    setSlotPickerModal(prev => ({ ...prev, saving: true }));
    try {
      const results = await Promise.all(plan.changes.map(c =>
        fetch('/api/calendar', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: c.id, completed: c.completed })
        }).then(r => r.ok, () => false)
      ));
      if (results.some(ok => !ok)) {
        setSlotPickerModal(prev => ({ ...prev, saving: false }));
        setRefreshTrigger(prev => prev + 1);
        toast('Not all slots were saved', 'Check them and try again.', 'error');
        return;
      }
      // Sent even when no slot changed, so a task left out of step with its
      // slots (every one done, task still In progress) is put right.
      const statusRes = plan.status === task.status ? null : await fetch(`/api/tasks/${task.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: plan.status })
      });
      if (statusRes && !statusRes.ok) {
        setSlotPickerModal(prev => ({ ...prev, saving: false }));
        setRefreshTrigger(prev => prev + 1);
        toast('Task status not saved', 'The slots were saved. Try again.', 'error');
        return;
      }
      const changed = new Map(plan.changes.map(c => [c.id, c.completed]));
      setEvents((prev: any[]) => prev.map(e => (changed.has(e.id) ? { ...e, completed: changed.get(e.id) } : e)));
      setTasks(prev => prev.map(t => (t.id === task.id ? { ...t, status: plan.status } : t)));
      closeSlotPicker();
      // A refetch brings in the actual time the server recounts from the slots.
      setRefreshTrigger(prev => prev + 1);
      if (plan.status === 'COMPLETED' && task.status !== 'COMPLETED') {
        announceTaskCompleted(task, task.status);
        setTimeout(() => toast('Task done', `“${task.name}” is marked done.`, 'success'), 50);
      }
    } catch (e) {
      console.error(e);
      setSlotPickerModal(prev => ({ ...prev, saving: false }));
      toast('Not saved', 'Check your connection and try again.', 'error');
    }
  };

  const handleCompleteTaskConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!completeTaskModal.task) return;
    const task = completeTaskModal.task;
    try {
      const res = await fetch(`/api/tasks/${task.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'COMPLETED',
          slots: completeTaskModal.slots.filter(s => s.startTime && s.endTime)
        })
      });
      if (res.ok) {
        setCompleteTaskModal({ isOpen: false, task: null, slots: [{ startTime: '', endTime: '' }] });
        setRefreshTrigger(prev => prev + 1);
        announceTaskCompleted(task, task.status);
        setTimeout(() => {
          toast('Task done', `“${task.name}” is marked done.`, 'success');
        }, 50);
      }
    } catch (e) {
      console.error(e);
    }
  };

  // Duplicate confirms the copy's date first (the Move dialog, in copy
  // mode). It opens on the next working day - after today, or after the
  // original's day if that's later - skipping weekly days off, leave and
  // unavailable dates. (It once posted the original's stored timestamp,
  // which the server cut to its UTC date: one day early east of UTC.)
  const handleDuplicate = (task: Task) => {
    const today = getCurrentDateInTimezone(userTimezone);
    const original = task.date ? getLocalDateString(task.date, userTimezone) : today;
    const from = original > today ? original : today;
    setMoveMode('copy');
    setMovingTask(task);
    setMoveDate(nextWorkingDay(from, parseDayEntries(schedule.workingDays), { from: schedule.availableFrom, until: schedule.availableUntil }));
    setMoveReason('');
    setIsMoveModalOpen(true);
  };

  // A copy is a new task: the original's details as they are - name,
  // project, linked objective, session type, contexts, estimate - and none
  // of its history
  // (status, time spent, postponements, assignment). Its scheduled time is
  // left empty: no slots, no start or end, ready to be planned afresh.
  const createCopy = async (task: Task, date: string) => {
    try {
      const res = await fetch('/api/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: task.name,
          detail: task.detail,
          projectId: task.projectId || undefined,
          linkedGoalId: task.projectId ? task.linkedGoalId || null : null,
          priority: task.priority,
          date,
          sessionType: task.sessionType,
          estimatedTime: task.estimatedTime,
          context: task.context,
          effort: task.effort,
          impact: task.impact,
          status: 'PENDING',
          notes: task.notes
        })
      });
      if (res.ok) {
        setIsMoveModalOpen(false);
        setRefreshTrigger(prev => prev + 1);
        toast('Task copied', `“${task.name}” is on ${new Date(`${date}T12:00:00Z`).toLocaleDateString([], { day: 'numeric', month: 'short', timeZone: 'UTC' })}.`, 'success');
      } else {
        toast('Couldn’t copy the task', 'Try again.', 'error');
      }
    } catch (e) {
      console.error(e);
      toast('Couldn’t copy the task', 'Try again.', 'error');
    }
  };

  const respondToAssignment = async (task: Task, action: 'accept' | 'decline') => {
    let reason: string | undefined;
    if (action === 'decline') {
      const result = await prompt({ title: 'Decline this task?', message: 'Add a reason (optional).', confirmLabel: 'Decline task' });
      if (result === null) return;
      reason = result || undefined;
    }
    try {
      const res = await fetch(`/api/tasks/${task.id}/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, reason })
      });
      if (res.ok) {
        toast(action === 'accept' ? 'Task accepted' : 'Task declined', `“${task.name}”`, 'success');
        setRefreshTrigger(prev => prev + 1);
      } else {
        const data = await res.json().catch(() => ({}));
        toast('Not saved', data.error || 'Couldn’t send your response. Try again.', 'error');
      }
    } catch (e) {
      console.error(e);
      toast('Not saved', 'Check your connection and try again.', 'error');
    }
  };

  const handleDelete = async (taskId: string) => {
    if (!(await confirm({ title: 'Delete this task?', message: 'This also removes its calendar time slots. You can’t undo this.', confirmLabel: 'Delete task', danger: true }))) return;
    try {
      const res = await fetch(`/api/tasks/${taskId}`, {
        method: 'DELETE'
      });
      if (res.ok) {
        setRefreshTrigger(prev => prev + 1);
      }
    } catch (e) {
      console.error(e);
    }
  };

  // Generate 7 days centered around calendarCenter
  const daysOfWeekList = React.useMemo(() => {
    const days = [];
    const center = new Date(calendarCenter);
    for (let i = -3; i <= 3; i++) {
      const d = new Date(center);
      d.setUTCDate(center.getUTCDate() + i);
      days.push(d);
    }
    return days;
  }, [calendarCenter]);

  const shiftCalendar = (offsetDays: number) => {
    setCalendarCenter(prev => {
      const d = new Date(prev);
      d.setUTCDate(d.getUTCDate() + offsetDays);
      return d;
    });
  };

  // Show one day: bring it into the strip and leave any search.
  const goToDay = (key: string) => {
    setSelectedDate(key);
    setCalendarCenter(new Date(`${key}T12:00:00Z`));
    setSearchQuery('');
  };
  const dayPickerRef = useRef<HTMLInputElement>(null);

  // Filter tasks based on selected filters and mini calendar selection
  // Tasks on the selected day only (by scheduled date). Everything date-scoped
  // on this page - the list, the tab counts, the header summary - starts here.
  const dayTasks = React.useMemo(() => tasksOnDate(tasks, selectedDate, userTimezone), [tasks, selectedDate, userTimezone]);

  // Searching looks through every date, not just the selected day: you search
  // for a task because you don't know where it is. The query can be a name or
  // a date (lib/taskSearch).
  const searchText = searchQuery.trim().toLowerCase();
  const searching = searchText !== '';
  const searchDate = React.useMemo(() => parseDateQuery(searchText, getCurrentDateInTimezone(userTimezone)), [searchText, userTimezone]);
  const scopeDate = searching ? null : selectedDate;
  const scopeTasks = searching ? tasks : dayTasks;

  const matchesFilters = React.useCallback((t: Task) => {
    {
      // Search filter
      if (searchText
        && !t.name.toLowerCase().includes(searchText)
        && !t.detail?.toLowerCase().includes(searchText)
        && !(searchDate && matchesDateQuery(getLocalDateString(t.date, userTimezone), searchDate))) {
        return false;
      }
      // Status is applied at the grouping stage (the segmented bar), not here,
      // so "Postponed" can cut across all three states.
      // Priority filter
      if (priorityFilter !== 'ALL' && t.priority !== priorityFilter) return false;
      // Context filter
      if (contextFilter !== 'ALL' && !hasContext(t.context, contextFilter)) return false;
      // Project filter
      if (projectFilter !== 'ALL' && t.projectId !== projectFilter) return false;

      return true;
    }
  }, [searchText, searchDate, userTimezone, priorityFilter, contextFilter, projectFilter]);
  const filteredTasks = React.useMemo(() => scopeTasks.filter(matchesFilters), [scopeTasks, matchesFilters]);

  // Postponed is about where a task was moved FROM, not where it is now: the
  // selected day's Postponed tab lists the tasks postponed off that day,
  // wherever they're scheduled today (a task moved from today to tomorrow
  // shows here under today, and in tomorrow's ordinary list - not tomorrow's
  // Postponed).
  const postponedTasks = React.useMemo(
    () => tasksPostponedFrom(tasks, scopeDate, userTimezone).filter(matchesFilters),
    [tasks, scopeDate, userTimezone, matchesFilters]
  );
  const postponedDayTasks = React.useMemo(() => tasksPostponedFrom(tasks, selectedDate, userTimezone), [tasks, selectedDate, userTimezone]);
  // Cancelled tasks planned for the selected day (all of them with no day
  // picked), newest cancellation first.
  const cancelledDayTasks = React.useMemo(() => tasksOnDate(cancelledAll, selectedDate, userTimezone), [cancelledAll, selectedDate, userTimezone]);
  const cancelledTasks = React.useMemo(
    () => (searching ? cancelledAll : cancelledDayTasks).filter(matchesFilters).sort((a, b) => String(b.cancelledAt || '').localeCompare(String(a.cancelledAt || ''))),
    [searching, cancelledAll, cancelledDayTasks, matchesFilters]
  );

  // Sort tasks
  const sortTasks = React.useCallback((list: Task[]) => {
    return [...list].sort((a, b) => {
      if (sortBy === 'date') {
        // Search results run newest first; a day's list, earliest first.
        const byDate = new Date(a.date).getTime() - new Date(b.date).getTime();
        return searching ? -byDate : byDate;
      }
      if (sortBy === 'priority') {
        const weight = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };
        return weight[b.priority] - weight[a.priority];
      }
      if (sortBy === 'estimatedTime') {
        return b.estimatedTime - a.estimatedTime;
      }
      if (sortBy === 'impact') {
        return b.impact - a.impact;
      }
      if (sortBy === 'effort') {
        return b.effort - a.effort;
      }
      return 0;
    });
  }, [sortBy, searching]);

  // Group by Date key (YYYY-MM-DD)
  const formatTasks = React.useCallback((list: Task[]) => {
    return list.map(t => {
      // The task's day in the account's timezone (its stored timestamp is
      // local midnight, which in UTC can fall on the previous date).
      const datePart = t.date ? getLocalDateString(t.date, userTimezone) : '';
      const formattedPlannedDate = datePart
        ? new Date(`${datePart}T12:00:00Z`).toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' })
        : 'Invalid date';

      const parsedHistory = parsePostponeHistory(t.postponeHistory).map((entry) => ({
        ...entry,
        entryOrig: formatPostponeDay(entry.originalDate, userTimezone),
        entryDest: formatPostponeDay(entry.newDate, userTimezone),
      }));

      return {
        ...t,
        formattedPlannedDate,
        parsedHistory
      };
    });
  }, [userTimezone]);
  const formattedTasksList = React.useMemo(() => formatTasks(sortTasks(filteredTasks)), [formatTasks, sortTasks, filteredTasks]);
  const formattedPostponedList = React.useMemo(() => formatTasks(sortTasks(postponedTasks)), [formatTasks, sortTasks, postponedTasks]);
  const formattedCancelledList = React.useMemo(() => formatTasks(cancelledTasks), [formatTasks, cancelledTasks]);

  // The mockup groups tasks by STATE (In progress / To do / Done), not by date.
  // The date rail narrows the set; this decides the sections shown within it.
  const STATE_GROUPS = [
    { key: 'IN_PROGRESS', label: 'In progress' },
    { key: 'BLOCKED', label: 'Blocked' },
    { key: 'PENDING', label: 'To do' },
    { key: 'COMPLETED', label: 'Done' },
  ] as const;

  const groupedByState = React.useMemo((): Array<{ key: string; label: string; tasks: typeof formattedTasksList }> => {
    // Cancelled: one section of its own, newest cancellation first.
    if (statusFilter === 'CANCELLED') {
      return formattedCancelledList.length ? [{ key: 'CANCELLED', label: 'Cancelled', tasks: formattedCancelledList }] : [];
    }
    const base = statusFilter === 'POSTPONED' ? formattedPostponedList : formattedTasksList;
    return STATE_GROUPS
      // To do is in the user's own order (drag to arrange); the other
      // sections keep their existing order.
      .map(g => ({ ...g, tasks: g.key === 'PENDING' && !searching ? sortByManualOrder(base.filter(t => t.status === g.key)) : base.filter(t => t.status === g.key) }))
      .filter(g => {
        if (statusFilter === 'ALL' || statusFilter === 'POSTPONED') return g.tasks.length > 0;
        return g.key === statusFilter;
      });
  }, [formattedTasksList, formattedPostponedList, formattedCancelledList, statusFilter, searching]);

  // One task row, shared by every section. `dragHandle` is only passed in
  // the To do section (ReorderableTaskList); it sits in the left gutter so
  // rows line up the same in every section.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const renderTaskRow = (task: any, dragHandle: React.ReactNode = null) => {
                  const isCompleted = task.status === 'COMPLETED';
                  const isInProgress = task.status === 'IN_PROGRESS';
                  const isBlocked = task.status === 'BLOCKED';
                  const isCancelledRow = task.status === 'CANCELLED';
                  const pendingAcceptance = task.assignmentStatus === 'PENDING_ACCEPTANCE';
                  const declined = task.assignmentStatus === 'DECLINED';
                  const linkedProject = projects.find(p => p.id === task.projectId);
                  const postponeCount = getPostponeCount(task);
                  const expanded = !!expandedPostponeTaskIds[task.id];
                  // Rows from more than one day say which day each is on.
                  const dayKey = view === 'list' && !scopeDate ? getLocalDateString(task.date, userTimezone) : '';
                  // A finished task shows the time it actually took (a 3h
                  // task done in 2.5h reads 2h30m); the rest show the estimate.
                  const mins = Math.round(taskPlanHours(task) * 60);
                  const durStr = mins <= 0 ? '–' : mins < 60 ? `${mins}m` : (mins % 60 ? `${Math.floor(mins / 60)}h${mins % 60}m` : `${Math.floor(mins / 60)}h`);
                  const showsActual = isCompleted && (task.actualTime || 0) > 0;
                  const durTitle = showsActual
                    ? `Took ${formatHours(task.actualTime)}${task.estimatedTime > 0 ? ` · ${formatHours(task.estimatedTime)} planned` : ''}`
                    : task.estimatedTime > 0 ? `${formatHours(task.estimatedTime)} planned` : 'No estimate';
                  return (
                    <div key={task.id} id={`task-row-${task.id}`}>
                      <div
                        className={`group relative flex items-center gap-x-3 gap-y-1 rounded-[8px] px-2 py-3 -mx-2 transition-colors hover:bg-surface ${dayKey ? 'flex-wrap sm:flex-nowrap' : ''}`}
                      >
                        {dragHandle}
                        <button
                          onClick={() => toggleTaskStatus(task)}
                          className="shrink-0 text-ink-faint hover:text-foreground transition-colors"
                          title={isCancelledRow ? 'Restore task' : isCompleted ? 'Reopen task' : isBlocked ? 'Unblock task' : 'Mark done'}
                          aria-label={isCancelledRow ? `Restore ${task.name}` : undefined}
                        >
                          {isCancelledRow ? <CircleSlash className="w-[18px] h-[18px] text-ink-faint" />
                            : isCompleted ? <CheckCircle2 className="w-[18px] h-[18px] text-primary" />
                            : isBlocked ? <Ban className="w-[18px] h-[18px] text-[var(--color-data-slate)]" />
                            : isInProgress ? <CircleDot className="w-[18px] h-[18px] text-primary" />
                            : <Circle className="w-[18px] h-[18px]" strokeWidth={1.6} />}
                        </button>

                        <button
                          onClick={() => setExpandedPostponeTaskIds(p => ({ ...p, [task.id]: !p[task.id] }))}
                          className="flex-1 min-w-0 text-left flex items-center gap-2"
                        >
                          <span className={`text-[14.5px] truncate ${isCompleted ? 'line-through text-ink-faint' : isCancelledRow ? 'text-ink-secondary' : 'text-foreground font-medium'}`}>
                            {task.name}
                          </span>
                          {isCancelledRow && task.cancelReason && (
                            <span className="min-w-0 hidden sm:inline truncate text-[12.5px] italic text-ink-faint" title={task.cancelReason}>
                              <span className="sr-only">Cancelled: </span>{task.cancelReason}
                            </span>
                          )}
                          {isBlocked && (task.blockedOnName || task.blockedReason) && (
                            <span className="shrink-0 hidden sm:inline text-[12.5px] text-ink-secondary truncate max-w-[16rem]" title={task.blockedReason || undefined}>
                              {task.blockedOnName ? `waiting on ${task.blockedOnName}` : task.blockedReason}
                            </span>
                          )}
                          {pendingAcceptance && (
                            <span className="shrink-0 text-[10px] font-semibold text-primary truncate max-w-[14rem]">
                              {task.assignedByName ? `assigned by ${task.assignedByName}` : 'assigned to you'} · awaiting your response
                            </span>
                          )}
                          {declined && (
                            <span className="shrink-0 text-[10px] font-semibold text-danger truncate max-w-[14rem]" title={task.declineReason || undefined}>
                              declined
                            </span>
                          )}
                          {statusFilter === 'POSTPONED' && scopeDate && getLocalDateString(task.date, userTimezone) !== scopeDate && (
                            <span className="shrink-0 text-[12px] text-ink-secondary" title="Postponed off this day; scheduled on its new date">
                              moved to {task.formattedPlannedDate}
                            </span>
                          )}
                          {task.sessionType === 'DEEP_WORK' && <Flame className="w-3 h-3 shrink-0 text-ink-faint" />}
                          {task.sessionType === 'FOCUS' && <Brain className="w-3 h-3 shrink-0 text-ink-faint" />}
                          {postponeCount > 0 && (
                            <span className="shrink-0 text-[12px] text-ink-faint" title={`Postponed ${postponeCount}×`}>
                              moved {postponeCount}×
                            </span>
                          )}
                          {isInProgress && <InProgressLabel task={task} events={events} timezone={userTimezone} showSlot />}
                        </button>

                        {/* The task's day, and the way to change it. Under the
                            name on a phone, in the row from sm up. */}
                        {dayKey && (
                          <div className="order-last flex basis-full items-center gap-1 pl-[24px] sm:order-none sm:basis-auto sm:pl-0">
                            {isCancelledRow ? (
                              <span className="px-1.5 text-[12.5px] tabular-nums text-ink-faint">{fullDayLabel(dayKey)}</span>
                            ) : (
                              <>
                                <button
                                  onClick={() => openMoveModal(task)}
                                  className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-[7px] px-1.5 text-[12.5px] tabular-nums text-ink-secondary transition-colors hover:bg-surface-sunken hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                                  title="Change the date"
                                  aria-label={`Move task, now on ${fullDayLabel(dayKey)}`}
                                >
                                  <CalendarIcon className="h-3.5 w-3.5 text-ink-faint" aria-hidden="true" />
                                  {fullDayLabel(dayKey)}
                                </button>
                                <button onClick={() => openEditModal(task)} className="grid h-7 w-7 place-items-center rounded-[7px] text-ink-faint transition-colors hover:bg-surface-sunken hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40" title="Edit" aria-label="Edit task">
                                  <Edit3 className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        )}

                        <div className="flex items-center gap-2.5 shrink-0">
                          {pendingAcceptance && (
                            <div className="flex items-center gap-1">
                              <button
                                onClick={() => respondToAssignment(task, 'accept')}
                                className="flex items-center gap-1 px-2 py-1 rounded-[3px] bg-primary hover:bg-primary-hover text-primary-foreground text-[11px] font-semibold transition-colors"
                              >
                                <Check className="w-3 h-3" /> Accept
                              </button>
                              <button
                                onClick={() => respondToAssignment(task, 'decline')}
                                className="flex items-center gap-1 px-2 py-1 rounded-[3px] border border-border-strong hover:bg-surface-sunken text-ink-secondary text-[11px] font-semibold transition-colors"
                              >
                                <X className="w-3 h-3" /> Decline
                              </button>
                            </div>
                          )}
                          {linkedProject && (
                            <span className="hidden sm:inline-flex items-center gap-1.5 text-[13px] text-ink-secondary whitespace-nowrap max-w-[12rem]" title={linkedProject.name}>
                              <span className="h-2 w-2 shrink-0 rounded-[2px]" style={{ backgroundColor: linkedProject.color || 'var(--border-strong)' }} aria-hidden="true" />
                              <span className="truncate">{linkedProject.name}</span>
                            </span>
                          )}
                          <span className={`hidden md:inline w-14 text-right text-[12.5px] font-medium ${task.priority === 'CRITICAL' ? 'text-danger' : task.priority === 'HIGH' ? 'text-warning' : 'text-ink-faint'}`} title={`${task.priority.toLowerCase()} priority · effort ${task.effort} · impact ${task.impact}`}>
                            <span className="sr-only">Priority </span>{task.priority === 'CRITICAL' ? 'Critical' : task.priority === 'HIGH' ? 'High' : task.priority === 'MEDIUM' ? 'Medium' : 'Low'}
                          </span>
                          <span className="text-[13px] text-ink-secondary tabular-nums w-12 text-right" title={durTitle}>{durStr}</span>

                          <div className="hidden group-hover:flex group-focus-within:flex items-center gap-0.5">
                            {linkedProject?.teamId && (
                              <button onClick={() => setDiscussingTask(task)} className="p-1 text-ink-faint hover:text-foreground rounded-[3px] hover:bg-surface-sunken transition-colors" title="Discuss this task" aria-label="Discuss this task">
                                <MessageSquare className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {isCancelledRow && (
                              <>
                                <button onClick={() => restoreTask(task)} className="inline-flex items-center gap-1 rounded-[3px] px-1.5 py-1 text-[12px] font-medium text-ink-secondary hover:bg-surface-sunken hover:text-foreground transition-colors" title="Restore to To do">
                                  <RotateCcw className="w-3.5 h-3.5" /> Restore
                                </button>
                                <button onClick={() => setCancellingTask(task)} className="p-1 text-ink-faint hover:text-foreground rounded-[3px] hover:bg-surface-sunken transition-colors" title="Edit the reason" aria-label="Edit the cancel reason">
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                            {!isCompleted && !isCancelledRow && (
                              <button onClick={() => setBlockingTask(task)} className={`p-1 rounded-[3px] hover:bg-surface-sunken transition-colors ${isBlocked ? 'text-[var(--color-data-slate)]' : 'text-ink-faint hover:text-foreground'}`} title={isBlocked ? 'Edit block' : 'Mark blocked'} aria-label={isBlocked ? 'Edit block' : 'Mark blocked'}>
                                <Ban className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {/* Already beside the date when the row shows one. */}
                            {!isCancelledRow && !dayKey && (
                              <>
                                <button onClick={() => openEditModal(task)} className="p-1 text-ink-faint hover:text-foreground rounded-[3px] hover:bg-surface-sunken transition-colors" title="Edit" aria-label="Edit task">
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                                <button onClick={() => openMoveModal(task)} className="p-1 text-ink-faint hover:text-foreground rounded-[3px] hover:bg-surface-sunken transition-colors" title="Move (postpone)" aria-label="Move task">
                                  <CalendarIcon className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                            {!isCompleted && !isCancelledRow && (
                              <button onClick={() => setCancellingTask(task)} className="p-1 text-ink-faint hover:text-danger rounded-[3px] hover:bg-danger-soft transition-colors" title="Cancel task (asks why)" aria-label="Cancel task">
                                <CircleSlash className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button onClick={() => handleDuplicate(task)} className="p-1 text-ink-faint hover:text-foreground rounded-[3px] hover:bg-surface-sunken transition-colors" title="Duplicate" aria-label="Duplicate task">
                              <Copy className="w-3.5 h-3.5" />
                            </button>
                            <button onClick={() => handleDelete(task.id)} className="p-1 text-ink-faint hover:text-danger rounded-[3px] hover:bg-danger-soft transition-colors" title="Delete" aria-label="Delete task">
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        {isInProgress && <InProgressStrip task={task} events={events} timezone={userTimezone} />}
                      </div>

                      {expanded && (
                        <div className="pb-4 pl-8 pr-2 text-[13.5px] text-ink-secondary space-y-2">
                          {isCancelledRow && (
                            <p className="leading-relaxed flex items-start gap-1.5">
                              <CircleSlash className="w-3.5 h-3.5 mt-0.5 shrink-0 text-ink-faint" />
                              <span>
                                Cancelled{task.cancelledAt ? ` on ${new Date(task.cancelledAt).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric', timeZone: userTimezone })}` : ''}: <span className="text-foreground">{task.cancelReason || 'no reason given'}</span>
                                {' '}<button onClick={() => setCancellingTask(task)} className="underline hover:text-foreground">Edit</button>
                              </span>
                            </p>
                          )}
                          {isBlocked && (
                            <p className="leading-relaxed text-[var(--color-data-slate)] flex items-start gap-1.5">
                              <Ban className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                              <span>
                                Blocked{task.blockedOnName ? ` · waiting on ${task.blockedOnName}` : ''}
                                {task.blockedReason ? `: ${task.blockedReason}` : ''}.{' '}
                                <button onClick={() => setBlockingTask(task)} className="underline hover:text-foreground">Edit</button>
                              </span>
                            </p>
                          )}
                          {declined && (
                            <p className="leading-relaxed text-danger flex items-start gap-1.5">
                              <X className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                              <span>
                                You declined this task{task.declineReason ? `: ${task.declineReason}` : ''}.
                              </span>
                            </p>
                          )}
                          {task.detail && <p className="leading-relaxed whitespace-pre-wrap">{task.detail}</p>}
                          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-faint tabular-nums">
                            <span>planned {task.formattedPlannedDate}</span>
                            {isInProgress && (() => {
                              const slot = currentSlot(getTaskSlotIntervals(task, events, userTimezone), new Date());
                              return slot ? <span>scheduled {formatSlotWindow(slot, userTimezone)}</span> : null;
                            })()}
                            {isCompleted && <span>actual {(task.actualTime || 0).toFixed(1)}h</span>}
                            {!isCompleted && (() => {
                              const el = getTaskElapsed(task, events, userTimezone);
                              return el.minutes > 0 ? (
                                <span className={el.state === 'ongoing' ? 'font-medium text-primary' : ''} title="Time elapsed since the scheduled start (counted until it's marked done)">
                                  {formatElapsedMinutes(el.minutes)} {el.state === 'ongoing' ? 'so far' : 'elapsed'}
                                </span>
                              ) : null;
                            })()}
                            {isCompleted && (
                              <span className={(task.timeDifference || 0) >= 0 ? 'text-warning' : 'text-success'}>
                                {(task.timeDifference || 0) >= 0 ? '+' : ''}{(task.timeDifference || 0).toFixed(1)}h vs plan
                              </span>
                            )}
                            {contextsText(task.context) && <span title="Context">{contextsText(task.context)}</span>}
                            <span>effort {task.effort}/10 · impact {task.impact}/10</span>
                          </div>
                          {task.parsedHistory && task.parsedHistory.length > 0 && (
                            <div className="border-t border-border pt-2 space-y-1">
                              <p className="font-mono text-[11.5px] text-ink-faint">Postpone history</p>
                              {task.parsedHistory.map((entry: any, i: number) => (
                                <p key={i} className="font-mono text-[10px] text-ink-faint">{entry.entryOrig} → {entry.entryDest}</p>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
  };

  // Saves a To do drag: the moved task usually gets one new manualOrder
  // between its neighbours (lib/taskOrder planReorder). Applied locally first
  // so the list doesn't jump back while the save is in flight.
  const commitTodoOrder = async (nextIds: string[], movedId: string) => {
    const byId = new Map(tasks.map(t => [t.id, t]));
    const next = nextIds.map(id => byId.get(id)).filter(Boolean) as Task[];
    const writes = planReorder(next, movedId);
    if (writes.length === 0) return;
    const value = new Map(writes.map(w => [w.id, w.manualOrder]));
    setTasks(prev => prev.map(t => (value.has(t.id) ? { ...t, manualOrder: value.get(t.id)! } : t)));
    try {
      const res = await fetch('/api/tasks/reorder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orders: writes }),
      });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      toast('Couldn’t save the new order', 'Try again.', 'error');
      setRefreshTrigger(prev => prev + 1);
    }
  };

  const totalShown = groupedByState.reduce((n, g) => n + g.tasks.length, 0);
  const statusCounts = React.useMemo(() => countByStatusTab(filteredTasks, postponedTasks.length, cancelledTasks.length), [filteredTasks, postponedTasks, cancelledTasks]);
  const dayCounts = React.useMemo(() => countByStatusTab(dayTasks, postponedDayTasks.length, cancelledDayTasks.length), [dayTasks, postponedDayTasks, cancelledDayTasks]);

  // Pre-calculate task counts per day for the mini-calendar indicators
  const tasksByDateMap = React.useMemo(() => {
    const map: Record<string, Task[]> = {};
    tasks.forEach(t => {
      const dateKey = getLocalDateString(t.date, userTimezone);
      if (!map[dateKey]) {
        map[dateKey] = [];
      }
      map[dateKey].push(t);
    });
    return map;
  }, [tasks, userTimezone]);

  const todayStr = React.useMemo(() => getCurrentDateInTimezone(userTimezone), [userTimezone]);

  // The calendar shows every task the project / priority / search filters
  // let through, on its scheduled day. (Status tabs act on the list below.)
  const calendarEntries = React.useMemo(
    () => (view === 'calendar' ? groupTasksByDay(tasks.filter(matchesFilters), events, userTimezone) : {}),
    [view, tasks, matchesFilters, events, userTimezone]
  );
  const shownMonth = calendarMonth ?? monthOf(selectedDate ?? todayStr);
  const dayHours = workdayHours(schedule.workStart, schedule.workEnd);

  // Each day on the calendar: its kind (working, leave, sick...) and the
  // hours worked, the same "hours worked" Analytics counts (slots and tasks
  // marked done; today also counts slots under way). A whole day's work,
  // whatever the filters - the shade is about the day, not one project.
  const calendarDayInfo = React.useMemo(() => {
    const out: Record<string, DayInfo> = {};
    if (view !== 'calendar') return out;
    const entries = parseDayEntries(schedule.workingDays);
    const availability = { from: schedule.availableFrom, until: schedule.availableUntil };
    const eventsByDay: Record<string, any[]> = {};
    for (const e of events) {
      const k = getLocalDateString(e.start, userTimezone);
      if (k) (eventsByDay[k] ??= []).push(e);
    }
    const now = new Date();
    // Every day on the grid, neighbouring months' included: the collapsed
    // week shows them all in full.
    for (const { key } of monthGrid(shownMonth).flat()) {
      const entry = entries.get(key);
      out[key] = {
        kind: dayKind(key, entries, availability),
        reason: entry?.typed ? entry.comment : '',
        worked: key > todayStr ? 0 : calculateOccupiedHoursFromItems(key, tasksByDateMap[key] || [], eventsByDay[key] || [], userTimezone, undefined, key === todayStr ? now : undefined),
      };
    }
    return out;
  }, [view, schedule, events, userTimezone, shownMonth, todayStr, tasksByDateMap]);

  // Hours per day (estimates, or the actual time of finished tasks), for the
  // week strip and the To do heading. Follows the project / priority / search
  // filters, like the list it sits above.
  const plannedByDay = React.useMemo(() => {
    const out: Record<string, number> = {};
    for (const t of tasks) {
      if (!matchesFilters(t)) continue;
      const k = getLocalDateString(t.date, userTimezone);
      if (k) out[k] = (out[k] ?? 0) + taskPlanHours(t);
    }
    return out;
  }, [tasks, matchesFilters, userTimezone]);

  // A task picked on the calendar: show its day below, open its row and
  // bring it into view.
  const openTaskFromCalendar = (task: Task, dayKey: string) => {
    setCalendarMonth(monthOf(dayKey));
    setSelectedDate(dayKey);
    setCalendarCollapsed(true);
    setStatusFilter('ALL');
    setExpandedPostponeTaskIds(p => ({ ...p, [task.id]: true }));
    const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    window.setTimeout(() => {
      document.getElementById(`task-row-${task.id}`)?.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
    }, 60);
  };

  const isToday = (dateString: string) => {
    return dateString === todayStr;
  };

  const selectedProjGoals = React.useMemo(() => {
    const selectedProj = projects.find(p => p.id === taskProject);
    const goals: Goal[] = [];
    if (selectedProj && selectedProj.goals) {
      try {
        const parsed = JSON.parse(selectedProj.goals);
        if (Array.isArray(parsed)) {
          goals.push(...parsed);
        }
      } catch {
        const lines = selectedProj.goals.split('\n').filter(Boolean);
        lines.forEach((g, i) => goals.push({ id: String(i), text: g, completed: false }));
      }
    }
    return goals;
  }, [projects, taskProject]);

  if (dataLoading) {
    return (
      <div className="space-y-8 animate-pulse">
        <div className="flex justify-between items-center gap-4">
          <div className="h-9 w-56 bg-surface-raised rounded-[var(--radius-md)]" />
          <div className="flex gap-3">
            <div className="h-10 w-32 bg-surface-raised rounded-[var(--radius-md)]" />
            <div className="h-10 w-32 bg-surface-raised rounded-[var(--radius-md)]" />
          </div>
        </div>
        <div className="h-24 bg-surface-raised rounded-[var(--radius-lg)]" />
        <div className="space-y-3">
          <div className="h-16 bg-surface-raised rounded-[var(--radius-lg)]" />
          <div className="h-16 bg-surface-raised rounded-[var(--radius-lg)]" />
          <div className="h-16 bg-surface-raised rounded-[var(--radius-lg)]" />
          <div className="h-16 bg-surface-raised rounded-[var(--radius-lg)]" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <PageHeader
        className=""
        title="Tasks"
        subtitle={`${dayCounts.ALL - dayCounts.COMPLETED} open · ${dayCounts.IN_PROGRESS} in progress${dayCounts.BLOCKED > 0 ? ` · ${dayCounts.BLOCKED} blocked` : ''}${selectedDate ? (selectedDate === todayStr ? ' today' : ` on ${fullDayLabel(selectedDate)}`) : ''}`}
        actions={
          <>
            <Button variant="ghost" onClick={handleOpenExportModal}><Download className="w-4 h-4 text-ink-faint" /> Export</Button>
            <Button onClick={openCreateModal}><Plus className="w-4 h-4" /> New task</Button>
          </>
        }
      />
      {loadFailed && <LoadError what="your tasks" onRetry={() => setRefreshTrigger((n) => n + 1)} />}

      {/* View switch + date rail + project / priority filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="View" className="inline-flex rounded-[10px] bg-surface-sunken p-0.5">
          {(['list', 'calendar'] as const).map(v => (
            <button
              key={v}
              onClick={() => chooseView(v)}
              aria-pressed={view === v}
              className={`inline-flex h-8 items-center gap-1.5 rounded-[8px] px-2.5 text-[13px] transition-colors ${
                view === v ? 'bg-surface text-foreground font-medium shadow-[0_0_0_1px_var(--color-border)]' : 'text-ink-secondary hover:text-foreground'
              }`}
            >
              {v === 'list' ? <ListIcon className="w-3.5 h-3.5" /> : <CalendarIcon className="w-3.5 h-3.5" />}
              {v === 'list' ? 'List' : 'Calendar'}
            </button>
          ))}
        </div>
        {view === 'list' && (
        <div className="flex flex-wrap items-center gap-1 sm:gap-1.5">
          <button
            onClick={() => shiftCalendar(-7)}
            className="grid h-8 w-7 sm:w-8 place-items-center text-ink-faint hover:text-foreground hover:bg-surface-sunken rounded-[8px] transition-colors"
            title="Previous week" aria-label="Previous week"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <div className="flex gap-0.5 sm:gap-1">
            {daysOfWeekList.map((d, index) => {
              const formatted = getLocalDateString(d, userTimezone);
              const isSel = scopeDate === formatted;
              const isTod = isToday(formatted);
              const dayTasks = tasksByDateMap[formatted] || [];
              const hasOpen = dayTasks.some(t => t.status !== 'COMPLETED');
              const planned = plannedByDay[formatted] ?? 0;
              const longDate = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
              return (
                <button
                  key={index}
                  onClick={() => { setSelectedDate(isSel ? null : formatted); setSearchQuery(''); }}
                  title={longDate}
                  aria-label={`${longDate}${planned > 0 ? `, ${formatHours(planned)} planned` : ''}`}
                  aria-pressed={isSel}
                  className={`flex flex-col items-center justify-center w-9 sm:w-11 h-[60px] rounded-[10px] transition-colors relative ${
                    isSel
                      ? 'bg-foreground text-background'
                      : isTod
                        ? 'bg-surface shadow-[0_0_0_1px_var(--border-strong)] text-foreground'
                        : 'text-ink-secondary hover:bg-surface hover:text-foreground'
                  }`}
                >
                  {/* No opacity fade here - stacking it on top of the already-muted
                      inherited text color pushed contrast to 2.96:1 (axe-core), well
                      under WCAG AA's 4.5:1 for this real (non-decorative) label. */}
                  <span className="text-[11.5px]">
                    {d.toLocaleDateString([], { weekday: 'short' }).slice(0, 3)}
                  </span>
                  <span className="font-serif text-[18px] font-medium leading-tight tabular-nums">{d.getDate()}</span>
                  {/* The day's planned hours; a dot when its tasks have no estimate. */}
                  {planned > 0 ? (
                    <span className={`mt-px text-[10.5px] font-medium leading-none tabular-nums ${isSel ? 'text-background/80' : hasOpen ? 'text-ink-secondary' : 'text-primary'}`}>
                      {formatHours(planned)}
                    </span>
                  ) : dayTasks.length > 0 ? (
                    <span className={`mt-1 w-1 h-1 rounded-full ${isSel ? 'bg-background/70' : hasOpen ? 'bg-ink-faint' : 'bg-primary'}`} />
                  ) : (
                    <span className="mt-px h-[10.5px]" />
                  )}
                </button>
              );
            })}
          </div>
          <button
            onClick={() => shiftCalendar(7)}
            className="grid h-8 w-7 sm:w-8 place-items-center text-ink-faint hover:text-foreground hover:bg-surface-sunken rounded-[8px] transition-colors"
            title="Next week" aria-label="Next week"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          {/* Any date, however far off: the button opens the browser's own
              date picker, anchored to the input beneath it. */}
          <div className="relative h-8 w-8">
            <input
              ref={dayPickerRef}
              type="date"
              tabIndex={-1}
              aria-hidden="true"
              data-testid="go-to-date"
              value={scopeDate ?? ''}
              onChange={(e) => { if (e.target.value >= '1900') goToDay(e.target.value); }}
              className="pointer-events-none absolute inset-0 h-8 w-8 opacity-0"
            />
            <button
              onClick={() => { try { dayPickerRef.current?.showPicker(); } catch { dayPickerRef.current?.focus(); } }}
              className="absolute inset-0 grid place-items-center text-ink-faint hover:text-foreground hover:bg-surface-sunken rounded-[8px] transition-colors"
              title="Go to a date" aria-label="Go to a date"
            >
              <CalendarIcon className="w-4 h-4" />
            </button>
          </div>
          {scopeDate ? (
            <button
              onClick={() => { setSelectedDate(null); setCalendarCenter(anchorForToday(userTimezone)); }}
              className="ml-1 text-[13px] text-ink-secondary hover:text-foreground transition-colors"
            >
              Clear
            </button>
          ) : (
            <button
              onClick={() => goToDay(getCurrentDateInTimezone(userTimezone))}
              className="ml-1 text-[13px] text-ink-secondary hover:text-foreground transition-colors"
            >
              Today
            </button>
          )}
        </div>
        )}
        </div>

        <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
          {view === 'calendar' && (
            <div className="relative min-w-0 flex-1 sm:flex-none">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-faint" aria-hidden="true" />
              <input
                type="text"
                placeholder="Find by name or date…"
                aria-label="Find a task"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-9 w-full sm:w-48 bg-surface border border-border rounded-[9px] pl-9 pr-3 text-[13.5px] text-foreground placeholder-ink-faint focus:outline-none focus:border-border-strong"
              />
            </div>
          )}
          <select
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
            aria-label="Filter by project"
            className="h-9 min-w-0 flex-1 truncate sm:max-w-[16rem] sm:flex-none bg-surface border border-border rounded-[9px] px-2.5 text-[13px] text-foreground focus:outline-none focus:border-border-strong"
          >
            <option value="ALL">All projects</option>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            aria-label="Filter by priority"
            className="h-9 bg-surface border border-border rounded-[9px] px-2.5 text-[13px] text-foreground focus:outline-none focus:border-border-strong"
          >
            <option value="ALL">Any priority</option>
            <option value="CRITICAL">Critical</option>
            <option value="HIGH">High</option>
            <option value="MEDIUM">Medium</option>
            <option value="LOW">Low</option>
          </select>
        </div>
      </div>

      {view === 'calendar' && (
        <TaskCalendar
          month={shownMonth}
          onMonthChange={setCalendarMonth}
          entriesByDay={calendarEntries}
          timezone={userTimezone}
          todayKey={todayStr}
          selectedDate={selectedDate}
          onSelectDate={(key) => { setCalendarMonth(monthOf(key)); setSelectedDate(key); setCalendarCollapsed(true); }}
          onOpenTask={openTaskFromCalendar}
          dayInfo={calendarDayInfo}
          dayHours={dayHours}
          collapsed={calendarCollapsed}
          onExpand={() => setCalendarCollapsed(false)}
        />
      )}

      {view === 'calendar' && calendarCollapsed && selectedDate && (
        <DayAgenda
          dayKey={selectedDate}
          isToday={selectedDate === todayStr}
          entries={calendarEntries[selectedDate] ?? []}
          info={calendarDayInfo[selectedDate]}
          timezone={userTimezone}
          renderRow={(task) => renderTaskRow(formatTasks([task])[0])}
          onAdd={openCreateModal}
        />
      )}

      {view === 'list' && (<>

      {/* Segmented state bar + search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* min-w-0 lets this shrink inside the flex row instead of forcing
            the row to wrap; overflow-x-auto scrolls the tabs on narrow
            viewports instead of the old inline-flex's overflow-hidden
            silently clipping the last one (e.g. "Postponed" on a phone). */}
        <div className="min-w-0 max-w-full overflow-x-auto">
          <div className="inline-flex gap-1 border-b border-border" role="tablist" aria-label="Filter by status">
            {([
              ['ALL', 'All'],
              ['PENDING', 'To do'],
              ['IN_PROGRESS', 'In progress'],
              ['BLOCKED', 'Blocked'],
              ['COMPLETED', 'Done'],
              ['POSTPONED', 'Postponed'],
              ['CANCELLED', 'Cancelled'],
            ] as const).map(([val, label], i) => (
              <button
                key={val}
                role="tab"
                aria-selected={statusFilter === val}
                onClick={() => setStatusFilter(val)}
                className={`-mb-px shrink-0 border-b-2 px-2.5 pb-2 pt-1 text-[14px] transition-colors ${i === 0 ? '' : ''} ${
                  statusFilter === val
                    ? 'border-foreground font-semibold text-foreground'
                    : 'border-transparent text-ink-secondary hover:text-foreground'
                }`}
              >
                {label}
                <span className="ml-1.5 text-[12px] font-normal text-ink-faint tabular-nums">{statusCounts[val]}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-ink-faint" />
          <input
            type="text"
            placeholder="Find by name or date…"
            aria-label="Find a task"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="h-9 w-60 bg-surface border border-border rounded-[9px] pl-9 pr-3 text-[13.5px] text-foreground placeholder-ink-faint focus:outline-none focus:border-border-strong"
          />
        </div>
      </div>

      {/* What the search covered, and how a typed date was read. */}
      <p role="status" className={searching && totalShown > 0 ? '!mt-4 text-[13px] text-ink-secondary tabular-nums' : 'sr-only'}>
        {searching && `${totalShown} ${totalShown === 1 ? 'task' : 'tasks'} ${searchDate ? `for ${dateQueryLabel(searchDate)}` : 'across all dates'}. Select a date to change it.`}
      </p>

      {/* Task list — grouped by state (In progress / To do / Done) */}
      {totalShown === 0 ? (
        (() => {
          const filtersActive = searchQuery.trim() !== '' || statusFilter !== 'ALL' || priorityFilter !== 'ALL' || projectFilter !== 'ALL' || !!selectedDate;
          const hasAnyTasks = tasks.length > 0;
          return loadFailed ? null : statusFilter === 'CANCELLED' ? (
            <EmptyState
              spot="search"
              title={searching ? 'No cancelled task matches' : scopeDate ? 'Nothing cancelled on this day' : 'Nothing cancelled'}
              message="Tasks you cancel land here with the reason you gave, so you can see what was dropped and why. Restore one to put it back in To do."
            />
          ) : (
            filtersActive && hasAnyTasks ? (
              <EmptyState
                spot="search"
                title={searching ? (searchDate ? `Nothing on ${dateQueryLabel(searchDate)}` : `No task matches “${searchQuery.trim()}”`) : 'Nothing matches these filters'}
                message={searching ? 'Try part of the name, or a full date like 16 Dec 2026. The project, priority and status filters still apply.' : 'Try a different day, project or status, or clear them all.'}
                action={<Button variant="ghost" onClick={() => { setSearchQuery(''); setStatusFilter('ALL'); setPriorityFilter('ALL'); setProjectFilter('ALL'); setSelectedDate(null); }}>Clear filters</Button>}
              />
            ) : (
              <EmptyState
                spot="tasks"
                title="No tasks yet"
                message="Write down the first thing you need to do. Only the name is required; Rune groups everything here by status."
                action={<Button onClick={openCreateModal}><Plus className="w-4 h-4" /> New task</Button>}
              />
            )
          );
        })()
      ) : (
        <div className="space-y-10">
          {groupedByState.map(group => (
            <div key={group.key}>
              <SectionHeader
                title={group.label}
                meta={statusFilter !== 'POSTPONED' && (group.key === 'IN_PROGRESS' || group.key === 'PENDING' || group.key === 'COMPLETED')
                  ? (
                    // In progress: time elapsed against the plan. To do: hours
                    // planned. Done: hours worked.
                    <span className="inline-flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      {group.tasks.length}
                      {group.key === 'IN_PROGRESS' && <ElapsedHoursBadge tasks={group.tasks} events={events} timezone={userTimezone} />}
                      {group.key === 'PENDING' && <PlannedHoursBadge tasks={group.tasks} events={events} timezone={userTimezone} />}
                      {group.key === 'COMPLETED' && <WorkedHoursBadge tasks={group.tasks} events={events} timezone={userTimezone} />}
                    </span>
                  )
                  : group.tasks.length}
              />
              {group.key === 'PENDING' && statusFilter !== 'POSTPONED' && !searching ? (
                <ReorderableTaskList tasks={group.tasks} renderRow={renderTaskRow} onCommit={commitTodoOrder} />
              ) : (
                <div className="divide-y divide-border">
                  {group.tasks.map((task) => renderTaskRow(task))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      </>)}

      {cancellingTask && (
        <CancelTaskDialog
          task={cancellingTask}
          events={events}
          projectName={projects.find(p => p.id === cancellingTask.projectId)?.name ?? null}
          timezone={userTimezone}
          onClose={() => setCancellingTask(null)}
          onSaved={(updated) => onTaskCancelled(updated, cancellingTask.status === 'CANCELLED')}
        />
      )}

      {blockingTask && (
        <BlockTaskDialog
          task={blockingTask}
          onClose={() => setBlockingTask(null)}
          onSaved={() => setRefreshTrigger(prev => prev + 1)}
        />
      )}

      {discussingTask && user?.id && (() => {
        const linkedProject = projects.find(p => p.id === discussingTask.projectId);
        if (!linkedProject?.teamId) return null;
        return (
          <div
            className="fixed inset-0 z-[60] flex justify-end bg-black/20"
            onMouseDown={(e) => { if (e.target === e.currentTarget) setDiscussingTask(null); }}
            onKeyDown={(e) => { if (e.key === 'Escape') setDiscussingTask(null); }}
          >
            <div role="dialog" aria-modal="true" aria-label="Discuss this task" className="w-full max-w-sm h-full bg-card border-l border-border shadow-[var(--shadow-modal)] flex flex-col p-4">
              <div className="flex items-center justify-between mb-3 shrink-0">
                <div className="min-w-0">
                  <p className="font-display text-sm font-bold text-foreground truncate">{discussingTask.name}</p>
                  <p className="text-[11px] text-ink-faint">{linkedProject.name}</p>
                </div>
                <button autoFocus onClick={() => setDiscussingTask(null)} className="p-1 text-ink-faint hover:text-foreground rounded-[3px] hover:bg-surface-sunken" aria-label="Close discussion">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <ObjectChat
                teamId={linkedProject.teamId}
                objectType="task"
                objectId={discussingTask.id}
                currentUserId={user.id}
                fillHeight
              />
            </div>
          </div>
        );
      })()}

      {/* Task Modal (Create & Edit) */}
      {isModalOpen && (
        <TaskFormModal
          title={editingTask ? 'Edit task' : 'New task'}
          submitLabel={editingTask ? 'Save changes' : 'Create task'}
          submittingLabel={editingTask ? 'Saving…' : 'Creating…'}
          onClose={() => { setIsModalOpen(false); setTaskFormError(null); }}
          onSubmit={handleSubmit}
          isSubmitting={isSavingTask}
          errorMessage={taskFormError}
          projects={projects}
          selectedProjGoals={selectedProjGoals}
          name={taskName} onNameChange={setTaskName}
          detail={taskDetail} onDetailChange={setTaskDetail}
          projectId={taskProject} onProjectChange={handleTaskProjectChange}
          assigneeId={taskAssigneeId} onAssigneeChange={setTaskAssigneeId}
          assignableMembers={!editingTask ? assignableMembers : undefined}
          goalId={taskGoalId} onGoalChange={setTaskGoalId}
          contexts={taskContexts} onContextsChange={setTaskContexts}
          contextSuggestions={contextSuggestions}
          priority={taskPriority} onPriorityChange={(v) => setTaskPriority(v as any)}
          estimatedTime={taskEst} onEstimatedTimeChange={setTaskEst}
          effort={taskEffort} onEffortChange={setTaskEffort}
          impact={taskImpact} onImpactChange={setTaskImpact}
          slots={taskSlots} onSlotsChange={setTaskSlots}
          date={taskDate} onDateChange={setTaskDate}
          sessionType={taskSessionType} onSessionTypeChange={setTaskSessionType}
          status={taskStatus} onStatusChange={(v) => setTaskStatus(v as any)}
          notes={taskNotes} onNotesChange={setTaskNotes}
        />
      )}
      {/* PDF Export Filters Modal */}
      {isExportModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="w-full max-w-md bg-card border border-border rounded-lg p-6 shadow-[var(--shadow-modal)] space-y-5">
            <div className="flex justify-between items-center pb-2 border-b border-border">
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                <Download className="w-4.5 h-4.5 text-primary" /> Export tasks to PDF
              </h3>
              <button 
                onClick={() => setIsExportModalOpen(false)}
                className="p-1 rounded-lg hover:bg-surface-raised text-muted-foreground hover:text-foreground transition-colors cursor-pointer" aria-label="Close">
                <X className="w-4.5 h-4.5" />
              </button>
            </div>

            <div className="space-y-4">
              {/* Date Range Filter */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="page-start-date" className="block text-[11.5px] font-semibold text-muted-foreground mb-1.5">Start date</label>
                  <input id="page-start-date" 
                    type="date"
                    value={exportStartDate}
                    onChange={(e) => setExportStartDate(e.target.value)}
                                       className="w-full bg-surface-raised border border-border rounded-md px-3 py-2 text-ink-secondary text-xs focus:outline-none focus:border-border-strong"
                  />
                </div>
                <div>
                  <label htmlFor="page-end-date" className="block text-[11.5px] font-semibold text-muted-foreground mb-1.5">End date</label>
                  <input id="page-end-date" 
                    type="date"
                    value={exportEndDate}
                    onChange={(e) => setExportEndDate(e.target.value)}
                                       className="w-full bg-surface-raised border border-border rounded-md px-3 py-2 text-ink-secondary text-xs focus:outline-none focus:border-border-strong"
                  />
                </div>
              </div>

              {/* Project Multi-select Filter */}
              <div>
                <label className="block text-[11.5px] font-semibold text-muted-foreground mb-1.5">Projects</label>
                <div className="flex justify-between items-center mb-1.5">
                  <span className="text-[9px] text-ink-faint">Include these projects:</span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const allSelected: Record<string, boolean> = {};
                        projects.forEach(p => {
                          allSelected[p.id] = true;
                        });
                        setExportProjectIds(allSelected);
                      }}
                      className="text-[9px] text-primary hover:underline cursor-pointer"
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setExportProjectIds({});
                      }}
                      className="text-[9px] text-muted-foreground hover:underline cursor-pointer"
                    >
                      Clear all
                    </button>
                  </div>
                </div>
                <div className="max-h-32 overflow-y-auto p-2 bg-surface-raised border border-border rounded-md space-y-1.5 pr-1.5">
                  {projects.map((p) => {
                    const checked = !!exportProjectIds[p.id];
                    return (
                      <label 
                        key={p.id}
                        className="flex items-center gap-2 px-2 py-1 hover:bg-surface-raised rounded-lg cursor-pointer text-xs text-foreground"
                      >
                        <input 
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            setExportProjectIds(prev => ({
                              ...prev,
                              [p.id]: !prev[p.id]
                            }));
                          }}
                          className="accent-blue-500 w-4.5 h-4.5 rounded cursor-pointer"
                        />
                        <span>{p.name}</span>
                      </label>
                    );
                  })}
                  {projects.length === 0 && (
                    <div className="text-[10px] text-ink-faint text-center py-4 font-light">No active projects.</div>
                  )}
                </div>
              </div>

              {/* Task Status Filter */}
              <div>
                <label htmlFor="page-status" className="block text-[11.5px] font-semibold text-muted-foreground mb-1.5">Status</label>
                <select id="page-status"
                  value={exportStatus}
                  onChange={(e) => setExportStatus(e.target.value as any)}
                  className="w-full bg-surface-raised border border-border rounded-md px-3 py-2 text-ink-secondary text-xs focus:outline-none focus:border-border-strong"
                >
                  <option value="ALL">All tasks</option>
                  <option value="COMPLETED">Done only</option>
                  <option value="UNFINISHED">Not done only</option>
                  <option value="POSTPONED">Postponed only</option>
                </select>
              </div>

              {/* Priority Filter */}
              <div>
                <label htmlFor="page-priority" className="block text-[11.5px] font-semibold text-muted-foreground mb-1.5">Priority</label>
                <select id="page-priority"
                  value={exportPriority}
                  onChange={(e) => setExportPriority(e.target.value)}
                  className="w-full bg-surface-raised border border-border rounded-md px-3 py-2 text-ink-secondary text-xs focus:outline-none focus:border-border-strong"
                >
                  <option value="ALL">All priorities</option>
                  <option value="CRITICAL">Critical</option>
                  <option value="HIGH">High</option>
                  <option value="MEDIUM">Medium</option>
                  <option value="LOW">Low</option>
                </select>
              </div>
            </div>

            <div className="flex justify-end gap-2.5 pt-4 border-t border-border">
              <button
                type="button"
                onClick={() => setIsExportModalOpen(false)}
                className="px-3.5 py-2 border border-border hover:border-border-strong text-muted-foreground hover:text-foreground rounded-md text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleGeneratePdfReport}
                className="px-4.5 py-2 bg-primary hover:bg-primary-hover text-primary-foreground font-bold rounded-full text-xs flex items-center gap-1 cursor-pointer animate-pulse"
              >
                <Download className="w-3.5 h-3.5" /> Export PDF
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Move Task Modal */}
      {isMoveModalOpen && movingTask && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="w-full max-w-md bg-card border border-border rounded-lg p-6 shadow-[var(--shadow-modal)] space-y-5">
            <div className="flex justify-between items-center pb-2 border-b border-border">
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                {moveMode === 'copy'
                  ? <><Copy className="w-4.5 h-4.5 text-primary" /> Duplicate task</>
                  : <><CalendarIcon className="w-4.5 h-4.5 text-primary" /> Move task</>}
              </h3>
              <button 
                onClick={() => setIsMoveModalOpen(false)}
                className="p-1 rounded-lg hover:bg-surface-raised text-ink-faint hover:text-foreground transition-colors cursor-pointer" aria-label="Close">
                <X className="w-4.5 h-4.5" />
              </button>
            </div>

            <form onSubmit={handleMoveSubmit} className="space-y-4">
              <div>
                <p className="text-xs text-muted-foreground mb-2">
                  Task: <span className="font-semibold text-foreground">{movingTask.name}</span>
                </p>
                <p className="text-[10px] text-ink-faint mb-4">
                  {moveMode === 'copy' ? 'Original is planned for:' : 'Currently planned for:'} <span className="font-mono">{new Date(`${getLocalDateString(movingTask.date, userTimezone)}T12:00:00Z`).toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}</span>
                </p>
              </div>

              <div>
                <label htmlFor="page-new-date" className="block text-[11.5px] font-semibold text-muted-foreground mb-1.5">{moveMode === 'copy' ? 'Date for the copy' : 'New date'}</label>
                <input id="page-new-date" 
                  type="date"
                  required
                  value={moveDate}
                  onChange={(e) => setMoveDate(e.target.value)}
                                   className="w-full bg-surface-raised border border-border rounded-md px-3 py-2.5 text-foreground text-xs focus:outline-none focus:border-border-strong"
                />
              </div>

              {moveMode === 'copy' && (
                <p className="text-[12px] text-ink-secondary" role="status">
                  {moveDate ? 'Set to your next working day. The copy is the same task - name, project, objective, session type and contexts - with no scheduled time.' : 'Pick the day the copy should be on.'}
                </p>
              )}

              {moveMode === 'move' && <div>
                <label htmlFor="page-reason-optional" className="block text-[11.5px] font-semibold text-muted-foreground mb-1.5">Reason (optional)</label>
                <input id="page-reason-optional" 
                  type="text"
                  value={moveReason}
                  onChange={(e) => setMoveReason(e.target.value)}
                  placeholder="e.g. waiting on results, needs a longer focus block"
                  className="w-full bg-surface-raised border border-border rounded-md px-3 py-2.5 text-foreground text-xs focus:outline-none focus:border-border-strong"
                />
              </div>}

              <div className="flex justify-end gap-2.5 pt-4 border-t border-border">
                <button
                  type="button"
                  onClick={() => setIsMoveModalOpen(false)}
                  className="px-3.5 py-2 border border-border hover:border-border-strong text-muted-foreground hover:text-foreground rounded-md text-xs font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!moveDate}
                  className="px-4.5 py-2 bg-primary hover:bg-primary-hover text-primary-foreground font-bold rounded-full text-xs flex items-center gap-1 cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {moveMode === 'copy' ? 'Create copy' : 'Move task'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Task Completion Confirmation Modal */}
      {completeTaskModal.isOpen && completeTaskModal.task && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="w-full max-w-md bg-card border border-border rounded-lg p-6 shadow-[var(--shadow-modal)] space-y-5">
            <div className="flex justify-between items-center border-b border-border pb-3">
              <h3 className="text-base font-bold text-foreground flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-success" /> Mark task done
              </h3>
              <button 
                onClick={() => setCompleteTaskModal({ isOpen: false, task: null, slots: [{ startTime: '', endTime: '' }] })}
                className="p-1 rounded-lg hover:bg-surface-sunken text-muted-foreground" aria-label="Close">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCompleteTaskConfirm} className="space-y-4">
              <div>
                <span className="text-[11.5px] font-mono text-muted-foreground block font-light">Task</span>
                <p className="text-foreground font-semibold text-sm mt-0.5">{completeTaskModal.task.name}</p>
              </div>

              <div className="space-y-4 overflow-visible pr-1">
                {completeTaskModal.slots.map((slot, index) => (
                  <div key={index} className="space-y-2 border-b border-border/60 pb-3 last:border-b-0 last:pb-0">
                    <span className="text-[10px] text-muted-foreground font-semibold font-mono block">Slot {index + 1}</span>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[11.5px] font-semibold text-muted-foreground mb-1.5">Actual start</label>
                        <ClockTimePicker
                          value={slot.startTime}
                          timezone={userTimezone}
                          onChange={(val) => {
                            const updated = completeTaskModal.slots.map((s, i) =>
                              i === index ? { ...s, startTime: val } : s
                            );
                            setCompleteTaskModal(prev => ({ ...prev, slots: updated }));
                          }}
                          placeholder="Start"
                        />
                      </div>
                      <div>
                        <label className="block text-[11.5px] font-semibold text-muted-foreground mb-1.5">Actual end</label>
                        <ClockTimePicker
                          value={slot.endTime}
                          suggest={suggestEndTime(slot.startTime, userTimezone)}
                          timezone={userTimezone}
                          onChange={(val) => {
                            const updated = completeTaskModal.slots.map((s, i) =>
                              i === index ? { ...s, endTime: val } : s
                            );
                            setCompleteTaskModal(prev => ({ ...prev, slots: updated }));
                          }}
                          placeholder="End"
                          align="right"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex justify-end gap-3 pt-4 border-t border-border mt-6">
                <button 
                  type="button"
                  onClick={() => setCompleteTaskModal({ isOpen: false, task: null, slots: [{ startTime: '', endTime: '' }] })}
                  className="px-4 py-2 bg-surface-raised border border-border text-muted-foreground hover:text-foreground text-sm font-semibold rounded-md transition-colors"
                >
                  Cancel
                </button>
                <button 
                  type="submit"
                  className="px-5 py-2.5 bg-success hover:bg-success text-black text-sm font-bold rounded-md transition-colors cursor-pointer font-bold"
                >
                  Mark done
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {slotPickerModal.isOpen && slotPickerModal.task && (() => {
        const task = slotPickerModal.task;
        const slots = events.filter((e: any) => e.taskId === task.id);
        const { selected, saving } = slotPickerModal;
        const plan = slotSelectionPlan(slots, selected);
        const allTicked = plan.done === plan.total;
        const dayOf = (d: string) => new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: userTimezone }).format(new Date(d));
        const outcome = plan.status === 'COMPLETED' ? 'The task will be marked done.'
          : plan.status === 'IN_PROGRESS' ? 'The task stays In progress.'
          : 'The task goes back to To do.';
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50"
            onKeyDown={(e) => { if (e.key === 'Escape' && !saving) closeSlotPicker(); }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="slot-picker-title"
              className="w-full max-w-md bg-card border border-border rounded-lg p-6 shadow-[var(--shadow-modal)] space-y-5"
            >
              <div className="flex justify-between items-center border-b border-border pb-3">
                <h3 id="slot-picker-title" className="text-base font-bold text-foreground flex items-center gap-2">
                  <CheckCircle2 className="w-5 h-5 text-success" /> Mark time slots done
                </h3>
                <button
                  type="button"
                  onClick={closeSlotPicker}
                  disabled={saving}
                  className="p-1 rounded-lg hover:bg-surface-sunken text-muted-foreground" aria-label="Close">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div>
                <span className="text-[11.5px] font-mono text-muted-foreground block font-light">Task</span>
                <p className="text-foreground font-semibold text-sm mt-0.5">{task.name}</p>
              </div>

              <div className="flex items-baseline justify-between gap-3">
                <p className="text-xs text-muted-foreground">
                  Tick the slots you finished. Untick any that didn’t happen.
                </p>
                <button
                  type="button"
                  onClick={() => setSlotPickerModal(prev => ({
                    ...prev,
                    selected: Object.fromEntries(slots.map((sl: any) => [sl.id, !allTicked])),
                  }))}
                  disabled={saving}
                  className="shrink-0 text-xs font-semibold text-primary hover:underline underline-offset-2"
                >
                  {allTicked ? 'Untick all' : 'Tick all'}
                </button>
              </div>

              <div className="space-y-1.5" role="group" aria-label="Time slots">
                {slots.map((slot: any) => {
                  const ticked = !!selected[slot.id];
                  const timeSpan = `${getTimeInTimezone(slot.start, userTimezone)} – ${getTimeInTimezone(slot.end, userTimezone)}`;
                  return (
                    <button
                      key={slot.id}
                      type="button"
                      role="checkbox"
                      aria-checked={ticked}
                      aria-label={`${dayOf(slot.start)}, ${timeSpan}`}
                      disabled={saving}
                      onClick={() => setSlotPickerModal(prev => ({ ...prev, selected: { ...prev.selected, [slot.id]: !ticked } }))}
                      className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-md border text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                        ticked ? 'border-success/40 bg-success/5 hover:bg-success/10' : 'border-border bg-surface-raised/40 hover:border-border-strong hover:bg-surface-sunken'
                      }`}
                    >
                      {ticked ? (
                        <CheckCircle2 className="w-4.5 h-4.5 shrink-0 text-success" aria-hidden="true" />
                      ) : (
                        <Circle className="w-4.5 h-4.5 shrink-0 text-muted-foreground" strokeWidth={1.6} aria-hidden="true" />
                      )}
                      <span className="text-[12.5px] text-muted-foreground w-[5.5rem] shrink-0 tabular-nums">{dayOf(slot.start)}</span>
                      <span className="text-sm font-medium tabular-nums text-foreground">{timeSpan}</span>
                    </button>
                  );
                })}
              </div>

              <p className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
                {plan.done} of {plan.total} done. {outcome}
              </p>

              <div className="flex justify-end gap-3 pt-4 border-t border-border">
                <button
                  type="button"
                  onClick={closeSlotPicker}
                  disabled={saving}
                  className="px-4 py-2 bg-surface-raised border border-border text-muted-foreground hover:text-foreground text-sm font-semibold rounded-md transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={saveSlotSelection}
                  disabled={saving}
                  aria-busy={saving}
                  className="px-5 py-2.5 bg-primary hover:bg-primary-hover text-primary-foreground text-sm font-bold rounded-md transition-colors cursor-pointer disabled:opacity-70 disabled:cursor-wait"
                >
                  {saving ? 'Saving…' : allTicked ? 'Mark done' : 'Save'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
export const dynamic = 'force-dynamic';
