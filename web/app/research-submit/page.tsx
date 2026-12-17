'use client';

import { useState } from 'react';

/**
 * The research door as a form, for when Grokbot can only drive a browser. It posts the
 * same JSON to /api/research/submit or /lookup with the key typed into the form. The page
 * itself holds no data and no credentials; the key is checked by the database.
 */
export default function ResearchSubmit() {
  const [key, setKey] = useState('');
  const [body, setBody] = useState('');
  const [out, setOut] = useState('');
  const [busy, setBusy] = useState(false);

  async function send(path: 'submit' | 'lookup') {
    setBusy(true);
    setOut('');
    try {
      const r = await fetch(`/api/research/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key.trim()}` },
        body: body.trim() || '{}',
      });
      setOut(`HTTP ${r.status}\n` + JSON.stringify(await r.json(), null, 2));
    } catch (e: any) {
      setOut('Request failed: ' + String(e?.message ?? e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main style={{ maxWidth: 860, margin: '32px auto', padding: '0 16px', font: '14px/1.5 system-ui, sans-serif' }}>
      <h1 style={{ fontSize: 20 }}>Research submission</h1>
      <p>Paste one JSON payload (type &quot;transcript&quot; or &quot;run&quot;) and press Submit, or paste a lookup request and press Lookup.
        The response appears below. Status &quot;accepted&quot; or &quot;already_received&quot; means it is saved; &quot;rejected&quot; gives the reason to fix.</p>
      <label htmlFor="key">Ingest key</label>
      <input id="key" name="key" type="password" value={key} onChange={(e) => setKey(e.target.value)}
        style={{ display: 'block', width: '100%', margin: '4px 0 12px', padding: 8, fontFamily: 'monospace' }} autoComplete="off" />
      <label htmlFor="payload">JSON</label>
      <textarea id="payload" name="payload" value={body} onChange={(e) => setBody(e.target.value)} rows={20}
        style={{ display: 'block', width: '100%', margin: '4px 0 12px', padding: 8, fontFamily: 'monospace', fontSize: 12 }} />
      <button id="submit" type="button" disabled={busy || !key} onClick={() => send('submit')} style={{ padding: '8px 16px', marginRight: 8 }}>Submit</button>
      <button id="lookup" type="button" disabled={busy || !key} onClick={() => send('lookup')} style={{ padding: '8px 16px' }}>Lookup</button>
      <pre id="response" style={{ background: '#f4f4f4', padding: 12, marginTop: 16, whiteSpace: 'pre-wrap', minHeight: 60 }}>{busy ? 'Sending...' : out}</pre>
    </main>
  );
}
