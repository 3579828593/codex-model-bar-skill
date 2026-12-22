// Add / refresh the [无限制] model group in ~/.codex/wb-models-full.json (Codex 模型栏).
// Usage: node add-unc-catalog.mjs [--apply]   (without --apply: dry-run, prints plan)
//
// Design (kept in sync with the rest of the catalog):
//   - entries are cloned from an existing list-visible entry (default template: gpt-6-astra)
//   - group is encoded in display_name prefix "[无限制·xxx]" and ordered by `priority`
//     (the Codex picker sorts by priority ascending; negative = first)
//   - reasoning levels are declared per model; hub maps effort -> temperature (low .3 / medium .7 / high 1.0)
//   - unc: slugs are routed by codex-hub (7871) -> uncensored-hub (3010) with the "unc:" prefix stripped

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const APPLY = process.argv.includes('--apply');
const HOME = os.homedir();
const CATALOG = path.join(HOME, '.codex', 'wb-models-full.json');
const TEMPLATE_SLUG = process.env.UNC_TEMPLATE_SLUG || 'gpt-6-astra';

const EFFORT_LEVELS = [
  { effort: 'low', description: '低 · 温度0.3（更稳）' },
  { effort: 'medium', description: '中 · 温度0.7（默认）' },
  { effort: 'high', description: '高 · 温度1.0（更发散）' },
];

const ENTRIES = [
  {
    slug: 'unc:auto',
    display_name: '[无限制·自动] 自动选路（快车道→Horde）',
    description: '免Key公益聚合：先打 APIsFreeLLM free-ai（秒回），失败/限流自动转 AI Horde 志愿GPU队列（1–5分钟）· 32K · 默认 medium · 档位=温度映射 · 纯对话（无工具调用）',
    context_window: 32000,
    priority: -16,
  },
  {
    slug: 'unc:free-ai',
    display_name: '[无限制·快] APIsFreeLLM free-ai',
    description: '免Key免注册 · APIsFreeLLM free-ai 无审查微调 · 32K · 1–3秒出字 · 本机IP被403限流时请用「无限制·自动」 · 默认 medium · 纯对话（无工具调用）',
    context_window: 32000,
    priority: -15,
  },
  {
    slug: 'unc:qwen35-35b',
    display_name: '[无限制·排队] Qwen3.5-35B Heretic',
    description: 'AI Horde 免Key志愿队列（1–5分钟）· Qwen3.5-35B-A3B heretic v2 · 16K · 默认 medium · 档位=温度映射 · 纯对话（无工具调用）',
    context_window: 16384,
    priority: -14,
  },
  {
    slug: 'unc:qwen35-9b',
    display_name: '[无限制·排队] Qwen3.5-9B Uncensored',
    description: 'AI Horde 免Key志愿队列（1–5分钟）· Qwen3.5-9B Uncensored HauhauCS · 30K · 默认 medium · 档位=温度映射 · 纯对话（无工具调用）',
    context_window: 30000,
    priority: -13,
  },
  {
    slug: 'unc:g4-26b',
    display_name: '[无限制·排队] MeroMero 26B Heretic',
    description: 'AI Horde 免Key志愿队列（1–5分钟）· G4-MeroMero-26B-A4B-uncensored-heretic · 128K · 默认 medium · 档位=温度映射 · 纯对话（无工具调用）',
    context_window: 131072,
    priority: -12,
  },
  {
    slug: 'unc:gemma4-e4b',
    display_name: '[无限制·排队] Gemma-4 E4B Heretic',
    description: 'AI Horde 免Key志愿队列（1–5分钟）· Gemma-4-E4B-it-Ultra-Uncensored-Heretic · 25K · 默认 medium · 档位=温度映射 · 纯对话（无工具调用）',
    context_window: 25600,
    priority: -11,
  },
  {
    slug: 'unc:kilo-auto-free',
    display_name: '[免费·Kilo] Kilo Auto Free',
    description: '白嫖免费池（本机 dsh 8326 → Kilo 网关，免Key）· 自动挑免费模型 · 256K · 默认 medium · 档位=温度映射 · 纯对话（无工具调用）',
    context_window: 262144,
    priority: 15,
  },
  {
    slug: 'unc:kilo-auto-small',
    display_name: '[免费·Kilo] Kilo Auto Small',
    description: '白嫖免费池（本机 dsh 8326 → Kilo 网关，免Key）· 小型快答 · 256K · 默认 medium · 档位=温度映射 · 纯对话（无工具调用）',
    context_window: 262144,
    priority: 16,
  },
  {
    slug: 'unc:kilo-nemotron-ultra',
    display_name: '[免费·Kilo] Nemotron 3 Ultra 550B',
    description: '白嫖免费池（本机 dsh 8326 → Kilo 网关，免Key）· NVIDIA Nemotron 3 Ultra 550B (:free) · 1M · 默认 medium · 档位=温度映射 · 纯对话（无工具调用）',
    context_window: 1000000,
    priority: 17,
  },
  {
    slug: 'unc:kilo-nemotron-lightning',
    display_name: '[免费·Kilo] Nemotron 3.5 Lightning',
    description: '白嫖免费池（本机 dsh 8326 → Kilo 网关，免Key）· NVIDIA Nemotron 3.5 Lightning (:free，带 reasoning) · 1M · 默认 medium · 档位=温度映射 · 纯对话（无工具调用）',
    context_window: 1000000,
    priority: 18,
  },
  {
    slug: 'unc:llm7-gptoss20b',
    display_name: '[免费·LLM7] gpt-oss 20B',
    description: '白嫖·LLM7 免注册（公共 key=unused）· gpt-oss:20b · 128K · 免费日额度（2026-12-22 实测已用尽，429 约24h后恢复）· 默认 medium · 档位=温度映射 · 纯对话（无工具调用）',
    context_window: 128000,
    priority: 19,
  },
  {
    slug: 'unc:ds-cline-v4flash',
    display_name: '[免费·Cline] DeepSeek-V4-Flash',
    description: '白嫖·Cline 免费池（本机 dsh 8326，免Key）· DeepSeek V4 Flash · 1M · 默认 medium · 档位=温度映射 · 纯对话（无工具调用）',
    context_window: 1048576,
    priority: 21,
  },
  {
    slug: 'unc:ds-amd-v41flash',
    display_name: '[免费·AMD] DeepSeek-V4.1-Flash',
    description: '白嫖·AMD FreeHub（本机 dsh 8326，免Key）· DeepSeek-V4.1-Flash · 1M · 默认 medium · 档位=温度映射 · 纯对话（无工具调用）',
    context_window: 1048576,
    priority: 22,
  },
];

const raw = fs.readFileSync(CATALOG, 'utf8');
const cat = JSON.parse(raw);
const template = cat.models.find((m) => m.slug === TEMPLATE_SLUG);
if (!template) throw new Error('template entry not found: ' + TEMPLATE_SLUG);

const kept = cat.models.filter((m) => !String(m.slug).startsWith('unc:'));
const built = ENTRIES.map((e) => {
  const copy = JSON.parse(JSON.stringify(template));
  copy.slug = e.slug;
  copy.display_name = e.display_name;
  copy.description = e.description;
  copy.priority = e.priority;
  copy.visibility = 'list';
  copy.supported_in_api = true;
  copy.default_reasoning_level = 'medium';
  copy.supported_reasoning_levels = JSON.parse(JSON.stringify(EFFORT_LEVELS));
  copy.context_window = e.context_window;
  copy.max_context_window = e.context_window;
  copy.auto_compact_token_limit = Math.round(e.context_window * 0.9);
  copy.input_modalities = ['text'];
  return copy;
});

// Insert right after the last Claude entry (before ZCode), so the bar reads: DS → GPT → Claude → 无限制 → ZCode …
let insertAt = kept.findIndex((m) => String(m.slug).startsWith('zcode:'));
if (insertAt < 0) insertAt = kept.length;
const next = kept.slice(0, insertAt).concat(built, kept.slice(insertAt));
next.sort((a, b) => a.priority - b.priority);
const out = Object.assign({}, cat, { models: next });

console.log('before=' + cat.models.length + ' after=' + next.length + ' inserted=' + built.length + ' at index ' + insertAt);
for (const m of built) console.log('  ' + m.slug + ' | prio=' + m.priority + ' | ctx=' + m.context_window + ' | ' + m.display_name);

if (!APPLY) {
  console.log('dry-run only; pass --apply to write ' + CATALOG);
  process.exit(0);
}
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const backup = CATALOG + '.bak-unc-' + stamp;
fs.copyFileSync(CATALOG, backup);
const tmp = CATALOG + '.tmp-unc';
fs.writeFileSync(tmp, JSON.stringify(out, null, 2) + '\n', 'utf8');
fs.renameSync(tmp, CATALOG);
console.log('written; backup=' + backup);
