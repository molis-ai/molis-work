# 第 113 批 U4 收尾 · u4fix2

2026-12-05 · 修复负责人 Codex · 构建、提交与集成复核负责人 U 线统筹。工作树 `113-agy-u4-1205`，起点 `4504480564`。下列代码位置均以仓库根为起点，标注“旧”的行号属于该提交。

三处原红项均已修复。CPK-03 是产品回归，RAC-138 和健康门禁各暴露一处测试缺陷。7 份测试逐文件实跑，共 64 例，63 例通过，1 例受当前 macOS 沙箱限制。宿主类型检查和健康门禁通过。

## 1. CPK-03 全局目录误报个人空间技能停用

**定性为产品回归。** 个人空间成员由 `apps/local-host/src/project-plugin-enablement.ts:75` 统一判定。`apps/local-host/src/scope-installations.ts:142` 取回成员结果，`:147` 结合停用和实际运行情况算出展示状态 `kitEnabled`，`:174` 将它交给目录。包头和提示词已分别在 `apps/local-host/src/kit-actions.ts:108`、`apps/local-host/src/agent-definitions/kit-report.ts:99` 使用这个结果。漏接发生在旧 `apps/local-host/src/agent-definitions/skill-catalog-host.ts:82`。技能目录再次要求 Home 安装行必须为 `running`。普通分区插件这行可以仍是 `installed`，因此 Todo 已在个人空间启用，两项技能仍被标为 `plugin_disabled`，整包随之显示需要处理。

`apps/local-host/src/agent-definitions/skill-catalog.ts:170` 在用户浏览目录时选择展示状态，能力包的技能报告在 `:254` 复用同一份列表。`apps/local-host/src/agent-definitions/skill-catalog-host.ts:80` 直接取 `kitEnabled`。执行轮、读正文和资源仍核对安装运行状态。成员判断沿用原入口，不按插件名、来源或数据库类型分支。

原构建复现了 `todo-organize`、`todo-advance` 两条误报。修改后，同一条公开动作链验证了默认启用的 Schedule、加入个人空间的 Todo、以及按 UUID 加入的第三方安装包。停用、恢复、移除后目录即时反映变化，另一项目的 Todo 仍可用。`tests/kit-catalog.test.ts:170` 保留原包状态断言，并对照两项技能的目录结果和包内结果。`:179` 验证 Home 普通技能正文仍返回原拒绝原因。`:187` 验证原先仅在项目内可见的安装包加入个人空间后，包与技能一同可见。[修复前](/private/tmp/claude-501/s/014332130738/scratchpad/codex/u4fix2-verify/personal-before.log) · [修复后](/private/tmp/claude-501/s/014332130738/scratchpad/codex/u4fix2-verify/personal-after-final.log)

## 2. RAC-138 把提示词登记引用误报为死词条

**定性为测试缺陷。** 在 `plugins/native/issues/src/prompts.ts:10`、`:11`，两处使用位置已显式引用 `issues.agent-prompt.issues-name.used-by-1` 和 `-2`。旧 `tests/issues-client-bundle.test.ts:24` 只为每条提示词计入标题和用途，漏掉了 `used_by`。

`tests/fixtures/page-text.ts:49` 从登记对象读取使用位置的键和参数中的嵌套词条引用。`tests/issues-client-bundle.test.ts:15` 将实际登记引用纳入取证并校验各语言。`:59`、`:60` 的双向断言均保留。Todo 的 RAC-130 在 `tests/todo-plugin.test.ts:69` 也校验自己的提示词登记。其余插件 owner 测试中未找到另一条等价的整包未引用词条断言。

反向实测在临时副本的中、英、日词包各加同一个无引用键 `issues.agent-prompt.issues-name.unused-probe`。原测试在 `every defined key is asked for` 处失败，差集只有这个键。正式词包运行时 2/2 通过。[负向实测](/private/tmp/claude-501/s/014332130738/scratchpad/codex/u4fix2-verify/mutation.log)

## 3. 健康门禁发现两处新增的包内导入

**定性为测试缺陷。** 旧 `tests/agent-definitions.test.ts:25`、`:26` 直接导入宿主的 `display-words.js` 和 `ui-text-provider.js`，把该文件的包内导入从 5 增至 7。现在 CPK-13 在 `tests/agent-definitions.test.ts:482` 经公开登记入口取置物架声明，在 `:493` 经设置页真实的提示词查询端点检查三语显示，在 `:511` 验证登记副本失去语言读取器后的回退。所用宿主出口已存在于 `apps/local-host/src/index.ts:82`、`:169`、`:338`、`:477`。该文件回到 5 处，健康门禁以 `origin/main` 的合并基点 `2369816e` 比对通过。[健康门禁日志](/private/tmp/claude-501/s/014332130738/scratchpad/codex/u4fix2-verify/health-reviewed.log)

## 实跑与统筹复核清单

各文件独立运行。统筹可在正常构建后将表中路径逐个传给 `node scripts/run-tests.mjs`，优先复核技能运行测试中的真实扩展启动。

| 测试文件 | 结果 | 关键覆盖 |
| --- | --- | --- |
| `tests/kit-catalog.test.ts` | [11/11](/private/tmp/claude-501/s/014332130738/scratchpad/codex/u4fix2-verify/kit-catalog-final.log) | 全局/项目范围、两种内置存储类型、安装包、技能展示及正文权限 |
| `tests/issues-client-bundle.test.ts` | [2/2](/private/tmp/claude-501/s/014332130738/scratchpad/codex/u4fix2-verify/issues-client-bundle-final.log) | 实际登记引用、每个定义的键都有使用方 |
| `tests/todo-plugin.test.ts` | [11/11](/private/tmp/claude-501/s/014332130738/scratchpad/codex/u4fix2-verify/todo-plugin-final.log) | Todo 的登记词条与原有插件用例 |
| `tests/capabilities-page.test.ts` | [2/2](/private/tmp/claude-501/s/014332130738/scratchpad/codex/u4fix2-verify/capabilities-page-in-process.log) | 真实宿主能力库和多语显示 |
| `tests/agent-definitions.test.ts` | [14/14](/private/tmp/claude-501/s/014332130738/scratchpad/codex/u4fix2-verify/agent-definitions-final.log) | 置物架三语的实际查询与回退 |
| `tests/skill-catalog-runtime.test.ts` | [6/7](/private/tmp/claude-501/s/014332130738/scratchpad/codex/u4fix2-verify/skill-catalog-runtime-final.log) | 真实第三方扩展启动受限，见下文 |
| `tests/security-invariants-kit-catalog.test.ts` | [17/17](/private/tmp/claude-501/s/014332130738/scratchpad/codex/u4fix2-verify/security-invariants-kit-catalog-final.log) | 原安全断言逐项通过 |

`pnpm --filter @molis-ai/molis-work-app-local-host exec tsc -p tsconfig.json --noEmit`、`pnpm health:check --base origin/main`、`git diff --check` 均通过。[类型检查日志](/private/tmp/claude-501/s/014332130738/scratchpad/codex/u4fix2-verify/type-health.log)

**验证环境与存疑。** 标准入口在加载测试前会绑定临时回环端口，当前沙箱返回 `listen EPERM`（`scripts/ci-linux-probe/run.mjs:26`）。逐文件复核使用 Node 24.15.0、独立临时 Home 和原测试。以统筹构建产物为底，两份改动的宿主模块从当前源码载入。需要 HTTP 的夹具通过进程内字节流运行 Node HTTP 请求与真实路由。实际 TCP 监听待统筹环境复核。[标准入口日志](/private/tmp/claude-501/s/014332130738/scratchpad/codex/u4fix2-verify/issues-runner.log)

`BL-skill-settings-installed-plugin-scenes` 在 `tests/skill-catalog-runtime.test.ts:226` 确认安装时收到 500。扩展子进程报 `sandbox-exec: sandbox_apply: Operation not permitted`，尚未执行场景断言。用统筹留下的原构建在当前沙箱复跑同一例，安装阶段得到相同错误。统筹此前在可启动扩展的环境中实跑该文件为 7/7。[本轮错误](/private/tmp/claude-501/s/014332130738/scratchpad/codex/u4fix2-verify/skill-catalog-runtime-final.log) · [原构建对照](/private/tmp/claude-501/s/014332130738/scratchpad/codex/u4fix2-verify/skill-catalog-runtime-baseline.log) · [统筹上轮实跑](/private/tmp/claude-501/s/014332130738/scratchpad/codex/u4fix-tests/t-skill-catalog-runtime.log)

**由拒变放清单为 0 项。** 本轮纠正了已启用插件在目录里的显示。同一安装行上的正文读取仍按原条件返回 `plugin_disabled`。
