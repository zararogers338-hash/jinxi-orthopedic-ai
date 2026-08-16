# Contributing

1. Install Bun 1.3.14 or newer.
2. Run `bun install --frozen-lockfile`.
3. Run `bunx tsc --noEmit`, `bun test`, `bun run test:e2e`, and `bun run check` before opening a pull request.
4. Keep API keys, clinical identifiers, DICOM fixtures, SQLite databases, and generated logs out of commits.
5. Preserve the three constitutional enforcement layers: prompt, server, and client.

Windows releases are built with `bun run release:windows` from a PowerShell session.
