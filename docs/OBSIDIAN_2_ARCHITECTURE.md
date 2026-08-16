# Obsidian 2.0 目标架构映射

本项目把原始主提示词中可落地的系统思想压缩为一个可运行、可验证的 Jinxi 垂直切片，而不是继续依赖旧 Effect/DI 图。

```mermaid
flowchart TB
  CORE["Core Runtime\nOIR / Execution / Failure / Provenance"]
  GOV["Governance\nPrompt / Package / Validator / Permissions"]
  ADAPTER["Adapters\nKimi / DICOM / CLI / SDK"]
  VERTICAL["Jinxi Orthopedic Profile"]
  UI["Research Workbench"]
  COMPAT["Compatibility\nCloud & Claw / Yuheng"]

  CORE --> GOV
  GOV --> ADAPTER
  ADAPTER --> VERTICAL
  VERTICAL --> UI
  CORE --> COMPAT
```

## 已形成的内核边界

| 主提示词概念 | 当前实现 |
|---|---|
| OIR | 版本化对象、父边/派生边、producer、状态、metadata、SQLite trace |
| Execution Graph | step/retry/fallback/boundedParallel/checkpoint/event replay |
| Provenance | source hash、model、prompt hash、validator、derived_from 链 |
| Validator Pipeline | 结构、医学宪法、deterministic 结果和问题列表 |
| Prompt ABI | 版本、scope、priority、trust、变量、依赖、token budget、hash |
| Tool ABI | 输入/输出 schema、权限、副作用、超时、重试、validator、provenance |
| Package System | manifest schema、本地发现、持久启停、validate/build |
| Model Adapter | capabilities、blocking、streaming、稳定错误映射 |
| Vertical Profile | `jinxi-orthopedic` 包和医学领域合同 |
| Workspaces | Study/Runs/Trace/Packages/Prompts 五工作区 |
| SDK/CLI | Bun CLI 与无第三方运行依赖的 Python client |
| Cloud & Claw | 有界成员、互斥、审计冲突、租约预算、签名消息、轮次/生命周期 |
| Yuheng | 旧输出适配 + 有限策略规划，不创建递归代理层级 |

## 有意没有重新引入的旧复杂性

- Effect service tags、Layer graph、RequestResolver 和旧 HTTP Server。
- Drizzle ORM 与框架级数据库注入。
- SolidJS/Vite 构建链。
- Obsidian/OpenCode 会话、provider 和插件生命周期耦合。
- 无界 agent spawning、隐式全局状态和无法审计的 prompt 拼接。

## 扩展方向

新能力应作为 manifest 包接入：先声明权限、prompt/tool/validator，再由 registry 启用。模型提供商应实现 `ModelAdapter`；垂直领域应提供独立合同、prompt 和 validator。这样可以扩展而不修改 Jinxi 核心运行时。
