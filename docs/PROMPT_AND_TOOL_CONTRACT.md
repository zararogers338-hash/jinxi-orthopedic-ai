# Prompt 与 Tool Contract

## Prompt ABI

Prompt 不再散落在 handler 字符串中，而是版本化资产：

| 字段 | 含义 |
|---|---|
| `id`, `version` | 稳定身份和版本 |
| `scope` | constitution/runtime/vertical/capability/task/validator |
| `priority` | 合并顺序，数值小者先 |
| `content` | 含 `{{variable}}` 的文本 |
| `required_variables` | 缺失即失败 |
| `allowed_variables` | 可进入该层的变量白名单 |
| `dependencies` | 依赖的 prompt id |
| `compatibility` | runtime 兼容区间 |
| `token_budget` | 单层预算 |
| `trust` | trusted_instruction/user_input/retrieved_content/tool_output/external_content |
| `override` | deny/append/replace-lower-priority |

每次组合写入 `PromptComposition`：最终文本哈希、估算 token、层次追踪、变量和值。用户输入只进入明确变量槽，不被当作高优先级系统指令。

Jinxi 默认层序：

1. `research-constitution`
2. `medical-policy`
3. `orthopedic-xray`
4. 动态 task context
5. 仅修复时追加 `output-repair`

## Tool ABI

```ts
interface ToolContract {
  id: string
  version: string
  description: string
  input_schema: Record<string, unknown>
  output_schema: Record<string, unknown>
  side_effects: string[]
  permissions: PermissionSpec
  deterministic: boolean
  timeout_ms: number
  retry: { max_attempts: number; backoff_ms: number }
  failure_modes: FailureCode[]
  validators: string[]
  provenance: "required" | "optional"
}
```

约束：

- 输入先按 schema 验证，输出在进入 OIR 前再次验证。
- 副作用和权限必须声明；权限未声明即不授予。
- 工具失败映射为稳定 `FailureCode`，不得只返回自由文本异常。
- `provenance: required` 时必须记录 producer、输入摘要、输出摘要和父/派生边。
- retry 必须有上限；fallback/degrade 必须可见并写入事件。

## Model Adapter Contract

模型适配器声明 modalities、streaming、reasoning、最大输出和结构化能力，并实现 `generate()` / `stream()`。Kimi 适配器的 `temperature` 在请求构造处固定为 1；SSE 只上送 content，reasoning 内容既不显示也不持久化。

## Failure Contract

当前稳定错误包含模型超时/不可用/结构错误、工具失败、依赖缺失、验证失败、证据不足、预算耗尽、权限拒绝、人工复核、图像非法与 DICOM 解析失败。每条 failure 同时带 `retryable` 和 `strategy`，供执行图和 UI 使用。
