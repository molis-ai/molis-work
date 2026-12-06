# 第 113 批图片插件第三轮修正报告

写手 Codex，交接给统筹，2026-12-05。分支 `b/113-pl-images-1205`，本轮差异相对 WIP `6e2cb92e1c`，留在工作树等待统筹提交。以下行号相对仓库根目录。

统筹上轮跑了 18 个测试文件，12 个通过，6 个文件共 18 条失败。5 条来自分页合同变更，9 条卡在图片页挂载，3 条缺少专用浏览器，1 条触发共享 SDK 的 500 行限制。另有 1 项健康检查失败。本轮新增**由拒变放 0 项**。写手完成源码修正与静态核对，构建、测试、健康检查和推送由统筹执行。

## 逐条红项

| 统筹日志中的用例 | 归类 | 失败点及本轮处理 |
| --- | --- | --- |
| W5-01-IMGPORT-01，账号停用 | 预期变化 | `tests/plugin-image-generation.test.ts:56` 从 `items` 读空任务列表。之前的 `images.key_required` 和厂商调用 0 次断言已走过。 |
| W5-01-IMGPORT-01，账号删除 | 预期变化 | 同文件第 56 行。该次运行同样先拒绝生成，再因读取旧字段得到 `undefined`。 |
| W5-01-IMGPORT-01，账号断开 | 预期变化 | 同文件第 56 行。仍验证无匿名回环回退、无厂商请求、任务列表为空。 |
| W5-01-IMGPORT-02，异步最终授权检查 | 预期变化 | `tests/plugin-image-generation.test.ts:68` 的实际值同为 `undefined`，只改任务列表读法。第 62–67 行已走过异步检查拒绝、绑定与原值相等、厂商调用 0 次、缺少模型权限返回 `actions.forbidden`。第 69–70 行的后续合法生成需随本轮重跑。 |
| W5-01-HPR-01，项目路由及撤权 | 预期变化 | `tests/home-plugin-platform.test.ts:197` 和 `tests/home-plugin-platform.test.ts:204` 均按 `{ items: [], next_cursor: null }` 严格比对。上轮在第一处停止。第 199–203 行仍撤权、验证 HTTP 403 和 `actions.forbidden`、验证其余读权限有效。 |
| S11/S12，打开旧任务、翻页及外部删除 | 产品回归 | `tests/images-plugin.e2e.test.ts:41` 等不到“更早记录”，日志显示页面状态 `failed`、帧列表为空。已修挂载，后段第 59–65 行的外部删除按 ID 刷新依赖 X1。 |
| 完整 HTTPS 生图、下载、失败重用及窄屏 | 产品回归 | `tests/images-plugin.e2e.test.ts:90`，首次点击“新建”时客户端尚未就绪。采用同一挂载修复，生成后的自动更新待集成验证。 |
| ASC-71，460 × 560 的连接卡 | 产品回归 | `tests/images-plugin.e2e.test.ts:233` 经第 187 行点击时卡在挂载，还没走到连接卡尺寸断言。 |
| ASC-71，伪报或抖动的可用高度 | 产品回归 | `tests/images-plugin.e2e.test.ts:253` 经第 169 行等待“新建”时失去帧。按压拒绝断言保留。 |
| RAC-143，已受理请求收到损坏的 JSON | 产品回归 | `tests/images-plugin.e2e.test.ts:358`，打开“新建”前卡在挂载。重试请求保持同一任务、厂商只调用一次的断言保留。 |
| RAC-58，中文 1440 px | 产品回归 | `tests/images-actions.e2e.test.ts:46`，`clientReady()` 失败。 |
| RAC-58，中文 390 px | 产品回归 | 同文件第 46 行，同一挂载问题。 |
| RAC-58，英文 1440 px | 产品回归 | 同文件第 46 行，同一挂载问题。 |
| RAC-58，英文 390 px | 产品回归 | 同文件第 46 行，同一挂载问题。四组均保留撤权后厂商调用 0 次及重新选账号后生成的断言。 |
| 生命周期，真实请求、定时器、观察者与 SSE | 环境 | `tests/ui-client-lifecycle.e2e.test.ts:28` 在启动浏览器时退出。由 CI 运行。 |
| 生命周期，嵌入视图的原型隔离 | 环境 | `tests/ui-client-lifecycle.e2e.test.ts:86` 同一启动错误。由 CI 运行。 |
| 生命周期，图片页隐藏、重挂载与过期响应 | 环境，另有夹具过期 | `tests/ui-client-lifecycle.e2e.test.ts:132` 同一启动错误。已对齐图片夹具的分页与刷新接口，原始断言待 CI 执行。三条的错误均来自 `tests/fixtures/plugin-builder-browser.ts:15` 对 `MOLIS_WORK_TEST_CHROME` 的检查。 |
| S03，恢复 501 个任务并在总览找到全部 ID | 产品回归，跨线依赖 | `tests/images-background-reports.test.ts:67`，恢复第 501 条时在 `packages/plugin-sdk/src/overview-rows.ts:42` 被拒。**依赖 #2641**（L1）。此处 SDK 与用例均无本轮差异。 |
| 健康检查，测试越过包的公开入口 | 测试缺陷 | `health.log:4` 报 `tests/images-providers.test.ts` 包内导入 1 → 6。现为 0，改动见该文件第 4、55、114、162 行和 `tests/fixtures/images-runtime.ts:34`、`tests/fixtures/images-runtime.ts:76`。原先通过的供应方测试需按新入口重跑。 |

## 修正依据与验证边界

**撤权后零写入。** W5-01-IMGPORT-02 的错误栈指向旧 `.jobs`。公开动作在 `plugins/native/images/src/actions.ts:38` 声明分页，存储在 `plugins/native/images/src/store.ts:66` 返回 `items`。绑定保存先等待授权，再于写入前执行同步复核，见 `plugins/native/images/src/service.ts:306`。任务事务在同文件第 317–321 行复核后才执行写入。日志与调用链均指向字段误读，没有证据表明本例在撤权后写入。本轮权限与存储产品代码无差异。

**图片页挂载。** 公开宿主接口在 `packages/contracts/src/platform/ui.ts:596`、`packages/contracts/src/platform/ui.ts:598` 将 `onRefresh`、`invalidate` 声明为可选。本分支的 iframe 宿主在 `apps/workbench/src/browser/plugin-frame/child.ts:117` 组装接口，在第 211 行同步调用插件，第 217 行才发送就绪通知。此前图片插件在挂载中无条件调用 `host.onRefresh`，足以在首读前中断。历史读取本就使用 `items` 与 `next_cursor`，见 `plugins/native/images/src/browser/jobs.ts:62`、同文件第 70 行。服务列表读取 `connections` 与 `next_cursor`，见 `plugins/native/images/src/browser/connections.ts:130`。

`plugins/native/images/src/browser/types.ts:14` 保留宿主字段的可选性。`plugins/native/images/src/browser/client.ts:42` 在首次可见时读取，有刷新订阅时由宿主驱动后续复核，只有基本页面接口时在切回目录时自行读一次。`plugins/native/images/src/browser/connections.ts:237` 在账号连好后按宿主能力通知其他视图，并重新读取本页服务。行为见 `plugins/native/images/README.md:66`。两份真实页面 E2E 保留原样。跨页面删除通知和可见页面上后台生图的自动更新仍要验证 X1 的实际投递。本地已有的 X1 引用 `origin/x/113-x1-refresh-host`（`fc59f8139b`）在 `apps/workbench/src/browser/plugin-frame/child.ts:121`、第 158 行提供这些接口并接收刷新消息。

**测试入口。** 供应方用例经已安装插件的公开动作发起生成。夹具在公开服务接口注入厂商响应，沿用实际后台执行、分区事务、图片目录和读回动作。对空回包、伪图、MIME 不符、超限及取消的错误码仍有断言。原私有函数调用里的请求和信号对象引用恒等性，在公开入口改验完整请求、无凭据字段、取消原因原对象和派发次数，见 `tests/images-providers.test.ts:21`、同文件第 97 行。C-09 的取消、撤权、写图前重绑都核对真实原始任务行、进入写事务的次数与实际图片目录，见同文件第 138、145、197 行。五条拒绝断言与 WIP 逐字一致。改名且原授权有效的用例仍要求成功并读回相同 PNG。生产包没有新增公开导出。

**生命周期夹具。** `tests/ui-client-lifecycle.e2e.test.ts:141`、第 143、190 行对齐历史页、服务页和延迟返回的旧历史页，第 149 行起补齐宿主字段 `root / onRefresh / invalidate`。夹具按图片 Manifest 声明的间隔和可见策略发送刷新，隐藏或卸载时取消。原有请求次数、旧响应不得覆盖新页面、等待时长与超时设置逐行一致。

## 交给统筹重跑

| 条件 | 文件或命令 |
| --- | --- |
| 构建本轮工作树后，核对分页、撤权及供应方 | `tests/plugin-image-generation.test.ts`、`tests/home-plugin-platform.test.ts`、`tests/images-providers.test.ts` |
| 核对共享图片夹具默认的真实 HTTPS 路径及页面资源 | `tests/images-service.test.ts`、`tests/fixture-request-text.test.ts`、`tests/images-client-bundle.test.ts` |
| 集成 X1 刷新宿主后，跑真实页面全路径 | `tests/images-plugin.e2e.test.ts`、`tests/images-actions.e2e.test.ts` |
| CI 配好专用测试浏览器 | `tests/ui-client-lifecycle.e2e.test.ts` |
| 集成 L1 的 #2641 后 | `tests/images-background-reports.test.ts` |
| 核对包边界和其余健康指标 | `pnpm health:check` |

本轮写手用 Node 24.15.0 对 8 个改动的 TypeScript 文件执行了 `node --check`，并单独解析图片生命周期夹具的内嵌 JavaScript。以上语法检查和 `git diff --check HEAD` 均通过。已按 WIP 做文本比对，两个权限测试文件的差异恰为四处分页字段调整，C-09 的五条拒绝断言、生命周期断言与等待行保持一致。修复后的运行结果、X1 投递和 501 条恢复仍以统筹及 CI 实跑为准。
