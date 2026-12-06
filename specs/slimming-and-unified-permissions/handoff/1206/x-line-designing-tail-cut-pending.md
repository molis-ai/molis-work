# X 线去签名尾刀：待办（等统筹通知再开）

写于 2026-12-05，X 线会话。前置条件：S 线 #2614、#2640 合入 main，并由统筹通知开工。从当时最新的 origin/main 切。

## 范围

1. 清单第 2 节：安装记录、分区库、同步、导出、角色、`installed-plugin-version.ts` 里的 `publisher_signature`，按 `plugin_uuid` 单键收口。另外，删 #2643 卸载时的 `publisher_signature` 守卫。
2. 第 1 节剩余：安装、包库、随附包的验签调用方（`plugin-install-service.ts:260`、`bundled-packages.ts:59/146`、`plugin-package-store.ts:27/184/207/240`），以及 `install-identity.ts:76`、`manifest.ts:60` 的发布者指纹与包版本。验签本体 `verifyPluginPackageSignature` 和 `signature_invalid` 一起删。前提是 P1 已删掉 `scripts/replay-plugins*`；`tooling/plugin-cli` 的签包与打包也要一并处理。
3. `SkillPackTrust` 本体和 `pack.trust`。技能工坊按 `home_local` 认“本人的”，改成按安装/作者事实认（`skill-catalog-host.ts:114`、`skill-catalog.ts:116`、`skill-workshop.ts:138/382`、`writing-context.ts:59`、`skill-authoring.ts:117`）。
4. `SkillRef` 去掉 `plugin_version` 和 `publisher_signature`：`services/agent-definitions.ts:41`、`skill-ref-schema.ts:13`、`round-skills.ts:32/61`、`assistant-send-materials.ts:36/46`、`prologue-run-observation.ts:53/82`。
5. 死错误码 `plugin.publisher_revoked`、`plugin.publisher_untrusted`，连同 API 快照。
6. `OfferedRoleView.version`（#2640 合入后才有）。
7. **版本控制声明（用户 12-05 定，总规范 §5.9 第 130 条）**：
   - 用户原话：「别人做的插件写明要用 Git 的，可以安装，安装时问一次同意，同意后长期有效、可随时撤销；推送等发出去收不回的操作仍先让本人确认（C-08）。」
   - 安装预演的 `refuseVcsDeclaration` 和运行时“不是宿主构建的代码”这两道拒绝一起放开。放开后，能不能用只看授权记录，不按插件来源分支。
   - 同意走统一权限服务：安装同意单列出「使用 Git」，落账为长期授权，可撤销；撤销即时生效，守 C-09。不另建名单或私有同意表。
   - 不动的：命令 `shell:false` 与环境净化（C-06）、参数与目录核对、写入审查、push 等不可逆外发的单链确认（C-08）。
   - S-git-plugin-command-scope ①（S-53 那组）同批改为断言放开后仍存在的拒绝：没声明或没同意的包不能用，撤销后不能用，越出目录和危险参数仍拒。
   - Codex 12-05 写过一版只删安装一道的改动（`95cc58d7bb`，已撤回），可参考它的 XD-03 用例，但它没改运行时那道，也没改 S- ①。
8. 文档、`skills/molis-plugin-dev`、`docs/prompts`、`packages/plugin-runtime/README.md`、安全登记同批改。

## PR 正文要求

单列「由拒变放」（每条写依据，Git 那条写第 130 条原话）和「S- 断言改动」（旧句 → 新句，文件:行）。

## 另：`SUMMARY_LIMIT`

见 `x-line-pending-summary-limit.md`，等 #2627、#2628、#2613、#2604、#2517 合入后做。
