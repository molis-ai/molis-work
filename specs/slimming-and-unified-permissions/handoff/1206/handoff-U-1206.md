# U 线交接（2026-12-06，交给 B2 线）

## 一、已推到 `batch/113-final` 的提交

**没有。** 统筹 12-06 让本线立刻停下，所以一条都没并进公共分支，全部交给核心线来并。

## 二、已推到远端的分支（都没并进 `batch/113-final`）

| 分支 | 最新提交 | 内容 | 测试状态 |
| --- | --- | --- | --- |
| `u/113-u-batch-merge` | `e4933b0b9c` | 从 `batch/113-final`（75de933038）开出，已 merge 进 #2687（`u/113-u-desktop-param`），冲突已解 | **合并后没构建、没跑测试**（构建排队时被叫停）。Goals golden 的 `golden.json` 暂时取的是 #2687 那边的版本，**必须在合并后的代码上重录**：`MOLIS_WORK_GOLDEN_RECORD=1 node scripts/run-tests.mjs tests/goals-page-golden.test.ts`，再在没设 RECORD 的情况下复核 |
| `u/113-u-desktop-param`（#2687） | `8e657063fa` | 删 `?desktop=1`（D6-01） | 合并 main 后，相关单测都过，health 与 secrets 也过；浏览器 e2e 交 CI；Rust `single_instance::blind04…` 是旧的计时偶发 |
| `u/113-u-private-hooks`（#2686） | `f53fc3ebc4` | 删 `PLUGIN_OFFERS`、`personalTaskCaptureRoute`、`PLUGIN_MANIFEST_IDS` | 在自己分支上过了；**并入时注意**：它的 `personal-tasks.ts` 加了 `desktop` 查询参数，和 #2687 冲突，要删掉 |
| `u/113-u-blind23-key-relay`（#2690） | `6acb24cf2c` | BLIND-23 快捷键 | 在自己分支上过了 |
| `u/113-u-settings-layers`（#2691） | `170af5c2c0` | 「项目设置」改名「空间配置」（建在 #2687 之上） | 在自己分支上过了 |
| `u/113-u-blind21-search`（#2701） | `68bf63a5e7` | BLIND-21 ⌘K 跨项目搜索 | 在自己分支上过了；`global-search.ts` 和 #2687 冲突，取 #2701 那边（它删了拼地址的函数） |
| `u/113-u-reload-audit`（④，没开 PR） | `eaf5571ec6` | 工作台剩余的整页重载逐处收口，只留切语言那一处（详见下面） | **没合 origin/main**（基于 ea48f96147），没跑 `pnpm health:check`；secrets 过了。24 个相关单测，以及 project-settings-navigation.e2e、runtime-plugin-http-discovery、plugin-picker-pins.e2e 都过了。**没跑**：project-settings-standalone.e2e、home-side-surfaces.e2e、context-onboarding-recovery.e2e、project-arrival.e2e |
| `u/113-u-blind27-catalog`（BLIND-27，没开 PR） | `b0c69b5157` | 组件板移出生产包（详见下面第三节） | 27 个相关单测在第一次合 main 后过了；最后一次合 main（3 个无关提交）后**没重跑**，但 boundary:check、secrets:check 在最后一次合并后都过了；浏览器 e2e 交 CI；**`pnpm health:check` 失败**，只差 platform-plugin-names 路径改名，原因见下 |

**建议并入顺序**：#2687 → #2686 → #2690 → #2691 → #2701 → ④ → BLIND-27。#2687 可以直接用 `u/113-u-batch-merge`。

**BLIND-27 的两处要统筹拍板（都是改门禁配置）**：
1. `tooling/gates/platform-plugin-names.json` 里 8 个文件挪了位置，要改成新路径，计数不变。命中的都是 `coding`、`todo`、`form` 这类普通词，不是真插件名。要改的 8 个：
   - `apps/workbench/src/` → `apps/workbench/src/board/`：`assistant-board-frame`（2）、`assistant-board-specimens`（1）、`condition-samples`（3）、`work-line-specimens`（2）。
   - `packages/design-system/src/primitives/` → `packages/design-system/src/board/`：`catalog-controls`、`catalog-language`、`catalog-presentation`、`catalog`（各 1）。
2. 组件板的翻译文件（`apps/workbench/resources/locales/catalog/*.json`，约 630 KB）还留在生产包里。挪走要改 `scripts/gates/translations.mjs` 的 `WORKBENCH_SUBPACKS`。

另外，BLIND-27 把 `primitive-catalog.ts`、`package-install-specimens.ts` 挪进了 `board/`，和 #2687、#2627 会有冲突。

## 三、还没做的事

### ④ `location.reload()` 核对
- 目标：全仓只留切换语言那一处整页重载；其余改成精准 `invalidate(target)` + `onRefresh`，或直接删掉。
- 在分支 `u/113-u-reload-audit`（`eaf5571ec6`）上，工作台已基本做完：
  - 14 处改成原地重读：设置页走新登记的事件 `molis-work:settings-reread`；另有项目列表重试、引导「再加载」、Home 插件启停与重启、项目插件重启、侧视图框重试。
  - 4 处改成用 `location.replace` 重新打开同一个地址：账号入口占位、升级等待页、侧视图「先启用」、设置回退。
  - 删掉死代码：`reloadOnClose`、`RELOAD_ON_MEMBERSHIP_IDS` / `data-reload-plugins`、只锁这两个的 DOCK-08 测试、`workbench.context-onboarding.reload` 三语词条。
  - 流程变化：在演示项目里重建或删除这个项目，会回到项目起点，删除后回到项目列表。
- **留着、待定的两处**：
  - `plugin-frame/parent.ts` 的 `refreshShell()`：它是公开插件合同，S-47 / D0124 安全断言锁着它的重载行为，要删就得改这条断言，要问用户。
  - `plugin-membership.ts` 的兜底整页重载：页面主人的启动数据出现或消失时（今天只有 Goals）、插件填不出页面、或结果和服务器对不上时，还会触发。
- 剩下的：合 main、重新构建、跑上面四个没跑的浏览器测试、跑 `pnpm health:check`。

### BLIND-21 ⌘K 跨项目直接跳转（PR #2701，见第一节是否已并入）
- 做法：搜索加 `everywhere` 范围，只给 `audience === "user"` 且 `isDirectHuman` 的本人调用，只搜已打开的分区，按调用者身份读，守 C-11。跨项目命中经 sessionStorage 交接，用 `open-record` 定位正文，不读 `contentDocument`。
- **和设计不同、要用户看的一处**：首页搜索比 BL-041 样稿多了一个范围切换（本空间 / 全部）。

### BLIND-22 父窗口 `userActivation`
- 要求先在真机复现。本机没有可自动化的 WebKit。已问统筹三选一，还没回复：用户在正式应用里手测；隔离的桌面调试版（和正式版共用同一 bundle ID 的 WebKit 存储）；或同意下载 WebKit。
- 和 BLIND-23 有关：插件可以绕过 `isTrusted`，直接往 port 上发 shortcut 消息。要堵住，得在父窗口一侧核对 activation，这属于 BLIND-22。

### BLIND-25 项目讨论并进统一对话，删 im-ui 与 continuity-admin/gateway
- 只出了样稿：`u-blind25-discussion-mockup.html` 和 `.md`（同目录）。**用户还没评审，一行代码都没写。**
- 样稿说明里列了两个待定：快捷键；卡叠里有事等你、你又正在讨论里写字时，主按钮给谁。另有问题 5：独立讨论窗口、「创建群聊 / 历史群聊」目录去留。

### BLIND-27 组件板（约 5.5K 行）移出 design-system 生产包，拆 `*-specimens.ts`
- 分支 `u/113-u-blind27-catalog`（`b0c69b5157`）上已做完：
  - design-system 的组件板挪到 `src/board/`，构建到 `dist-board/`，不在 `files` 里，不进生产包。
  - workbench 的 24 个样稿文件和 9 个组件板脚本挪到 `src/board/`；组件板的文案由 `board/board-text.ts` 登记；组件板经 `./board-parts` 读生产零件。
  - local-host 只在开发者模式下懒加载组件板，否则回 404。
  - 生产 `dist` 少了约 838 KB 的 js。
- 剩下的两处要统筹拍板，见第二节。

### ③ 设置三层（设备 / Home / 项目）＋「权限与放行」单页（D-39）
- 已做的只有 #2691：「项目设置」改名「空间配置」，「本项目」改名「本空间」。
- 页面、三层标签与下面 A–D 四处**都要等 P3a 落到公共分支**：现在 UnifiedPermissionService 只有合同（`listGrants`、`GrantSource`、`subjectLabel`），没有生产写入方，生效中的授权还在旧账本里，先做会是空页。
- 用户批准的设计：分支 `claude/batch-113-u-design-08a568` 的 `docs/design/batch-113-u/`（README.md、contract-requests.md、proto/app.js 里的 `permPage` 与 `GRANTS`）。

### 原型没画、已获批的四处样稿（③ 的一部分）
样稿：`u3-uncovered-mockup.html`，说明：`u3-uncovered-mockup.md`（同目录）。用户已批准，原话「可以（推荐）」。Artifact：https://claude.ai/artifact/Pyb4ELrJXc5Lurc5M33kFi
- A：「批准规则」并进「权限与放行」，组名「先问我的事」。第一行是开关「AI 往外发或删东西前，先问我」（`project_default_requires_person`），下面每条规则一行，行尾「撤销」。规则从 `horizontal/permissions` 的规则表读，不进 `listGrants`。
- B：审核记录放在页底链接「过去的审批」，原地展开成只读清单。
- C：390 宽时，四档范围切换改成下拉「范围：全部 ▾」；来源挪到说明行末，行尾只留一个按钮。
- D：空态是一块虚线框「还没有长期放行的事」加一句说明。哪组没有行，整组就不出现，不写「暂无」。

## 四、已经定下的口径

- **保存规则不填原因**：用户原话「去掉，不用填原因（推荐）」。原因框变可选。要改的是 `horizontal/permissions/src/rules.ts:83` 拒空原因那一处，归 P 线，由统筹转达，和 ③ 的页面一起上。
- **快捷键（BLIND-23）**：用户原话「加上（推荐）」。
  - 外壳新增三个快捷键：⌘W 关标签，⌘1～9 切标签，⌘, 开设置。都用平台修饰键：Mac 上是 ⌘，其他平台是 Ctrl。
  - 插件框只把人真按下的键（`isTrusted`）转给外壳：⌥[、⌥L、⌘W、⌘1…9、⌘,。合成事件一律不转，有拒绝用例。
- **删 `desktop` 保留名（D6-01）**：用户选 A。SDK 的 `ADDRESS_RESERVED_QUERY` 去掉 `desktop`，设置页地址的默认参数只剩 `project`，这一处由拒变放，已在 #2687 单列。桌面窗口改靠 Tauri `initialization_script` 注入的标记（`globalThis.molisWorkNativeDesktop` 与 `<html data-native-desktop>`）认出自己。
- **「权限与放行」**：选 A，等 P3，#2691 先走。
- **ⓘ 本机不能跑的**：浏览器 e2e 需要 `MOLIS_WORK_TEST_CHROME`，本机没有，交 CI。#2687 改了合同与 SDK（共享核心），最后整体测时要跑全量。
