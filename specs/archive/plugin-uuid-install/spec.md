# Package installation by UUID

> 归档（2026-12-31）：判定为**已实现**。按唯一 `plugin_uuid` 安装内容包/代码包、零签名与替换确认（`UUID-01`～`UUID-10`）已随第 113 批 X 线（`#2703` 等）合入 `main`。

状态：第二轮已实现。UUID-08 至 UUID-10 的归属、技能选择和三语替换说明已通过定向验证，构建、边界、健康与 S-20 通过。2b 已修复安装夹具和替换确认，技能目录 13/13 通过。成果绑定的一处旧预期待确认，代码插件的完整宿主回归及真实浏览器布局仍待复验。负责人 Codex，113 X 线，2026-12-05。

Install a structurally valid content or code package by its plugin UUID. The author name is display text. A retained package must match the bytes the person approved. An identical installation is idempotent. A changed package uses the existing person-owned installation preview. A failed switch must leave the package and installation record in agreement. Local skill imports and release packaging use the ordinary package format.

## 验收

1. UUID-01. Validate file paths, manifest mirror, entrypoints, locales and declared resources before durable writes. Package authors and the local Home require no signing key.
2. UUID-02. Keep one installation and current package per UUID. Bind preview, activation, repair and recovery to content. A changed package cannot run on an old confirmation.
3. UUID-03. Partition data, bindings, sync and export use the installed UUID. Preserve scope, actual user permissions, withdrawal and safe filesystem checks.
4. UUID-04. Remove obsolete signing APIs, commands, messages and assertions. Record each changed security assertion against the starting revision.
5. UUID-05 (UPP-21, B47-F3). A package can run only in the sandbox. Its Home installation records that boundary through a replacement. Repair checks the target shown to the person and the full digest of the replacement before writing.
6. UUID-06 (S-64 RAC-357-U1). Once an uninstall elects to delete owner files, the same UUID cannot reinstall until cleanup releases the folder. A refusal leaves the installation, its data and other owners untouched. An uninstall that retained its data can reuse its own folder.
7. UUID-07 (SKL-41-2-AU-02). Creating an authored Skill allocates a fresh identity even when the name and package are reused. Editing keeps the existing identity. Old drafts and usage records continue to refer to the removed Skill.
8. UUID-08. The catalog, workshop and editor recognize a person's authored pack from the installation's local Skill source and the scope's authored UUID. An imported package that claims that UUID cannot be edited as the person's. Keep the existing person-only write authority.
9. UUID-09. A Skill's identity is its plugin UUID and Skill ID. Remove the package version and publisher signature from references across selection, delegation, observation and SDK boundaries. The public `SkillRef` contains that identity alone. A catalog `SkillSelection` carries it with the installation ID, generation and Skill revision for currentness checks. An offered role is identified by owner and role ID.
10. UUID-10. For changed content under one installed UUID, settings and the page install sheet show which author label changed, the data, permissions and connections the new content will take over (including signed-in accounts), and how to keep it from taking over: revoke the current plugin's agreements, then uninstall it and delete its data (agreements are kept by plugin UUID and survive an uninstall). Equal labels omit the change line. When nothing of the UUID is installed but an earlier uninstall left kept data or agreements still in force, other content gets the same treatment: the author change and what it takes over are shown before the person confirms. Identical bytes, and a first installation with nothing left behind, omit the notice. Identical bytes already installed in another space join this one without asking again: settings say so in a notice, and the page sheet shows that line with one press to add it, since the page offered the package. Both use the existing confirmation and the sheet counts the extra rows at each width.

The second round uses the installed record for ownership and the previous author. The package author is display text. Verify the two previews, current installation checks and person-only writes with their existing targeted tests, the three-language board, API snapshot generation, the workspace build, boundary and health checks, the copy audit and S-20. VCS declarations and their refusal tests are outside this work.

## Host and catalog regression checks

- UUID-11. A sandbox installation records the full digest of its saved package. Project membership, action discovery and restart use that record. For a confirmed first installation whose entrypoint fails, the immutable package remains available by UUID and digest for retry. Only an installation record can make it discoverable or executable. If a replacement fails, the previous installation keeps its bytes.
- UUID-12. The public confirmation of identical bytes is idempotent. An explicit lifecycle upgrade requires different content and the consent passed by the installation preview. An unconfirmed change leaves the installation intact. A confirmed package with an earlier version label can replace it.
- UUID-13. Artifact and process-item writes bind to the caller's plugin UUID, including after the input Manifest is mutated. Process ownership also checks the recording actor. A person confirming a Skill import needs both Skill management and package installation permissions.

Verify with the three complete suites `installed-plugin-host`, `plugin-artifact-operations` and `skill-catalog-actions` in sequence, then run `pnpm build` and `pnpm boundary:check`.
