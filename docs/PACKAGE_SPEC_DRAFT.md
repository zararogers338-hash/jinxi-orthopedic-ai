# Package Manifest 规范草案 1.0

每个本地能力包位于 `packages/<id>/manifest.json`。运行时发现、校验并将启停状态同步到 SQLite。

## 必填字段

```json
{
  "schema_version": "1.0.0",
  "id": "package-id",
  "name": "Human Name",
  "version": "1.0.0",
  "kind": "vertical-profile",
  "description": "Purpose",
  "compatibility": ">=2.0.0 <3",
  "trust_level": "local",
  "enabled_by_default": false,
  "dependencies": {},
  "permissions": {
    "filesystem": { "read": [], "write": [] },
    "network": { "allowed": false, "domains": [] },
    "subprocess": false,
    "gpu": false,
    "secrets": [],
    "sensitive_data": false
  },
  "prompts": [],
  "tools": [],
  "validators": [],
  "ui_extensions": [],
  "entrypoints": {}
}
```

## 规则

- `id` 采用小写 kebab-case，目录名必须与 id 相同。
- `version` 使用 semver；变更 prompt、contract 或行为时递增。
- `kind`：`skill | agent | tool | model-adapter | workflow | validator | policy | ui-extension | vertical-profile`。
- 权限默认全部关闭；网络域、密钥名和敏感数据访问必须显式声明。
- `prompts` 为相对包目录的 JSON 资产路径。
- 包启用状态持久化，升级 manifest 不静默覆盖用户启停选择。
- `claw-compat` 这类扩大运行面的包默认关闭。

## 生命周期

1. **discover**：扫描 manifest。
2. **validate**：结构、id、semver、权限、入口和依赖。
3. **sync**：写入 package state。
4. **enable**：由 UI/CLI/API 显式启用。
5. **compose**：只装载已启用包的 prompt/tool/validator。
6. **build**：复制包并生成带 SHA-256 的 `BUILD.json`。

CLI：

```powershell
bun src/cli.ts package list
bun src/cli.ts package validate
bun src/cli.ts package inspect jinxi-orthopedic
bun src/cli.ts package enable claw-compat
bun src/cli.ts package build jinxi-orthopedic
```

JSON Schema 位于 `schemas/package-manifest.schema.json`，空白模板位于 `package-template/`。
