# C 线：W1-c（M-ID，plugin_uuid）要动的 G 线门禁文件（提前告知）

2026-11-30，C 线按 #2394 头（826fb31bf1）加 G1 头（9f7ab2bffe）实测。设计依据：`contract-identity-design.md` 第 2.1 节、第 3 节第 1～2 行、第 4 节 W1-c 行。

## 一、要删或要改的门禁文件（G 线的）

| 文件 | 现在做什么 | W1-c 里要怎样 |
| --- | --- | --- |
| `scripts/gates/plugin-name-exceptions.mjs` | `PLUGIN_NAME_EXCEPTION_KINDS` 里有 `batch-109`，全表没有一行用它 | **删**这个类别和文件头注释里那一条说明；`scripts/gates/README.md` 里提到它的一处同删。没有门禁自测引用它 |
| `tooling/gates/plugin-name-exceptions.json` | 171 行；其中 8 行 `deferred` 是第 109 批留下的 Git、Diff、Coding 共用代码 | 见第二节。另外：W1-c 把 `io.molis.work.<名字>` 换成 UUID 后，凡是因为这个字面量被计数的文件，计数都会掉，对应行的 `count` 要按实测改小、掉到 0 的行要删（门禁本身就这样要求，跑一遍就能列出） |
| `scripts/gates/source-counts.mjs` 第 306 行 | 第一条模式数 `io.molis.work.<插件名>` | 换完之后源码里不再有这种写法，这条永远数 0。**建议**换成「数内置登记里的 UUID 字面量」，因为平台源码按 UUID 点名插件和按名字点名是同一种耦合。这是门禁口径的改动，由 G 线定 |
| `tests/health-gates-source-counts.test.ts` 第 81～91、154 行 | 用 `io.molis.work.goals`、`io.molis.work.demo` 测上面那条模式 | 随上一行改：改口径就改用例；不改口径就保持原样 |
| `scripts/check-package-boundaries.mjs` 第 265～281 行 | 要求官方集成的 `plugin_id` 以 `io.molis.work.integration.` 开头；第 281 行把 `plugin_id` 列进安装身份 | 改成：`plugin_uuid` 是合法 UUID，并且就是内置登记给这个集成的那一个。第 328、372 行报错文字里的 `<plugin_id>` 改成 `<plugin_uuid>` |
| `tests/package-boundary-must-contain.test.mjs` 第 177 行 | 在 github 集成源码里找 `"io.molis.work.integration.github"` | 改成找 github 集成的固定 UUID |
| `scripts/gates/translations.mjs` 第 417、444、457、515、518、528 行 | 按 Manifest 的 `plugin_id` 找语言文件的主人 | 改读 `plugin_uuid`；各插件 `locales/*.json` 里的 `"owner"` 跟着换成 UUID（这部分是 C 的替换） |

**不受影响**（`project_plugin_id` 短名要到 X 波 3 才删，W1-c 不碰）：
- `scripts/gates/plugin-styles.mjs`（第 222 行要求 `project_plugin_id` 以小写字母开头）；
- `scripts/gates/artifacts-platform-ui.mjs`；
- `scripts/gates/page-assets-measure.mjs`。

`artifacts-platform-ui.mjs` 第 8 行的 `io.molis.work.native.artifacts.browser.v1` 是界面槽位名，不是插件身份，不换。

## 二、8 行 `deferred`：换 UUID 消不掉，需要决定

这 8 个文件被计数，不是因为写了 `io.molis.work.*`。计数来自下面几类，W1-c 换 UUID 后计数不变：
- **语言键：** `"diff.…"`、`"coding.…"`（`workspace-artifacts.ts`、`browser.ts`、`diff-view.ts`、`unified-diff.ts`）；
- **DOM 属性：** `data-diff-*`、`data-coding-*`（`browser.ts`、`diff-view.ts`、design-system 的 `diff-view.ts`）；
- **文件名：** `coding-companions.ts`、`coding-basics.ts`（两个）。

两种做法：
- **A（建议，放进 W1-c）：** 把这些共用代码改成中性名字，例如：
  - 语言键改到 SDK 自己的命名空间（`sdk.diff-view.…`）；
  - `data-coding-*` 改成 `data-code-*`；
  - 两个 `coding-basics.ts` 改成 `code-basics.ts`，`coding-companions.ts` 改成 `code-companions.ts`。
  
  改完 8 行计数归零，行一起删。属于改名，不改行为。
- **B：** W1-c 不碰。8 行改成 `same-word` 或留到后续批次。

## 三、W1-c 里 C 线自己那一半（概要）

- **对照表：**
  - 每个内置插件，以及固定的 4 个官方集成（catalog、github、gmail、rss），各铸造一个固定 UUID，写死；
  - catalog 按连接器号合成的 `io.molis.work.integration.${connectorId}`（42 个提供方）也要有固定值。建议用 UUIDv5（固定命名空间加连接器号），这样新增提供方不用再改表。
- **替换只按带引号边界的精确匹配：** `(["'\`])io\.molis\.work\.goals\1`。不按前缀替换，因为 `check-package-boundaries.mjs` 第 1119 行那份退役动作号名单、类型名和语言键里，都有同样的前缀。
- **规模：** `plugin_id` 1974 个文件、8917 处，要按类型改名，不能盲目替换；`calling_plugin_id` 31 个文件。
- **事件位置：** `plugin_event_cursors` 的主键去掉 `subscriber_install_id`、`subscriber_generation`，改成 `(project_id, subscriber_plugin_uuid, source_plugin_uuid, event_type_id, type_version)`。换 Home 后位置接着用，不再留下孤儿行（`BL-cross-home-event-positions`）。进程内按 `lifecycle.generation` 拦迟到投递的逻辑保留。
