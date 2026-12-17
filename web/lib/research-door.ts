import 'server-only';
import { NextResponse } from 'next/server';
import { db } from '@/lib/supabase';

/**
 * Shared handler for Grokbot's two endpoints. The bearer key is not checked here: it is
 * passed to public.research_submit / research_lookup, which check its sha256 against
 * research.ingest_key in the database (db/research_ingest.sql). These routes are outside
 * the console login on purpose; the key is the only credential, and it can only write
 * the research schema through those functions.
 */
const MAX_BYTES = 250_000;

export async function door(req: Request, fn: 'research_submit' | 'research_lookup') {
  const key = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    || (req.headers.get('x-research-key') ?? '').trim();
  if (!key) return NextResponse.json({ status: 'error', error: 'missing key: send "Authorization: Bearer <key>"' }, { status: 401 });

  const raw = await req.text();
  if (raw.length > MAX_BYTES) return NextResponse.json({ status: 'error', error: 'body is over 250 KB' }, { status: 413 });
  let body: unknown;
  try { body = raw ? JSON.parse(raw) : {}; } catch {
    return NextResponse.json({ status: 'error', error: 'body is not valid JSON' }, { status: 400 });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ status: 'error', error: 'body must be a JSON object' }, { status: 400 });
  }

  const arg = fn === 'research_submit' ? { p_key: key, p_payload: body } : { p_key: key, p_req: body };
  const { data, error } = await db().rpc(fn, arg);
  if (error) {
    const auth = /invalid or revoked ingest key/.test(error.message);
    return NextResponse.json({ status: 'error', error: auth ? 'invalid or revoked key' : error.message },
      { status: auth ? 401 : 400 });
  }
  const status = (data as any)?.status === 'rejected' ? 422 : 200;
  return NextResponse.json(data, { status, headers: { 'cache-control': 'no-store' } });
}
