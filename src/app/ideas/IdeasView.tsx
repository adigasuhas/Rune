'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ChevronDown, Search, Trash2 } from 'lucide-react';
import { useSession } from '@/context/SessionContext';
import { useNotifications } from '@/context/NotificationContext';
import { useConfirm } from '@/components/ConfirmDialog';
import { LoadError } from '@/components/LoadError';
import { Button, EmptyState, PageHeader, SectionHeader } from '@/components/ui';
import { NavIcon } from '@/components/marketing/FeatureIcons';
import {
  IDEA_DESCRIPTION_MAX, IDEA_TITLE_MAX, filterIdeas, ideaFullTimestamp, ideaTimestamp, type Idea,
} from '@/lib/ideas';

type Row = Idea & { pending?: boolean };
type SaveState = 'idle' | 'saving' | 'saved' | 'error';

/** The idea marker: an outline spark, filled pine once the idea has a description. */
function IdeaSpark({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" className="idea-spark shrink-0">
      <path
        d="M12 3c.5 3.9 2.6 6 6.5 6.5-3.9.5-6 2.6-6.5 6.5-.5-3.9-2.6-6-6.5-6.5C9.4 9 11.5 6.9 12 3z"
        transform="translate(0 2.5)"
        fill={filled ? 'var(--primary)' : 'none'}
        stroke={filled ? 'var(--primary)' : 'currentColor'}
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IdeasView() {
  const { user } = useSession();
  const { toast } = useNotifications();
  const confirm = useConfirm();
  const router = useRouter();
  const params = useSearchParams();
  const tz = user?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  const [ideas, setIdeas] = useState<Row[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [draft, setDraft] = useState('');
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [fresh, setFresh] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const captureRef = useRef<HTMLInputElement>(null);

  // Loaded on arrival, and again when Retry bumps reloadKey.
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    let alive = true;
    fetch('/api/ideas')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((rows: Idea[]) => { if (alive) setIdeas(rows); })
      .catch(() => { if (alive) setLoadFailed(true); });
    return () => { alive = false; };
  }, [reloadKey]);

  // "Today, 09:14" turns into "Yesterday, 09:14" without a reload.
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  // The command palette's "Capture idea": here, or arriving with ?capture=1.
  useEffect(() => {
    const focus = () => captureRef.current?.focus();
    window.addEventListener('rune-capture-idea', focus);
    if (params.get('capture') === '1') {
      focus();
      router.replace('/ideas', { scroll: false });
    }
    return () => window.removeEventListener('rune-capture-idea', focus);
  }, [params, router]);

  const capture = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = draft.trim();
    if (!title) {
      setCaptureError('Type the idea first.');
      captureRef.current?.focus();
      return;
    }
    if (title.length > IDEA_TITLE_MAX) {
      setCaptureError(`Keep the title to ${IDEA_TITLE_MAX} characters. The rest can go in the description.`);
      return;
    }
    // Shown at once so the next idea can be typed straight away; the server
    // stamps the real date and time.
    const tempId = `pending-${Date.now()}`;
    const stamp = new Date().toISOString();
    setIdeas((prev) => [{ id: tempId, title, description: '', createdAt: stamp, updatedAt: stamp, pending: true }, ...(prev ?? [])]);
    setDraft('');
    setCaptureError(null);
    setFresh(tempId);
    try {
      const res = await fetch('/api/ideas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Not saved');
      const saved: Idea = await res.json();
      setIdeas((prev) => (prev ?? []).map((i) => (i.id === tempId ? saved : i)));
      setFresh(saved.id);
    } catch (err) {
      setIdeas((prev) => (prev ?? []).filter((i) => i.id !== tempId));
      setDraft((d) => d || title);
      setCaptureError(err instanceof Error && err.message !== 'Not saved' ? err.message : 'That idea wasn’t saved. Check your connection and try again.');
    }
  };

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const patch = useCallback(async (id: string, data: { title?: string; description?: string }) => {
    const res = await fetch(`/api/ideas/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Not saved');
    const saved: Idea = await res.json();
    setIdeas((prev) => (prev ?? []).map((i) => (i.id === id ? saved : i)));
    return saved;
  }, []);

  const remove = async (idea: Idea) => {
    const ok = await confirm({
      title: 'Delete this idea?',
      message: `“${idea.title}”${idea.description ? ' and its description' : ''} will be gone. You can’t undo this.`,
      confirmLabel: 'Delete idea',
      danger: true,
    });
    if (!ok) return;
    const res = await fetch(`/api/ideas/${idea.id}`, { method: 'DELETE' }).catch(() => null);
    if (res && (res.ok || res.status === 404)) {
      setIdeas((prev) => (prev ?? []).filter((i) => i.id !== idea.id));
      toast('Idea deleted', `“${idea.title}” was deleted.`, 'success');
    } else {
      toast('Not deleted', 'Check your connection and try again.', 'error');
    }
  };

  const shown = useMemo(() => filterIdeas(ideas ?? [], query), [ideas, query]);
  const count = ideas?.length ?? 0;

  return (
    <div className="mx-auto max-w-[860px] space-y-8">
      <PageHeader
        title="Ideas"
        subtitle="Catch a thought the moment it comes. Add the details when you have them."
        className=""
      />

      <form onSubmit={capture} noValidate aria-label="Capture an idea">
        <div
          className={`flex items-center gap-2.5 rounded-[12px] border bg-surface pl-3.5 pr-1.5 py-1.5 transition-colors duration-[var(--duration-micro)] focus-within:border-border-strong focus-within:ring-2 focus-within:ring-ring/25 ${
            captureError ? 'border-danger/60' : 'border-border'
          }`}
        >
          <NavIcon name="ideas" size={18} className="shrink-0 text-ink-faint" />
          <label htmlFor="idea-capture" className="sr-only">New idea</label>
          <input
            id="idea-capture"
            ref={captureRef}
            value={draft}
            onChange={(e) => { setDraft(e.target.value); if (captureError) setCaptureError(null); }}
            placeholder="What’s the idea?"
            maxLength={IDEA_TITLE_MAX + 50}
            autoComplete="off"
            aria-invalid={captureError ? true : undefined}
            aria-describedby="idea-capture-hint"
            className="min-w-0 flex-1 bg-transparent py-1.5 text-[15px] text-foreground placeholder:text-ink-faint focus:outline-none"
          />
          <Button type="submit" size="sm">Add idea</Button>
        </div>
        <p id="idea-capture-hint" className={`mt-2 px-1 text-[12.5px] ${captureError ? 'text-danger' : 'text-ink-faint'}`} role={captureError ? 'alert' : undefined}>
          {captureError ?? 'Press Enter to save. The date and time are recorded for you.'}
        </p>
      </form>

      <section aria-labelledby="ideas-list-title">
        <SectionHeader
          title={<span id="ideas-list-title">All ideas</span>}
          meta={ideas ? (query ? `${shown.length} of ${count}` : count) : undefined}
          right={count > 0 ? (
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find an idea…"
                aria-label="Find an idea"
                className="h-8 w-44 rounded-[8px] border border-border bg-surface pl-8 pr-2.5 text-[13px] text-foreground placeholder:text-ink-faint focus:border-border-strong focus:outline-none focus:ring-2 focus:ring-ring/25 sm:w-56"
              />
            </div>
          ) : undefined}
        />

        {loadFailed ? (
          <LoadError what="your ideas" onRetry={() => { setLoadFailed(false); setIdeas(null); setReloadKey((k) => k + 1); }} className="mt-4" />
        ) : ideas === null ? (
          <ul className="divide-y divide-border" aria-busy="true" aria-label="Loading ideas">
            {[62, 44, 70, 38].map((w) => (
              <li key={w} className="flex items-center gap-3 py-3.5">
                <span className="h-4 w-4 rounded-full bg-surface-sunken" />
                <span className="h-3.5 rounded bg-surface-sunken motion-safe:animate-pulse" style={{ width: `${w}%` }} />
                <span className="ml-auto h-3 w-20 rounded bg-surface-sunken" />
              </li>
            ))}
          </ul>
        ) : count === 0 ? (
          <EmptyState
            icon={<NavIcon name="ideas" size={22} />}
            title="No ideas yet"
            message="Type one above. When it grows into something, open it and add a description."
          />
        ) : shown.length === 0 ? (
          <p className="py-8 text-center text-[14px] text-ink-secondary">
            No ideas match “{query.trim()}”.{' '}
            <button type="button" onClick={() => setQuery('')} className="font-semibold text-primary hover:underline underline-offset-2">Clear search</button>
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {shown.map((idea) => (
              <IdeaItem
                key={idea.id}
                idea={idea}
                tz={tz}
                now={now}
                expanded={open.has(idea.id)}
                isNew={fresh === idea.id}
                onToggle={() => toggle(idea.id)}
                onSave={patch}
                onDelete={() => remove(idea)}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function IdeaItem({
  idea, tz, now, expanded, isNew, onToggle, onSave, onDelete,
}: {
  idea: Row;
  tz: string;
  now: Date;
  expanded: boolean;
  isNew: boolean;
  onToggle: () => void;
  onSave: (id: string, data: { title?: string; description?: string }) => Promise<Idea>;
  onDelete: () => void;
}) {
  const panelId = `idea-panel-${idea.id}`;
  const hasDescription = idea.description.trim().length > 0;
  // Mounted on first open and kept, so closing can animate and drafts survive.
  const [mounted, setMounted] = useState(expanded);
  if (expanded && !mounted) setMounted(true);

  return (
    <li data-idea-id={idea.id}>
      <button
        type="button"
        onClick={onToggle}
        disabled={idea.pending}
        aria-expanded={expanded}
        aria-controls={panelId}
        className={`group -mx-2 flex w-[calc(100%+1rem)] items-start gap-3 rounded-[8px] px-2 py-3 text-left transition-colors duration-[var(--duration-micro)] hover:bg-surface disabled:cursor-progress focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 sm:items-center ${isNew ? 'idea-new' : ''}`}
      >
        <span className={`mt-[3px] sm:mt-0 ${hasDescription ? '' : 'text-ink-faint transition-colors group-hover:text-ink-secondary'}`}>
          <IdeaSpark filled={hasDescription} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-3">
          <span className="line-clamp-2 min-w-0 text-[14.5px] font-medium text-foreground sm:block sm:flex-1 sm:truncate sm:line-clamp-none" title={idea.title}>
            {idea.title}
          </span>
          {hasDescription && <span className="sr-only">Has a description.</span>}
          <time
            dateTime={idea.createdAt}
            title={ideaFullTimestamp(idea.createdAt, tz)}
            className="shrink-0 text-[12.5px] tabular-nums text-ink-faint"
          >
            {ideaTimestamp(idea.createdAt, now, tz)}
          </time>
        </span>
        <ChevronDown
          className={`mt-[3px] h-4 w-4 shrink-0 text-ink-faint transition-transform duration-200 group-hover:text-ink-secondary sm:mt-0 ${expanded ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>

      <div
        id={panelId}
        className="idea-drawer"
        data-open={expanded ? '' : undefined}
        inert={!expanded}
        aria-hidden={!expanded}
      >
        <div>
          {mounted && <IdeaEditor idea={idea} tz={tz} onSave={onSave} onDelete={onDelete} />}
        </div>
      </div>
    </li>
  );
}

function IdeaEditor({
  idea, tz, onSave, onDelete,
}: {
  idea: Row;
  tz: string;
  onSave: (id: string, data: { title?: string; description?: string }) => Promise<Idea>;
  onDelete: () => void;
}) {
  const [title, setTitle] = useState(idea.title);
  const [description, setDescription] = useState(idea.description);
  const [state, setState] = useState<SaveState>('idle');
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const savedDescription = useRef(idea.description);
  const lastTry = useRef<{ title?: string; description?: string } | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  // Grow with the text instead of scrolling inside a small box.
  useEffect(() => {
    const el = textRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight, 88)}px`;
  }, [description]);

  const save = useCallback(async (data: { title?: string; description?: string }) => {
    lastTry.current = data;
    setState('saving');
    setError(null);
    try {
      await onSave(idea.id, data);
      if (data.description !== undefined) savedDescription.current = data.description;
      setState('saved');
    } catch (err) {
      setState('error');
      setError(err instanceof Error && err.message !== 'Not saved' ? err.message : 'Not saved. Check your connection.');
    }
  }, [idea.id, onSave]);

  const flushDescription = useCallback(() => {
    window.clearTimeout(timer.current);
    if (description !== savedDescription.current) save({ description });
  }, [description, save]);

  // Saved a moment after typing stops, and again when the field is left.
  useEffect(() => {
    if (description === savedDescription.current) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => save({ description }), 800);
    return () => window.clearTimeout(timer.current);
  }, [description, save]);

  const commitTitle = () => {
    const next = title.trim();
    if (!next) { setTitle(idea.title); return; }
    if (next !== idea.title) save({ title: next });
  };

  const edited = new Date(idea.updatedAt).getTime() - new Date(idea.createdAt).getTime() > 60_000;

  return (
    <div className="space-y-3 pb-4 pl-7 pr-1 pt-0.5">
      <div>
        <label htmlFor={`idea-title-${idea.id}`} className="mb-1 block text-[12px] font-medium text-ink-secondary">Title</label>
        <input
          id={`idea-title-${idea.id}`}
          value={title}
          maxLength={IDEA_TITLE_MAX}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur(); } }}
          className="w-full rounded-[8px] border border-border bg-surface px-3 py-2 text-[14px] font-medium text-foreground focus:border-border-strong focus:outline-none focus:ring-2 focus:ring-ring/25"
        />
      </div>
      <div>
        <label htmlFor={`idea-desc-${idea.id}`} className="mb-1 block text-[12px] font-medium text-ink-secondary">Description</label>
        <textarea
          id={`idea-desc-${idea.id}`}
          ref={textRef}
          value={description}
          maxLength={IDEA_DESCRIPTION_MAX}
          onChange={(e) => setDescription(e.target.value)}
          onBlur={flushDescription}
          placeholder="What is it, why might it matter, and what would you try first?"
          className="block w-full resize-none rounded-[8px] border border-border bg-surface px-3 py-2.5 text-[14px] leading-relaxed text-foreground placeholder:text-ink-faint focus:border-border-strong focus:outline-none focus:ring-2 focus:ring-ring/25"
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[12.5px] text-ink-faint">
        <span>
          Caught {ideaFullTimestamp(idea.createdAt, tz)}
          {edited && <> · edited {ideaFullTimestamp(idea.updatedAt, tz)}</>}
        </span>
        <span aria-live="polite" className={state === 'error' ? 'text-danger' : ''}>
          {state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : state === 'error' ? error : ''}
        </span>
        {state === 'error' && (
          <button type="button" onClick={() => lastTry.current && save(lastTry.current)} className="font-semibold text-primary hover:underline underline-offset-2">Retry</button>
        )}
        <Button type="button" variant="subtle" size="sm" onClick={onDelete} className="ml-auto text-danger hover:text-danger">
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Delete
        </Button>
      </div>
    </div>
  );
}
