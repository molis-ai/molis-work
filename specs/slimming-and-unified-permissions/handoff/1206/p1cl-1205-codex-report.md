# 第 113 批 P1 零碎清理（p1cl）

写手 Codex。分支 `p1/113-p1-cleanup-1205`，起点 `a06098e73f`，开工时与本地 `origin/main` 一致。约定范围的修改已落在工作树。无宿主行为检查通过，构建和真实浏览器回归由统筹执行。

## 确认框

- `apps/workbench/src/browser/language-entry.ts:101` 在所有设置页已加载的语言入口上提供 `molisWorkPageConfirm`，供内联脚本调用同一个 `pageConfirm`。`:136` 的语言切换先等草稿准备，只有需要用户决定时才打开页内确认框。取消后先解锁，再把焦点还给原控件。
- `apps/workbench/src/scripts/project-settings.ts:237` 在重建和删除示例项目时等待确认。对话框使用原按钮的本地化动作名和原有说明。取消会结束本次点击，确认后只发一次 `/api/settings/demo` 请求。创建示例项目直接发请求。

## 账号缓存

- `apps/workbench/src/browser/account-cache.ts:2`、`:10` 统一按两类现行前缀判断归属。插件 iframe 通过 `molis-plugin-page:` 写入，直接在工作台页面运行的插件与工作台视图使用 `molis-work-<命名空间>:<键>`。后者需要同时识别开头的连字符和命名空间后的冒号。设备主题 `molis-work:theme` 和登录通知 `molis-work-account-toast` 仍能跨账号交接。
- 采用这两个前缀的依据是 `plugins/native/goals/src/registration.ts:34` 仍登记工作台直绘客户端，`plugins/native/goals/src/browser/work-frame.ts:25` 与 `plugins/native/goals/src/browser/page.ts:53` 分别写本地视图和会话回执。iframe 的宿主写入则在 `apps/workbench/src/browser/plugin-frame/parent.ts:634` 统一加前缀。
- `apps/workbench/src/browser/account-cache.ts:4` 删除三个没有生产写入方的专用条目 `molis-work:functions-keep:`、`molis-work-studio-build:`、`molis-work:home-shortcuts:`。`:126` 同时删除前者的草稿判断。`:90`、`:131` 让缓存打开与草稿发现共用 iframe 前缀。`account-cache-key.ts` 的首绘键和 `account-cache-owner.ts` 的账号归属检查仍有调用方。
- `tests/account-cache-isolation.e2e.test.ts:143`、`:180`、`:197`、`:203` 扩充现有 S-account-refresh / WUA-32 / WUA-35 用例。一个任意命名的插件分别写工作台和 iframe 存储，取消退出时两份选择都在，确认退出后两份都清除，设备主题和另一账号的同名插件键保留。

## 回放工具与文档

删除以下 6 个文件及其空目录。这里的行号取自基线 `a06098e73f`。

- `scripts/replay-plugins.mjs:1`、`scripts/replay-plugins/signed-session.mjs:1`，含只供该工具使用的 `residentHost`、`installedPluginSession` 和 `expectAnswer` 导出。
- `tests/fixtures/replay-plugins/corpus.json:1`、`tests/fixtures/replay-plugins/broken-corpus.json:1`、`tests/fixtures/replay-plugins/broken/index.mjs:1`。
- `tests/replay-plugins.test.ts:1`，含回放语料及签名升级的 RAC-790 / RAC-791 专测。

根 `package.json` 的 scripts、`tests/ci-product-subset.txt` 和 `tests/quarantine.json` 均无该工具或专测条目。工作树中按名称复查只余下文列出的范围外测试白名单。两处对话框继续使用现有三语词条。

以下为已清理的文档位置。行号也取自基线，便于定位已经删除的段落。

| 基线文件与行号 | 清理内容 |
| --- | --- |
| `docs/system/CONTRACT-CHANGES.md:84,95,556` | 收回插件回放步骤、发布前工具清单条目和已删语料的重签说明。 |
| `docs/prompts/repository-anti-corruption.md:152,275,308` | 删除要求评审员准备或验收该回放工具的条款。 |
| `docs/reviews/anti-corruption-checklist-c1531e6dd.md:49,54,58,66,144,154` | 移除旧脚本检查项，保留当次评审的覆盖缺口。 |
| `docs/reviews/anti-corruption-review-2026-10-16.md:48,58,66,82,88,144`、`docs/reviews/anti-corruption-review-c1531e6dd.md:51,61,69,79,85,93,149` | 两份复核记录删除旧路径与重复待办。 |
| `specs/account-switch-refresh/spec.md:339,343`、`specs/font-and-skin-system/bc-preflight.md:69,71`、`specs/sqlite-driver-switch/spec.md:261` | 删除专测、旧界面样本和该脚本的 Node 警告配置引用，保留历史复验结果。 |
| `specs/post-anticorruption-roadmap/reference/batches/05.md:73,150`、`specs/post-anticorruption-roadmap/reference/batches/44b.md:60`、`specs/post-anticorruption-roadmap/reference/batches/113.md:39`、`specs/slimming-and-unified-permissions/spec.md:1274` | 删除旧脚本及其样本在批次路线书中的引用。 |
| `specs/prompt-governance/spec.md:146`、`specs/prompt-governance/inventory.md:198,211,250,368,372` | 删除已退役样本的提示词清单和路径。 |
| `specs/upgrade-continuity/spec.md:27,155,220`、`specs/upgrade-continuity/golden-replay-design.md:20,43,49,88,115,177` | 移除对旧语料、命令和共用脚本的依赖。 |
| `specs/archive/repository-anti-corruption/roadmap-2026-10-07.md:25,65,136,636,638,659,681,965,967,994,1007`、`specs/archive/repository-anti-corruption/spec.md:1002,2019,2743,3425` | 删除该工具的路线任务和验收要求。 |
| `specs/archive/repository-anti-corruption/slices/bl588-non-host-trust-in-host-process.md:115`、`specs/archive/repository-anti-corruption/slices/w5-02-registry.md:297,300,305,311,314,316,351` | 收回旧工具例外、语料和测试说明。 |
| `specs/archive/repository-anti-corruption/slices/w6-03-skill-replay-smoke.md:25,33`、`specs/archive/repository-anti-corruption/slices/w6-06-deliverable-index.md:5,19,35` | 清除已删样本索引与交付链接，保留另有来源的生成和安装验证记录。 |

## 由拒变放

0 项。两处操作沿用原有确认条件，本批撤除的是兼容升级回放工具及其测试。线上动作的输入限额、过期条件、版本拒绝和安全拒绝均未变更。

## 验证结果

- Node `v24.15.0` 下直接加载生产缓存模块，在内存 Storage / CacheStorage 上验证两种插件键与现有 Goal 键的实际账号前缀、草稿发现、物理删除、撤销后的写入，以及同名键跨账号隔离和设备偏好保留。通过。
- 在模拟 DOM 中加载生产语言入口、生产 `pageConfirm` 和设置页内联脚本。在未保存输入场景验证取消后的焦点与偏好、确认后保存并重载，以及无草稿时直接切换。示例项目验证创建直通、重建与删除各自的取消及确认、危险按钮文字和实际请求次数。通过。此项只覆盖程序行为。
- `node --check` 检查三份改动的 TypeScript 源码及账号缓存 E2E 文件，`git diff --check` 通过。当前工作树缺少依赖和构建产物，包级 `tsc`、整仓构建和宿主浏览器测试留给统筹。尚无实际运行所得的 S- 用例失败结果。

## 需统筹运行的测试

在合并工作树完成构建后，按仓库的 `node scripts/run-tests.mjs <文件>` 逐项执行。

| 测试文件 | 核对内容 |
| --- | --- |
| `tests/account-cache-isolation.e2e.test.ts` | 确认或取消退出、两种插件键、跨账号清理边界、迟到写入。 |
| `tests/account-transition-cache.test.ts` | 账号 scope 提取与缺失时的拒绝。 |
| `tests/workbench-frame-container.e2e.test.ts` | 实际直绘插件的本地状态保存及项目隔离。 |
| `tests/language-switch-reload.e2e.test.ts` | 跨页面、跨窗口、草稿与重载选择。 |
| `tests/security-invariants-language-switch-lock.e2e.test.ts` | S-language-switch-lock 草稿准备期间锁定，用户取消后恢复。 |
| `tests/project-settings-standalone.e2e.test.ts` | 独立和嵌入设置页取消语言切换后的草稿与焦点。 |
| `tests/project-settings-navigation.e2e.test.ts` | 示例项目创建与重建、成功重载及失败提示。删除及取消也需用实际页内按钮核验。 |
| `tests/plugin-in-process-call-sites.test.ts` | RAC-995 的生产调用方隔离检查。 |

## 存疑与范围外交接

1. 四个浏览器测试文件仍只应答原生确认框。`tests/language-switch-reload.e2e.test.ts:77`（另有多处）、`tests/security-invariants-language-switch-lock.e2e.test.ts:29` 和 `tests/project-settings-standalone.e2e.test.ts:443` 替换 `window.confirm`。`tests/project-settings-navigation.e2e.test.ts:12` 应答 CDP 的 `Page.javascriptDialogOpening`，在 `:41` 点击重建。这些应答无法操作新对话框。统筹可沿用 `tests/fixtures/page-dialog-answers.ts:6` 或实际点击 `dialog[data-page-dialog=confirm]` 的按钮，再运行原有断言。S- 用例原样交接。
2. `tests/plugin-in-process-call-sites.test.ts:166` 的 `FIXTURE_HARNESSES` 只有已删除脚本一个成员。`:222` 用它跳过检查，`:229` 的断言说明也提到该例外。该文件超出写手范围，交统筹移除例外并保留 RAC-995 原拒绝断言。

