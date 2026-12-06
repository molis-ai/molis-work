# 113 U1 动态目录 #2644 评审修正报告 · Codex

分支 `u/113-u1-dir-1205`，基线 `adc561c9c2`。三项修正已写入当前工作树。工作台类型检查和 10 项定向检查通过。合入前还有一个旧测试的两条期望需要同步。

## 逐项改动

| 项目 | 行为 | 文件与行号 |
| --- | --- | --- |
| 打开视图 | 目录和宿主共用 `openingView(views)`，按 Manifest 声明顺序取第一个 `stage`，没有舞台时取第一个 `navigator`。宿主继续导出 `stageOpeningView(manifest)`。已检查目录模块的本地导入链，新增依赖方向是宿主舞台到目录。 | [apps/workbench/src/plugin-directory.ts:130](</Users/yijun/code/molis-work/.claude/worktrees/113-u1-1205/apps/workbench/src/plugin-directory.ts:130>)、[apps/workbench/src/declared-stages.ts:17](</Users/yijun/code/molis-work/.claude/worktrees/113-u1-1205/apps/workbench/src/declared-stages.ts:17>) |
| 页签图标 | 依次取打开视图的已登记图标、第一个导航视图的已登记图标、`package`。取导航图标时，`opening_view` 仍指向原先选中的舞台。 | [apps/workbench/src/plugin-directory.ts:146](</Users/yijun/code/molis-work/.claude/worktrees/113-u1-1205/apps/workbench/src/plugin-directory.ts:146>) |
| 图标回归 | 随应用提供的插件按实际视图声明核对页签图标，继续检查图标重复和 AI 专用图标。外装插件夹具单独覆盖舞台缺图标、舞台自带图标、首个导航缺图标但后续导航有图标三种情况。 | [tests/plugin-directory.test.ts:470](</Users/yijun/code/molis-work/.claude/worktrees/113-u1-1205/tests/plugin-directory.test.ts:470>)、[tests/plugin-directory.test.ts:484](</Users/yijun/code/molis-work/.claude/worktrees/113-u1-1205/tests/plugin-directory.test.ts:484>) |
| 作者手册 | 在英文「Icons and views」中写明打开顺序、图标回落顺序、导航图标在插件切换列表中的用途，以及 CLI 的构建期提示。 | [skills/molis-plugin-dev/ui.md:64](</Users/yijun/code/molis-work/.claude/worktrees/113-u1-1205/skills/molis-plugin-dev/ui.md:64>)、[skills/molis-plugin-dev/ui.md:66](</Users/yijun/code/molis-work/.claude/worktrees/113-u1-1205/skills/molis-plugin-dev/ui.md:66>) |

## 验证结果

- 使用 Node `v24.15.0` 和 pnpm `11.9.0`。`pnpm --filter @molis-ai/molis-work-app-workbench exec tsc -p tsconfig.json --noEmit` 与 `git diff --check` 均通过。`pnpm api:update` 成功，写入 0 个、移除 0 个快照。
- 修正前，目录测试在内置插件和外装插件夹具上均复现了错误的 `package`。修正后，通过 Node 在内存中加载本次修改的两个源码模块，其余依赖使用工作树已有产物。运行 `plugin-directory`、`plugin-catalog-registry`、`declared-stages` 中的定向用例，10 项全部通过。正式构建和浏览器回归由统筹执行。
- 用当前目录读取随应用提供的 Manifest，确认 `coding` 仍打开 `conversation`，页签显示 `code`。`goals` 打开 `stage`，显示 `target`。`issues` 打开 `issues`，显示 `circle-alert`。另用外装插件依次验证舞台图标缺省和舞台图标未知，两次均打开 `reader`，并从导航取到 `library`。

## 合入前需同步的旧断言

`BL-912 U1` 的夹具已声明导航图标 `library`，仍分别为图标缺省和图标未知的舞台断言 `package`。在修改后的源码上单独运行这个用例，第一条实际得到 `library`，测试停在第 66 行。两种输入的投影均已单独核对，按本次规则，两条断言的期望都应为 `nav.icon`。该文件在本次可改清单外，已保留原文交统筹处理。[tests/home-plugin-stage-pages.test.ts:66](</Users/yijun/code/molis-work/.claude/worktrees/113-u1-1205/tests/home-plugin-stage-pages.test.ts:66>)、[tests/home-plugin-stage-pages.test.ts:67](</Users/yijun/code/molis-work/.claude/worktrees/113-u1-1205/tests/home-plugin-stage-pages.test.ts:67>)

## 统筹构建后运行的测试

在本工作树执行。浏览器用例沿用仓库的隔离 Home 和测试浏览器。

```sh
export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH
pnpm build
node scripts/run-tests.mjs \
  tests/plugin-directory.test.ts \
  tests/declared-stages.test.ts \
  tests/plugin-catalog-registry.test.ts \
  tests/home-plugin-stage-pages.test.ts \
  tests/tab-workspace-view.test.ts \
  tests/soft-workbench-refinement.test.ts \
  tests/immersive-workbench.e2e.test.ts
```

## 存疑与边界

- 实测构建期 CLI 对 `book` 返回 `valid: true`、退出码 0。只把图标换为 `unregistered-book`，同一份输入返回 `valid: false`、`plugin.declaration_invalid`、退出码 1。手册用 *flags* 描述提示。若产品要求未知图标仅产生非阻塞告警，需由 SDK/CLI 负责方处理。[packages/plugin-sdk/src/view-placement-declarations.ts:39](</Users/yijun/code/molis-work/.claude/worktrees/113-u1-1205/packages/plugin-sdk/src/view-placement-declarations.ts:39>)、[tooling/plugin-cli/src/cli.ts:173](</Users/yijun/code/molis-work/.claude/worktrees/113-u1-1205/tooling/plugin-cli/src/cli.ts:173>)
- 目录会先剔除标题或标识无效的视图，宿主直接读取原始 Manifest。这类格式有误的 Manifest 在两处可能产生不同的打开视图，这是评审已记录的边界。[apps/workbench/src/plugin-directory.ts:22](</Users/yijun/code/molis-work/.claude/worktrees/113-u1-1205/apps/workbench/src/plugin-directory.ts:22>)、[apps/workbench/src/declared-stages.ts:17](</Users/yijun/code/molis-work/.claude/worktrees/113-u1-1205/apps/workbench/src/declared-stages.ts:17>)
