# Package installation by UUID

状态：工作区实现已完成，等待合并快照及宿主环境复验（2026-12-05）。负责人 Codex，113 X 线，决定 70。

Install a structurally valid content or code package by its plugin UUID. The author name is display text. A retained package must match the bytes the person approved. An identical installation is idempotent. A changed package uses the existing person-owned installation preview. A failed switch must leave the package and installation record in agreement. Local skill imports and release packaging use the ordinary package format.

## 验收

1. UUID-01. Validate file paths, manifest mirror, entrypoints, locales and declared resources before durable writes. Package authors and the local Home require no signing key.
2. UUID-02. Keep one installation and current package per UUID. Bind preview, activation, repair and recovery to content. A changed package cannot run on an old confirmation.
3. UUID-03. Partition data, bindings, sync and export use the installed UUID. Preserve scope, actual user permissions, withdrawal and safe filesystem checks.
4. UUID-04. Remove obsolete signing APIs, commands, messages and assertions. Record each changed security assertion against the starting revision.

Verification uses the workspace build, boundary, health and test-type checks, and individual package, installation, recovery and security tests. Existing VCS declarations and the deferred Skill and offered-role contracts are outside this change.
