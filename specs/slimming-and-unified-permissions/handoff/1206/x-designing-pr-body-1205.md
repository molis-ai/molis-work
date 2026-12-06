标题：113 X：去签名第一刀——去掉技能和能力包的发布者等级、技能目录的发布者撤销原因

分支 `x/113-x-designing-1205`，头 `0c542e5047`，从 #2627 头 `12720d89fd` 切。三个提交：Codex 主体，加两次撤回（版本控制声明那一项，见下）。合并时请 squash，第一条提交标题里「允许安装包声明版本控制权限」已被第二条撤回。

## 做了什么（依据：决定 70「零插件签名、零发布者信任分级、零插件版本号」）

- 能力包来源（`packages/contracts/src/platform/kit-report.ts`、`services/kit.ts`）去掉 `trust`。宿主生成包头时不再算发布者等级。设置页、能力包详情和组件板示例不再显示「受信发布者」等等级。能不能整包导出，按宿主实际持有的是内容包还是代码包决定。
- 技能目录（`services/skills.ts`）：`SKILL_UNAVAILABLE_REASONS`、`SKILL_SETTINGS_LOCKED_REASONS`、`SKILL_READ_REFUSALS` 去掉 `publisher_revoked`，宿主和工作台对应的分支去掉，三语各删 11 个没人用的词条。停用的插件、坏的资源仍然锁定设置。
- 文档与 Skill：`skills/molis-plugin-dev/`（SKILL.md、skills-and-kits.md）、`docs/prompts/`、`docs/system/security-invariants/S-skill-catalog.md`、`specs/skill-packs/`、`specs/capability-pack/`、`specs/prompt-governance/`。
- API 快照：`pnpm api:update` 重写了 `contracts/platform/kit-report.txt`、`contracts/services/skills.txt`。

## 由拒变放

- 能力包上报的插件来源不再要求必填的信任等级（`trust`）：只给 UUID、标题、包版本、安装标识和发布者显示名就能通过合同。依据决定 70「零发布者信任分级」。安装服务仍是包头的主人，聚合器仍核对来源。
- 技能目录的 `publisher_revoked`：生产代码里原本就没有地方会给出这个原因，删掉它不扩大读、写、装任何许可，所以不算由拒变放，这里只说明一句。

## S- 用例与安全登记

- S- 断言一条没改。`security-invariants-kit-catalog.test.ts` 的 S-kit-catalog 用例只是夹具里去掉 `trust` 字段。
- `S-skill-catalog.md` 去掉「读取一次发布者账本 / 重查发布者」两处，因为这条路径已没有发布者判断。
- 非 S- 断言改动：`skill-catalog-actions.test.ts` SKC-05 锁定原因列表、SKC-08 不可用原因列表去掉 `publisher_revoked`；`kit-catalog.test.ts` 加 XD-01 断言（来源不含 `trust`、内容包可整包导出）。

## 这一刀不做（有意留下）

- **版本控制声明（`refuseVcsDeclaration`，清单第 6 节）**：Codex 原本删了，我撤回了。删它会改安全登记 S-git-plugin-command-scope ①，它的 S- 用例也会变红。按统筹「拿不准的停下来列给我，不自己放开」，交统筹裁定。
- 留给 S 线 #2614/#2640 合入后的尾刀（统筹已记）：
  - 安装验签的调用方（`plugin-install-service.ts:260`、`bundled-packages.ts:59/146`）、包库按 UUID 单目录（`plugin-package-store.ts:27/184/207/240`），因为分区库仍按发布者指纹认主人（禁改的 `installed-plugin-libraries.ts:182`）；
  - `SkillPackTrust` 与技能工坊按 `home_local` 认本人（类型主人与测试在禁改文件里）；
  - `SkillRef` 去掉 `plugin_version`/`publisher_signature`，因为类型定义在禁改的 `services/agent-definitions.ts:41`；
  - 死错误码 `publisher_revoked`、`publisher_untrusted`；
  - 验签本体与 `signature_invalid`；
  - 清单第 2 节全部。
  - 逐项位置见共享笔记 `x-designing-1205-codex-report.md`「needs tail cut」。

## 测试（本机，隔离 Home）

- `skill-catalog-actions` 12/12、`capability-pack-contract` 7/7、`security-invariants-plugin-install` 34/34、`kit-catalog` 8/8、`security-invariants-kit-catalog` 17/17、`system-skill-packs` 3/3、`kit-export` 2/2、`security-invariants-skill-catalog` 2/2、`security-invariants-skill-import` 13/13。
- `security-invariants-git-plugin-command-scope` 14 过 4 挂。挂的 4 条 S-53 在基线头 `12720d89fd` 上同样挂，和本刀无关，像是这台机器的 Git 环境问题，请全量时留意。
- 整仓 build、`boundary:check`、`health:check`、测试类型门禁（3505 = 基线）、`secrets:check` 都过。没跑全量。

🤖 Generated with [Claude Code](https://claude.com/claude-code)
