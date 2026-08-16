# 迁移计划与完成账本

## 原则

旧仓库保持只读；新服务以独立目录增量构建。迁移的是已验证的领域逻辑和治理不变量，不迁移 Effect/OpenCode/Drizzle/Solid 的框架耦合。

## 迁移矩阵

| 旧能力 | 新位置 | 状态 | 验证 |
|---|---|---:|---|
| `kimi.ts` blocking | `src/adapters/kimi.ts` | 完成 | fixture e2e |
| `kimi.ts` SSE | `src/adapters/kimi.ts` | 完成 | token/repair/done 事件 |
| `buildXRayPrompt` | versioned prompt assets + `PromptRegistry` | 完成并治理化 | composition trace |
| `parseAnalysisOutput` | `src/jinxi/analysis.ts` | 完成并增强 | fence/balanced/alias/truncation tests |
| DICOM reader | `src/imaging/dicom.ts` | 完成 | 8-bit/16-bit/BMP tests |
| service pipeline | `runJinxiAnalysis` | 完成 | blocking/streaming tests |
| Effect HTTP handlers | `src/http/server.ts` | 完成替换 | native HTTP e2e |
| drizzle OIR | `src/core/store.ts` | 完成替换 | 11 OIR 类型 trace |
| Solid panel | `web/*` | 完成替换 | static + browser QA |
| Cornerstone viewer | `web/app.js` | 完成迁移 | lazy imports + loaders |
| Cloud/Claw invariants | `src/compat/claw.ts` | 完成兼容层 | governance tests |
| Yuheng plan adapter | `src/compat/yuheng.ts` | 完成兼容层 | finite-plan tests |

## 已修复的关键故障

旧错误来自模型返回被截断：输出停在 JSON 字符串中间，严格 schema parser 只能抛出 `Model output did not match the findings schema`。新路径：

1. 将默认输出预算提高到 8192，并记录 `finish_reason`。
2. 使用平衡括号扫描而不是贪婪正则。
3. 识别 Markdown fence 与常见字段别名。
4. 在解析失败时以原始影像 + 修复 prompt 做一次模型重试。
5. 第二次失败时生成无 findings 的 review-only 降级结果，保留失败信息。
6. OIR 写入两次 prompt composition 和 ValidationResult，UI 显示 repair 状态。

## 切换与回滚

- 新服务默认监听 `127.0.0.1:3000`。
- 旧源文件和旧独立服务文件未修改。
- `start-jinxi.ps1` 自动避让占用端口；`stop-jinxi.ps1` 只停止命令行包含 `src/server.ts` 的监听进程。
- 交付包附带外部 `rollback-jinxi-orthopedic-ai.ps1`，通过停止新服务并将交付目录重命名隔离来回滚；旧文件仍然保留。
