import 'server-only';
import { unstable_cache } from 'next/cache';

/**
 * Two short sentences on what the latest Affinity note says: what happened, and where the
 * relationship stands or what is next. Written by Claude with the same ANTHROPIC_API_KEY
 * the Week planner uses. A note never changes, so a summary is cached for good per note id.
 * If no model answers, the caller gets the reason, never the note's raw first lines.
 */
const API = 'https://api.anthropic.com/v1/messages';
// Try the cheap model first, then whatever the Week planner is configured with.
const MODELS = [...new Set([process.env.ANTHROPIC_GIST_MODEL, 'claude-haiku-5-5', process.env.ANTHROPIC_MODEL, 'claude-sonnet-5-5']
  .filter(Boolean) as string[])];

const SYSTEM =
  "You summarize a VC firm's CRM note about a startup for the associate who owns the relationship. " +
  'Write exactly two short sentences, at most 40 words in total. Sentence one: what happened (a first call with ' +
  'the founder, an intro, a meeting being set up, a pass) and the one or two facts that matter most (what they ' +
  'build, traction, raise timing). Sentence two: where it stands or what is next, with dates if the note has them. ' +
  'Plain words. No preamble, no quotation marks, no dashes, no markdown, no names of the VC firm. Only facts in the note.';

async function summarize(text: string): Promise<string> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('no ANTHROPIC_API_KEY on this server');
  let last = '';
  for (const model of MODELS) {
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, max_tokens: 160, system: SYSTEM, messages: [{ role: 'user', content: text.slice(0, 12000) }] }),
      signal: AbortSignal.timeout(25000),
    });
    if (res.ok) {
      const j = await res.json();
      const out = String(j.content?.[0]?.text ?? '').trim().replace(/\s*[—–]\s*/g, ', ').replace(/\*\*/g, '');
      if (out) return out;
      last = `${model}: empty answer`;
    } else {
      last = `${model}: ${res.status} ${(await res.text()).slice(0, 120)}`;
      if (res.status === 401 || res.status === 403) break; // the key itself is the problem
    }
  }
  throw new Error(last || 'no model answered');
}

export async function noteGist(id: number, text: string): Promise<{ line?: string; error?: string }> {
  if (!text.trim()) return { error: 'the note is empty' };
  try {
    return { line: await unstable_cache(() => summarize(text), ['note-gist-v2', String(id)], { revalidate: false })() };
  } catch (e: any) {
    return { error: String(e?.message ?? e) };
  }
}
