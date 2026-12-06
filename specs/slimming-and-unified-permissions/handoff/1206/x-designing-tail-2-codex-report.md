# 去签名尾刀第二轮 · 负责人 Codex

**A、B、C 已实现。** 同一插件 UUID 换内容时，两处安装预览都会说明原数据、权限、连接及已登录外部账号的归属，并给出先卸载的选择。署名真的变化才显示从谁变到谁。技能目录、工坊和写作界面统一以本机安装事实识别本人技能。构建、包边界、健康门禁和三语安装单渲染通过。浏览器实测及部分宿主集成用例尚未通过。

本轮基于 `x/113-x-designing-tail-1205` 的 `36fc20e39e`，工作树中的修改未提交、未推送。门禁目录只产生了 10 份公开 API 快照。VCS 声明、S-git 文档与拒绝用例、vendor、CI 配置、其他门禁和基线均未改动。验收见 [specs/plugin-uuid-install/spec.md:16](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/specs/plugin-uuid-install/spec.md:16)。

## 实际改动

**本人技能。** 宿主同时检查安装记录的 `local_skill_source` 与当前作用域的 `SKILL_AUTHORED_PLUGIN_UUIDS`，目录只投影可选的 `authored_here: true`。本机导入的普通文件夹有本机来源，但不会出现在个人编辑入口。外来包即使使用本人技能包的 UUID 和同一署名，也不能由工坊修改或删除。已有本人写入口继续核对安装来源与调用权限。工坊读取安装记录所选摘要对应的当前正文和留存时间，移除了仅用于旧版本遍历的查询。通过真实本人编辑入口反复保存后，只保留最新正文，并能读回保存时间。 [当前包读回](/private/tmp/molis-uuid-tail2.FC00ti/check/current-package.log) [apps/local-host/src/agent-definitions/skill-catalog-host.ts:85](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/agent-definitions/skill-catalog-host.ts:85) · [apps/local-host/src/skill-authoring.ts:86](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/skill-authoring.ts:86) · [apps/workbench/src/browser/kit/writing-context.ts:59](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/workbench/src/browser/kit/writing-context.ts:59)

**技能与角色。** 公开 `SkillRef` 只含插件 UUID 与技能 ID。目录返回的 `SkillSelection` 额外携带选择时的安装 ID、安装代次和技能修订，供读取、委派和开轮冻结时检查。随宿主携带的系统技能包用实际内容摘要标记其当前内容。观测的技能 ID 包含插件 UUID，同名技能可分辨。角色候选按主人和角色 ID 标识，已删除 `OfferedRoleView.version`。 [packages/contracts/src/services/agent-definitions.ts:26](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/contracts/src/services/agent-definitions.ts:26) · [packages/plugin-sdk/src/skill-ref.ts:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/plugin-sdk/src/skill-ref.ts:5) · [apps/local-host/src/agent-definitions/agent-definitions.ts:52](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/agent-definitions/agent-definitions.ts:52)

**安装预览。** 已装包与新包的整包摘要不同，即沿原确认流程替换。原署名取自安装记录，新署名取自此次包。首次安装、相同内容不显示替换说明；同署名替换显示接手范围和卸载选项。旧版展示文字为空同样能识别替换。页面安装单删去重复的数据保留徽标，把说明行计入宽窄屏高度。短按钮及进度文字使用“替换”。 [apps/local-host/src/plugin-install-service.ts:279](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/plugin-install-service.ts:279) · [apps/workbench/src/settings-plugins.ts:247](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/workbench/src/settings-plugins.ts:247) · [apps/workbench/src/package-install-card.ts:79](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/workbench/src/package-install-card.ts:79)

**手册与评审。** 已按现行代码更新安全登记、插件运行时与 CLI 手册、平台插件开发手册、三套开发 Skill 及评审提示词。打包、安装及替换的终态说明集中在英文单份章节。包内署名由包自己填写，官方标记来自随应用分发的清单。 [skills/molis-plugin-dev/authoring.md:101](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/skills/molis-plugin-dev/authoring.md:101) · [docs/platform/PLUGIN-DEVELOPMENT.md:307](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/platform/PLUGIN-DEVELOPMENT.md:307) · [docs/system/security-invariants/S-package-install-sheet.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-package-install-sheet.md:5)

## 由拒变放

1. **技能选择无需包版本或签名字段。** 以前选择缺少 `source.plugin_version` 或 `source.publisher_signature` 会在技能选择校验中失败。现在，有效的 UUID、技能 ID 和当前选择信息足以读取或交给下一轮；无包展示版本的技能也可被选择。

2. **这两个旧字段的值不再造成身份不符。** 原先要求与目录中的包版本、署名指纹完全一致。现在同一技能、同一安装与修订不会因这两个值被拒。选择了已失效的安装、代次或技能修订仍需重选。两项均源于决定 70。 [packages/contracts/src/services/skill-ref-schema.ts:9](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/contracts/src/services/skill-ref-schema.ts:9) · [apps/local-host/src/assistant/assistant-send-materials.ts:35](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/assistant/assistant-send-materials.ts:35) · [tests/skill-catalog-actions.test.ts:181](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/skill-catalog-actions.test.ts:181)

安装所需的本人确认、本人技能的写入权限、Agent 与插件的写入拒绝均沿用原入口。去掉角色候选的展示版本、目录的信任分类以及本轮的界面说明均未放开任何写操作。

## S- 断言逐条

下表对照本轮开始时的 HEAD。每行指向当前文件的真实断言。

| 文件与行 | 旧 | 新 | 原因 |
| --- | --- | --- | --- |
| [tests/security-invariants-plugin-install.test.ts:356](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-plugin-install.test.ts:356) | 未检查首次安装的旧署名 | 首次安装没有 replacing_author | 没有原包 |
| [tests/security-invariants-plugin-install.test.ts:357](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-plugin-install.test.ts:357) | 只断言旧展示版本为空串 | 旧展示版本仍为空串；原署名与新署名分别来自原安装与新包 | 无版本号也可发生换作者替换 |
| [tests/security-invariants-plugin-install.test.ts:359](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-plugin-install.test.ts:359) | 未检查同作者换内容 | 署名相同，replacing_author 省略 | 界面只提示实际变更 |
| [tests/security-invariants-plugin-install.test.ts:615](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-plugin-install.test.ts:615) | 技能 shared、removed-method 与包版本 1.1.0 一起出现 | 各技能保留自己的修订，主人为 PACKAGE_PLUGIN_ID | 插件 UUID 标识来源 |
| [tests/security-invariants-plugin-install.test.ts:618](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-plugin-install.test.ts:618) | 替换后比包版本 1.2.0 | 替换后检查同一 UUID、shared 修订 2 和新增方法 | 方法仍须正确替换 |
| [tests/security-invariants-plugin-install.test.ts:620](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-plugin-install.test.ts:620) | 失败后核对 1.2.0 | 失败后仍保留同一 UUID 的原技能集合与各自修订 | 保留失败恢复断言 |
| [tests/security-invariants-content-package.test.ts:327](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-content-package.test.ts:327) | 检查包版本为 2.0.0 | 检查技能 ID、第一份替换正文和 home 范围 | 用可观察正文证明替换成功 |
| [tests/security-invariants-content-package.test.ts:350](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-content-package.test.ts:350) | 再次替换仍检查同一个 2.0.0 | 检查第二份不同的替换正文和原范围 | 同展示版本的两份内容也能区分 |
| [tests/security-invariants-package-install-sheet.test.ts:73](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-package-install-sheet.test.ts:73) | 首次预览检查 UUID、展示版本、原版本为空和范围 | 同样检查并要求原署名为空 | 首次安装不能误报作者变化 |
| [tests/security-invariants-package-install-sheet.test.ts:129](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-package-install-sheet.test.ts:129) | 从 1.0.0 换至 1.1.0 | 同时核对 Example → Calendar Studio | 原署名和新署名必须按正确顺序送到页面 |
| [tests/security-invariants-skill-authoring.test.ts:77](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-skill-authoring.test.ts:77) | 本人技能只需符合 trust 并非 host | 必须有 authored_here = true，原有名称、状态、修订断言保留 | 本机创建正例 |
| [tests/security-invariants-skill-authoring.test.ts:195](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-skill-authoring.test.ts:195) | 导入同 UUID、不同署名的技能，详情 mine 为 false | 改用与本机相同的 molis-home 署名；目录仍无本人标记，详情仍为 false，保存和删除仍拒绝 | 包内文字不能证明本人归属 |
| [tests/security-invariants-skill-authoring.test.ts:223](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-skill-authoring.test.ts:223) | 作用域列表用旧信任分类筛选 | 列表按 authored_here 筛选，仍逐项检查项目和个人两个固定 UUID、归属范围与本人详情 | 直接验证两个作用域的归属 |
| [tests/security-invariants-skill-authoring-ownership.test.ts:44](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-skill-authoring-ownership.test.ts:44) | 导入包冒用本人 UUID 时拒绝保存 | 同一外来包也拒绝删除；预览和卸载计数仍为零 | 覆盖另一条可写入口 |
| [tests/security-invariants-skill-import.test.ts:317](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-skill-import.test.ts:317) | 本机导入后只查 trust = home_local | 查询真实安装行的 local_skill_source = true | 以持久化事实证明本机来源 |
| [tests/security-invariants-skill-import.test.ts:318](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-skill-import.test.ts:318) | 同一档位同时代表本机来源和归属 | 文件夹导入包没有个人编辑归属，原停用和仅本机可用断言保留 | 本机文件夹与个人工坊是两种已有来源 |
| [tests/security-invariants-default-consent.test.ts:122](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-default-consent.test.ts:122) | 拒绝消息把不同来源描述为不同发布者 | 仍断言来源为空，只将说明改为同意记录绑定另一来源 UUID | 拒绝谓词、落账和副作用没变 |
| [tests/plugin-trust-view.test.ts:35](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/plugin-trust-view.test.ts:35) | 首次安装未核界面正文 | 三语首次安装标本至少各有一张没有替换说明 | 避免把接手提示放进初装 |
| [tests/plugin-trust-view.test.ts:37](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/plugin-trust-view.test.ts:37) | 未验证换作者的可见说明 | 三语替换标本均须渲染说明块 | 公开工作台渲染入口，CI 可运行 |
| [tests/plugin-trust-view.test.ts:38](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/plugin-trust-view.test.ts:38) | 未检查三语可见文案 | 每份替换正文检查旧署名 → 新署名、已登录账号、先卸载选项 | 防止反写署名或遗漏后果 |
| [tests/install-sheet-board.e2e.test.ts:43](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/install-sheet-board.e2e.test.ts:43) | 只量安装单通用几何 | 换作者说明在界面中含前后署名 | 真实浏览器验收 |
| [tests/install-sheet-board.e2e.test.ts:45](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/install-sheet-board.e2e.test.ts:45) | 只检查整张单的边界 | 逐行检查说明有无横向或纵向裁切 | 窄屏、多语言覆盖 |

S-skill-selection、S-skill-catalog 及其他依赖类型的夹具改用目录选择信息和实际归属，原有非法范围、缺少授权、错代次、取消和撤权等拒绝谓词保留。观测回归把原先裸露的 `release-notes` 改成 `插件 UUID/release-notes`，仍核对同一技能修订。 [tests/security-invariants-skill-selection.test.ts:35](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-skill-selection.test.ts:35) · [tests/observation-agent-runs.test.ts:100](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/observation-agent-runs.test.ts:100)

## 安全登记引用的测试名

以下为测试标题或其中被安全登记引用的原文字段。本表中的改名本身不改变断言。上表已另列实际变动的断言。

| 文件与行 | 原测试名片段 → 现测试名片段 |
| --- | --- |
| [tests/assistant-methods.test.ts:98](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/assistant-methods.test.ts:98) | its SkillRef, and → its SkillSelection, and |
| [tests/assistant-methods.test.ts:324](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/assistant-methods.test.ts:324) | canonical SkillRef → canonical SkillSelection |
| [tests/installed-plugin-host.test.ts:425](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/installed-plugin-host.test.ts:425) | S-partition-isolation a signed package → S-partition-isolation an installed package |
| [tests/integration-registry.test.ts:466](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/integration-registry.test.ts:466) | a signed package's → a package's |
| [tests/kit-catalog.test.ts:69](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/kit-catalog.test.ts:69) | the store reports each kept release of the installed UUID and when it was kept, and nothing else → the installation selects the current package and its save time |
| [tests/plugin-artifact-operations.test.ts:107](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/plugin-artifact-operations.test.ts:107) | producer signature and personal owner across upgrades → producer UUID and personal owner across replacements |
| [tests/plugin-methods-runtime.test.ts:384](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/plugin-methods-runtime.test.ts:384) | RAC-2636/2641/2643 signed mixed → RAC-2636/2641/2643 packaged mixed |
| [tests/plugin-project-database-ledger.test.ts:185](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/plugin-project-database-ledger.test.ts:185) | recorded library opens only for the publisher that made it, at → recorded plugin library opens for its owning UUID, at |
| [tests/plugin-trust-home-upgrade.e2e.test.ts:17](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/plugin-trust-home-upgrade.e2e.test.ts:17) | real signed File previews → real package file previews |
| [tests/security-invariants-default-consent.test.ts:81](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-default-consent.test.ts:81) | a default of an unsigned plugin binds only once its publisher has agreed to it → a package default binds only after the person grants consent |
| [tests/security-invariants-default-consent.test.ts:118](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-default-consent.test.ts:118) | the publisher the source ran under: another publisher's source with the same plugin_id is not read → the source UUID and cannot bind another source |
| [tests/security-invariants-in-process-host.test.ts:16](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-in-process-host.test.ts:16) | refuse any other unsigned code → refuse other unadmitted code |
| [tests/security-invariants-install-identity.test.ts:70](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-install-identity.test.ts:70) | UUID the Host's build ships is not for code it does not own, signed or not → UUID in the Host build refuses unrelated code |
| [tests/security-invariants-package-install-sheet.test.ts:70](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-package-install-sheet.test.ts:70) | shows what the verified package asks and the publisher its Manifest names → shows the package requests and its listed author |
| [tests/security-invariants-plugin-install.test.ts:445](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-plugin-install.test.ts:445) | a signed package from outside the release folder is refused the release's own pack UUID and any system. id at → a different package claiming a bundled UUID or a system. id is refused at |
| [tests/security-invariants-plugin-install.test.ts:461](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-plugin-install.test.ts:461) | a signed package → a package |
| [tests/security-invariants-sandbox-agent-bodies.test.ts:46](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-sandbox-agent-bodies.test.ts:46) | a signed method → a packaged method |
| [tests/security-invariants-sandbox-agent-bodies.test.ts:108](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-sandbox-agent-bodies.test.ts:108) | a signed method → a packaged method |
| [tests/security-invariants-sandbox-presentation.test.ts:68](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-sandbox-presentation.test.ts:68) | survives signature verification and → survives package validation and |
| [tests/security-invariants-sandbox-presentation.test.ts:96](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-sandbox-presentation.test.ts:96) | one signed code → one installed code |
| [tests/security-invariants-sandbox-signed-resources.test.ts:194](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-sandbox-signed-resources.test.ts:194) | real signed partition → real installed partition |
| [tests/security-invariants-sandbox-signed-resources.test.ts:347](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-sandbox-signed-resources.test.ts:347) | (3): a signed integration → (3): an integration |
| [tests/security-invariants-signed-surface-slots.e2e.test.ts:187](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-signed-surface-slots.e2e.test.ts:187) | IUI-13: a signed free → IUI-13: an installed free |
| [tests/security-invariants-skill-authoring.test.ts:186](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-skill-authoring.test.ts:186) | SKL-41-2-AU-04 a package of the same id from another publisher is not the person's: it reads → SKL-41-2-AU-04 an imported package claiming the personal UUID and author label reads |
| [tests/security-invariants-skill-catalog.test.ts:15](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-skill-catalog.test.ts:15) | changed signed bytes → changed declared resource bytes |
| [tests/security-invariants-surface-home-signed.test.ts:69](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-surface-home-signed.test.ts:69) | SCS-08 a signed owner → SCS-08 an installed owner |
| [tests/security-invariants-surface-home-signed.test.ts:135](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-surface-home-signed.test.ts:135) | project signed stage → project package stage |
| [tests/security-invariants-surface-home-signed.test.ts:185](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-surface-home-signed.test.ts:185) | SCS-11 a signed lazy → SCS-11 an installed package’s lazy |
| [tests/security-invariants-surface-home-signed.test.ts:208](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-surface-home-signed.test.ts:208) | real signed card's → real installed card's |
| [tests/security-invariants-surface-installation.test.ts:138](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-surface-installation.test.ts:138) | unreadable unsigned installation → unreadable package installation |
| [tests/skill-drafts.test.ts:363](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/skill-drafts.test.ts:363) | PWA-105 every version of one's own Skill is listed from the signed releases; restoring one opens a draft and is adopted as the next version; a → PWA-105 the current authored package supplies the editable Skill and an unavailable revision cannot be restored; a |
| [tests/surface-home-signed-workbench.e2e.test.ts:12](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/surface-home-signed-workbench.e2e.test.ts:12) | an ordinary signed plugin → an installed plugin |

登记正文同时对齐安装、默认连线、方法读取、分区库、连接、恢复和运行中实例的来源事实。S-20 用本工作树中的实际用例名称核对引用。 [docs/system/SECURITY-INVARIANTS.md:1](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/SECURITY-INVARIANTS.md:1) · [docs/system/security-invariants/S-reserved-host-prefix.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-reserved-host-prefix.md:5) · [docs/system/security-invariants/S-skill-catalog.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-skill-catalog.md:5)

## S- 登记文字对照

这些行记录现有安全边界或其验证出处。每行列出本轮改写的那一部分。登记中文保持单份，测试标题沿用测试文件的语言。

| 安全登记 | 原表述 → 当前依据 |
| --- | --- |
| [docs/system/security-invariants/S-100.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-100.md:5) | 成果线的插件或签名 → 生产插件 UUID，仍核对成果与修订 |
| [docs/system/security-invariants/S-101.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-101.md:5) | 签名包的 OAuth 受限 → 包声明的数据型 OAuth 方法仍在连接及预览时受同一限制 |
| [docs/system/security-invariants/S-104.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-104.md:5) | 连接按插件 ID 加已验发布者派生 → 当前插件 UUID 持有连接，同 UUID 确认替换后继续使用 |
| [docs/system/security-invariants/S-105.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-105.md:5) | 交付前检查发布者和包版本 → 检查插件 UUID、读取内容、运行中的安装和作用域 |
| [docs/system/security-invariants/S-106.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-106.md:5) | 同一安装及发布者 → 同一插件 UUID 的当前安装 |
| [docs/system/security-invariants/S-136.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-136.md:5) | 因版本或发布者变化失效 → 按安装代次、运行实例或授权变化判断 |
| [docs/system/security-invariants/S-17.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-17.md:5) | 恢复过程项核对生产者签名 → 核对生产插件 UUID、存储和个人归属 |
| [docs/system/security-invariants/S-18.md:13](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-18.md:13) | 签名沙箱及其分区库 → 已安装代码包及按包和分区隔离的库 |
| [docs/system/security-invariants/S-34.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-34.md:5) | 用插件的信任等级解释准入 → 描述宿主构建登记、沙箱及不可由包自称的权限 |
| [docs/system/security-invariants/S-37.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-37.md:5) | 借宿主签名识别 OAuth 声明 → 核对宿主构建登记及完整方法声明 |
| [docs/system/security-invariants/S-46.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-46.md:5) | 登记库只给原发布者 → 以实际拥有库的 UUID、数据库版本和表结构验证 |
| [docs/system/security-invariants/S-47.md:7](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-47.md:7) | 签名 stage 或 lazy document → 已安装包的页面只认正确安装和作用域 |
| [docs/system/security-invariants/S-75.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-75.md:5) | 发布者标签和签名指纹用来解释宿主进程准入 → 保留构建登记和进程隔离的断言 |
| [docs/system/security-invariants/S-76.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-76.md:5) | 默认连线同意对象是发布者 → 本人同意绑定被选来源的 UUID；其他来源仍读不到 |
| [docs/system/security-invariants/S-80.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-80.md:5) | 曾经固定签名的双实例方案 → 代码包按分区运行 |
| [docs/system/security-invariants/S-83.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-83.md:5) | 按签名包称呼目录授权主体 → 按安装包和既有目录授权范围称呼 |
| [docs/system/security-invariants/S-84.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-84.md:5) | 签名和发布者描述安装预览 → UUID 和内容摘要；内容不同由本人确认 |
| [docs/system/security-invariants/S-85.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-85.md:5) | 确认装签名包 → 确认安装包，保留原确认入口 |
| [docs/system/security-invariants/S-90.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-90.md:5) | 安装 ID 来自插件 ID 和签名 → 安装 ID 取插件 UUID，其他 UUID 隔离 |
| [docs/system/security-invariants/S-94.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-94.md:5) | 签名沙箱包的接入点 → 已安装代码包的接入点 |
| [docs/system/security-invariants/S-95.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-95.md:5) | 连接声明用签名作可信来源 → 所确认的包、连接服务与分区实例 |
| [docs/system/security-invariants/S-96.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-96.md:5) | 真实签名包作为测试前提 → 实际代码包及其授权 |
| [docs/system/security-invariants/S-content-package.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-content-package.md:5) | 从签名包读取方法 → 从安装记录选中的内容包读取并核对字节 |
| [docs/system/security-invariants/S-mcp-session-pool.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-mcp-session-pool.md:5) | 同一插件其他签名的安装 → 同一 UUID 在其他分区的实例 |
| [docs/system/security-invariants/S-package-install-sheet.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-package-install-sheet.md:5) | 只列插件和发布者 → 包中署名；替换说明包括数据、权限、连接、外部账号和卸载选项 |
| [docs/system/security-invariants/S-partition-isolation.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-partition-isolation.md:5) | 另一发布者的同 ID 规则 → 同 UUID 确认替换后仍按分区隔离 |
| [docs/system/security-invariants/S-plugin-connection-card.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-plugin-connection-card.md:5) | 签名图片插件 → 已安装的图片插件包 |
| [docs/system/security-invariants/S-plugin-data.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-plugin-data.md:5) | 以签名解释导出归属 → 由当前安装的插件 UUID 和库边界决定 |
| [docs/system/security-invariants/S-protected-position-commands.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-protected-position-commands.md:5) | 真实签名卡片 → 已安装插件的真实卡片，准备和取消仍不写入 |
| [docs/system/security-invariants/S-reserved-host-prefix.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-reserved-host-prefix.md:5) | 随包或签名身份 → 随应用清单的 UUID 和内容摘要，及已有安装批准的摘要；保留前缀和进程边界 |
| [docs/system/security-invariants/S-running-plugin-text.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-running-plugin-text.md:5) | 版本和发布者签名作为运行文字的来源 → 当前 UUID、安装世代及对应的清单或资源 |
| [docs/system/security-invariants/S-sandbox-presentation.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-sandbox-presentation.md:5) | 验证签名后读外部标志 → 检查包内容后读取同一标志 |
| [docs/system/security-invariants/S-skill-authoring.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-skill-authoring.md:5) | 信任分类判定本人 → 作用域本人包 UUID 加本机安装来源 |
| [docs/system/security-invariants/S-skill-catalog.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-skill-catalog.md:5) | 按旧精确包引用定位 → UUID 加技能 ID 定位，仍检查安装、代次、修订和权限 |
| [docs/system/security-invariants/S-skill-import.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-skill-import.md:5) | 预览时不固定发布者、提交前签名 → 预览只读候选，提交经普通安装服务并核对授权 |
| [docs/system/security-invariants/S-surface-composition.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-surface-composition.md:5) | 区别已签、未签来源 → 对已安装插件核对当前安装、分区和其实际声明 |
| [docs/system/security-invariants/S-surface-slots.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-surface-slots.md:5) | 署名 reader → 已安装 reader；回退只在原插槽中显示 |
| [docs/system/security-invariants/S-task-grant-subjects.md:5](/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/docs/system/security-invariants/S-task-grant-subjects.md:5) | 签名包与创作台的调用记录 → 代码包与创作台的调用记录 |

## 新加或改写的界面文字

| 位置 | 中文 | English | 日本語 |
| --- | --- | --- | --- |
| 换署名 | 包中署名由{previous}改为{current}。 | The listed author changes from {previous} to {current}. | パッケージに記載の作者が{previous}から{current}に変わります。 |
| 接手范围 | 替换后，新插件将接手原插件的数据、已授予的权限和已有连接，包括已登录的外部账号。 | The replacement takes over the plugin’s data, permissions and connections, including signed-in external accounts. | 置き換えると、新しいプラグインが元のデータ、許可済みの権限、接続を引き継ぎます。ログイン済みの外部アカウントも含まれます。 |
| 先卸载 | 也可以先卸载原插件，再安装这个包。 | You can also uninstall the current plugin before installing this package. | 先に元のプラグインをアンインストールしてから、このパッケージを入れることもできます。 |
| 包中署名 | 包中署名：{publisher} | Listed author: {publisher} | パッケージに記載の作者：{publisher} |
| 无展示版本的进度动作 | 替换插件 | Replace plugin | プラグインを置き換え |
| 替换按钮 | 同意并替换 | Agree and replace | 同意して置き換える |

占位符按原语言包保留。`previous` 是已装包的署名，`current` 是新包的署名。

## 检查结果

| 检查 | 结果与证据 |
| --- | --- |
| Node 与构建 | Node 24.15.0，pnpm 11.9.0。指定的 machine-slot 构建退出 0。[构建输出](/private/tmp/molis-uuid-tail2.FC00ti/last-build.log) |
| 公开 API | pnpm api:update 生成 10 份变化快照。[快照清单](/private/tmp/molis-uuid-tail2.FC00ti/api-final.log) · [最终重生成零差异](/private/tmp/molis-uuid-tail2.FC00ti/verify-api.log) |
| 包边界 | pnpm boundary:check 退出 0，errors 为空。[边界检查](/private/tmp/molis-uuid-tail2.FC00ti/last-boundary.log) |
| 健康门禁 | 按指定 machine-slot 命令通过。安装单测试走工作台的公开组件板入口。[健康门禁](/private/tmp/molis-uuid-tail2.FC00ti/last-health.log) |
| 测试类型门禁 | 与现有基线持平，3425 项、780 个文件，未修改基线。[测试类型](/private/tmp/molis-uuid-tail2.FC00ti/last-types.log) |
| S-20 | 安全登记及测试名引用的完整检查通过。[S-20 与登记检查，11/11](/private/tmp/molis-uuid-tail2.FC00ti/check/final-s20.log) |
| 文案巡检 | 命令退出 0，报告 4 个既有发现。两条中文词条和 local-collab 的两处源码已逐项对比 HEAD，均相同。本轮六组文字没有命中。[巡检](/private/tmp/molis-uuid-tail2.FC00ti/copy-final.log) |
| 替换与布局 | 实际服务的无版本包、相同内容和并发替换 4/4。工作台公开组件板三语正文所在套件 8/8。用 CoreText 对真实渲染文案按 13px 正文和 18px 行高复核，320/375/480/560/720 五种宽度、三语共 15 组示例全部容纳。浏览器几何实测另见下节。[安装服务](/private/tmp/molis-uuid-tail2.FC00ti/check/uuid-preview.log) · [三语安装单](/private/tmp/molis-uuid-tail2.FC00ti/check/public-board.log) · [折行测量](/private/tmp/molis-uuid-tail2.FC00ti/layout.log) |
| 身份、归属与轮次 | UUID 与旧字段忽略、批量读取 3/3，系统技能 3/3，归属与角色权限 5/5，选择 7/7，轮次冻结 5/5，能力包合同 7/7。[身份合同](/private/tmp/molis-uuid-tail2.FC00ti/check/uuid-skill.log) · [系统技能](/private/tmp/molis-uuid-tail2.FC00ti/check/current-skill.log) · [本人权限](/private/tmp/molis-uuid-tail2.FC00ti/check/skill-owner.log) · [冻结](/private/tmp/molis-uuid-tail2.FC00ti/check/frozen.log) |
| 本人技能的实际宿主入口 | 使用内存请求流替代 TCP，将请求交给产品 HTTP 处理器。创建、编辑、移除、Agent/插件写入拒绝、同 UUID 同署名外来包的拒绝、项目与个人作用域、原文开头及模型起草均通过。技能作者原文件 6 个用例用内存请求流全部通过，另验了工坊当前正文。真实项目、SQLite 和安装服务照常运行。[创建与删除](/private/tmp/molis-uuid-tail2.FC00ti/check/authored-offline.log) · [同 UUID 同署名](/private/tmp/molis-uuid-tail2.FC00ti/check/ownership-collision.log) · [工坊所用正文](/private/tmp/molis-uuid-tail2.FC00ti/check/draft-offline.log) · [模型起草、作用域与原文](/private/tmp/molis-uuid-tail2.FC00ti/check/authoring-scopes.log) |
| 其他定向回归 | 默认连线同意 8/8，库归属和结构 10/10，角色宿主 14/14，观测事件 4/4，技能目录安全用例 2/2。[默认连线](/private/tmp/molis-uuid-tail2.FC00ti/check/default-consent.log) · [库归属](/private/tmp/molis-uuid-tail2.FC00ti/check/db-ledger.log) · [角色](/private/tmp/molis-uuid-tail2.FC00ti/check/characters.log) · [观测](/private/tmp/molis-uuid-tail2.FC00ti/check/observation.log) |
| 差异范围 | git diff --check 通过。逐路径核对了全部禁改范围，未产生暂存、提交或推送。 |

## 未验证和仍为红色的检查

**真实浏览器与宿主。** 标准测试 runner 在开始业务测试前即遇到 `listen EPERM 127.0.0.1`。已用重任务槽逐文件直接运行。专用测试 Chrome 未配置，本机未启动日常 Chrome。真实浏览器的宽窄屏、亮暗主题、整张单无滚动，以及设置页的实际点击仍待可用环境验证。 [标准 runner](/private/tmp/molis-uuid-tail2.FC00ti/standard.log) · [浏览器](/private/tmp/molis-uuid-tail2.FC00ti/check/full-install-sheet-board.e2e.log)

**扩展进程与 Node。** 安装安全文件 30/32，真实扩展启动与方法替换两例均在 macOS 的嵌套 sandbox-exec 被拒。技能导入 10/12，其余两例也需要端口或扩展进程。安装单 HTTP 文件、完整方法运行、部分 Agent/观测及工坊套件在本机另遇 Node 24 的 InternalCallbackScope 原生断言，未把进程退出算作业务通过。 [安装安全](/private/tmp/molis-uuid-tail2.FC00ti/check/full-security-invariants-plugin-install.log) · [技能导入](/private/tmp/molis-uuid-tail2.FC00ti/check/full-security-invariants-skill-import.log) · [安装单 HTTP](/private/tmp/molis-uuid-tail2.FC00ti/check/full-security-invariants-package-install-sheet.log)

**已有测试期望。** 技能目录动作文件 11/13，两处既有用例期望其测试调用者可以列出或调用导入确认。取本轮起点 HEAD 的原测试并按相同两条单独运行，仍得到同样的失败；本轮保留原有调用权限。 [本轮输出](/private/tmp/molis-uuid-tail2.FC00ti/check/full-skill-catalog-actions.log) · [起点断言复跑](/private/tmp/molis-uuid-tail2.FC00ti/check/baseline-catalog.log)

**内容包重启。** 内容包文件 9/10，第二次替换读到新正文等本轮改动的断言通过。另一条重启/损坏包用例的临时 Home 清理有时以 ENOTEMPTY 掩盖原始错误。保持业务断言并单独捕获原始错误后，确认阻塞点是回环监听 EPERM。 [内容包全文](/private/tmp/molis-uuid-tail2.FC00ti/check/full-security-invariants-content-package.log) · [替换正文复跑](/private/tmp/molis-uuid-tail2.FC00ti/check/content-replace.log) · [重启原始错误](/private/tmp/molis-uuid-tail2.FC00ti/check/content-cleanup.log)

**只改名称或类型的其他单元文件。** 以下文件也逐个运行。installed-plugin-host 的整文件核对在本次辅助运行的 125 秒上限处结束；下表列出实际退出状态。三个仅改测试名称的浏览器文件因同一专用浏览器缺失未启动：plugin-trust-home-upgrade、security-invariants-signed-surface-slots、surface-home-signed-workbench。

| 单元文件 | 结果 |
| --- | --- |
| agent-host | 19/19 通过。[输出](/private/tmp/molis-uuid-tail2.FC00ti/check/suite-agent-host.log) |
| installed-plugin-host | 125 秒后结束。[输出](/private/tmp/molis-uuid-tail2.FC00ti/check/suite-installed-plugin-host.log) |
| integration-registry | 33/33 通过。[输出](/private/tmp/molis-uuid-tail2.FC00ti/check/suite-integration-registry.log) |
| plugin-artifact-operations | 7/9 通过。[输出](/private/tmp/molis-uuid-tail2.FC00ti/check/suite-plugin-artifact-operations.log) |
| security-invariants-in-process-host | 1/1 通过。[输出](/private/tmp/molis-uuid-tail2.FC00ti/check/suite-security-invariants-in-process-host.log) |
| security-invariants-install-identity | 11/11 通过。[输出](/private/tmp/molis-uuid-tail2.FC00ti/check/suite-security-invariants-install-identity.log) |
| security-invariants-sandbox-agent-bodies | 12/12 通过。[输出](/private/tmp/molis-uuid-tail2.FC00ti/check/suite-security-invariants-sandbox-agent-bodies.log) |
| security-invariants-sandbox-presentation | 2/3 通过。[输出](/private/tmp/molis-uuid-tail2.FC00ti/check/suite-security-invariants-sandbox-presentation.log) |
| security-invariants-sandbox-signed-resources | 0/12 通过。[输出](/private/tmp/molis-uuid-tail2.FC00ti/check/suite-security-invariants-sandbox-signed-resources.log) |
| security-invariants-skill-delegation | 0/5 通过。[输出](/private/tmp/molis-uuid-tail2.FC00ti/check/suite-security-invariants-skill-delegation.log) |
| security-invariants-surface-home-signed | Node 原生断言退出。[输出](/private/tmp/molis-uuid-tail2.FC00ti/check/suite-security-invariants-surface-home-signed.log) |
| security-invariants-surface-installation | Node 原生断言退出。[输出](/private/tmp/molis-uuid-tail2.FC00ti/check/suite-security-invariants-surface-installation.log) |
| skill-catalog-runtime | Node 原生断言退出。[输出](/private/tmp/molis-uuid-tail2.FC00ti/check/suite-skill-catalog-runtime.log) |

UPP-21 分区用例另行单独执行，仍未通过。 [独立运行输出](/private/tmp/molis-uuid-tail2.FC00ti/check/partition-example.log)

成果操作的两条红例分别涉及旧绑定字符串和另一条对象操作。取起点 HEAD 的原测试、使用当前环境定向复跑，相同两处仍红；本轮在该文件只改了另一条用例的标题。 [原测试复跑](/private/tmp/molis-uuid-tail2.FC00ti/check/baseline-artifacts.log) · [当前文件](/private/tmp/molis-uuid-tail2.FC00ti/check/suite-plugin-artifact-operations.log)

公开身份与选用现场信息按两个类型实现。这里的“卸载再装”向本人提供已有选项；卸载时的数据选择和长期授权继续遵循现有产品规则。
