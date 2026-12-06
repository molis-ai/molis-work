# x-noversion 报告（未完成，已停下）

## 结论
工作没有做完，我主动停了下来。原因是这个会话的权限护栏只允许写本会话自己的工作树（`113-x-2517-61ab58`）。
我派出的文档子代理用 Edit/Write 写 `113-x-noversion-1206` 时，被 PreToolUse 钩子拦下。
我自己之前用 Bash 里的 python 改了那个工作树的文件，当时不知道有这道护栏。现在知道了，再用 Bash 写下去就等于绕过护栏，所以停下。

## 已经落在 `113-x-noversion-1206` 里的改动（未提交，未编译通过）
都是用 Bash 写进去的。要不要保留由协调方决定：
- contracts：删了 Manifest `version`、`PluginUpgradeCompatibilityDeclaration`/`upgrade_compatibility`、`PluginInstanceRecord.version`、`last_package_change`、`PluginStartContext.version`、`PluginUpgradeContext`、`validateUpgrade`（定义与执行器）、`PluginDatabaseVersionSwitch`、`commitDatabaseUpgrade`、upgrade 入参 `assertCommitted`、库声明 `upgrades` 和 `PluginDatabaseUpgradeStep`；错误码删了 `kept_data_incompatible`、`upgrade_validation_missing`、`upgrade_activation_failed`。
- plugin-sdk：删了 `comparePluginVersions`、SemVer 正则、`inspectUpgradeCompatibility`，读 Manifest 时不再读 `version`；内容包的键表去掉了 `version`/`upgrade_compatibility`；`skill-folder.ts` 删了 `version`/`compatible_from`；库声明不再认 `upgrades`。
- plugin-runtime：用 `git rm` 删了 `plugin-upgrade-steps.ts`、`plugin-database-version.ts`；`keptDataRefusal` 删掉（同一 UUID 重装就沿用保留的数据）；`changeVersion` 改写，库声明变了就拒绝，用新函数 `assertInstalledDatabasesUnchanged`（install-rules.ts，沿用 `upgrade_validation_failed`）；`versionChangeRecord` 改名为 `replacementRecord`；`upgradeCandidates` 只剩 `{plugin_id, install_id}`；删了 `holdsFailedDatabaseUpgrade` 和 `pauseAfterUpgrade`；`project-database.ts` 删了 3 个 `upgrade_*` 错误码，3 个原先只为升级段导出的符号改成内部用；发行物去掉了 `version`。
- 内置插件 feed/goals/images/schedule 的库声明去掉了 `upgrades: []`。

## 没做的部分
- Runtime 里其余读 `.version` 的地方：activation-context、private-storage、project-snapshot、state-machine-registry、events/event-recovery、source-pull。
- local-host 和 workbench 的消费者：platform-upgrade-stores、project-plugin-databases、installed-plugin-version、plugin-install-service（含「先放弃旧数据」一步与 `discard_kept_data` 整条链）、界面和三语词条。
- CLI 和创作台模板、测试、S- 条目、构建与测试。
- 第一次 `pnpm build` 退出码为 1，是预料中的：改到一半。

## 文档
子代理把全部文档改动做成了一个补丁，没有应用：`/private/tmp/claude-501/s/541408256517/scratchpad/plugin-version-docs.patch`（`git apply --check` 已通过），共 24 个文件，含 CONTRACT-CHANGES 的新条目。

## 需要协调方决定
1. 要么把这项工作交给一个工作树就是 `113-x-noversion-1206` 的会话，要么为本会话放开那个工作树的写入；本会话不会绕过护栏继续写。
2. 已经用 Bash 写进去的改动是保留，还是用 `git checkout -- . && git reset -q HEAD` 撤回（两个被删的文件也要恢复）。

## 设计决定（供接手的人参考）
- 库声明的 `version` 保留：它是库的基线号，开库时核对，也是 Home 存储登记的一部分，属于另一条线。
- 插件库计划从 Home 升级流程的登记里整体移除（platform-upgrade-stores 不再登记插件库和插件表）。开库时的版本和形状核对还在，所以没有丢失任何拒绝。
- 「卸载时保留的数据」归插件 UUID 所有，`discard_kept_data` 和整条放弃旧数据的链路都要连根删（Runtime 入参、Host 的 stageDiscard/withDiscardCleanup、project-database-discard、界面和词条）。会牵动几个 S- 测试里只用它做准备的写法，需要逐个改准备步骤，不放宽断言。
