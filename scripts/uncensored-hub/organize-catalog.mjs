#!/usr/bin/env node
// organize-catalog.mjs — 参考 GitHub 社区模型目录（sst/models.dev，https://models.dev/api.json）
// 自动整理 ~/.codex/wb-models-full.json（Codex 模型栏）：
//   1) 置顶区：确保 gpt-6.2-astra / gpt-6.2-sol 存在（[GPT·置顶]，priority -60 / -59）
//   2) 自动排序：[GPT…] 分组按社区 release_date 降序重排 priority（只改 priority 一个字段）
//   3) 其它模型：字段一字不动（脚本会自检：除 priority 外必须逐字节一致）
//
// usage:
//   node organize-catalog.mjs            # dry-run，只打印计划
//   node organize-catalog.mjs --apply    # 写回（先备份 wb-models-full.json.bak-organize-<UTC>）
//   node organize-catalog.mjs --no-fetch # 只用本地缓存 models.dev.json
//
// cache: ~/.codex/uncensored-hub/cache/models.dev.json (12h TTL)

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const APPLY = process.argv.includes('--apply');
const NO_FETCH = process.argv.includes('--no-fetch');
const HOME = os.homedir();
const CATALOG = path.join(HOME, '.codex', 'wb-models-full.json');
const CACHE_DIR = path.join(HOME, '.codex', 'uncensored-hub', 'cache');
const CACHE = path.join(CACHE_DIR, 'models.dev.json');
const SOURCE = 'https://models.dev/api.json';
const TTL_MS = 12 * 3600 * 1000;

const PINNED = [
  {
    slug: 'gpt-6.2-astra',
    display_name: '[GPT·置顶] GPT-6.2 Astra',
    description: '置顶 · GitHub社区 models.dev 2026-11-17 发布 · 1M上下文 · 默认 high · 档位 low→max · 通道 1min→wb2api→回退 gpt-6-astra',
    priority: -60,
    fallback: 'gpt-6-astra',
  },
  {
    slug: 'gpt-6.2-sol',
    display_name: '[GPT·置顶] GPT-6.2 Sol',
    description: '置顶 · GitHub社区 models.dev 2026-11-17 发布 · 1M上下文 · 默认 high · 档位 low→max · 通道 1min→wb2api→回退 gpt-6.1-sol',
    priority: -59,
    fallback: 'gpt-6.1-sol',
  },
];
const EFFORT_DESC = { low: '低 · 快答', medium: '中 · 均衡', high: '高 · 推荐', xhigh: '超高 · 深推', max: '最高 · 推理上限' };

function getCommunity() {
  try {
    const st = fs.statSync(CACHE);
    if (Date.now() - st.mtimeMs < TTL_MS) return { data: JSON.parse(fs.readFileSync(CACHE, 'utf8')), fresh: true };
  } catch (e) { /* no cache */ }
  if (NO_FETCH) {
    try { return { data: JSON.parse(fs.readFileSync(CACHE, 'utf8')), fresh: false }; } catch (e) { return { data: null, fresh: false }; }
  }
  return fetch(SOURCE, { signal: AbortSignal.timeout(90000) })
    .then((r) => r.text())
    .then((t) => {
      const data = JSON.parse(t);
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(CACHE, t, 'utf8');
      return { data, fresh: true };
    })
    .catch((e) => {
      try { return { data: JSON.parse(fs.readFileSync(CACHE, 'utf8')), fresh: false }; } catch (e2) { return { data: null, fresh: false }; }
    });
}

const cat = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
const before = JSON.parse(JSON.stringify(cat));
const community = await getCommunity();
const openaiModels = community.data && community.data.openai ? community.data.openai.models : {};
console.log('community: ' + (community.data ? ('models.dev loaded (fresh=' + community.fresh + ', providers=' + Object.keys(community.data).length + ')') : 'unavailable — skip auto sort'));

const releaseOf = (slug) => {
  const keys = [slug, String(slug).replace(/^global:/, ''), String(slug).replace(/^cn:/, '')];
  for (const k of keys) {
    const m = openaiModels[k];
    if (m && m.release_date) return m.release_date;
  }
  return '';
};

// --- 1) ensure pinned gpt-6.2 entries ---
const template = cat.models.find((m) => m.slug === 'gpt-6-astra');
if (!template) throw new Error('template gpt-6-astra not found');
for (const pin of PINNED) {
  if (cat.models.some((m) => m.slug === pin.slug)) continue;
  const e = JSON.parse(JSON.stringify(template));
  e.slug = pin.slug;
  e.display_name = pin.display_name;
  e.description = pin.description;
  e.priority = pin.priority;
  e.visibility = 'list';
  e.supported_in_api = true;
  e.default_reasoning_level = 'high';
  e.supported_reasoning_levels = ['low', 'medium', 'high', 'xhigh', 'max'].map((v) => ({ effort: v, description: EFFORT_DESC[v] }));
  e.context_window = 1000000;
  e.max_context_window = 1000000;
  e.auto_compact_token_limit = 900000;
  e.input_modalities = ['text', 'image'];
  cat.models.unshift(e);
  console.log('add pinned: ' + pin.slug + ' | prio=' + pin.priority + ' | ctx=1000000');
}

// --- 2) auto-sort the GPT groups by community release_date (only priority is reassigned) ---
if (community.data) {
  const isGpt = (m) => String(m.display_name || '').startsWith('[GPT');
  const gpt = cat.models.filter(isGpt);
  const slots = gpt.map((m) => m.priority).sort((a, b) => a - b);
  const sorted = gpt.slice().sort((a, b) => {
    const da = releaseOf(a.slug), db = releaseOf(b.slug);
    if (da !== db) return da < db ? 1 : -1; // newer first
    return a.priority - b.priority;
  });
  sorted.forEach((m, i) => { m.priority = slots[i]; });
  console.log('GPT group sorted by community release_date:');
  for (const m of sorted) console.log('  ' + String(m.priority).padStart(4) + '  ' + m.slug + '  ' + (releaseOf(m.slug) || '-') + '  ' + m.display_name);
}

// keep the array itself in priority order too (stable sort), so any consumer that reads array order sees the same order
cat.models.sort((a, b) => a.priority - b.priority);

// --- 3) self-check: everything except priority must be identical to before (existing entries) ---
const stripPriority = (arr) => arr.map((m) => { const c = Object.assign({}, m); delete c.priority; return JSON.stringify(c); });
const beforeBySlug = new Map(before.models.map((m) => [m.slug, JSON.stringify(Object.assign({}, m, { priority: undefined }))]));
let drift = 0;
for (const m of cat.models) {
  const b = beforeBySlug.get(m.slug);
  if (b && b !== JSON.stringify(Object.assign({}, m, { priority: undefined }))) { drift++; console.log('DRIFT ' + m.slug); }
}
const added = cat.models.filter((m) => !beforeBySlug.has(m.slug)).map((m) => m.slug);
console.log('after=' + cat.models.length + ' before=' + before.models.length + ' added=[' + added.join(',') + '] drift(non-priority)=' + drift);
if (drift) throw new Error('refuse: non-priority fields changed');

if (!APPLY) {
  console.log('dry-run only; pass --apply to write ' + CATALOG);
  process.exit(0);
}
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
const backup = CATALOG + '.bak-organize-' + stamp;
fs.copyFileSync(CATALOG, backup);
fs.writeFileSync(CATALOG + '.tmp-organize', JSON.stringify(cat, null, 2) + '\n', 'utf8');
fs.renameSync(CATALOG + '.tmp-organize', CATALOG);
console.log('written; backup=' + backup);
