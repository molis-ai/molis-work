# PR #2641 分屏光标落点修复

提交 `dfacc3123f0177f6914d1474c586f78ffdc0b110` 的父提交是 `65abb96c614290d2fc88e96c152a4b4b752b4025`。Git 拒绝在原工作树创建 `index.lock`。已在另一个从父提交起步的干净检出导入交付 bundle，实际执行快进并核对最终树。S-30 浏览器用例与 `origin/main` 的 Git blob 相同，均为 `fde11cc29b5203af2278fa03576ca34df8f8733e`。

## 故障与修复

run 47594019374 在第一次悬停之前就失败了。编辑器已有焦点，浏览器光标在段首，分屏收到零条落点。run 47582624442 使用原来的 DOM Range 放光标，最终停在段末，只报过锚点 9。

对照 `origin/main`，本 PR 的落点输入校验、片段和草稿长度修改处理的是已经报到宿主的数据。工具栏完整显示修改发生在候选动作排版阶段。分屏桥接和 Pages 的光标上报路径在此次修复前和 main 相同。现有日志无法判定究竟是哪项改动让这个时序在 CI 上出现。

锁定的 ProseMirror 1.42.4 在聚焦后有一个恢复选区的回调。浏览器已将光标移到第三个字后、选区变更通知还没送到时，旧回调会用编辑器里保存的旧位置覆盖它。另一方面，光标仍在原处时，获得焦点可能没有编辑事务，Pages 原先就没有机会发出新落点。

修复在原有回调中先让编辑器读取待处理的浏览器选区，仍需要恢复时才写回。Pages 编辑区获得焦点时也会重新报告当前已保存文档的落点。用例的等待和断言都与 main 相同。

## 同一事件顺序的离线对照

复现用仓库里的 Pages 文档模型、落点实现和真实 ProseMirror 编辑器，控制 DOM 选区与事件先后。中文「先完成」之后的 DOM 偏移是 3，对应 ProseMirror 锚点 4。

| 最初光标与通知顺序 | 修前最终状态 | 修后最终状态 |
| --- | --- | --- |
| 先点段首，聚焦回调先到 | 停在段首，无新落点 | 原生偏移 3，报告锚点 4 |
| 先点段末，聚焦回调先到 | 停在段末，最后报告锚点 9 | 原生偏移 3，报告锚点 4 |
| 选区变更通知先到 | 原生偏移 3，报告锚点 4 | 原生偏移 3，报告锚点 4 |

在这三组场景中，切走再回来都能重新报出锚点 4。向 Pages 发出闪烁请求，它会取位置 4 的坐标并画一条线，重复请求合并，消退后可再闪一次。编辑器正文保持原样，减少动态效果和未保存文档也都遵从原有行为。探针为布局提供了坐标；真实鼠标悬停、跨 iframe 路由和画面效果仍须浏览器复验。

## 工程与回归

Node 24.15.0、pnpm 11.9.0。全仓 71 个包构建通过，补丁放到 Pages 包目录后按最终提交再次构建通过。`pnpm api:update` 写入 0 份快照。`pnpm health:check --base origin/main` 通过，基线 `decb32d4`。`pnpm typecheck:tests:check --base origin/main` 通过，既有诊断 3,379 条，本次增量为 0。

全新 `pnpm install --frozen-lockfile --offline` 在沙箱内仍尝试向 npm 注册表核对锁文件，因无法读取元数据退出。构建用了工作树已安装的同版本依赖。pnpm 从离线包缓存应用交付补丁所得的 TypeScript、ESM 和 CommonJS 三份文件，与构建时使用的文件逐字相同，也在最终 Pages 浏览器产物中确认了修正后的回调。

下列文件经机器重任务槽逐个执行，各用独立测试 Home，共 224 项通过。标准分发脚本会先申请回环端口，沙箱拒绝，所以离线文件直接调用同一 Node 测试入口。三个包含 HTTP 场景的文件使用进程内请求与响应，保留生产处理器和原断言。

| 测试文件 | 通过项数 | 执行方式 |
| --- | ---: | --- |
| `contextual-landing.test.ts` | 7 | 直接执行 |
| `context-toolbar.test.ts` | 4 | 直接执行 |
| `contextual-destinations.test.ts` | 20 | 直接执行 |
| `contextual-judgment-cut.test.ts` | 5 | 直接执行 |
| `security-invariants-pane-messages.test.ts` | 14 | 直接执行 |
| `dom-events-contract.test.ts` | 35 | 直接执行 |
| `pages-landing-actions.test.ts` | 4 | 其中的 HTTP 用例经内存传输 |
| `contextual-draft.test.ts` | 16 | 其中的 HTTP 用例经内存传输 |
| `contextual-interaction.test.ts` | 48 | 其中的 HTTP 用例经内存传输 |
| `contextual-fragment-offers.test.ts` | 11 | 直接执行 |
| `contextual-dock-parity.test.ts` | 1 | 直接执行 |
| `workbench-context-whole-characters.test.ts` | 49 | 直接执行 |
| `pages-client-bundle.test.ts` | 3 | 直接执行 |
| `pages-input-rules.test.ts` | 7 | 直接执行 |

另跑 `pages-landing-late-authority.test.ts` 时，真实监听报 `listen EPERM 127.0.0.1`，随后 Node 在 `InternalCallbackScope::Close` 原生中止。该文件验证真实连接断开后的撤权，三种业务场景在本机均未验证。

## 统筹复跑

在目标工作树的根目录运行。两份测试文件分别执行。

```sh
set -e
export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH
notes_dir='/Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f'
git fetch "$notes_dir/l1-pane-landing-1205.bundle" refs/heads/l1-pane-landing-1205
git merge --ff-only FETCH_HEAD
pnpm install --frozen-lockfile --offline
pnpm build
node scripts/run-tests.mjs tests/context-landing-flash-panes.e2e.test.ts
node scripts/run-tests.mjs tests/pages-landing-late-authority.test.ts
```

要复核离线时序，在同一工作树构建后运行随附的探针。

```sh
for scenario in --click-start --click-end --early-selection; do
  node --disable-warning=ExperimentalWarning "$notes_dir/l1-pane-landing-1205-probe.mjs" "$scenario" --expect-fixed || exit 1
done
```
