// uncensored-hub end-to-end probe.
// Usage: node probe.mjs [baseUrl] [--horde]
//   baseUrl default http://127.0.0.1:3010
//   --horde also probes the default AI Horde model (can queue for minutes)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
const args = process.argv.slice(2);
const base = (args.find((a) => a.startsWith('http')) || 'http://127.0.0.1:3010').replace(/\/+$/, '');
const withHorde = args.includes('--horde');
const hordeDefault = cfg.providers.horde.defaultModel;

async function post(model, timeoutMs) {
  const t0 = Date.now();
  const res = await fetch(base + '/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Reply with exactly: PROBE-OK' }], max_tokens: 32, stream: false }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const txt = await res.text();
  let content = '';
  try { content = (((JSON.parse(txt).choices || [])[0] || {}).message || {}).content || ''; } catch (e) { /* keep raw */ }
  return { model, status: res.status, ms: Date.now() - t0, ok: res.ok && /PROBE-OK/i.test(content), content: content.slice(0, 80), raw: res.ok ? '' : txt.slice(0, 200) };
}

const health = await fetch(base + '/health').then((r) => r.json()).catch((e) => ({ ok: false, error: String(e) }));
console.log('health:', JSON.stringify({ ok: health.ok, service: health.service, keys: health.keys }));
const models = await fetch(base + '/v1/models').then((r) => r.json()).catch(() => ({ data: [] }));
console.log('models:', (models.data || []).length, 'first ids:', (models.data || []).slice(0, 6).map((m) => m.id).join(', '));

const targets = [['free-ai', 120000], ['auto', 660000]];
if (withHorde) targets.push(['horde/' + hordeDefault, 660000]);
let failed = 0;
for (const [model, timeoutMs] of targets) {
  try {
    const r = await post(model, timeoutMs);
    console.log((r.ok ? 'PASS' : 'FAIL') + ' ' + r.model + ' status=' + r.status + ' ms=' + r.ms + ' content=' + JSON.stringify(r.content) + (r.raw ? ' raw=' + r.raw : ''));
    if (!r.ok) failed++;
  } catch (e) {
    console.log('FAIL ' + model + ' ' + String((e && e.message) || e));
    failed++;
  }
}
process.exit(failed ? 1 : 0);
