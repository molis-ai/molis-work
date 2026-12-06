# 113-8 upgrade engine removal — plan (12-06)

Branch: claude/113-8-upgrade-engine-23183f (worktree .claude/worktrees/113-8-upgrade-engine-23183f)

Delete (Home upgrade / continuity / rollback engine):
- local-host: home-upgrade, home-upgrade-ledger, home-upgrade-stores, upgrade-maintenance(+worker), installer/home-rollback (+ `home rollback` CLI, settings › update rollback point/hold, lift-hold route, keepPreviousRelease), platform-upgrade-stores descriptors (keep `projectDatabases` only), /health `upgrading` handling in maintenance-gateway, mcp-resident, installer web-service wait.
- storage: sqlite-upgrade, upgrade-snapshot, upgrade-inspection (keep a renamed read-only reader), onUpgradePending/listener, `upgrades` on SqliteBaseline & VersionedFile, upgrade_* error codes (store_too_new/upgrade_pending collapse into schema_version_mismatch).
- workbench: 3x upgrade-opening.ts, owner-unavailable upgrade reasons + rollback link, locales.
- S-upgrade-* invariants + tests, docs.

Keep (C-12 floor): storage-owner lock, home-restore guard, cross-library rollback-journal crash recovery (home-library-recovery), baseline structure/version refusal, CREATE TABLE path, sync conflict exit.

Not mine (X line / 113-5, PR #2656): plugin version engine — installed-plugin-version.ts, package-upgrade.ts, plugin-runtime plugin-upgrade-steps / plugin-database-version, contracts PluginDatabaseUpgradeStep. Small textual overlap with #2656 in home-backup / home-library-recovery / home-stores / platform-upgrade-stores.

Rust (web_identity.rs Answer::Upgrading, web_service.rs UPGRADE_WAIT, main.rs/native_language.rs quit Upgrading, workbench native-language quit_confirm_upgrading_body) waits for #2675, then merge main and delete together.

## Status 12-06 (TS phase)
- TS/doc/test phase done on branch; Rust phase waits for #2675 (merge main, then delete).
- Rust inventory: main.rs (wait_for_upgrading_web, QuitPromptKind::Upgrading, UpgradeOpeningFailure, rollback::rollback_to_previous registration + tests upg19_*), native_language.rs (quit_confirm_upgrading_body field + Upgrading kind), web_identity.rs (Answer::Upgrading + upg19 tests), web_service.rs (UPGRADE_WAIT, Wait/Started::Upgrading, read_rollback_hold), rollback.rs (whole file), host_port.rs (main-rollback.json include), src-tauri/runtime-capabilities/main-rollback.json, permissions/rollback.toml, S-desktop-rollback-main-only record + tests/security-invariants-desktop-ipc.test.ts case, workbench native-language.ts quit_confirm_upgrading_body + locale key workbench.native-tray.quit-confirm-upgrading-body, apps/desktop/README.
- Interim: desktop rollback_to_previous calls removed `home rollback` CLI -> keep PR draft until Rust phase lands.
- Left for X line: local-host upgradePluginTables/upgradePluginLibrary + plugin-runtime upgradePluginProjectTables/HomeLibrary have no production caller after this PR.

## Follow-ups (coordinator 12-06)
- ① archive upgrade-continuity: done in #2681.
- ② home-restore-guard: NOT deleted (live hot-backup restore relies on it; C-12). Note added to contract-identity-design.md in #2681 (dde716d14c).
- ③ sqlite-baseline slim: after #2681 merges, from main. Keep version refusal, space ownership (C-11), structure check; cut only non-safety parts; PR body lists what was cut and why the three stay.
- ④ permission matrix unit test: waits for P line + #2627.
- Rust phase of #2681: waits for #2675 (coordinator will notify).
