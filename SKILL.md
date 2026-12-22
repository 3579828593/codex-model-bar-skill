---
name: codex-model-bar
description: 维护本机 Codex 模型选择栏与模型路由：新增/调整 DS（DeepSeek）、GPT、Claude、无限制（uncensored / AI Horde）等分组，设置思考档位、默认项、优先级与显示名，修改 codex-hub(7871) 与 uncensored-hub(3010) 路由并做真出字验收。用户提到模型栏、模型选择、模型目录、wb-models-full、模型没显示、切换模型、uncensored、AI Horde 时使用。
---

# Codex 模型栏运维（2026-12-22 实测）

## 架构一句话

`config.toml` → provider `wb2api` → `http://127.0.0.1:7871/v1`（`C:\Users\obss\.codex\hub\codex-hub.js`，`wire_api = "responses"`）按请求体 `model` 字段转发；
模型选择栏的条目来自 `C:\Users\obss\.codex\wb-models-full.json`（`model_catalog_json`）。

## 模型目录 wb-models-full.json

| 字段 | 说明 |
|---|---|
| `slug` | 选择栏 / `-m` 用的标识 |
| `display_name` | `[组·标签] 名称`，前缀就是分组 |
| `description` | 选择栏里显示的一行说明 |
| `default_reasoning_level` | 默认思考档 |
| `supported_reasoning_levels` | `[{effort, description}]`，UI 可调档位 |
| `visibility` | `"list"` 才在栏里出现；`"hide"` 隐藏 |
| `supported_in_api` | `true` |
| `priority` | 升序，负数排最前；分组顺序靠它 |
| `context_window` / `max_context_window` / `auto_compact_token_limit` | 上下文与自动压缩（按窗口 90%） |
| `input_modalities` | **必须是数组** `["text"]` |

当前分组顺序（按 priority）：`[DS·自动/CN/免费]`(-32..-28) → `[GPT·公益]`(-24,-23) → `[Claude·星桥]`(-22..-17) → `[无限制·自动/快/排队]`(-16..-11) → `[ZCode免费]`(-9..-7) → 其它。
默认模型：`config.toml` 的 `model = "deepseek-v4.1-flash"`（DS 自动，蚂蚁 MaaS / wb2api 双通道）；`model_reasoning_effort = "high"` 是顶层覆盖。

### 新增一个模型/分组（四步，缺一不生效）

1. 目录加条目（脚本化最好）：`C:\Users\obss\.codex\uncensored-hub\add-unc-catalog.mjs` 的 `ENTRIES` 里加/改，然后 `node add-unc-catalog.mjs --apply`（会自动备份 `.bak-unc-<UTC时间>`）。
2. `refresh-catalog.js` 加 skip（否则每分钟被改回 `[自动]`）：`D:\_ai-switch\docs\codex-lab\refresh-catalog.js` 里
   `if (String(slug).startsWith('unc:')) { sigParts.push(slug + '|hub-unc'); continue; }`
3. `codex-hub.js` 加路由：`targetFor()` 返回目标 + server 处理器按前缀去壳（照抄 `unc:` 那段），`node --check` 后重启 7871。
4. 验收：`codex debug models` → `codex exec --skip-git-repo-check -m <slug> "只回复两个字：收到"` → 等 ≥90 秒看一次刷新后名字是否保留。

## 路由表（codex-hub 7871）

| model | 目标 |
|---|---|
| `deepseek-v4.1-flash` | 蚂蚁 MaaS + wb2api 7863 双通道（sticky + 冷却回退）|
| `gpt-6-astra` / `gpt-6.1-sol` / `gpt-6.3-astra` | welfare-hub 7900（公益 GPT）|
| `claude-*` | 星桥 `https://newapi.xingqiaoapi.cn` |
| `unc:*` | uncensored-hub 3010（转发前去掉 `unc:` 前缀）|
| `zcode:*` | zcode2api 6780 |
| `kilo-free/*` | codeproxy 8791 |
| 其它 | wb2api 7863 |

## uncensored-hub（127.0.0.1:3010）

- 目录 `C:\Users\obss\.codex\uncensored-hub`：`server.js`（零依赖 Node，`/v1/models`、`/v1/chat/completions`、`/v1/responses`）、`config.json`、`add-unc-catalog.mjs`、`probe.mjs`、`start.cmd`、`keys\`、`logs\`。
- 启动：`cmd /c "C:\Users\obss\.codex\uncensored-hub\start.cmd"`；改代码后：按 3010 端口找 pid → `Stop-Process` → 再 `start.cmd`。健康：`curl.exe --noproxy "*" http://127.0.0.1:3010/health`。
- 车道：
  - `free-ai` → APIsFreeLLM（免 Key，1–3 秒；单 IP 限流，2026-12-22 晚本机 403）
  - `horde/<id>` → AI Horde 原生异步 API（免 Key `0000000000`，排队 1–5 分钟）；别名 `qwen35-35b` / `qwen35-9b` / `g4-26b` / `gemma4-e4b`
  - `kitani/<id>`、`inferway/<id>` → 需免费账号 Key 文件 `keys\kitani-key.txt` / `keys\inferway-key.txt`（没文件就不出现在模型列表）
  - `auto` = free-ai 优先，失败/403 自动转 `horde/koboldcpp/Qwen3.5-35B-A3B-heretic-v2`
- 思考档位→温度：`low 0.3 / medium 0.7（默认）/ high 1.0`（目录里 3 档 `low/medium/high`）。
- Responses 适配：`instructions` + `input` → messages；Codex 的 ~43k 字符 18 tools 请求会被裁剪进上游窗口并去 tools（**纯对话，无工具调用**）；Horde 输出会去掉 `<think>` 与回显尾巴。
- 探针：`node C:\Users\obss\.codex\uncensored-hub\probe.mjs --horde`（`--horde` 会排队，几分钟）。

## GPT-6.2 置顶（2026-12-22 晚）

- 目录顶部两条：`gpt-6.2-astra`（priority -60）、`gpt-6.2-sol`（-59），显示名 `[GPT·置顶] GPT-6.2 Astra / Sol`；
  1M 上下文、`input_modalities ["text","image"]`、档位 low/medium/high/xhigh/max、默认 high（来自 wb2api `/v1/models` 元数据）。
- 现状实测：6.2 只有两条通道且都不可用 —— ① onemin(7870) `429 insufficient_quota`；② wb2api(7863) `400 model_unavailable: upstream 11158 model not allowed for account type`。
  jarvis / openminds 都**不提供 6.2**（「贾维斯没有 gpt-6.2-astra」/ 404）；welfare 的 `gpt-6.3-astra` 已暂停，`gpt-6-astra`、`gpt-6.1-sol` 正常。
- 因此 `codex-hub.js` 的 `handleGpt62` 三级回退：**onemin → wb2api → welfare**（astra→`gpt-6-astra`，sol→`gpt-6.1-sol`），日志前缀 `G62 ...`。
  实测 `curl 7871/v1/responses model=gpt-6.2-astra` → `onemin fail(SSE response.failed) → wb2api fail 400 → welfare(gpt-6-astra) ok 200`，总 36.6s，`G62-OK` 命中；
  `codex exec -m gpt-6.2-astra` / `-m gpt-6.2-sol` 均 exit=0、「收到」。
- 1min 桥失败时是 **HTTP 200 + SSE `event: response.failed`**，所以 `attemptProxy` 先窥探响应首 250 字节，遇 `response.failed` 判失败走下一家。
- 1min 桥（`C:\Users\obss\.codex\onemin\onemin-bridge.js`, 7870）本次临时拉起验证过（429 额度不足）后停回 DOWN 原状；要复验：`cmd /c work\start-onemin.cmd`（PowerShell 调 WMI/Start-Process 会被本机策略拦）。

## 自动整理模型列表（参考 GitHub 社区 models.dev）

- 命令：`node C:\Users\obss\.codex\uncensored-hub\organize-catalog.mjs [--apply] [--no-fetch]`
- 参考源：`https://models.dev/api.json`（GitHub 开源项目 sst/models.dev，330 个 provider），缓存 `~/.codex/uncensored-hub/cache/models.dev.json`（12h TTL）。
- 做的事：① 确保 gpt-6.2 置顶两条存在；② `[GPT…]` 组按社区 `release_date` 降序重排 priority（**只改 priority**）；③ 自检：非 priority 字段 drift 必须 = 0 才写回（先备份 `.bak-organize-<UTC>`）。
- 实测 12-22：`gpt-6.2-astra`(2026-11-17)、`gpt-6.2-sol`(2026-11-17) 置顶；`gpt-6.1-sol`(09-29) 与 `gpt-6-astra`(09-04) 互换 priority（-24 / -23）；旧 139 条 missing=0，非 priority 字段只有 refresh 的池数描述在变。
- `refresh-catalog.js` 的 skip 已把 `gpt-6.2` 前缀并入（与 gpt-6-astra/gpt-6.1-sol 同一行），18:55:03 刷新后置顶名仍在、count=141。

## 白嫖免费车道 · 第二批（2026-12-22 晚）

`uncensored-hub`(3010) 新增两条车道，`unc:` 前缀进 Codex 模型栏（priority 15–19，组 `[免费·Kilo]` / `[免费·LLM7]`），目录 141 → **146 条**：

| slug | hub 模型 | 线路 | 实测 |
|---|---|---|---|
| `unc:kilo-auto-free` | `kilo/kilo-free/kilo-auto/free` | 3010 → dsh 8326 → Kilo 网关 | 200 PONG；`codex exec -m unc:kilo-auto-free` exit=0 出「收到」|
| `unc:kilo-auto-small` | `kilo/kilo-free/kilo-auto/small` | 同上 | 200 PONG |
| `unc:kilo-nemotron-ultra` | `kilo/kilo-free/nvidia/nemotron-3-ultra-550b-a55b:free` | 同上 | 200 PONG；7871 `/v1/responses` 200 `HUB-OK` |
| `unc:kilo-nemotron-lightning` | `kilo/kilo-free/nvidia/nemotron-3.5-lightning:free` | 同上 | 200 PONG（max_tokens 400；16 时 content 空、reasoning 有字）|
| `unc:llm7-gptoss20b` | `llm7/gpt-oss:20b` | 3010 → https://api.llm7.io/v1（Bearer `unused`）| 首测 200 PONG；随后 429「free token allowance」`retry 85704s`≈24h（公共 key 的日额度用尽）|

实现要点：
- `config.json`：`providers.llm7`（`apiKey: "unused"` 字面量）与 `providers.kilo`（`baseUrl http://127.0.0.1:8326/v1`、`apiKeyFile ~/.dsh/openai-gateway/api-key`）；`aliases` 加 5 条（`kilo-auto-free` → `kilo/kilo-free/kilo-auto/free` 等）。
- `server.js`：`routeModel` 加 `llm7/`、`kilo/` 前缀；`keyedPayload` 支持 `p.apiKey` 字面量；`runLaneText` / `handleChat` / `/v1/models` 把 `llm7`、`kilo` 与 `kitani`/`inferway` 同一分支处理。
- 重新应用目录：`node C:\Users\obss\.codex\uncensored-hub\add-unc-catalog.mjs --apply`（11 条 `unc:*` 重建 + 全表按 priority 稳定排序）。

本轮扫过但排除（别再重复踩）：
- OVH kepler 匿名：Qwen3.5-397B-A17B / DeepSeek-V4.1-Flash-1017 / Qwen3.8-27B / Qwen3.6-27B / Qwen3.5-9B / gemma-4-26b-a4b / Mistral-Small-3.2-24B / nemotron3-nano-30b 曾 200 出字，随后 `429 API rate limit exceeded`，头 `x-ratelimit-limit-year: 1`、`retry-after: 817232` → 不入栏。
- Pollinations：`/models` 只剩 `openai-fast`，调用报 `Invalid model or alias: openai/gpt-6-luna:classic`。
- DuckDuckGo AI Chat：`duckduckgo.com` 000（本机不通）。
- dsh 8326 里其它候选：`our-free-model/*` 502 fetch failed、`trae/*` 502 rate limit、`aggregate/auto` 502 无候选、`deepseek-account/*` 402 Insufficient Balance；8330 freellmpool `auto`/`llm7/fast` 502 all providers exhausted。
- Kilo 其余：`kilo-auto/balanced|frontier|efficient`、`thinkingmachines/inkling-small`、`nemotron-3-super-120b`、`poolside/laguna-s-2.1`、`cohere/north-mini-code`、`dots-3-note-preview`、`liquid/lfm-2.5-2.6b` 均 502/404。

## 自动巡检（每周日 09:30）

- 脚本：`C:\Users\obss\.codex\uncensored-hub\patrol.mjs`（+ `patrol.cmd` 包装），日志 `logs\patrol.log`、报告 `logs\patrol-report.json`。
- 计划任务：`CodexFreeLanePatrol`（`schtasks /Create /TN CodexFreeLanePatrol /SC WEEKLY /D SUN /ST 09:30 /TR "<...>\patrol.cmd" /F`，Interactive only；手动触发 `schtasks /Run /TN CodexFreeLanePatrol`）。
- 做什么：查 3010/7871 `/health`（掉了自动 `start.cmd` / `hub.ps1 start`）；逐条真发 PONG（`free-ai`、4 个 kilo、`llm7-gptoss20b`），`max_tokens 512`；判据「HTTP 200 且 content 非空 或 reasoning 非空」；AI Horde 只查 `/v1/models` 可达（不排队长测）。
- 2026-12-22 首跑：`5/7 lanes ok`（4 Kilo + horde models；free-ai 403、llm7 429 如实记 false）。

## 第三批 · DS 免费车道（2026-12-22 晚）

从 dsh 8326 网关（708 模型）里只筛 DS / GPT，实测后新增两条 DS 车道，目录 146 → **148 条**（priority 21/22，`[免费·Cline]` / `[免费·AMD]`）：

| slug | hub 模型 | 来源 | 实测 |
|---|---|---|---|
| `unc:ds-cline-v4flash` | `kilo/cline/deepseek/deepseek-v4-flash` | dsh 8326 → Cline 免费池 | 200 PONG；7871 `/v1/responses` 200 `DS-OK`；`codex exec -m` exit=0 出「收到」；1M ctx |
| `unc:ds-amd-v41flash` | `kilo/freehub-amd-5/DeepSeek-V4.1-Flash` | dsh 8326 → AMD FreeHub | 200 PONG；7871 `/v1/responses` 200 `DS-OK`；1M ctx |

- 两条都复用 `providers.kilo`（baseUrl 8326）；aliases 加 `ds-cline-v4flash`、`ds-amd-v41flash`；`providers.kilo.models` 也加了对应 id；`patrol.mjs` CHATS 已加这两个。
- 本轮 8326 上 DS/GPT 其它候选（排除）：`workbuddy/gpt-6.2-astra|6.3|6|6.1-sol` → 400「当前账号类型暂不支持（personal_free）」；`qoder/dmodel|dfmodel`、`qodercn/dmodel|dfmodel` → 45s 超时；`dsweb/deepseek-chat` → 200 但内容是「[错误] login required」；`bailian-ws/deepseek-v4.1-flash` → 403 free quota exhausted；`intern-ai/...1017` → 429 channel rate limit；`opencode*`/`opencode-zen-free-provider` deepseek free → QUOTA_EXCEEDED。
- 仍可用（未新增，已在别处）：`workbuddy/deepseek-v4.1-flash`（=wb2api DS 自动）、`dsweb` 无效。

## 验收证据（2026-12-22）

```
codex debug models                          → count=139（含 6 条 unc:*）
codex exec ... -m deepseek-v4.1-flash       → 收到
codex exec ... -m gpt-6-astra               → model: gpt-6-astra / provider: wb2api / 收到
codex exec ... -m claude-sonnet-5-5         → 收到
codex exec ... -m unc:qwen35-35b            → 收到（Horde 约 5 分钟，exit=0）
curl POST 127.0.0.1:3010/v1/responses model=qwen35-35b stream=true
                                            → HTTP 200 / 127.8s / SSE 完整 / RSP-OK
refresh 18:30:03 跑过之后 unc:* 显示名保留（139 条不变）
```

## 坑（都踩过）

1. `input_modalities` 写成字符串 → `codex debug models` 报 `invalid type: string "text", expected a sequence`；必须 `["text"]`。
2. 克隆 `global:gpt-6-astra` 会带出 `visibility:hide` + `priority:660`（用户反馈「模型栏没看到」）；用 `gpt-6-astra` 模板并显式 `visibility:list`、`supported_in_api:true`、负 priority。
3. 只改目录不加 refresh-catalog skip → 1 分钟内 description 被改成 `[自动] CN池/Global池`。
4. 改目录后必须**重开 Codex 会话/应用**；CLI 新进程 `codex debug models` / `codex exec -m` 可立即测。
5. 带冒号的 slug（`unc:`、`zcode:`）会让 Codex 遥测打 WARN `tag value contains invalid characters`，无害。
6. PowerShell 里 `... | git credential fill` 会丢 protocol 字段（`refusing to work with credential missing protocol field`）→ 用文件重定向 `cmd /c "git credential fill < in > out"`。
7. 本机 `github.com` 直连 000、`api.github.com` 200 → 推库走 GitHub Git Data API（blobs → trees → commits → refs）。
8. 重启 codex-hub：`node --check` → 停 7871 的 pid → `powershell -NoProfile -ExecutionPolicy Bypass -File C:\Users\obss\.codex\hub\hub.ps1 start`。
9. uncensored 车道只能纯对话（被裁剪掉 tools），别拿它做要读写文件的 agent 任务。
10. `free-ai` 有单 IP 限流（403 后 `auto` 自动转 Horde）；不要高频打。

## 回滚

- 目录：`wb-models-full.json.bak-unc-<ts>` 覆盖回去
- 刷新脚本：`D:\_ai-switch\docs\codex-lab\refresh-catalog.js.bak-unc-<ts>`
- 路由：`C:\Users\obss\.codex\hub\codex-hub.js.bak-unc-<ts>`
- 无限制：停 3010 进程 + 删 `C:\Users\obss\.codex\uncensored-hub`；重跑 `add-unc-catalog.mjs` 会用 `--apply` 自动剔除旧 `unc:` 条目

## 文件索引

> 资源收集、聚合站/聚合插件/GitHub 社区清单与验收 SOP 见兄弟技能 `free-llm-harvest`（`C:\Users\obss\.codex\skills\free-llm-harvest\SKILL.md`，仓库 `3579828593/free-llm-harvest-skill`）。

| 路径 | 作用 |
|---|---|
| `C:\Users\obss\.codex\config.toml` | `model` / `model_provider` / `model_catalog_json` |
| `C:\Users\obss\.codex\wb-models-full.json` | 模型栏目录（139 条）|
| `C:\Users\obss\.codex\hub\codex-hub.js` | 7871 hub；`targetFor()` 路由 |
| `C:\Users\obss\.codex\hub\hub.ps1` | `start/stop/status/restart/ensure` |
| `C:\Users\obss\.codex\uncensored-hub\` | 3010 无限制聚合器（见上）|
| `D:\_ai-switch\docs\codex-lab\refresh-catalog.js` | 每分钟刷新（CodexModelStatusRefresh 任务）|
| `D:\_ai-switch\docs\codex-lab\build-catalog-v4.js` | 全量重建目录（未被计划任务调用；运行会丢手加条目）|
| `scripts\uncensored-hub\` | 本技能的 uncensored-hub 副本（server.js / config.json / add-unc-catalog.mjs / probe.mjs / start.cmd）|
| `scripts\codex-hub-routing.diff` | codex-hub.js 的 `unc:` 路由补丁 |
