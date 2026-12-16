import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getSessionUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { IDEA_DESCRIPTION_MAX, IDEA_TITLE_MAX } from '@/lib/ideas';

export const dynamic = 'force-dynamic';

const select = { id: true, title: true, description: true, createdAt: true, updatedAt: true } as const;

const patchSchema = z
  .object({
    title: z.string().trim().min(1).max(IDEA_TITLE_MAX).optional(),
    description: z.string().max(IDEA_DESCRIPTION_MAX).optional(),
  })
  .strict()
  .refine((d) => d.title !== undefined || d.description !== undefined);

/** Rename an idea or change its description. Its created time never changes. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSessionUser();
  if (!session) return NextResponse.json({ error: 'Sign in to continue.' }, { status: 401 });
  const { id } = await params;
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: `A title needs 1 to ${IDEA_TITLE_MAX} characters; a description up to ${IDEA_DESCRIPTION_MAX.toLocaleString('en-US')}.` },
      { status: 400 },
    );
  }
  const { count } = await db.idea.updateMany({
    where: { id, userId: session.userId },
    data: {
      ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
      ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
    },
  });
  if (count === 0) return NextResponse.json({ error: 'That idea no longer exists.' }, { status: 404 });
  return NextResponse.json(await db.idea.findUnique({ where: { id }, select }));
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSessionUser();
  if (!session) return NextResponse.json({ error: 'Sign in to continue.' }, { status: 401 });
  const { id } = await params;
  const { count } = await db.idea.deleteMany({ where: { id, userId: session.userId } });
  if (count === 0) return NextResponse.json({ error: 'That idea no longer exists.' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
