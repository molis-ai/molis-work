# Translation check

The repository gate and plugin author commands supply a list of relative paths and a synchronous text reader. See [the gate policies](../gates/README.md#interface-words-health-8-guardrail-10).

## 开发要求

- 负责：解析源码里的取词调用，核对词条归属与各语言的词包。
- 不负责：读取工作树、打包、执行插件代码或在运行时翻译。
- 公开入口：`@molis-ai/molis-work-translation-check` 的 `scanTree`（仓库快照）、`repositoryProblems`（仓库阻断项）、`summarise`（统计）、`checkPluginTranslations`（单个插件）、`scanFile`（单文件）与 `isProductSource`、`isSourceFile`、`isSourceDirectory`（扫描范围）。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk` 和 TypeScript。
- 不变量：
  - 调用与词包都只读调用方提供的快照。语言文件语法、参数和复数规则来自 SDK。
  - 仓库的翻译问题、动态调用与未引用词条都阻断构建前检查。插件只因缺译或参数不一致被拒，推断出的缺词仅提示。两种策略和识别范围见上方门禁说明。
- 改动后必跑：`node scripts/run-tests.mjs tests/translation-check.test.ts tests/ui-text-locale-files.test.ts`
- 相关手册：[界面文字归属](../../docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md#9-ui-text-ownership-decision-97)。
