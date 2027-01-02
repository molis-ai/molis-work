# personal 合并后的三项质量修复

## 2026-10-24 原 personal 同步测试清理

状态：基于原版 `2174a9216` 清理测试，未合并后续 main；只改测试位置、夹具与声明检查，不改产品源码或真实 Home。

用户要求移除两份过时测试文件。Feed 与 Issues 的包内 `tests/replication.test.ts` 分别迁为统一测试入口下的 `tests/feed-rule-replication.test.ts`、`tests/issues-replication.test.ts`，保留原有八项业务验证，并加入 CI 产品子集。统一运行器默认只发现根 `tests/` 下的测试，此迁移让这些检查进入日常全量。

Feed 使用当前公开数据库声明、`project_root` 与外键校验，仍验证首次日志安装前已有规则、逐项修改/删除、无回传与拒绝覆盖。Issues 按集合 ID 检查工厂，并验证统一发现结果；原图片、版本前提、账号隔离与删除验证保留。

清理前：整体构建与 Worker 43/43 项通过；同步专项 50 文件中 48 通过，340/345 项通过、无跳过。五项失败均在上述两份文件，独立复跑可重复；清理后定向三文件 11/11 项通过，同范围扩大回归 50/50 文件、345/345 项通过、无跳过或自动复跑。严格健康门禁对清理前 `2174a9216` 通过，包边界 73 包 / 265 边无错误，未改快查基线或门禁规则。日志：`/private/tmp/molis-personal-sync-cleanup-suite.log`、`/private/tmp/molis-personal-sync-cleanup-health.log`、`/private/tmp/molis-personal-sync-cleanup-boundaries.log`。本轮只验证同步专项，不宣称全仓全量或真实云端/双电脑通过；没有提交、推送或云端部署。

## 2026-10-22 三项修复记录

状态：三项修复已实现并通过定向验证（2026-10-22）。基于 `b2f21b110`，只处理用户确认的三个遗留问题，不合并新 main、不发布、不访问真实 Home；扩大回归的三组基线失败保留如下。

## 验收标准

- **MERGEFIX-01** Coding 巨大客户端不超过 merge-base 的 1581 行；按职责拆出结果索引为有类型的浏览器模块，保持可见分区导航、跳转焦点、伴随页切换与卸载清理，不删历史/草稿功能，不放宽门禁或新增宿主接口。`tests/coding-client-lifecycle.e2e.test.ts` 验证生产客户端路径。
- **MERGEFIX-02** Cognia 的 `directory_unavailable` 按既有声明返回 503；错误码清单精确匹配声明，并通过真实 Host HTTP 边界验证，不修改生产错误类别。`tests/shelf-jelly-cognia-images-error-model.test.ts` 覆盖。
- **MERGEFIX-03** 配置模型的两次连接检查仍精确计数，改名不能新增检查；后台资料卡片整理由已有替身协议正确回答且不消耗前台计数，重复检查和未知前台请求不能被过滤掉。`tests/model-stand-in-http.test.ts`、`tests/model-first-setup.e2e.test.ts` 覆盖。

## 原因和验证记录

- 修改前：Cognia 12 项中 1 项失败，漏列新增错误码；模型配置首次运行 4/4 通过，记录请求的复跑失败，确认 2 次 `model-check` 加 17 次项目知识整理请求，不是连接检查重复执行。
- Coding 的结果索引从客户端模板搬到 `src/browser/results-index.ts`，经现有浏览器类型检查和 esbuild 构建，嵌入既有客户端，不新增 HTTP 资源。监听器和定时器继续归原挂载生命周期。
- 模型替身复用 `asideReply`，为后台知识整理提供合法卡片，而非误答 `MOLIS_OK`。保持原 E2E 的次数断言，新增流式/非流式、错误凭据、重复检查、未知前台调用的确定性测试。
- 最终整体构建通过；定向 4/4 文件、19/19 项通过。模型配置 E2E 连续追加三次复跑，均 4/4 通过，无跳过；还原旧替身回答函数的负向对照稳定失败（资料卡片收到 `MOLIS_OK` 而非 JSON），恢复修复后通过。
- 包 README 必跑与相关消费者合计 60 个文件：57/60 文件、283/288 项通过，无跳过；未通过项见下表。相关回归含输入草稿、跨设备保存历史所经客户端、模型设置 HTTP/跨标签页/插件表面与真实 SDK 替身调用。
- 健康门禁以 `origin/main` 的 merge-base `83ecb61b` 对照通过：Coding 客户端 1567 行，低于 1581 行基准；本地快查由官方工具更新，没有改阈值或例外。页面预算 26 项、6,667,346 字节通过（Coding 306,329 字节，比本轮前多 135 字节，仍低于 merge-base 预算，新增类型化模块嵌在既有资源内）；包边界 73 包、265 边通过。密钥扫描通过，本轮无公开 API 改动。
- 本轮不声称千余文件全量回归、真实模型、正式 Cloudflare 或真实双设备验收通过。

## 扩大回归发现的基线问题

以下均在单独的干净 `b2f21b110` 工作树整体构建后重跑相同文件，复现相同 5 个失败，不属于本轮三项修复引入的回归；没有跳过、放宽断言或顺带修改无关生产逻辑。

| 文件 | 修改前后相同的失败 | 本轮处理边界 |
| --- | --- | --- |
| `tests/coding-state-rings.e2e.test.ts` | 英文面板夹具没有传入 `roleName`，5 项中 1 项失败 | main 已有独立修复 `964ac46b7`（#1006）；本轮不合并新 main |
| `tests/workbench-deferred-clients.e2e.test.ts` | Issues 挂载计数为 2、测试期待 1；工作区失败英文文案预期过时，3 项中 2 项失败 | 另行核对延迟挂载与夹具预期 |
| `tests/cognia-store.test.ts` | 仍用旧单路径参数调用现行 `scanCogniaDirectory(directoryService, grantId, path)`，11 项中 2 项失败 | 另行把扫描测试迁到正式目录服务合同 |
