# Jinxi（金玺）Orthopedic AI Research Workbench 2.0

Jinxi 是从 Obsidian/OpenCode/Effect 依赖图中解耦出的独立骨科 X 光 AI 研究服务。运行时只依赖 **Bun + dcmjs**，内置 HTTP/SSE、SQLite OIR、提示词治理、验证流水线、极简研究工作台、CLI 与 Python SDK。

> 研究用途。所有输出固定 `human_review_required: true`，必须由具备资质的临床专业人员复核，不能替代诊断、处方或急诊分诊。

## 启动

### Windows 安装包（推荐）

运行 GitHub Release 中的 `Jinxi-v2.0.0-windows-x64-setup.exe`。安装器会把自包含运行时安装到 `%LOCALAPPDATA%\Programs\Jinxi`，创建桌面与开始菜单快捷方式，并把 OIR/模型设置数据库独立保存在 `%LOCALAPPDATA%\Jinxi\data`，因此升级不会覆盖本机数据。系统“已安装的应用”中可直接卸载；卸载默认保留研究数据。

免安装使用时解压 `Jinxi-v2.0.0-windows-x64-portable.zip`，双击 `launch-jinxi.vbs`。发布包内不含 API Key。

### 一键启动（Windows）

双击 `start-jinxi.cmd`，或运行：

```powershell
./start-jinxi.ps1
```

启动器会先校验项目文件。系统没有可用运行时时，会自动把经过 SHA-256 校验的 Bun v1.3.14 下载到项目内的 `.runtime` 目录（AMD64 使用兼容旧 CPU 的 baseline 构建，ARM64 使用原生构建），不需要管理员权限，也不会修改系统 PATH。随后启动器会按锁文件安装依赖、选择可用端口并打开浏览器。下载仅在首次启动或使用 `-ReinstallBun` 修复运行时时发生。

启动失败时，CMD 窗口不会自动关闭；错误会明确显示失败阶段、原因和建议，并在 `logs/launcher-*.log` 中保留详细记录。自动下载需要远程机能够访问 `github.com`，首次依赖安装还需要能够访问 npm 软件包源。

首次启动后，点击右上角的设置方块即可填写 API Base URL、API Key 与模型 ID；也可继续使用环境变量。通过 UI 保存的 Key 仅写入本机 `jinxi.sqlite`，不会写入源码或日志，也不会由读取接口回传。

### 命令行启动

```powershell
bun install
$env:KIMI_API_KEY = "<YOUR_KIMI_API_KEY>"
bun src/server.ts
```

浏览器打开 `http://127.0.0.1:3000`。

可选环境变量：

| 名称 | 默认值 | 说明 |
|---|---:|---|
| `HOST` | `127.0.0.1` | 监听地址 |
| `PORT` | `3000` | 监听端口 |
| `KIMI_BASE_URL` | `https://api.kimi.com/coding/v1` | 兼容端点 |
| `KIMI_MODEL` | `kimi-for-coding` | 模型名 |
| `KIMI_MAX_TOKENS` | `8192` | 1024–32768 |
| `JINXI_MAX_UPLOAD_MB` | `50` | 1–200 MB |
| `JINXI_DB_PATH` | `data/jinxi.sqlite` | OIR SQLite 文件 |

`temperature` 在模型适配器内固定为 `1`，不接受外部覆盖。

## 已迁移能力

- JPEG / PNG / WebP / DICOM Part 10 上传。
- dcmjs naturalize、8/16-bit window/level、24-bit 灰阶 BMP 数据 URL。
- Kimi Vision blocking + SSE streaming；过滤 `reasoning_content`。
- 15 秒 SSE keepalive，适配 60–80 秒无 content token 的 reasoning 阶段。
- 平衡 JSON 提取、字段别名归一化、截断检测、一次带原图的结构化修复重试、review-only 降级结果。
- 三层医学约束：prompt、服务端 validator、浏览器端约束。
- `OBSERVED` 一律改为 `INFERRED`；`confidence < 0.6` 一律为 `HYPOTHESIS`；`human_review_required` 永远为 `true`。
- Bun SQLite OIR：Task / Step / Artifact / MedicalStudy / ModelResult / ValidationResult / Evidence / MedicalFinding / Claim / Provenance / Report。
- Prompt Inspector：展示每层提示词版本、优先级、哈希、信任边界和最终组合。
- Execution Graph：步骤、重试、fallback、checkpoint 与事件回放。
- Ollama 风格极简 UI：Study、Runs、Trace、Packages、Prompts、命令面板、右上角方形明暗主题开关。
- 中英双语：右上角 `中 / EN` 即时切换完整工作台；新分析会把所选语言作为结构化输出语言传给模型。
- 结果约束聊天：在分析结果或 Runs 历史中打开右侧聊天抽屉；回答只使用所选的已保存结果，不会重新读取原始影像，也不会修改原分析结果。
- 模型设置抽屉：运行时自定义 OpenAI-compatible Base URL、API Key 与模型 ID，保存后无需重启，顶栏模型状态同步刷新。
- Cornerstone3D 懒加载：JPEG/PNG 自定义 loader 与 DICOM wadouri STACK viewport。
- 本地 Package Manifest、启停状态、校验/构建命令。
- 原 Cloud & Claw 治理不变量和 Yuheng 规划器兼容层；Claw 默认关闭，显式启用。

## API

| 方法 | 路径 | 用途 |
|---|---|---|
| `GET` | `/api/health` | 健康、模型配置和包数量 |
| `GET` | `/api/settings/model` | 读取脱敏后的当前模型连接 |
| `PUT` | `/api/settings/model` | 保存 URL、模型与可选的新 Key |
| `DELETE` | `/api/settings/model` | 删除本地覆盖并恢复环境变量默认值 |
| `POST` | `/api/runs?wait=true` | 阻塞分析 |
| `POST` | `/api/runs` | 创建异步分析 |
| `GET` | `/api/runs/:runId/events` | SSE 事件流 |
| `GET` | `/api/runs/:runId` | 运行状态/结果 |
| `GET` | `/api/runs` | 运行历史 |
| `GET` | `/api/runs/:runId/chat` | 读取该结果独立保存的聊天记录 |
| `POST` | `/api/runs/:runId/chat` | 基于既有结果问答；支持普通 JSON 或 SSE 流式响应 |
| `DELETE` | `/api/runs/:runId/chat` | 清空该结果的聊天记录，不删除或修改分析结果 |
| `GET` | `/api/oir/trace/:runId` | OIR 对象与边 |
| `GET` | `/api/prompts/:runId` | 提示词组合溯源 |
| `GET` | `/api/packages` | 本地能力包 |

兼容路由：`POST /analyze`、`POST /upload`、`GET /analyze/stream?run_id=...`、`GET /oir/trace/:runId`。

上传字段：`image`、`body_region`、`analysis_targets`、`clinical_context`、`output_language`（`en` 或 `zh-CN`，缺省为 `en`）。

结果聊天要求所选运行已经完成且已配置模型 API Key。聊天记录保存在独立的 `chat_threads` / `chat_messages` 表中；提示词只注入已保存的结构化结果和最近 12 条对话，不注入原始像素。聊天回答仍属于研究输出，必须人工复核。

## CLI

```powershell
bun src/cli.ts run .\study.dcm --region knee --targets "fracture,alignment"
bun src/cli.ts runs
bun src/cli.ts inspect <run-id>
bun src/cli.ts trace <run-id>
bun src/cli.ts replay <run-id>
bun src/cli.ts prompt inspect <run-id>
bun src/cli.ts package validate
bun src/cli.ts package build jinxi-orthopedic
```

## 验证

```powershell
bunx --bun tsc --noEmit
bun test
bun run test:e2e
bun run check
```

## 构建 GitHub / Windows Release

```powershell
bun run release:windows
```

构建会生成 GitHub 风格源码 ZIP、自包含 Windows x64 portable ZIP、IExpress EXE 安装器与 `SHA256SUMS.txt`。独立 EXE 由 `bun build --compile` 生成，不要求目标机器安装 Bun 或 Node.js。

端到端测试使用本地 Kimi fixture 验证 blocking/streaming 截断修复、SSE 事件、三层约束、OIR 类型、prompt 组合、包状态，以及所有模型请求 `temperature === 1`。

## 文档

- `docs/CURRENT_ARCHITECTURE.md`：当前可运行架构。
- `docs/OBSIDIAN_2_ARCHITECTURE.md`：目标架构映射。
- `docs/MIGRATION_PLAN.md`：旧系统迁移账本。
- `docs/PACKAGE_SPEC_DRAFT.md`：包清单规范。
- `docs/PROMPT_AND_TOOL_CONTRACT.md`：Prompt/Tool ABI。
- `docs/IMPLEMENTATION_STATUS.md`：原始主提示词完成度。
- `docs/SECURITY_AND_MEDICAL_BOUNDARIES.md`：安全与医学边界。
