import { door } from '@/lib/research-door';

export const dynamic = 'force-dynamic';

/** Grokbot: themes, which transcripts are already reviewed, outstanding work, its own rejections. */
export async function POST(req: Request) {
  return door(req, 'research_lookup');
}
