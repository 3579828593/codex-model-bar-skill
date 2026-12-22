# codex-model-bar · Codex 模型栏 + 无限制公益模型聚合技能

本地 Codex 的模型选择栏由 `~/.codex/wb-models-full.json` 驱动、经 `codex-hub`(7871) 按 `model` 字段路由。
本仓库沉淀 2026-12-22 在本机实测通过的做法：把 DS / GPT / Claude / 无限制（uncensored）分组、思考档位、
默认项、优先级与显示名配置好，并附带一个零依赖的 `uncensored-hub`(3010) 聚合器。

## 内容

| 路径 | 说明 |
|---|---|
| `SKILL.md` | 技能正文：架构、目录字段、四步新增流程、坑、验收、回滚 |
| `scripts/uncensored-hub/server.js` | 3010 聚合器（OpenAI 兼容 `/v1/models`、`/v1/chat/completions`、`/v1/responses`）|
| `scripts/uncensored-hub/config.json` | 车道配置（apillmfree / horde / kitani / inferway，别名表）|
| `scripts/uncensored-hub/add-unc-catalog.mjs` | 往 `wb-models-full.json` 写入 `[无限制]` 6 条目记录（自动备份）|
| `scripts/uncensored-hub/probe.mjs` | 端到端探针（`--horde` 会排队）|
| `scripts/uncensored-hub/start.cmd` | Windows 启动脚本 |
| `scripts/uncensored-hub/organize-catalog.mjs` | 参考 GitHub 社区 models.dev：置顶 gpt-6.2 并按 release_date 自动整理 GPT 组 priority |
| `scripts/codex-hub-gpt62-routing.diff` | `codex-hub.js` 的 gpt-6.2 三级回退（onemin → wb2api → welfare）补丁 |
| `scripts/codex-hub-routing.diff` | `codex-hub.js` 增加 `unc:` → 3010 路由的补丁 |

## 模型栏分组（2026-12-22）

| 组 | 例子 | 思考档 |
|---|---|---|
| `[DS·自动]` / `[DS·CN×n]` / `[DS·G免费]` | `deepseek-v4.1-flash`（默认） | low / high / max |
| `[GPT·公益]` | `gpt-6-astra`、`gpt-6.1-sol` | low / medium / high / xhigh / max |
| `[GPT·置顶]` | `gpt-6.2-astra`、`gpt-6.2-sol`（通道不可用时自动回退 gpt-6-astra / gpt-6.1-sol）| low / medium / high / xhigh / max |
| `[Claude·星桥]` | `claude-sonnet-5-5`、`claude-opus-5-5` … | low / medium / high / xhigh |
| `[无限制·自动]` / `[无限制·快]` / `[无限制·排队]` | `unc:auto`、`unc:free-ai`、`unc:qwen35-35b` … | low / medium / high（→温度 0.3/0.7/1.0）|
| `[ZCode免费]` | `zcode:GLM-5.5` … | low / high / max |

## 无限制车道

- `free-ai` → APIsFreeLLM，免 Key，1–3 秒出字（单 IP 限流，被 403 后 `auto` 自动转 Horde）
- `horde/<model>` → AI Horde 志愿 GPU（免 Key `0000000000`，排队 1–5 分钟）
- `kitani/<model>` / `inferway/<model>` → 免费账号 Key（写 `keys\kitani-key.txt` / `keys\inferway-key.txt`）

## 快速验证

```powershell
codex debug models | Select-String 'unc:'
codex exec --skip-git-repo-check -m unc:qwen35-35b "只回复两个字：收到"
curl.exe --noproxy "*" http://127.0.0.1:3010/health
```

> 无限制车道是纯对话（请求里的 tools 会被裁掉）；需要工具调用的 agent 任务请用 DS/GPT/Claude 组。
