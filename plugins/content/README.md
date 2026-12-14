# 随安装包带上的内容包

这里放 Molis Work 随安装包带上、还没装的官方「只有声明的插件」（`entrypoints: []`）的源：只有 Skill 与发布选择，没有代码，不是 workspace 包，也没有内置 `registration`。规则见[技能包合同稿](../../specs/skill-packs/contract-design.md)第 3 节，做法见[技能包需求](../../specs/skill-packs/spec.md)第 11 节「08-10 的做法」。

| 目录 | 内容 |
| --- | --- |
| `design-accessibility/` | 设计与无障碍（BL-165）：`accessibility-review`、`design-critique`、`design-handoff`、`design-system`、`ux-copy` 五个 Skill |
| `material-recipes/` | 材料处理。置物架按钮和 Agent 共用总结、提取信息、翻译、脱敏、转为 Markdown、合成文档六个 Skill，随系统自带，默认手动使用。 |
| `planning-methods/` | 规划与拆解（第 41 批）：按工作类型、领域、行业、附加约束分的 37 个拆解方法，给个人助理用。**随系统自带**（见下） |
| `platform-methods/` | 平台方法（第 127 批）：`project-materials`、`connecting-services`、`skill-authoring` 三个 Skill，由个人助理、Coding 等角色装配（`agent.roles[].skills`），技能起草与修改的指令也照它做。**随系统自带**，默认手动使用 |
| `plugin-development/` | 插件开发，涵盖开发选路、Manifest、SDK、外部服务、插件视图、文字与外观、示例和界面设计。8 个 Skill 随系统自带，默认手动使用。 |

`plugin-development/` 的正文只在仓库根目录的 `skills/` 维护。构建时，`scripts/build-bundled-drafts.mjs` 按包内的 `skill-sources.json` 读取原文，在临时目录用声明的文件头替换原文件头，再交给 `packSystemPack` 打包。

两种提供方式（`pack-content.json` 决定，`pnpm build` 里的 `scripts/build-bundled-drafts.mjs` 照它打包）：

- **随包带上、还没装**（默认）：打成 `apps/local-host/dist/bundled-plugins/<plugin_uuid>.json`，本人在设置里按需安装（不签名，决定 70；规则 `S-bundled-packages`）。技能装上后默认是关的。
- **随系统自带**：`pack-content.json` 写 `"system": { "default_state": "auto" }`（或 `manual`），打成 `apps/local-host/dist/system-skills/<plugin_uuid>.json`。不用安装、不能卸载，每个 Home 的技能目录里从第一次启动就有，技能默认是写的那一档，本人可以在设置里逐个改（关掉也记住）。它是宿主自己的内容，和内置插件的技能同样对待（用户 2026-11-14 定，[Skill 策略](../../specs/prologue-strategies/skill.md)第 10 节）。

每个包目录：

- `skills/<skill_id>/SKILL.md` 只保留一份英文文件。沿用 [SDK 文件头合同](../../docs/platform/PLUGIN-DEVELOPMENT.md#skill-frontmatter)，附带资料放在 `references/`，正文写明读哪份、何时读。
- `pack-content.json`：包身份与元数据（`plugin_uuid`、名称、摘要、发布者展示名与范围，无版本号）。`name_text`、`summary_text` 引用 `locales` 声明的随包语言文件。宿主读取打包产物中的声明和词，不直接读取此源文件（包不签名，决定 70）。
- `locales/<语言>.json`：同一个包的显示词。技能目录按 `<主人>.skill.<skill_id>.<字段>` 读 `name`、`description`、`when-to-use`、`when-not-to-use`、`argument-hint`。没有对应词就显示技能声明的原文。分组名称和简介沿用包的显示词。

打包：应用构建时由 `packBundledContent` 把每个包写进 `apps/local-host/dist/bundled-plugins/<plugin_uuid>.json`；作者自己打一个用 `molis-work-plugin pack plugins/content/<包>`，与从本机导入同一个打包函数（见 [plugin-cli](../../tooling/plugin-cli/README.md#打包与安装)）。包不签名（决定 70）。

改了正文或资源，直接改 `SKILL.md` 与 `pack-content.json`（中央版本表已随第 113 批 `113-2` 退役，Skill 版本号随 `113-6` 取消）；改完跑 `node scripts/run-tests.mjs tests/design-accessibility-pack.test.ts tests/system-skill-packs.test.ts tests/security-invariants-bundled-packages.test.ts`。
