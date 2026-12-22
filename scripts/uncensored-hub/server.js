#!/usr/bin/env node
'use strict';

// uncensored-hub: local OpenAI-compatible aggregator for free / uncensored lanes.
//   auto                  -> APIsFreeLLM free-ai (fast, keyless), fallback AI Horde
//   free-ai               -> APIsFreeLLM (https://api.apillmfree.com/v1, keyless)
//   horde/<model-id>      -> AI Horde native async API (keyless anonymous key 0000000000)
//   kitani/<model-id>     -> Kitani (needs free-account key in keys/kitani-key.txt)
//   inferway/<model-id>   -> Inferway (needs free-account key in keys/inferway-key.txt)
// Models may also be prefixed with "unc/" (stripped here).

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CONFIG_PATH = path.join(__dirname, 'config.json');
const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const HOST = config.host || '127.0.0.1';
const PORT = Number(config.port || 3010);
const P = config.providers || {};
const ANON_HORDE_KEY = '0000000000';
const CLIENT_AGENT = 'uncensored-hub:1.0:local';
const HORDE_BASE = String((P.horde && P.horde.baseUrl) || 'https://aihorde.net/api/v2').replace(/\/+$/, '');
const HORDE_OAI_BASE = String((P.horde && P.horde.oaiBaseUrl) || 'https://oai.aihorde.net/v1').replace(/\/+$/, '');
const HORDE_DEFAULT_MODEL = (P.horde && P.horde.defaultModel) || 'koboldcpp/Qwen3.5-35B-A3B-heretic-v2';
const UNCENSORED_RE = /(uncensor|abliterat|heretic|stheno|skyfall|lunaris|lumimaid|magnum|nocturne|meromero|roleplay)/i;

const stats = {
  startedAt: new Date().toISOString(),
  lanes: {
    apillmfree: { ok: 0, fail: 0, lastMs: null, lastErr: '' },
    horde: { ok: 0, fail: 0, lastMs: null, lastErr: '' },
    kitani: { ok: 0, fail: 0, lastMs: null, lastErr: '' },
    inferway: { ok: 0, fail: 0, lastMs: null, lastErr: '' },
  },
};

function log() {
  const line = new Date().toISOString() + ' ' + Array.prototype.slice.call(arguments).join(' ');
  console.log(line);
}

function readKey(file) {
  if (!file) return '';
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch (e) {
    return '';
  }
}

function hasKey(provider) {
  const p = P[provider];
  return !!(p && readKey(p.apiKeyFile));
}

function hordeKey() {
  return readKey(P.horde && P.horde.apiKeyFile) || ANON_HORDE_KEY;
}

function mark(lane, ok, ms, err) {
  const s = stats.lanes[lane];
  if (!s) return;
  if (ok) { s.ok++; s.lastErr = ''; } else { s.fail++; s.lastErr = String((err && err.message) || err || '').slice(0, 300); }
  if (typeof ms === 'number') s.lastMs = ms;
}

function joinUrl(base, suffix) {
  return String(base).replace(/\/+$/, '') + suffix;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function requestBuffer(urlStr, opts) {
  opts = opts || {};
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch (e) { reject(e); return; }
    const lib = u.protocol === 'https:' ? https : http;
    const timeoutMs = Number(opts.timeoutMs || 60000);
    const req = lib.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: opts.method || 'GET',
      headers: opts.headers || {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout after ' + timeoutMs + 'ms')));
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

function sendJson(res, status, obj, extraHeaders) {
  if (res.headersSent) { try { res.end(); } catch (e) { /* ignore */ } return; }
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Access-Control-Allow-Origin': '*',
  }, extraHeaders || {}));
  res.end(body);
}

function errObj(message, type, code) {
  return { error: { message: String(message), type: type || 'hub_error', code: code || 'hub_error' } };
}

function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > (limitBytes || 20 * 1024 * 1024)) { reject(new Error('request body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function normalizeModel(raw) {
  let m = String(raw || '').trim();
  const low = m.toLowerCase();
  if (low.startsWith('unc:')) m = m.slice(4);
  else if (low.startsWith('unc/')) m = m.slice(4);
  else if (low.startsWith('uncensored/')) m = m.slice(11);
  const aliases = config.aliases || {};
  if (aliases[m]) m = aliases[m];
  return m;
}

// reasoning effort -> sampling temperature for lanes that have no native effort switch.
function effortTemperature(effort) {
  const e = String(effort || '').toLowerCase();
  if (e === 'low' || e === 'minimal') return 0.3;
  if (e === 'high' || e === 'xhigh' || e === 'max') return 1.0;
  return 0.7; // medium (default)
}

function routeModel(model) {
  const m = normalizeModel(model);
  if (!m || m === 'auto') return { lane: 'auto', modelId: 'auto' };
  if (m === 'free-ai' || m.startsWith('apillmfree/')) return { lane: 'apillmfree', modelId: 'free-ai' };
  if (m.startsWith('horde/')) return { lane: 'horde', modelId: m.slice('horde/'.length) };
  if (m.startsWith('kitani/')) return { lane: 'kitani', modelId: m.slice('kitani/'.length) };
  if (m.startsWith('inferway/')) return { lane: 'inferway', modelId: m.slice('inferway/'.length) };
  if (m.startsWith('llm7/')) return { lane: 'llm7', modelId: m.slice('llm7/'.length) };
  if (m.startsWith('kilo/')) return { lane: 'kilo', modelId: m.slice('kilo/'.length) };
  return null;
}

function newId() {
  return 'chatcmpl-' + crypto.randomUUID().replace(/-/g, '').slice(0, 24);
}

function sseHeaders() {
  return {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*',
  };
}

function sendSseText(res, modelName, text) {
  const id = newId();
  const created = Math.floor(Date.now() / 1000);
  const chunk = (delta, finish) => 'data: ' + JSON.stringify({
    id, object: 'chat.completion.chunk', created, model: modelName,
    choices: [{ index: 0, delta, finish_reason: finish }],
  }) + '\n\n';
  res.writeHead(200, sseHeaders());
  res.write(chunk({ role: 'assistant' }, null));
  res.write(chunk({ content: text }, null));
  res.write(chunk({}, 'stop'));
  res.write('data: [DONE]\n\n');
  res.end();
}

function chatCompletionJson(modelName, text) {
  return {
    id: newId(),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: modelName,
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}

// ---------- Responses API (Codex CLI wire_api = "responses") ----------

function textOfContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((c) => {
    if (!c || typeof c !== 'object') return '';
    if (typeof c.text === 'string') return c.text;
    if (typeof c.content === 'string') return c.content;
    return '';
  }).join('');
}

function responsesInputToMessages(body) {
  const msgs = [];
  if (typeof body.instructions === 'string' && body.instructions.trim()) {
    msgs.push({ role: 'system', content: body.instructions });
  }
  const input = body.input;
  if (typeof input === 'string') {
    msgs.push({ role: 'user', content: input });
    return msgs;
  }
  if (!Array.isArray(input)) return msgs;
  for (const item of input) {
    if (typeof item === 'string') { msgs.push({ role: 'user', content: item }); continue; }
    if (!item || typeof item !== 'object') continue;
    const t = String(item.type || '');
    if (t === 'reasoning') continue;
    if (t === 'function_call' || t === 'custom_tool_call') {
      const arg = item.arguments != null ? item.arguments : item.input;
      msgs.push({ role: 'assistant', content: '[tool call] ' + String(item.name || '') + ' ' + String(arg == null ? '' : arg).slice(0, 2000) });
      continue;
    }
    if (t === 'function_call_output' || t === 'custom_tool_call_output') {
      const out = typeof item.output === 'string' ? item.output : JSON.stringify(item.output == null ? '' : item.output);
      msgs.push({ role: 'user', content: '[tool result] ' + out.slice(0, 4000) });
      continue;
    }
    const role = item.role === 'developer' ? 'system' : (item.role || 'user');
    const text = typeof item.content === 'string' ? item.content : textOfContent(item.content);
    if (text) msgs.push({ role: role, content: text });
  }
  return msgs;
}

function responsesToChatBody(body) {
  const cb = { model: body.model, messages: responsesInputToMessages(body), stream: false };
  if (typeof body.max_output_tokens === 'number') cb.max_tokens = body.max_output_tokens;
  if (typeof body.temperature === 'number') cb.temperature = body.temperature;
  const effort = body.reasoning && typeof body.reasoning === 'object' ? body.reasoning.effort : null;
  if (effort) cb.reasoning_effort = effort;
  return cb;
}

function responsesObjectIds() {
  const hex = crypto.randomUUID().replace(/-/g, '').slice(0, 24);
  return { responseId: 'resp_' + hex, itemId: 'msg_' + hex, createdAt: Math.floor(Date.now() / 1000) };
}

function responsesJson(model, text) {
  const ids = responsesObjectIds();
  return {
    id: ids.responseId,
    object: 'response',
    created_at: ids.createdAt,
    status: 'completed',
    error: null,
    incomplete_details: null,
    model: model,
    output: [{
      id: ids.itemId,
      type: 'message',
      status: 'completed',
      role: 'assistant',
      content: [{ type: 'output_text', text: text, annotations: [] }],
    }],
    parallel_tool_calls: true,
    tool_choice: 'auto',
    tools: [],
    usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
  };
}

function sendResponsesSse(res, model, text) {
  const ids = responsesObjectIds();
  let seq = 0;
  const ev = (type, payload) => {
    const obj = Object.assign({ type: type, sequence_number: ++seq }, payload);
    res.write('event: ' + type + '\ndata: ' + JSON.stringify(obj) + '\n\n');
  };
  res.writeHead(200, sseHeaders());
  const base = {
    id: ids.responseId, object: 'response', created_at: ids.createdAt,
    background: false, error: null, model: model,
  };
  ev('response.created', { response: Object.assign({}, base, { status: 'in_progress', output: [] }) });
  ev('response.in_progress', { response: Object.assign({}, base, { status: 'in_progress', output: [] }) });
  ev('response.output_item.added', {
    output_index: 0,
    item: { id: ids.itemId, type: 'message', status: 'in_progress', content: [], role: 'assistant' },
  });
  ev('response.content_part.added', {
    item_id: ids.itemId, output_index: 0, content_index: 0,
    part: { type: 'output_text', text: '', annotations: [] },
  });
  const step = 140;
  for (let i = 0; i < text.length; i += step) {
    ev('response.output_text.delta', {
      item_id: ids.itemId, output_index: 0, content_index: 0, delta: text.slice(i, i + step), logprobs: [],
    });
  }
  ev('response.output_text.done', { item_id: ids.itemId, output_index: 0, content_index: 0, text: text, logprobs: [] });
  ev('response.content_part.done', {
    item_id: ids.itemId, output_index: 0, content_index: 0,
    part: { type: 'output_text', text: text, annotations: [] },
  });
  ev('response.output_item.done', {
    output_index: 0,
    item: {
      id: ids.itemId, type: 'message', status: 'completed', role: 'assistant',
      content: [{ type: 'output_text', text: text, annotations: [] }],
    },
  });
  ev('response.completed', { response: responsesJson(model, text) });
  res.write('data: [DONE]\n\n');
  res.end();
}

// Run the same lane dispatch as /v1/chat/completions and return plain text.
async function runLaneText(body) {
  const rawModel = body.model;
  const route = routeModel(rawModel);
  if (!route) throw Object.assign(new Error('unknown model "' + rawModel + '"'), { status: 400 });
  if (route.lane === 'auto') {
    try {
      const out = await callApiLlmFree(body);
      return { text: (((out.choices || [])[0] || {}).message || {}).content || '', model: 'free-ai', lane: 'apillmfree' };
    } catch (e1) {
      log('auto: apillmfree failed -> horde fallback: ' + ((e1 && e1.message) || e1));
      const out = await callHorde(P.horde.defaultModel, body, {});
      return { text: out.text, model: 'horde/' + P.horde.defaultModel, lane: 'horde' };
    }
  }
  if (route.lane === 'apillmfree') {
    const out = await callApiLlmFree(body);
    return { text: (((out.choices || [])[0] || {}).message || {}).content || '', model: 'free-ai', lane: 'apillmfree' };
  }
  if (route.lane === 'horde') {
    const out = await callHorde(route.modelId, body, {});
    return { text: out.text, model: 'horde/' + route.modelId, lane: 'horde' };
  }
  if (route.lane === 'kitani' || route.lane === 'inferway' || route.lane === 'llm7' || route.lane === 'kilo') {
    const out = await callKeyed(route.lane, route.modelId, body);
    return { text: (((out.choices || [])[0] || {}).message || {}).content || '', model: route.lane + '/' + route.modelId, lane: route.lane };
  }
  throw Object.assign(new Error('unrouted model ' + rawModel), { status: 400 });
}

async function handleResponses(req, res, rawBody) {
  let body;
  try { body = JSON.parse(rawBody.toString('utf8')); } catch (e) {
    sendJson(res, 400, errObj('invalid JSON body', 'invalid_request_error'));
    return;
  }
  const msgs = responsesInputToMessages(body);
  const chars = msgs.reduce((n, m) => n + contentText(m.content).length, 0);
  log('responses model=' + (body.model || '?') + ' msgs=' + msgs.length + ' chars=' + chars +
    ' tools=' + (Array.isArray(body.tools) ? body.tools.length : 0) + ' stream=' + (body.stream === true) +
    ' effort=' + ((body.reasoning && body.reasoning.effort) || '-'));
  try {
    const chatBody = responsesToChatBody(body);
    const out = await runLaneText(chatBody);
    const text = String(out.text || '');
    if (body.stream === true) sendResponsesSse(res, out.model, text);
    else sendJson(res, 200, responsesJson(out.model, text), { 'x-hub-lane': out.lane });
  } catch (e) {
    const status = e && e.status ? e.status : 502;
    const msg = String((e && e.message) || e);
    log('ERR ' + req.method + ' ' + req.url + ' model=' + (body.model || '-') + ' :: ' + msg);
    if (!res.headersSent) sendJson(res, status, errObj(msg, 'upstream_error'));
    else { try { res.end(); } catch (e2) { /* ignore */ } }
  }
}

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (c && typeof c.text === 'string' ? c.text : '')).join('');
  return '';
}

// Shrink an agent-style request (huge system prompt + tools) to fit a small free context window.
// Keeps the system head/tail, the most recent history, and the last message.
function fitMessages(body, opts) {
  opts = opts || {};
  const out = Object.assign({}, body);
  delete out.tools; delete out.tool_choice; delete out.functions; delete out.function_call; delete out.response_format;
  const maxOutCap = Number(opts.maxOutCap || 2048);
  let maxOut = Number(out.max_tokens || out.max_completion_tokens) || 512;
  maxOut = Math.max(16, Math.min(maxOut, maxOutCap));
  delete out.max_completion_tokens;
  out.max_tokens = maxOut;
  const contextTokens = Number(opts.contextTokens || 32000);
  const budgetChars = Math.max(6000, (contextTokens - maxOut) * 3);
  const msgs = Array.isArray(out.messages) ? out.messages.map((m) => Object.assign({}, m)) : [];
  const total = msgs.reduce((n, m) => n + contentText(m.content).length + 16, 0);
  if (total <= budgetChars) {
    out.messages = msgs;
    return { body: out, trimmed: false, chars: total, maxOut: maxOut };
  }
  const sysTextRaw = msgs.filter((m) => m.role === 'system').map((m) => contentText(m.content)).join('\n');
  const nonSys = msgs.filter((m) => m.role !== 'system');
  const lastMsg = nonSys.length ? nonSys[nonSys.length - 1] : null;
  const history = nonSys.slice(0, nonSys.length - 1);
  const sysBudget = Math.min(Math.floor(budgetChars * 0.55), sysTextRaw.length);
  let sysText = sysTextRaw;
  if (sysText.length > sysBudget) {
    const head = Math.floor(sysBudget * 0.7);
    const tail = sysBudget - head;
    sysText = sysText.slice(0, head) + '\n...[system trimmed]...\n' + (tail > 0 ? sysText.slice(-tail) : '');
  }
  const newMsgs = [];
  if (sysText) newMsgs.push({ role: 'system', content: sysText });
  let left = budgetChars - sysText.length - 64;
  const keepHist = [];
  for (let i = history.length - 1; i >= 0 && left > 0; i--) {
    const t = contentText(history[i].content);
    if (t.length + 16 <= left) { keepHist.unshift(history[i]); left -= t.length + 16; } else break;
  }
  newMsgs.push.apply(newMsgs, keepHist);
  if (lastMsg) {
    let t = contentText(lastMsg.content);
    const room = Math.max(1500, left - 64);
    if (t.length > room) t = '...[trimmed]...\n' + t.slice(-room);
    newMsgs.push({ role: lastMsg.role || 'user', content: t });
  }
  out.messages = newMsgs;
  return { body: out, trimmed: true, chars: total, maxOut: maxOut };
}

// ---------- APIsFreeLLM (keyless, fast) ----------

async function callApiLlmFree(body) {
  const p = P.apillmfree;
  if (!p || p.enabled === false) throw new Error('apillmfree disabled');
  const fit = fitMessages(body, { contextTokens: p.contextTokens || 32000, maxOutCap: p.maxOutCap || 2048 });
  const payload = Object.assign({}, fit.body, { model: p.model || 'free-ai', stream: false });
  delete payload.stream_options;
  if (payload.reasoning_effort) {
    if (typeof payload.temperature !== 'number') payload.temperature = effortTemperature(payload.reasoning_effort);
    delete payload.reasoning_effort;
  }
  const t0 = Date.now();
  const r = await requestBuffer(joinUrl(p.baseUrl, '/chat/completions'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(payload),
    timeoutMs: p.timeoutMs || 90000,
  });
  const ms = Date.now() - t0;
  if (r.status < 200 || r.status >= 300) {
    const msg = 'apillmfree http ' + r.status + ' ' + r.body.toString('utf8').slice(0, 300);
    mark('apillmfree', false, ms, msg);
    throw new Error(msg);
  }
  mark('apillmfree', true, ms);
  return JSON.parse(r.body.toString('utf8'));
}

function proxyStream(req, res, lane, urlStr, headers, bodyBuf, timeoutMs) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch (e) { reject(e); return; }
    const lib = u.protocol === 'https:' ? https : http;
    const t0 = Date.now();
    const up = lib.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: 'POST',
      headers: headers,
    }, (ur) => {
      const ms = Date.now() - t0;
      if ((ur.statusCode || 0) >= 400) {
        const chunks = [];
        ur.on('data', (c) => chunks.push(c));
        ur.on('end', () => {
          const msg = lane + ' http ' + ur.statusCode + ' ' + Buffer.concat(chunks).toString('utf8').slice(0, 300);
          mark(lane, false, ms, msg);
          reject(new Error(msg));
        });
        return;
      }
      mark(lane, true, ms);
      res.writeHead(ur.statusCode || 200, Object.assign({ 'Access-Control-Allow-Origin': '*' }, ur.headers));
      ur.pipe(res);
      ur.on('end', () => resolve({ streamed: true }));
      ur.on('error', (e) => { mark(lane, false, ms, e); try { res.end(); } catch (e2) { /* ignore */ } reject(e); });
    });
    up.setTimeout(Number(timeoutMs || 120000), () => up.destroy(new Error('timeout')));
    up.on('error', (e) => {
      mark(lane, false, Date.now() - t0, e);
      reject(e);
    });
    res.on('close', () => { if (!res.writableEnded) up.destroy(); });
    if (bodyBuf && bodyBuf.length) up.write(bodyBuf);
    up.end();
  });
}

// ---------- AI Horde (native async API, keyless) ----------

function messagesToPrompt(messages) {
  const parts = [];
  for (const m of (messages || [])) {
    const role = m.role === 'assistant' ? 'Assistant' : m.role === 'system' ? 'System' : 'User';
    let text = '';
    if (typeof m.content === 'string') text = m.content;
    else if (Array.isArray(m.content)) text = m.content.map((c) => (c && typeof c.text === 'string' ? c.text : '')).join('');
    parts.push(role + ': ' + text);
  }
  parts.push('Assistant:');
  return parts.join('\n');
}

async function callHorde(modelId, body, opts) {
  const p = P.horde || {};
  if (p.enabled === false) throw new Error('horde disabled');
  const key = hordeKey();
  const t0 = Date.now();
  const fit = fitMessages(body, { contextTokens: 8000, maxOutCap: 1024 });
  const maxLen = Math.max(16, Math.min(1024, fit.maxOut || 256));
  const params = {
    max_length: maxLen,
    max_context_length: 8192,
    temperature: typeof body.temperature === 'number'
      ? body.temperature
      : (body.reasoning_effort ? effortTemperature(body.reasoning_effort) : 0.7),
  };
  if (typeof body.top_p === 'number') params.top_p = body.top_p;
  if (body.stop) params.stop = Array.isArray(body.stop) ? body.stop : [String(body.stop)];
  else params.stop = ['\nUser:', '\nuser:', '\nSystem:'];
  const nsfw = opts && opts.nsfw === true ? true : (body.nsfw === true || p.nsfw === true);
  let prompt = messagesToPrompt(fit.body.messages);
  if (prompt.length > 28000) prompt = prompt.slice(-28000);
  const submitBody = {
    prompt: prompt,
    params: params,
    models: [modelId],
    nsfw: nsfw,
    censor_nsfw: false,
    trusted_workers: false,
    slow_workers: true,
    workers: [],
    worker_blacklist: false,
    disable_batching: false,
  };
  const submit = await requestBuffer(joinUrl(HORDE_BASE, '/generate/text/async'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: key, 'Client-Agent': CLIENT_AGENT },
    body: JSON.stringify(submitBody),
    timeoutMs: 60000,
  });
  if (submit.status < 200 || submit.status >= 300) {
    const msg = 'horde submit http ' + submit.status + ' ' + submit.body.toString('utf8').slice(0, 300);
    mark('horde', false, Date.now() - t0, msg);
    throw new Error(msg);
  }
  let job;
  try { job = JSON.parse(submit.body.toString('utf8')); } catch (e) { throw new Error('horde submit bad json'); }
  if (!job || !job.id) throw new Error('horde submit returned no id');
  const deadline = Date.now() + Number((opts && opts.timeoutMs) || p.timeoutMs || 600000);
  const pollMs = Number(p.pollIntervalMs || 2500);
  let last = null;
  while (Date.now() < deadline) {
    await sleep(pollMs);
    let st;
    try {
      st = await requestBuffer(joinUrl(HORDE_BASE, '/generate/text/status/' + encodeURIComponent(job.id)), {
        method: 'GET',
        headers: { 'Client-Agent': CLIENT_AGENT, apikey: key },
        timeoutMs: 30000,
      });
    } catch (e) {
      last = { error: String((e && e.message) || e) };
      continue;
    }
    if (st.status !== 200) { last = { http: st.status }; continue; }
    let j;
    try { j = JSON.parse(st.body.toString('utf8')); } catch (e) { continue; }
    last = j;
    if (j.faulted) {
      const msg = 'horde faulted ' + JSON.stringify(j).slice(0, 300);
      mark('horde', false, Date.now() - t0, msg);
      throw new Error(msg);
    }
    if (j.done) {
      const gens = Array.isArray(j.generations) ? j.generations : [];
      let text = gens.map((g) => (g && g.text) || '').join('');
      // Volunteer workers sometimes echo the transcript after the answer; cut at the next role marker.
      const cut = text.search(/\n(?:User|user|System|system|Assistant|assistant):/);
      if (cut >= 0) text = text.slice(0, cut);
      text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/<think>[\s\S]*$/i, '');
      text = text.trim();
      mark('horde', true, Date.now() - t0);
      return { text: text, model: modelId, kudos: j.kudos };
    }
  }
  const msg = 'horde timeout: ' + JSON.stringify(last || {}).slice(0, 200);
  mark('horde', false, Date.now() - t0, msg);
  throw new Error(msg);
}

// ---------- keyed pass-through providers (Kitani / Inferway) ----------

function keyedPayload(provider, modelId, body) {
  const p = P[provider];
  if (!p || p.enabled === false) throw new Error(provider + ' disabled');
  const key = p.apiKey || readKey(p.apiKeyFile);
  if (!key) throw new Error(provider + ' needs a key: put it in ' + p.apiKeyFile + ' (free account, no card)');
  const payload = Object.assign({}, body, { model: modelId, stream: false });
  delete payload.stream_options;
  if (payload.reasoning_effort) {
    if (typeof payload.temperature !== 'number') payload.temperature = effortTemperature(payload.reasoning_effort);
    delete payload.reasoning_effort;
  }
  return { key, payload: payload };
}

async function callKeyed(provider, modelId, body) {
  const p = P[provider];
  const kp = keyedPayload(provider, modelId, body);
  const t0 = Date.now();
  const r = await requestBuffer(joinUrl(p.baseUrl, '/chat/completions'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer ' + kp.key },
    body: JSON.stringify(kp.payload),
    timeoutMs: p.timeoutMs || 120000,
  });
  const ms = Date.now() - t0;
  if (r.status < 200 || r.status >= 300) {
    const msg = provider + ' http ' + r.status + ' ' + r.body.toString('utf8').slice(0, 300);
    mark(provider, false, ms, msg);
    throw new Error(msg);
  }
  mark(provider, true, ms);
  return JSON.parse(r.body.toString('utf8'));
}

// ---------- models list ----------

let hordeCache = { at: 0, ids: [] };

async function getHordeModels() {
  if (Date.now() - hordeCache.at < 600000 && hordeCache.ids.length) return hordeCache.ids;
  const fallback = (P.horde && Array.isArray(P.horde.models)) ? P.horde.models.slice() : [];
  try {
    const r = await requestBuffer(joinUrl(HORDE_OAI_BASE, '/models'), {
      method: 'GET',
      headers: { authorization: 'Bearer ' + hordeKey(), accept: 'application/json' },
      timeoutMs: 20000,
    });
    if (r.status === 200) {
      const j = JSON.parse(r.body.toString('utf8'));
      const live = (j.data || []).map((m) => m && m.id).filter(Boolean);
      const keep = new Set(fallback);
      for (const id of live) if (UNCENSORED_RE.test(id)) keep.add(id);
      hordeCache = { at: Date.now(), ids: Array.from(keep).filter((id) => live.includes(id) || fallback.includes(id)) };
      return hordeCache.ids;
    }
  } catch (e) { /* fall through to static list */ }
  return fallback;
}

async function handleModels(res) {
  const data = [];
  data.push({ id: 'auto', object: 'model', owned_by: 'uncensored-hub', description: 'failover: free-ai -> horde/' + HORDE_DEFAULT_MODEL });
  if (P.apillmfree && P.apillmfree.enabled !== false) {
    data.push({ id: 'free-ai', object: 'model', owned_by: 'apillmfree', description: 'APIsFreeLLM keyless, fast (~1.5s)' });
  }
  for (const id of await getHordeModels()) {
    data.push({ id: 'horde/' + id, object: 'model', owned_by: 'aihorde', description: 'AI Horde volunteer worker, queued, keyless' });
  }
  for (const alias of Object.keys(config.aliases || {})) {
    data.push({ id: alias, object: 'model', owned_by: 'uncensored-hub', description: 'alias of ' + config.aliases[alias] });
  }
  for (const prov of ['kitani', 'inferway']) {
    if (!hasKey(prov)) continue;
    for (const id of (P[prov].models || [])) {
      data.push({ id: prov + '/' + id, object: 'model', owned_by: prov, description: prov + ' free-tier account key' });
    }
  }
  for (const prov of ['llm7', 'kilo']) {
    if (!P[prov] || P[prov].enabled === false) continue;
    for (const id of (P[prov].models || [])) {
      data.push({ id: prov + '/' + id, object: 'model', owned_by: prov, description: prov + ' free lane' });
    }
  }
  sendJson(res, 200, { object: 'list', data: data });
}

// ---------- chat completions ----------

async function handleChat(req, res, rawBody) {
  let body;
  try { body = JSON.parse(rawBody.toString('utf8')); } catch (e) {
    sendJson(res, 400, errObj('invalid JSON body', 'invalid_request_error'));
    return;
  }
  const model = normalizeModel(body.model);
  const route = routeModel(model);
  if (!route) {
    sendJson(res, 400, errObj('unknown model "' + body.model + '". Try: auto, free-ai, horde/<model-id>, kitani/<model-id>, inferway/<model-id>', 'invalid_request_error'));
    return;
  }
  {
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    const chars = msgs.reduce((n, m) => n + contentText(m.content).length, 0);
    log('chat model=' + (body.model || '?') + ' msgs=' + msgs.length + ' chars=' + chars +
      ' tools=' + (Array.isArray(body.tools) ? body.tools.length : 0) + ' stream=' + (body.stream === true));
  }
  const stream = body.stream === true;
  try {
    if (route.lane === 'auto') {
      try {
        const out = await callApiLlmFree(body);
        if (stream) {
          const text = (((out.choices || [])[0] || {}).message || {}).content || '';
          sendSseText(res, 'free-ai', text);
        } else {
          sendJson(res, 200, out, { 'x-hub-lane': 'apillmfree' });
        }
        return;
      } catch (e1) {
        log('auto: apillmfree failed -> horde fallback: ' + ((e1 && e1.message) || e1));
        const out = await callHorde(HORDE_DEFAULT_MODEL, body, {});
        if (stream) sendSseText(res, 'horde/' + HORDE_DEFAULT_MODEL, out.text);
        else sendJson(res, 200, chatCompletionJson('horde/' + HORDE_DEFAULT_MODEL, out.text), { 'x-hub-lane': 'horde' });
        return;
      }
    }

    if (route.lane === 'apillmfree') {
      const p = P.apillmfree;
      const fit = fitMessages(body, { contextTokens: p.contextTokens || 32000, maxOutCap: p.maxOutCap || 2048 });
      const payload = Object.assign({}, fit.body, { model: p.model || 'free-ai' });
      const buf = Buffer.from(JSON.stringify(payload), 'utf8');
      if (stream) {
        await proxyStream(req, res, 'apillmfree', joinUrl(p.baseUrl, '/chat/completions'), {
          'content-type': 'application/json', accept: 'text/event-stream', 'content-length': buf.length,
        }, buf, p.timeoutMs || 90000);
      } else {
        const out = await callApiLlmFree(body);
        sendJson(res, 200, out, { 'x-hub-lane': 'apillmfree' });
      }
      return;
    }

    if (route.lane === 'horde') {
      const out = await callHorde(route.modelId, body, {});
      if (stream) sendSseText(res, 'horde/' + route.modelId, out.text);
      else sendJson(res, 200, chatCompletionJson('horde/' + route.modelId, out.text), { 'x-hub-lane': 'horde' });
      return;
    }

    if (route.lane === 'kitani' || route.lane === 'inferway' || route.lane === 'llm7' || route.lane === 'kilo') {
      const p = P[route.lane];
      const kp = keyedPayload(route.lane, route.modelId, body);
      if (stream) {
        const buf = Buffer.from(JSON.stringify(kp.payload), 'utf8');
        await proxyStream(req, res, route.lane, joinUrl(p.baseUrl, '/chat/completions'), {
          'content-type': 'application/json', accept: 'text/event-stream', 'content-length': buf.length,
          authorization: 'Bearer ' + kp.key,
        }, buf, p.timeoutMs || 120000);
      } else {
        const out = await callKeyed(route.lane, route.modelId, body);
        sendJson(res, 200, out, { 'x-hub-lane': route.lane });
      }
      return;
    }

    sendJson(res, 400, errObj('unrouted model ' + model, 'invalid_request_error'));
  } catch (e) {
    const msg = String((e && e.message) || e);
    log('ERR ' + req.method + ' ' + req.url + ' model=' + model + ' :: ' + msg);
    if (!res.headersSent) sendJson(res, 502, errObj(msg, 'upstream_error'));
    else { try { res.end(); } catch (e2) { /* ignore */ } }
  }
}

// ---------- server ----------

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      });
      res.end();
      return;
    }
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/health' || u.pathname === '/v1/health')) {
      sendJson(res, 200, {
        ok: true,
        service: 'uncensored-hub',
        port: PORT,
        startedAt: stats.startedAt,
        lanes: stats.lanes,
        keys: {
          horde: hasKey('horde') ? 'own-key' : 'anonymous-0000000000',
          kitani: hasKey('kitani') ? 'present' : 'missing',
          inferway: hasKey('inferway') ? 'present' : 'missing',
        },
        defaults: { auto: ['apillmfree:free-ai', 'horde:' + HORDE_DEFAULT_MODEL] },
      });
      return;
    }
    if (req.method === 'GET' && (u.pathname === '/v1/models' || u.pathname === '/models')) {
      await handleModels(res);
      return;
    }
    if (req.method === 'POST' && (u.pathname === '/v1/chat/completions' || u.pathname === '/chat/completions')) {
      const raw = await readBody(req);
      await handleChat(req, res, raw);
      return;
    }
    if (req.method === 'POST' && (u.pathname === '/v1/responses' || u.pathname === '/responses')) {
      const raw = await readBody(req);
      await handleResponses(req, res, raw);
      return;
    }
    sendJson(res, 404, errObj('not found: ' + req.method + ' ' + u.pathname, 'not_found'));
  } catch (e) {
    log('ERR handler ' + ((e && e.message) || e));
    if (!res.headersSent) sendJson(res, 500, errObj(String((e && e.message) || e)));
    else { try { res.end(); } catch (e2) { /* ignore */ } }
  }
});

server.requestTimeout = 0;
server.headersTimeout = 0;
server.timeout = 0;
server.keepAliveTimeout = 65000;

server.listen(PORT, HOST, () => {
  log('uncensored-hub listening on http://' + HOST + ':' + PORT +
    ' (auto: apillmfree:free-ai -> horde:' + HORDE_DEFAULT_MODEL + ')');
});
