# Jinxi package template

1. Change the stable package `id`, name and semantic version.
2. Declare every side effect and permission in `manifest.json`.
3. Keep prompt assets versioned; do not hard-code system prompts in business code.
4. Return structured ToolResult/OIR-compatible output.
5. Add deterministic validators before model-based reviewers.
6. Run `bun src/cli.ts package validate path/to/manifest.json`.
