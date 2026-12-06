# X 线去签名一刀：待办清单（统筹 12-05 外部评审 P2，只列不做）

写于 2026-12-05，X-3 会话，代码位置以 #2627 头为准。前提：决定 70「运行期与安装期零插件签名、零发布者信任分级、零插件版本号」，同一 UUID 只一份安装、外来包撞上已装 UUID 且内容不同时问一次是否替换。按「裁撤即零死代码」同一 PR 连根清。

## 1. 包验签
- `packages/plugin-runtime/src/package-verification.ts`：`verifyPluginPackageSignature`（:110）、Ed25519 公钥检查（:11）、`signature`/`publisher_key` 字段校验（:63-67）、`signPluginPackage`、`pluginPackageSigningBytes`、`pluginPublisherIdentity`；`public-api.ts:88` 的导出。保留的只有包结构解析（`parsePluginPackage`、`assertPluginPackagePath`）。
- 调用方：`apps/local-host/src/plugin-package-store.ts:12,184,207`（另：目录以 `publisher.signature` + `version` 分键，改为只按 UUID）、`plugin-install-service.ts:24,260`、`bundled-packages.ts:17,59,146`（及 :4 注释）。
- 插件创作台导入的“本 Home 发布者身份”签名（`home_local`）一并去掉。

## 2. 发布者身份与版本字段（约 90 个非测试文件提到 `publisher_signature`）
- 安装记录、分区库路径、同步目录、导出、页面身份、`installed-plugin-version.ts`、`installed-stage-identity.ts` 等按 `plugin_uuid` 单键收口；`installed-plugin-version.ts` 整文件可能可删。
- #2643（S 线）不保留数据卸载时“同 UUID 另一发布者仍装着就不删分区库”的守卫、它的 `publisher_signature` 判断与测试，同 PR 删。

## 3. Skill 信任分级与假签名
- `packages/contracts/src/services/skills.ts:121-125` 的 `SkillPackTrust = "host" | "pinned" | "home_local"` 及目录展示、`skill-catalog-host.ts`、`skill-workshop.ts` 里按信任分级的分支。
- `SKILL_UNAVAILABLE_REASONS` / `SKILL_SETTINGS_LOCKED_REASONS` 里的 `publisher_revoked`（skills.ts:69,72）及三语词条。
- `skills.ts:76` 注释里“签名/版本不再是当前那份”的失效条件。

## 4. `SkillRef` 的版本与签名
- `packages/contracts/src/services/skill-ref-schema.ts:13`：`source: { kind: "plugin", plugin_id, plugin_version, publisher_signature }` → 只留 `plugin_id`（UUID）。消费者：`action-named-skills.ts`、`dom-events.ts:587`、agent-round-skills、agent-definitions 等；改完跑 `pnpm api:update`。

## 5. 死错误码
- `packages/contracts/src/platform/plugin-errors.ts:38,39,43`：`publisher_revoked`、`publisher_untrusted`、`signature_invalid`，连同 `common.error.*` / 插件错误三语词条、只断言这些拒绝的测试。

## 6. `refuseVcsDeclaration`
- `apps/local-host/src/plugin-package.ts:22,203`：随去签名一刀判断去留（统筹 12-05：不在 #2627 动）。

## 7. 文档与 Skill 同批改
- `docs/system/SECURITY-INVARIANTS.md` 与 `security-invariants/` 里讲签名、发布者固定/吊销的行；`skills/molis-plugin-dev/`（打包与安装章节）；`docs/prompts/` 评审提示词；`packages/plugin-runtime/README.md`。
