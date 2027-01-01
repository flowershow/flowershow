import { NextResponse } from 'next/server';
import { z } from 'zod';
import { env } from '@/env.mjs';
import {
  endStalePreviews,
  reportBuild,
} from '@/lib/pr-previews/worker-reports';

export const maxDuration = 300;

const BodySchema = z.union([
  z.object({ endStale: z.literal(true) }),
  z.object({
    siteId: z.string().min(1),
    publishId: z.string().min(1),
    failure: z.enum(['failed', 'too_large', 'bad_config']).optional(),
  }),
]);

/** The Cloudflare worker reports preview builds here, and asks for the nightly check. */
export async function POST(request: Request) {
  const secret = request.headers.get('x-internal-secret');
  if (!env.INTERNAL_API_SECRET || secret !== env.INTERNAL_API_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const parsed = BodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
  }
  if ('endStale' in parsed.data) {
    return NextResponse.json(await endStalePreviews());
  }
  await reportBuild(parsed.data);
  return NextResponse.json({ success: true });
}
