# 安全与医学边界

## 密钥

- Kimi key 只从 `KIMI_API_KEY` 读取。
- 启动器用 SecureString 获取后仅设置当前子进程环境，退出时清除。
- 源码、浏览器 bundle、SQLite、OIR 和日志都不保存 key。
- 如果 key 曾出现在聊天、截图或提交记录中，应在 Kimi 控制台轮换。

## 数据最小化

- 上传文件限制 50 MB（可配置），仅支持声明的影像类型。
- 原始影像和原始模型文本不写入 OIR；只持久化 SHA-256、必要元数据、结构化结果和 provenance。
- UI 预览使用本地 Object URL，不上传到第三方；实际模型分析会把影像发送到配置的 Kimi API。
- 默认只监听 `127.0.0.1`，未包含公网认证层。

## 医学约束

- 系统面向研究工作流，不作自主诊断。
- 所有分析固定 `human_review_required: true`。
- 模型无法直接产出 `OBSERVED`；服务端改为 `INFERRED`。
- `confidence < 0.6` 强制改为 `HYPOTHESIS`。
- schema 修复失败时不补造病灶，而是返回空 findings 的 review-only 降级结果。
- 推荐必须采用复核/追加影像/临床相关性等研究措辞。

## 上线前必须补充

- 反向代理 TLS、认证、授权、审计留存、速率限制和 CSRF/Origin 策略。
- 机构数据处理协议、供应商数据保留确认、密钥托管和轮换。
- 去标识化、DICOM 标签白名单、删除策略、备份和灾难恢复。
- 临床数据集上的外部验证、偏差/亚组评估、漂移监控和专业人员签署流程。
- PACS/DICOMweb/HL7/FHIR 接口的合规评审与故障隔离。
