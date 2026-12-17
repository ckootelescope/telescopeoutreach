import 'server-only';
import { unstable_cache } from 'next/cache';

/**
 * One plain line on what the latest Affinity note says happened ("Set up a first meeting
 * for early January", "Met the founder for the first time; they are raising in Q2").
 * Claude Haiku via the same ANTHROPIC_API_KEY the Week planner uses. A note never
 * changes, so the line is cached for good per note id. Without a key, or if the call
 * fails, falls back to the note's own first line.
 */
const API = 'https://api.anthropic.com/v1/messages';
const MODEL = process.env.ANTHROPIC_GIST_MODEL || 'claude-haiku-5-5';

function firstLine(text: string) {
  const t = text.replace(/\*\*|__|#+\s/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*Granola:\s*/i, '').replace(/\s*\(\w{3} \d{1,2}, \d{4}\)/, '').trim();
  const line = t.split(/\n|(?<=[.!?])\s/)[0] ?? t;
  return line.length > 140 ? line.slice(0, 137) + '...' : line;
}

async function gist(text: string): Promise<{ line: string; ai: boolean }> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key || !text.trim()) return { line: firstLine(text), ai: false };
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: MODEL, max_tokens: 80,
      system: 'You read a VC firm\'s CRM note about a startup and say in one plain sentence (at most 18 words) ' +
        'what happened or what is next for the relationship, e.g. "Set up a first meeting for early January." or ' +
        '"Met the founder for the first time; raising a Series A in Q2." Past tense for what happened. No names of ' +
        'the firm, no quotation marks, no dashes, no preamble. Only facts in the note.',
      messages: [{ role: 'user', content: text.slice(0, 6000) }],
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error('gist ' + res.status);
  const j = await res.json();
  const line = String(j.content?.[0]?.text ?? '').trim().replace(/\s*[—–]\s*/g, ', ');
  if (!line) throw new Error('empty gist');
  return { line, ai: true };
}

export async function noteGist(id: number, text: string) {
  try {
    return await unstable_cache(() => gist(text), ['note-gist-v1', String(id)], { revalidate: false })();
  } catch {
    return { line: firstLine(text), ai: false };
  }
}
