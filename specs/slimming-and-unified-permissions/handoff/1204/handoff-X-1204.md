## 交接（X 线，12-04）

**X-3：#2627（草稿），分支 `x/113-x3-packages`，头 `972f55b7c3`**
- 做完五项：外装包带角色说明（`prompts/<id>.md`）、BL-626 与 BL-code-package-terminal 结清、local_access 安装同意（只记一次长期允许，关掉的保持关闭）、安装单逐个列联网地址与带账号访问的地址、地址多时行内收起（一格最多三行，「另外 N 个地址」锚在该行下弹出完整清单，安装单高度不变、一屏不滚动；「会在你电脑上运行程序」仍单独一行）。
- 已合 main `4c58b95f8a`：S-84/S-105 表行按 #2497 的 CI 列逐格合并；`pnpm merge:regenerate` 重生 API 快照；`pnpm build`、`pnpm health:check` 通过（公开 API：`PLUGIN_PACKAGE_FILES.prompts`、SDK `readPackagedPrompts`/`agentPromptPath`/`PackagedPrompts`）。
- 远端 `wip/113-x3-packages-uncommitted-1204` 已作废：那 4 个文件是地址收起的改动，已在 `36497282b8` 提交，不必再 apply。
- 合 main 前已验：install-sheet-board.e2e、security-invariants-package-install-sheet、presentation-forms.e2e、home-pages-security.e2e 全绿；plugin-install / sandbox-agent-bodies / plugin-trust-http 在更早的头上绿。
- **没验证**：合 main 后的头上五个定向文件没跑完（应用户指令停下）；`pnpm visual:compare`（改了 design-system 组件板规则）没跑；完整测试未起。
- 截图（三语 × 深浅 × 宽窄，含十三个地址与展开清单）：笔记目录 `x3-install-sheet-shots/`（只在旧机器）；新机器跑 `MOLIS_WORK_SAVE_SCREENSHOTS=1 node scripts/run-tests.mjs tests/install-sheet-board.e2e.test.ts` 重拍到 `.impeccable/qa/review/install-sheet-board/`。
- PR 正文已列由拒变放与 S- 用例改动（S-103 删 BL910-02 等）；统筹审界面后转正。

**E（信任文案，未开工，另成一段）**——方案已获统筹认可，裁定：
- 来源只分三种、由平台判定：「你在这台电脑上做的」「Molis Work 自带」（只认随应用自带的清单）「从安装包装的」；作者名写成次要位置的「包里写的作者：X」，不做标记或徽章，重名或含「Molis」也不升级显示。现在改文案，`publisher`/`key_id`/`signed_here` 字段随去签名一刀删。
- 白话权限名表从 `package-install-card.ts` 的 `words()` 提到 `apps/workbench`，设置页安装预览与已装详情共用；自定义权限标题「插件自己的权限」，用途前加「它说：」。
- 安装说明改为「选一个插件包。选好后先给你看它能做什么，你同意了才会安装。」；删「官方签名还没有提供…」「签名者 {id}」；帮助、能力包、装回旧版的「签名」话改白话。
- 要改的位置：`apps/workbench/src/settings-plugins.ts:33/102/245/258/306`、`package-install-card.ts:188`、`unavailable-plugin-stage.ts:62`、`browser/kit/files.ts:25`。做完出三语双主题截图给统筹审，再开 PR。
- 「安装号去签名」（删 `signature_invalid`、`publisher.key_id`、`signed_here` 与词条）等 #2614 合入后再做。

**#2517：分支 `x/113-t-work-terminal`，头 `9a3e3c1560`（已推，无未提交改动）**
- D0209 已修（垃圾桶焦点退路改到「目标要求」，`dialogs.ts`、`event-document.ts:176`），本机 14 个 goals-*.e2e 全绿；详情见笔记 `x-2517-d0209-fix-1204.md`。
- 现与 main 冲突（DIRTY）：下一任合 main、`pnpm merge:regenerate`、重跑 goals-*.e2e，再请统筹起整轮。
- QEA-113 删的三行，统筹有条件认可：要在 #2517 正文写证据。被删入口：Frame 头部「打开工作区」按钮 `data-frame-goal-work`（`plugins/native/goals/src/page/` frame-stage，diff 中删除）及其处理（`打开工作区 on a Goal's frame asks for its work area`）。**未查完**：页内仍有把 `[data-document-pane]` 设为可见的代码——`browser/work-frame.ts:32`、`browser/page-hooks.ts:193`、`:366`、`:378`。下一步逐个查它们在 Frame 换掉文档窗格之后是否可由页内操作触达；任一可触达，就保留那三行并改走那条路径。
