#!/usr/bin/env node
// patrol.mjs — 白嫖车道巡检（uncensored-hub 3010 + codex-hub 7871）
//   * 健康检查；3010 掉了会调 start.cmd 拉起，7871 掉了会调 hub.ps1 start
//   * 逐条车道真发「Reply with exactly: PONG」，记录 ok/状态/耗时/错误 到 logs/patrol-report.json
//   * 追加 logs/patrol.log
// usage: node patrol.mjs [--no-heal]

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HUB_DIR = __dirname;
const cfgPath = path.join(HUB_DIR, 'config.json');
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const PORT = cfg.port || 3010;
const BASE = 'http://127.0.0.1:' + PORT;
const CODEX_HUB = 'http://127.0.0.1:7871';
const LOG_DIR = path.join(HUB_DIR, 'logs');
const REPORT = path.join(LOG_DIR, 'patrol-report.json');
const NO_HEAL = process.argv.includes('--no-heal');

fs.mkdirSync(LOG_DIR, { recursive: true });

function lines() { return new Date().toISOString() + ' ' + Array.from(arguments).join(' '); }
function say() { const s = lines.apply(null, arguments); console.log(s); try { fs.appendFileSync(path.join(LOG_DIR, 'patrol.log'), s + '\n'); } catch (e) { /* ignore */ } }

async function health(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(4000) });
    const t = await r.text();
    let j = null; try { j = JSON.parse(t); } catch (e) { /* ignore */ }
    return { ok: r.ok, status: r.status, body: j };
  } catch (e) {
    return { ok: false, status: 0, error: String((e && e.message) || e) };
  }
}

function spawnDetached(cmd, args, opts) {
  try {
    const p = spawn(cmd, args, Object.assign({ detached: true, stdio: 'ignore', windowsHide: true }, opts || {}));
    p.unref();
    return true;
  } catch (e) { say('spawn failed', cmd, String(e && e.message || e)); return false; }
}

async function heal3010() {
  say('HEAL 3010: launching start.cmd');
  spawnDetached('cmd.exe', ['/c', path.join(HUB_DIR, 'start.cmd')], { cwd: HUB_DIR });
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const h = await health(BASE + '/health');
    if (h.ok) { say('HEAL 3010: back up'); return true; }
  }
  say('HEAL 3010: failed to come back');
  return false;
}

async function heal7871() {
  say('HEAL 7871: launching hub.ps1 start');
  spawnDetached('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(os.homedir(), '.codex', 'hub', 'hub.ps1'), 'start'], { cwd: path.join(os.homedir(), '.codex', 'hub') });
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const h = await health(CODEX_HUB + '/health');
    if (h.ok) { say('HEAL 7871: back up'); return true; }
  }
  say('HEAL 7871: failed to come back');
  return false;
}

async function probe(model) {
  const t0 = Date.now();
  try {
    const r = await fetch(BASE + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Reply with exactly: PONG' }], max_tokens: 512, stream: false }),
      signal: AbortSignal.timeout(90000),
    });
    const txt = await r.text();
    let content = ''; let reasoning = '';
    try {
      const j = JSON.parse(txt);
      const m = ((j.choices || [])[0] || {}).message || {};
      content = typeof m.content === 'string' ? m.content : '';
      reasoning = typeof m.reasoning_content === 'string' ? m.reasoning_content : (typeof m.reasoning === 'string' ? m.reasoning : '');
    } catch (e) { /* ignore */ }
    // 判据：HTTP 200 且 content 非空（或 reasoning 非空：reasoning 模型的小 max_tokens 会只出思考）
    const ok = r.ok && (content.trim().length > 0 || reasoning.trim().length > 0);
    return { ok, status: r.status, ms: Date.now() - t0, pong: /PONG/i.test(content), sample: ok ? (content.trim() || reasoning.trim()).slice(0, 60) : txt.slice(0, 160).replace(/\s+/g, ' ') };
  } catch (e) {
    return { ok: false, status: 0, ms: Date.now() - t0, error: String((e && e.message) || e) };
  }
}

const report = { at: new Date().toISOString(), hub3010: null, hub7871: null, lanes: {} };

let h = await health(BASE + '/health');
if (!h.ok && !NO_HEAL) { await heal3010(); h = await health(BASE + '/health'); }
report.hub3010 = { ok: h.ok, status: h.status || h.error };
say('hub3010 ok=' + h.ok);

let h2 = await health(CODEX_HUB + '/health');
if (!h2.ok && !NO_HEAL) { await heal7871(); h2 = await health(CODEX_HUB + '/health'); }
report.hub7871 = { ok: h2.ok, status: h2.status || h2.error };
say('hub7871 ok=' + h2.ok);

// 逐车道：默认只测已确认的关键车道，避免长时间排队（AI Horde 只做 API 可达性检查）
const CHATS = ['free-ai', 'kilo-auto-free', 'kilo-auto-small', 'kilo-nemotron-ultra', 'kilo-nemotron-lightning', 'llm7-gptoss20b', 'ds-cline-v4flash', 'ds-amd-v41flash'];
if (h.ok) {
  for (const m of CHATS) {
    const p = await probe(m);
    report.lanes[m] = p;
    say('lane ' + m + ' ok=' + p.ok + ' status=' + p.status + ' ms=' + p.ms + (p.ok ? '' : ' :: ' + (p.sample || p.error || '')));
  }
  // AI Horde: 只查 /v1/models 是否可达（排队要 1–5 分钟，巡检不发 chat）
  try {
    const r = await fetch('https://oai.aihorde.net/v1/models', { signal: AbortSignal.timeout(15000) });
    report.lanes.horde = { ok: r.ok, status: r.status };
    say('lane horde(models) ok=' + r.ok + ' status=' + r.status);
  } catch (e) {
    report.lanes.horde = { ok: false, status: 0, error: String((e && e.message) || e) };
    say('lane horde(models) ok=false ' + String((e && e.message) || e));
  }
} else {
  say('skip lane probes: 3010 not healthy');
}

fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n', 'utf8');
const okN = Object.values(report.lanes).filter((x) => x && x.ok).length;
const allN = Object.keys(report.lanes).length;
say('patrol done: ' + okN + '/' + allN + ' lanes ok; report=' + REPORT);
