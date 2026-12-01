# 权限口第二刀（PR ②）短合同（2026-11-29，统筹要求）

基于 main d9a966ac（#173 已合）。定稿接口见 `r-line-permission-port-final.md`，PR ① 正文见 #173。

## 要做
1. **撤销与中止（`onRevoked`）**：
   - createRuntime 时订阅一次，`shutdown` 退订。
   - 撤权代数加一，清掉缓存。
   - 每笔 Effect 记下用到的 `grantId`（候选命中的那条，或「允许并记住」后 App 交回的那条），**随 Effect 落盘**（C）。
   - 撤某个 `grantId` 时：
     - 未派出的：派出前复核时拒，零执行。
     - 在执行的：立刻 Abort，走现有取消路径。
     - 跨时间的（后台命令、队列、停泊等待、子代理续跑）：开始时登记依赖的 `grantId`，撤销时同样 Abort。
   - 重启后，落盘的 `grantId` 仍能被撤销找到。
   - 只有 `onRevoked` 触发撤销；放宽、升级、重启、卸载重装都零中断。
2. **A：无稳定根的路径不记长期授权。**
   - `PermissionTarget` 的 `path.rootId` 改为可缺省，不再给空串。
   - 没有 rootId 时：
     - 不调 `recordGrant`，「记住」退化为只批这一次，记一条 `permission-record-failed`；
     - `check` 照常问，App 可回 deny / ask；
     - 候选不得命中没有 rootId 的路径目标，在 SDK 一侧判，即使 App 交回候选也不放行。
3. **B：属于某一跑的提案不按 Runtime 级身份问或记。**
   - 选定做法：提案准备时就把身份（scope、principal）和 rootId 定在这一笔上，随 Effect 落盘；后面 `check` / `recordGrant` 只读它。
   - 只有本来就没有 `origin.run` 的提案才用 Runtime 身份。
   - 已落盘、但不带身份的旧 Effect 不迁移（零迁移）：「记住」退化为只批这一次并记诊断，`check` 按「问」。
   - 测试：子代理（`deriveIdentity` 派生身份）的待批被「允许并记住」，`recordGrant` 收到派生身份。含重启后先答、再续跑的情形。
4. **C**：`grantId` 随 Effect 落盘，见第 1 条。

## 不做
稳定 rootId 本身（PA-3，另一刀）、Host 合同改动。

## 测试（每条要在现代码上会失败）
- 撤销零写入：
  - 未派出的被拒；
  - 在执行的被中止且迟到结果隔离；
  - 后台命令被停；
  - 重启后撤销仍命中落盘的 `grantId`。
- 无 rootId：不调 `recordGrant`，候选不命中。
- 派生身份记授权，含重启后先答再续跑。
- 放宽 / 重启不触发撤销。

## 换包清单
B 节新增撤销语义；A 节 `PermissionTarget.path.rootId` 改为可缺省（Work 不要再按空串建键）。

## 合同线结论（2026-11-29）
- 缺 rootId = 不可记、不可命中、只批这一次（同 A）。rootId 用 App 起 Run 时给的根 id 原样传入，SDK 不另造、不随重启变；PA-3 只需保证这一点。
- 数据源改写不加目标种类，维持现状。
- lifespan 留在 PendingOutcome，不加事件。
- Work 不给 deriveIdentity；Runtime 级身份设为不持有任何授权的主体（第二道防线），B 照做。
