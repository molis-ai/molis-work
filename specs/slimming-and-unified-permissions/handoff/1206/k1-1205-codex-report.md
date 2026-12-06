# 第 113 批 K1 构建期声明提醒交接 · 执行负责人 Codex，集成负责人统筹

六条刷新声明提醒已写入 `k/113-k1-advisories-1205` 工作树，基于 C1 提交 `9585997f85`。作者检查、打包和创作台构建使用同一个 SDK 函数。六条提醒均可用中、英、日三语显示。当前已完成包编译、边界检查和 API 快照更新。行为用例在沙箱的测试引导阶段被拦，列在下方供统筹实跑。

## 复用的合同

SDK 的 `manifestAdvisories(manifest, files?)` 返回含 `code`、`file`、`path` 和 `message` 的列表。位置沿用现有 `UiFileProblem` 的两个字段，文案用平台已有的 `OwnedTextRef`。已核对 `inspectContentPlugin` 和声明问题列表，它们的 `reason` 对应既有的清单拒绝；语言包的 `LocaleSetProblem` 专用字段包括语言、词键及是否拒绝。创作台直接把新的词条引用放进已有的 `StudioBuildResult.warnings`，编译器消息沿用其现有形式。[SDK 实现](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/plugin-sdk/src/manifest-advisories.ts:9) · [作者问题位置](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/contracts/src/platform/ui-files.ts:85) · [声明拒绝形状](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/contracts/src/platform/plugin-errors.ts:64) · [语言问题形状](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/plugin-sdk/src/ui/locale-pack.ts:107) · [创作台 warnings](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/horizontal/plugin-studio/src/build.ts:49)

作者检查传入从 `manifest.json` 解析的原始对象，包检查也可传 `parsePluginPackageManifest` 的结果。这样能报告拼错主题的准确下标。已有 `parsePluginManifest` 返回生效的清单，到这一步已无法还原未知主题。构建检查与 C1 读取器共用同一主题判定。K1 未改动原有解析拒绝、安装或运行时通知路径。[作者函数](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/plugin-sdk/src/manifest-advisories.ts:31) · [保留作者原值的包解析器](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/plugin-sdk/src/package-manifest.ts:19) · [C1 读取器](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/plugin-sdk/src/manifest.ts:160) · [共用主题判定](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/plugin-sdk/src/manifest-refresh.ts:13)

## 六条规则

| 提醒码 | 作者会看到提醒的情况 | 实现位置 |
| --- | --- | --- |
| `query-invalidates` | 查询动作显式写了 `action.invalidates`，包括空数组。查询成功后没有自动刷新。 | [manifest-advisories.ts:66](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/plugin-sdk/src/manifest-advisories.ts:66) |
| `unsubscribed-trigger` | 某个 `refresh.triggers[i]` 既不在本插件 `events.subscribes`，也不在合同的 `HOST_EVENT_TYPES`。位置指到该事件。 | [manifest-advisories.ts:52](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/plugin-sdk/src/manifest-advisories.ts:52) · [宿主事件表](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/contracts/src/platform/plugin-events.ts:42) |
| `undeclared-refresh-action` | `refresh.action` 在本插件的 `actions[].capability_id` 中找不到。 | [manifest-advisories.ts:54](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/plugin-sdk/src/manifest-advisories.ts:54) |
| `short-refresh-interval` | `interval_ms` 小于 1,000。提示作者按数据变化频率考虑一秒或更久，原值仍生效。 | [manifest-advisories.ts:55](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/plugin-sdk/src/manifest-advisories.ts:55) |
| `invalidate-without-receiver` | 可读代码文件里直接调用 `services.ui.invalidate` 或 `host.invalidate`，清单里没有视图，也没有首页、总览、搜索、主线或徽标接收。每个命中文件报一次。 | [manifest-advisories.ts:74](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/plugin-sdk/src/manifest-advisories.ts:74) |
| `unknown-invalidate-topic` | `action.invalidates[i]` 是 C1 不认识的主题。每项指出原下标，已识别的邻项继续生效；全部失配时生效列表为 `[]`，该命令不会刷新。 | [manifest-advisories.ts:69](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/plugin-sdk/src/manifest-advisories.ts:69) · [C1 逐项过滤](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/plugin-sdk/src/manifest-refresh.ts:85) |

三语词条由工作台持有。作者手册说明了原始清单输入、代码检查的条件，以及这些提醒对构建、试装和安装的影响。[中文](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/apps/workbench/resources/locales/zh.json:6) · [英文](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/apps/workbench/resources/locales/en.json:6) · [日文](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/apps/workbench/resources/locales/ja.json:6) · [刷新声明 Skill](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/skills/molis-plugin-dev/elements.md:108) · [作者检查 Skill](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/skills/molis-plugin-dev/authoring.md:47) · [平台手册](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/docs/platform/PLUGIN-DEVELOPMENT.md:108)

## 接入位置与需统筹事项

- **作者检查与打包。** `validatePluginManifestFile(file, report?)` 交回生效的清单，回调用作者原文及能安全读取的代码生成提醒。`packPluginProject(directory, output, report?)` 写完原包后，回报该包实际携带代码与清单的提醒。两处可选回调都只交付提醒列表。**需统筹** 在 X 线四命令合入后，为实际 `dev` 和 `pack` 接上回调，按调用者语言展示文件、字段和文案，保留原退出码。CLI 入口按分工留给统筹。[作者检查](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/tooling/plugin-cli/src/validate.ts:10) · [打包](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/tooling/plugin-cli/src/package-files.ts:88) · [工作台文案读取器](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/apps/local-host/src/ui-text-provider.ts:138)
- **创作台。** 构建从本次私有产物读取清单和已生成的代码，把提醒交给已有 `warnings`；构建成功仍只取决于原有 `errors`。保存的 `build-result.json` 留下词条引用。`plugin_builder.build` 在回复中按调用者语言解析文案；没有文案上下文时仍保留引用。原有观测登记补充了构建动作说明。[构建收集](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/horizontal/plugin-studio/src/build.ts:362) · [构建动作输出](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/horizontal/plugin-studio/src/actions.ts:88) · [观测登记](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/horizontal/observation/src/coverage-plan.ts:38)
- **Advanced Settings / Builder System Prompt，需统筹。** 在本分支的生产代码中未找到 `platformIntegration` 的设置存取或 Builder 提示词注入点。清单里的 `advanced` 是帮助章节，创作台页面还是重建占位，包说明将 Agent 启动列在 K2-b。六条建议已汇入 Skill 的 `refreshDiscipline`。待 Builder 接入后，最小补线是在 `platformIntegration.refreshDiscipline` 保存启用状态与可编辑的建议文本，构造同一份 Builder System Prompt 时按开关带入。是否试装和安装仍由作者决定。[静态帮助](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/horizontal/plugin-studio/src/manifest.ts:24) · [当前创作台页面](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/horizontal/plugin-studio/src/agent-studio-view.ts:7) · [K2 依赖](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/horizontal/plugin-studio/README.md:11) · [软指引文本](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/skills/molis-plugin-dev/elements.md:204)

## 验证与待实跑文件

- 使用 Node `v24.15.0` 和 pnpm `11.9.0`。按仓库执行槽完成 `plugin-sdk`、`plugin-runtime`、`kernel`、`plugin-studio` 和 `plugin-cli` 的 TypeScript 编译。`pnpm boundary:check` 通过，扫描 71 个包，错误列表为空。
- `pnpm api:update` 成功，仅 SDK 公共快照更新了 `ManifestAdvisory` 和 `manifestAdvisories`。`git diff --check` 通过。[类型快照](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/tooling/gates/api/plugin-sdk/index.txt:280) · [函数快照](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/tooling/gates/api/plugin-sdk/index.txt:958)
- 三个变更测试文件已通过独立的严格 TypeScript 检查（`tsc --noEmit --strict`，含未使用变量、参数检查，退出码 0）。
- 已调用仓库测试器运行 `tests/plugin-refresh-contract.test.ts`。测试器先申请绑定 `127.0.0.1`，沙箱返回 `listen EPERM`，用例尚未启动。串行队列中的作者检查和创作台测试也未启动。本轮没有执行任何 `S-` 断言；没有重试、变更隔离名单或绕过测试引导。[测试器入口](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/scripts/run-tests.mjs:180) · [回环探测](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/scripts/ci-linux-probe/run.mjs:26)

统筹可在允许回环的环境里用 `node scripts/run-tests.mjs <文件>` 逐文件运行。前三个文件包含本次新增断言。

| 定向测试文件 | 验证对象 |
| --- | --- |
| [tests/plugin-refresh-contract.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/tests/plugin-refresh-contract.test.ts:102) | 六条规则的正反例、合法声明照常解析、千毫秒边界、未知主题逐项过滤、无源码时跳过调用检测及三语词条。 |
| [tests/plugin-authoring.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/tests/plugin-authoring.test.ts:31) | 验证与打包回报一致，开发入口文件按清单读取，包中的清单保留作者原文，检查期间不执行入口代码。 |
| [tests/plugin-studio-build.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/tests/plugin-studio-build.test.ts:45) | 通过真实构建动作取日文回复，磁盘只留词条引用，带提醒的构建和未完成的草稿均可输出。 |
| [tests/plugin-declaration-rules.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/tests/plugin-declaration-rules.test.ts) · [tests/plugin-package.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/tests/plugin-package.test.ts) | 现行声明拒绝和包校验回归。 |
| [tests/security-invariants-plugin-studio-build.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/tests/security-invariants-plugin-studio-build.test.ts) · [tests/ui-text-locale-files.test.ts](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/tests/ui-text-locale-files.test.ts) | 创作台构建文件边界和词条加载回归。 |

CLI 两线合并后，再实跑一次有提醒和无提醒的 `dev`、`pack`，检查终端文案、退出码及包产物。运行期无接收方时静默完成归 X1 验证。

## 检测范围与已作选择

代码扫描限于提供的 JS / TS 源码中的直接调用，支持可选链，略过注释和普通字符串示例。未提供文件或可选源码不可读时，仍检查清单。别名、动态属性及跨文件调用关系不在这次简单检测范围内。搜索接收方包括 `search.sources` 和现有 `actions[].action.search_source`，后者已被平台搜索实际读取。[调用识别](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/plugin-sdk/src/manifest-advisories.ts:19) · [接收方](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/packages/plugin-sdk/src/manifest-advisories.ts:58) · [搜索读取路径](/Users/yijun/code/molis-work/.claude/worktrees/113-k1-advisories-1205/horizontal/search/src/index.ts:639)
