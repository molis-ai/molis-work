# 第 113 批 P1 spec 对齐交接报告

`p1sp` 文档对齐已完成。工作树为 `docs/113-spec-p1-1205`，开工时 HEAD 与本地 `origin/main` 同为 `a06098e73f`。仓内改动限于下列两份 `spec.md`，提交、构建、测试及推送由统筹执行。

总规范为 [specs/slimming-and-unified-permissions/spec.md](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:680>)，路线书为 [specs/post-anticorruption-roadmap/spec.md](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/post-anticorruption-roadmap/spec.md:310>)。

## 逐项改动

§5.9 新增 20 项 2026-12-05 弹窗决定，每条均标「用户 12-05」。

| 决定 | 补登内容 | 文件与行 |
| --- | --- | --- |
| 110 | P3 的 S- 用例改测仍存在的拒绝。 | [总规范:895](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:895>) |
| 111 | 本人创建或重建示例项目时，启用 Feed 算作允许。 | [总规范:896](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:896>) |
| 112 | 首次引导中的本人采纳、同账号个人同步带回的本人启用选择，两条路都算。 | [总规范:897](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:897>) |
| 113 | #2623 的门禁授权仅限第 109 条的 `createElement("form")` 误报。 | [总规范:898](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:898>) |
| 114 | #2422 在整个第 113 批收官后关闭。 | [总规范:899](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:899>) |
| 115 | S-132 取消按字段名拦截条目详情的检查，复制的正文可同步。 | [总规范:900](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:900>) |
| 116 | RAC-807 已声明待处理类型的主人即使未列 `attention:write` 也默认显示，本人明确拒绝仍生效。 | [总规范:901](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:901>) |
| 117 | MCP 网关出口显示插件自己的拒绝文案。 | [总规范:902](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:902>) |
| 118 | 设计 7.1 的命令成功失效主题默认 `["self"]`，显式 `[]` 表示不刷新。 | [总规范:903](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:903>) |
| 119 | 设计 7.9 移除 `OVERVIEW_EVENT_WINDOW_DAYS`，总览可翻到 90 天前。 | [总规范:904](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:904>) |
| 120 | 设计 7.6 在启停插件时原地更新目录。 | [总规范:905](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:905>) |
| 121 | 设计 7.3 无视图时 `services.ui.invalidate()` 静默返回，构建期提醒。 | [总规范:906](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:906>) |
| 122 | Q1 模型、Agent、生图和原始材料按 Manifest 声明使用，免额外安装同意。 | [总规范:907](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:907>) |
| 123 | Q2 同空间默认可问项目是否存在，保留跨 Home 和显式收窄的拒绝用例。 | [总规范:908](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:908>) |
| 124 | Q3 同步未知字段原样保留并回传。 | [总规范:909](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:909>) |
| 125 | Q4 CI 安全作业找不到 Chrome 时沿用现有处理。 | [总规范:910](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:910>) |
| 126 | Q5 一般未知字段运行期忽略、开发时提醒。Manifest 安全块仍拒绝。 | [总规范:911](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:911>) |
| 127 | Q6 删除每页 4 个框区的上限，仅挂载可见框区。 | [总规范:912](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:912>) |
| 128 | Q7 维持已获准的同一主机名可在首个请求使用任意端口。 | [总规范:913](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:913>) |
| 129 | Q8 正在使用的判断规则改成没写完时仍拒存。 | [总规范:914](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:914>) |

| 关联条款 | 改动及位置 |
| --- | --- |
| 原第 36 条 | 移出用户决定，五项写入口径按「统筹口径，非用户原话」保留。D-23 和原位置链接到新位置。同账号个人同步带回本人的启用选择依第 112 条处理。[总规范:353](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:353>)、[总规范:754](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:754>)、[总规范:918](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:918>) |
| 口径（九）、（十二） | 父角色升版、子代理不单独升版均限定为 113-6 删除前的过渡，终态删除角色版本号。[总规范:1055](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:1055>)、[总规范:1099](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:1099>) |
| 口径（四）、（十一）、（十二）、（二十二） | 角色条目中的普通未知字段和调用方多传的已删字段按 Q5 处理；口径（四）关于 Manifest 顶层和安全块的文字逐字保留。[总规范:306](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:306>)、[总规范:333](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:333>)、[总规范:999](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:999>)、[总规范:1087](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:1087>)、[总规范:1109](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:1109>)、[总规范:1232](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:1232>) |
| 口径（二）与 #2633 | 首屏等待 3 秒、4 路并发读取、至多保活 4 个已打开的隐藏窗格帧归资源调度。第 5 个框区可以创建，只挂载可见框区。首页迟到的切片经 SSE 补送。[总规范:555](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:555>)、[总规范:566](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:566>)、[总规范:568](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:568>)、[总规范:953](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:953>) |
| 限额清单及验收 | 将原盘点数与实际要移除的业务限制区分，L1 保留框区上限为待拆项，L4 移出首屏调度参数，S01、S04、S11、113-6 和 SLIM-20 使用同一口径。[总规范:22](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:22>)、[总规范:574](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:574>)、[总规范:578](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:578>)、[总规范:581](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:581>)、[总规范:635](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:635>)、[总规范:638](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:638>)、[总规范:645](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:645>)、[总规范:1349](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:1349>)、[总规范:1391](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:1391>) |
| Q1、Q3、Q8 与 RAC-807 的既有说明 | 权限矩阵和口径（二十二）、（二十四）明确计费服务须声明，BLIND-11 写明未知同步字段回传，口径（二十）按正在使用的规则描述拒存，条目默认显示仍尊重本人拒绝与停用。[总规范:264](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:264>)、[总规范:529](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:529>)、[总规范:1206](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:1206>)、[总规范:1230](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:1230>)、[总规范:1233](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:1233>)、[总规范:1250](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:1250>) |
| BLIND-25、C4、113-8、SLIM-19/20 | 清除本机 LAN 接续对 Goals 的专用调用与关联死代码。保留 `apps/server/` 本机启动器和 `server/` 云同步、团队讨论服务；讨论前端收拢仍按 D6-04。[总规范:543](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:543>)、[总规范:620](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:620>)、[总规范:948](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:948>)、[总规范:1311](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:1311>)、[总规范:1351](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:1351>)、[总规范:1390](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:1390>)、[总规范:1391](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/spec.md:1391>) |
| 路线书 | 113 批入口直达本次用户裁决，写明 #2422 的关闭时点。总纲、113-4 与 113-8 同步限额及服务端范围。[路线书:27](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/post-anticorruption-roadmap/spec.md:27>)、[路线书:310](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/post-anticorruption-roadmap/spec.md:310>)、[路线书:313](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/post-anticorruption-roadmap/spec.md:313>)、[路线书:317](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/post-anticorruption-roadmap/spec.md:317>) |

服务端事实核自本机启动器对本地协作模块的组装、接续服务对 `states.read` 的调用，以及云端入口分发至 `im` 和 `sync` 的代码。[apps/server/src/main.ts:58](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/apps/server/src/main.ts:58>)、[modules/local-collab/src/continuity/service.ts:91](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/modules/local-collab/src/continuity/service.ts:91>)、[server/src/lib.rs:15](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/server/src/lib.rs:15>)。

## 由拒变放清单

本次代码和测试断言的改动均为零。下表列出集成时要核对的旧行为与新口径，其中两项涉及可见范围，一项涉及构建门禁。

| 路径 | 旧行为 | 现在应验的行为 | 依据 |
| --- | --- | --- | --- |
| 示例项目 Feed | 示例启用未记本人同意，需已存允许的能力用不了。 | 本人建或重建示例时记为允许，已有显式拒绝仍生效。 | 第 111 条 |
| 首次引导 | 直接启用插件时未记录此次采纳，后续需授权的能力可能被拒。 | 本人在引导页采纳并启用算作允许。 | 第 112 条 |
| 个人同步 | 另一设备需由本人再启用一次。 | 同账号同步带回本人的启用选择算允许，验证撤权在接收端生效。 | 第 112 条、C-09、C-11 |
| #2623 门禁 | 把创建标准 `form` 元素误判成平台点名插件。 | 仅放行第 109 条的 `createElement("form")`。 | 第 109、113 条 |
| S-132 | 条目详情中复制的正文因字段名被拒收。 | 同步并原样读回，跨项目、非法状态及原因仍拒。 | 第 115 条 |
| RAC-807 可见范围 | 已声明相应类型的主人因授权记录未列 `attention:write` 而被隐藏。 | 默认显示该主人的条目，本人明确拒绝时隐藏。 | 第 116 条 |
| 总览可见范围 | 平台 90 天窗口之外的事件无法翻到。 | 取消平台窗口，按游标翻页。 | 第 119 条，设计 7.9 |
| 启用中、无视图的插件 | `services.ui.invalidate()` 返回 `ui_host.plugin_denied`。 | 静默完成，构建期提醒，停用后仍拒。 | 第 121 条，设计 7.3、C-09 |
| 已声明的计费服务 | 把额外安装同意作为使用条件的路径会拦住调用。 | 四类服务声明即可用。对未声明的调用，Q1 也纠正了旧统筹口径曾拟默认放行的说法。 | 第 122 条，Q1 |
| 同空间项目存在性 | 缺少 `projects:exist` 声明即拿不到服务或调用被拒。 | 同空间默认可问是否存在，跨 Home 和显式收窄各保留拒绝断言。 | 第 123 条，Q2 |
| 同步回传 | 旧端遇新字段可在回传中丢失，新端可能因缺字段将记录判为无效。 | 不认识的字段保留值并原样传回。 | 第 124 条，Q3 |
| 普通角色未知字段 | 一个未知字段可使整包被拒。 | 忽略该字段并在开发时提醒，其余声明照常读取。 | 第 126 条，Q5，口径（十二） |
| 调用方多传已删字段 | 输入整体按无效拒绝。 | 忽略该字段，照常处理其余输入，开发时提醒。 | 第 126 条，Q5，口径（二十二） |
| 框区 | 已有 4 个时继续创建返回 `null`。 | 框区数量不限，仅挂载可见处。隐藏窗格帧的保活数仍为资源参数。 | 第 127 条，Q6 |

第 110 条要求 P3 改测保留的拒绝，第 117 条只改变拒绝文案，第 118、120 条改变刷新方式。Q4、Q7、Q8 分别沿用现有 Chrome 处理、首跳密钥端口规则与使用中规则的拒存行为。

## 需统筹跑的测试文件

这份纯文档差异无需单独构建或跑产品测试。合并对应实现后，由统筹在正常测试环境运行这些已有 owner 文件。表中列的是要核对的行为，未把现有用例当作新裁决已通过的证据。

| 集成时核对 | 已有测试文件 |
| --- | --- |
| P3 仍然有效的拒绝、Q1 计费服务 | `tests/security-invariants-plugin-lifecycle.test.ts`、`tests/security-invariants-plugin-materials.test.ts`、`tests/security-invariants-plugin-model-metadata.test.ts`、`tests/security-invariants-plugin-pages.test.ts`、`tests/project-approvals.test.ts` |
| 示例、首次引导、个人同步；Q2 同空间与两个拒绝分支 | `tests/demo-plugin-sample.test.ts`、`tests/context-onboarding.test.ts`、`tests/personal-sync.test.ts`、`tests/security-invariants-plugin-projects.test.ts` |
| S-132、RAC-807、Q3 旧端回传 | `tests/security-invariants-attention-sync.test.ts`、`tests/security-invariants-attention-inbox.test.ts`、`tests/plugin-aggregate-replication.test.ts` |
| #2623 误报与 MCP 拒绝文案出口 | `tests/health-gates-source-counts.test.ts`、`tests/action-error-model.test.ts`、`tests/action-error-edges.test.ts`、`tests/action-gateway.test.ts` |
| 刷新设计 7.1、7.3、7.6、7.9；首屏与框区 | `tests/plugin-refresh-contract.test.ts`、`tests/project-plugin-membership.e2e.test.ts`、`tests/surface-home-composition.test.ts`、`tests/security-invariants-home-overview.test.ts`、`tests/surface-cross-positions.e2e.test.ts` |
| Q5 普通未知字段与 Manifest 安全块、Q7 密钥同名端口、Q8 正在使用的规则 | `tests/plugin-manifest.test.ts`、`tests/plugin-package.test.ts`、`tests/appearance-owner.test.ts`、`tests/security-invariants-public-https.test.ts`、`tests/functions-authoring-actions.test.ts` |
| 113-8 清理实际接续代码时复核启动器与接续入口 | `tests/server-cli.test.ts`、`tests/cross-device-continuity.test.ts`、`tests/cross-device-gateway.test.ts` |

## 验证与存疑

- `git diff --check` 通过。逐条对照本地 HEAD，第 1～109 条除移位的第 36 条外原文一致，第 110～129 条顺序连续、逐条有来源。口径（四）全文与 HEAD 一致。路线书到本次裁决、D-23 和旧编号到新统筹条款的链接均可定位。
- 当前工作树仍有实现和断言等待各线集成。例如框区第 5 个仍返回 `null`，项目存在性仍有「未声明就拒」断言，同步用例仍期望不上传未知字段。S-132、RAC-807 的精确边界另对照了仓内提交 `f0ed17a26c`，该提交尚未进入本工作树 HEAD。本次未运行 S- 用例，没有本次测试失败记录。[apps/workbench/src/browser/plugin-frame/framed-area.ts:209](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/apps/workbench/src/browser/plugin-frame/framed-area.ts:209>)、[tests/security-invariants-plugin-projects.test.ts:75](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/tests/security-invariants-plugin-projects.test.ts:75>)、[tests/plugin-aggregate-replication.test.ts:132](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/tests/plugin-aggregate-replication.test.ts:132>)。
- 两份指定 spec 以外，路线书的批次参考页在第 37、393 行仍把保活 4 帧列为待拆，在第 39、395 行仍写下线启动器，第 200 行仍引用旧第 36 条。合同设计附件第 417 行也沿用旧的接续路径。留给统筹同步这些附件。[specs/post-anticorruption-roadmap/reference/batches/113.md:37](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/post-anticorruption-roadmap/reference/batches/113.md:37>)、[specs/post-anticorruption-roadmap/reference/batches/113.md:39](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/post-anticorruption-roadmap/reference/batches/113.md:39>)、[specs/post-anticorruption-roadmap/reference/batches/113.md:200](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/post-anticorruption-roadmap/reference/batches/113.md:200>)、[specs/post-anticorruption-roadmap/reference/batches/113.md:393](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/post-anticorruption-roadmap/reference/batches/113.md:393>)、[specs/post-anticorruption-roadmap/reference/batches/113.md:395](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/post-anticorruption-roadmap/reference/batches/113.md:395>)、[specs/slimming-and-unified-permissions/contract-identity-design.md:417](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/specs/slimming-and-unified-permissions/contract-identity-design.md:417>)。
- 安全手册当前仍登记「复制正文拒绝」及「未声明 `projects:exist` 即拒」。由对应写手随实现对齐第 115、123 条，并保留真实隔离与撤权的拒绝测试。[docs/system/security-invariants/S-132.md:5](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/docs/system/security-invariants/S-132.md:5>)、[docs/system/security-invariants/S-96.md:5](</Users/yijun/code/molis-work/.claude/worktrees/113-p1-spec-1205/docs/system/security-invariants/S-96.md:5>)。
