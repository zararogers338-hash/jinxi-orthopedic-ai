# 当前架构

## 1. 运行拓扑

```mermaid
flowchart LR
  UI["Vanilla UI\nStudy / Runs / Trace / Packages / Prompts"]
  HTTP["Bun native HTTP + SSE"]
  GRAPH["ExecutionGraph"]
  PROMPT["PromptRegistry"]
  MODEL["KimiVisionAdapter\ntemperature = 1"]
  VALID["Schema + Medical validators"]
  DICOM["dcmjs decoder\n8/16 bit → BMP"]
  OIR["bun:sqlite\nOIR + runs + events"]
  PKG["LocalPackageRegistry"]

  UI --> HTTP
  HTTP --> GRAPH
  GRAPH --> DICOM
  GRAPH --> PROMPT
  PROMPT --> MODEL
  MODEL --> VALID
  VALID --> OIR
  GRAPH --> OIR
  PKG --> PROMPT
  PKG --> OIR
  OIR --> UI
```

## 2. 请求生命周期

1. HTTP 层验证文件类型和 50 MB 上限，只在内存保留上传字节。
2. 为 JPEG/PNG/WebP 构建合成 `MedicalStudy`；DICOM 由 dcmjs naturalize，并将单帧灰阶像素转换为 24-bit BMP。
3. 保存源文件 SHA-256 和元数据；不保存原始像素。
4. Prompt Registry 按 priority 合并 constitution/runtime/vertical/task/repair 层，记录版本、哈希、信任边界和 token 估算。
5. Kimi 适配器以 `temperature: 1` 调用 blocking 或 streaming 接口。SSE 丢弃 `reasoning_content`，只产生 content token。
6. parser 从裸 JSON 或 Markdown fence 中提取平衡对象，归一化常见字段别名。
7. 若响应截断或 schema 不合法，使用原始影像进行一次结构化 repair；仍失败则返回明确的 review-only 降级对象，而不是伪造 findings。
8. 服务端 validator 强制认识论标签、低置信度降级和人工复核。浏览器渲染前再次执行相同约束。
9. OIR 以对象和有向边记录任务、步骤、证据、主张、验证、报告和 provenance。

## 3. 存储

核心兼容表满足旧约束：

```sql
CREATE TABLE oir_objects (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  run_id TEXT NOT NULL,
  data JSON NOT NULL,
  created_at INTEGER NOT NULL
);
```

扩展表：`runs`、`run_events`、`prompt_compositions`、`package_state`、`schema_migrations`。SQLite 启用 WAL、foreign keys 和 5 秒 busy timeout。

## 4. 运行边界

- 网络：核心分析只访问配置的 Kimi base URL；Cornerstone 懒加载时访问 esm.sh。
- 敏感数据：上传字节和原始模型文本仅驻留当前进程内存；OIR 保存摘要、结构化输出、哈希和来源关系。
- 失败语义：错误使用稳定 `FailureCode`；repair、fallback 和 degraded 都被记录。
- 并发：执行图提供 bounded parallel primitive；当前医学分析每个 study 顺序执行，避免无界并发。
- 人工闸门：医学输出固定 `human_review_required: true`。

## 5. UI 信息架构

- **Study**：上传、参数、模式、影像 viewport、执行步骤和结果。
- **Runs**：持久化历史、状态和重新打开。
- **Trace**：OIR 对象、类型统计、对象关系边。
- **Packages**：能力清单、权限与启停。
- **Prompts**：本次运行最终提示词及分层溯源。
- **Command palette**：键盘驱动导航和执行。

视觉规范来自所附设计资料中的 Ollama/terminal/editorial 方向：单色纸张质感、等宽字体、细边框、无渐变、无阴影；颜色只表达医学严重度和运行状态。
