import { door } from '@/lib/research-door';

export const dynamic = 'force-dynamic';

/** Grokbot: one transcript's findings, or a search run update. Contract: docs/grokbot/README.md */
export async function POST(req: Request) {
  return door(req, 'research_submit');
}
