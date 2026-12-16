import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getSessionUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { IDEA_DESCRIPTION_MAX, IDEA_TITLE_MAX } from '@/lib/ideas';

export const dynamic = 'force-dynamic';

const select = { id: true, title: true, description: true, createdAt: true, updatedAt: true } as const;

/** The caller's ideas, newest first. */
export async function GET() {
  const session = await getSessionUser();
  if (!session) return NextResponse.json({ error: 'Sign in to continue.' }, { status: 401 });
  const ideas = await db.idea.findMany({
    where: { userId: session.userId },
    orderBy: { createdAt: 'desc' },
    select,
  });
  return NextResponse.json(ideas);
}

const createSchema = z
  .object({
    title: z.string().trim().min(1).max(IDEA_TITLE_MAX),
    description: z.string().max(IDEA_DESCRIPTION_MAX).optional(),
  })
  .strict();

/** Catch an idea. Its date and time are recorded by the server. */
export async function POST(req: Request) {
  const session = await getSessionUser();
  if (!session) return NextResponse.json({ error: 'Sign in to continue.' }, { status: 401 });
  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: `Give the idea a title of up to ${IDEA_TITLE_MAX} characters.` }, { status: 400 });
  }
  const idea = await db.idea.create({
    data: { userId: session.userId, title: parsed.data.title, description: parsed.data.description?.trim() ?? '' },
    select,
  });
  return NextResponse.json(idea, { status: 201 });
}
