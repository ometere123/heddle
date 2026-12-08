import { handle } from '@/lib/sandbox/http';
import { resetSession } from '@/lib/sandbox/service';
import { getEngine } from '@/lib/sandbox/engine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req: Request): Promise<Response> {
  return handle(req, async (body) => resetSession(await getEngine(), body as never));
}
