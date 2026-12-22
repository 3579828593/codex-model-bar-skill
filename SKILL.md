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
