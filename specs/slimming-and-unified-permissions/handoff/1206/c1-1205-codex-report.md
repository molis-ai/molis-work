# 第 113 批 C1 刷新合同交接 · 执行写手 Codex

C1 合同、解析、SDK 导出和文档已写入 `c/113-c1-refresh-contracts` 工作树，基线为 `6c88b6ca62`，尚未提交。包边界检查和三项 TypeScript 检查通过，8 份 API 快照已生成。单独验证 C1 时，DOM 门禁还缺 X1 的真实收发代码。两条单测命令都被沙箱拦在用例启动前。

## 改动文件与职责

| 组 | 文件 | 长期形状 |
| --- | --- | --- |
| 1 · 刷新与分页 | `packages/contracts/src/platform/refresh.ts` | 刷新动作和视图共用触发原因。目标只含主题、对象、修订号和诊断理由，插件及分区身份来自调用上下文。游标可缺省或为 `null`，页可给出 `total`。 |
| 2 · Manifest 与宿主接口 | `packages/contracts/src/platform/` 下的 `ui-views.ts`、`plugin-overview.ts`、`search-sources.ts`、`plugin-manifest.ts`、`actions.ts`、`plugin-host-services.ts`、`ui.ts`、`dom-events.ts`、新增 `shell-events.ts`，以及 `packages/contracts/package.json` | 视图、首页、搜索源、总览、主线和徽标可各自声明刷新。命令成功后缺省按 `["self"]` 失效，显式 `[]` 取代 `view_changed: false`。服务端保留无参调用，前端新增可选 `onRefresh` 和 `invalidate`。外壳有失效、attention、目录和断线恢复四类帧。 |
| 3 · Manifest 解析 | `packages/plugin-sdk/src/` 下的 `manifest.ts`、新增 `manifest-refresh.ts`、`partition-declarations.ts`、`package-manifest.ts` | 运行时和 CLI 共用 SDK 解析入口。新增字段按类型和必填项读取，`interval_ms` 只夹到 `2^31−1`。包校验继续取得作者原文，定时器处理不会改写验签输入。 |
| 4 · 作者 SDK | `packages/plugin-sdk/src/index.ts` | 9 个刷新、失效和分页类型从公开 contracts 子路径直接导出。`ShellEventFrame` 由宿主和外壳从 contracts 的 `/platform/shell-events` 使用。 |

`reset` 的合同限定为只向可见且注册了 `onRefresh` 的面送 `trigger: "invalidated"`，省略 target。聚合面将有修订号的切片标脏，下次打开核对。`directory` 用于启用或停用插件后原地更新目录。这些约定由 X1/U 接线。

同步修改了 `specs/slimming-and-unified-permissions/spec.md` 的刷新合同、S01/S15 和对应验收文字，`docs/system/CONTRACT-CHANGES.md` 第 8 节，以及 `skills/molis-plugin-dev/elements.md` 的刷新段和关联条目。新增测试为 `tests/plugin-refresh-contract.test.ts`。8 份生成文件位于 `tooling/gates/api/` 下，覆盖 contracts 的 `actions`、`dom-events`、`plugin`、`refresh`、`shell-events`、`ui`，SDK 的 `index` 和 Goals 的 `contract`。Goals 快照来自公共动作类型推导，插件源码改动为零。

## 清理、由拒变放与用例

- 删除的运行期常量、Schema 上限、既有测试断言均为零。旧合同的位置按基线行号计。`packages/contracts/src/platform/refresh.ts:14` 移除必填 `mode`，第 27、28 行的 `scope/view_id` 由 `topics` 取代，第 31 行的旧触发枚举并入 `RefreshTrigger`，第 40 行解除输出主题对 `self` 的排除。旧合同没有 `freshMs` 字段。新合同没有总览窗口天数字段，S 线负责一并处理旧 90 天常量、消费者及断言（`packages/contracts/src/platform/plugin-overview.ts:27`、`tests/partition-platform-services.test.ts:216`）。
- C1 实际放行 `overview_projection.refresh` 这个此前被未知字段校验拒绝的键（`packages/plugin-sdk/src/partition-declarations.ts:43`）。无接收面时 `services.ui.invalidate` 静默结束、停用后按 C-09 拒绝，已写入服务合同。旧宿主的无视图拒绝位于 `packages/ui-host/src/plugin-client.ts:57`，由 X1 改。既有 `S-` 用例改动为零。
- 新用例均在 `tests/plugin-refresh-contract.test.ts`。第 10 行用 TypeScript 证明失效目标不能声明 `plugin_uuid` 或 `partition_id`。第 24 行覆盖六处挂点及搜索动作元数据。第 44 行覆盖溢出夹紧、0、1、上限本身、同组来源和作者原文。第 64 行区分缺省与显式空列表。第 74 行覆盖一个无效刷新选项旁的有效来源数据。第 85 行覆盖代码包验签读取原始间隔。

## 实际验证

以下命令均使用 Node `v24.15.0`、pnpm `11.9.0`。

| 验证 | 结果 |
| --- | --- |
| `pnpm api:update` | 生成 8 份快照，删除 0 份。`node scripts/gates/api-snapshot.mjs` 复核通过，129 份快照与源码一致。 |
| `pnpm boundary:check` | 通过，71 个包，边界错误 0。 |
| `pnpm --filter @molis-ai/molis-work-contracts exec tsc -p tsconfig.json --noEmit` | 通过。 |
| `pnpm --filter @molis-ai/molis-work-plugin-sdk exec tsc -p tsconfig.json --noEmit` | 通过。 |
| `pnpm exec tsc --noEmit --strict --skipLibCheck --target ES2022 --module NodeNext --types node tests/plugin-refresh-contract.test.ts` | 通过，含上述两个身份键的类型约束。 |
| `git diff --check` | 通过。 |
| `node scripts/gates/dom-events.mjs` | 退出 1。唯一报错是 `"molis-work:view-refresh" is registered but no source dispatches or listens to it`。登记在 `packages/contracts/src/platform/dom-events.ts:406`，规则在 `scripts/gates/dom-events.mjs:320`。 |

沙箱拦下的两条命令原文如下。

```sh
export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH
node scripts/run-tests.mjs tests/plugin-refresh-contract.test.ts

export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH
node scripts/run-tests.mjs tests/plugin-task-subjects.test.ts
```

两条均报 `listen EPERM: operation not permitted 127.0.0.1`。运行器在启动测试子进程前申请本地端口（`scripts/run-tests.mjs:180`、`scripts/ci-linux-probe/run.mjs:26`），业务断言尚未执行。

## 统筹接手

`node scripts/affected-tests.mjs --json` 将本次变更归入共享核心，完整回归交统筹的 CI。从其结果选出的定向文件如下，每个文件可单独交给 `node scripts/run-tests.mjs`。

| 覆盖面 | 测试文件 |
| --- | --- |
| 刷新合同、既有 Manifest、搜索与总览 | `tests/plugin-refresh-contract.test.ts`、`tests/plugin-manifest.test.ts`、`tests/plugin-task-subjects.test.ts`、`tests/partition-platform-services.test.ts` |
| 包验签与 SDK 公开入口 | `tests/settings-declaration-admission.test.ts`、`tests/security-invariants-plugin-install.test.ts`、`tests/plugin-sdk-exports.test.ts`、`tests/plugin-sdk-subpaths.test.ts` |
| 事件登记与启停刷新 | `tests/dom-events-contract.test.ts`、`tests/project-plugin-enablement-refresh.test.ts` |

- **合入顺序需统筹安排。** C1 单独过 DOM 门禁还缺 X1 的生产收发点，建议用 C1＋X1 的实际接线验证这道门禁。
- 现行搜索源在动作元数据上。为让设计稿的 `search.sources[]` 也能声明策略，两个位置使用同一来源类型。`home.widgets` 和 `mainline.item_sources` 的元素形状尚未定稿，保留刷新挂点及已明确的主线动作引用。首页与 `presentation` 的分工按设计交 X/U，主线来源形状由统筹分派。
- **交 K 线 §8-6。** 现有 CLI 的 Manifest 校验走安装解析器，语言包另有专用提示。五类通用构建期提醒分别是 query 声明 `invalidates`、触发事件未订阅、刷新动作指向非本插件、间隔过小，以及失效通知没有接收面。
