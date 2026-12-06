# 第 113 批 P1 · 页面授权与本机路径

任务键 `p1pa`。分支 `p1/113-p1-page-auth-1205`，基线 `origin/main` 与检出的 HEAD 均为 `a06098e73f31`。改动在工作树内，提交、正式构建和集成回归由统筹执行。

页面已随原 WebSession 到期和撤销，带路径的读已接入目标项目的登记目录。8 个无宿主用例通过。切语言锁的行为断言已迁入产品测试。安全表是分文件存放的，还有两条范围外记录需要统筹处理，当前安全表检查报告 2 项。

## 逐项改动与依据

| 工作树位置 | 实际行为与底线 |
| --- | --- |
| `apps/local-host/src/plugin-page-authority.ts:171`、`:208`、`:238`、`:251`、`:273`、`:308`、`:321` | 插件页、关闭动作、页面终端、页面与首页文案读取沿用签发时捕获的 WebSession。删除页面空闲时钟、文案授权的独立截止时间、专用刷新提示和 `page_expired` 标记。新签发时回收已结束会话的记录。**C-09** 要求原会话失效后立即拒绝新调用和在途副作用。页面的安装、项目、来源和权限仍由原有检查核对。 |
| `apps/local-host/src/home-page-authority.ts:57`、`:158`、`:193`、`:303` | 生成首页和预览共用原 WebSession。删除空闲到期字段和刷新提示，保留调用前、异步发现返回后及动作写入前的复核。**C-09** 同时适用于页面关闭、撤下和项目删除。 |
| `apps/local-host/src/permission-host.ts:77`、`:91`、`:106`、`:136` | **C-03**。对带 `resourcePath` 的读，经 `ProjectsModule` 只读查询目标项目当下的目录关联，核实真实根，使用 `isPathInsideRoot` 比对完整路径分量。`dir:` 能力还须匹配登记目录的 `workspace_id`。未登记、目标在相邻目录、根已被替换成链接、悬空链接都拒绝。尚未创建的文件按最近存在的父目录判断。目录解除关联后的下一次读取重新查库。此次只收紧读，P4 的 once 清理与按主体撤权均未改动。 |
| `tests/security-invariants-plugin-pages.test.ts:509`、`:854` | **B12 / S-47 / S-web-sessions / C-09**。用真实 WebSessions 开独立页面。断言空闲 45 分钟、挂起请求、页面终端和关闭动作的行为。登出后，新调用、在途副作用、已有终端授权、关闭写入和拿另一有效会话重用旧页面均被拒。另一有效页面继续工作，直到自己的会话到期。F-hc2-08 保留原拒绝断言，标题改为它实际覆盖的“异步检查期间关闭页面”。 |
| `tests/home-pages-service.test.ts:95` | **S-home-page-authority / S-web-sessions / C-09**。线上首页与预览空闲 45 分钟后都能查询。进入动作发现后立即登出或推进到原会话期限，断言返回 `actions.forbidden`，后续绑定和调用也被拒，处理器没有执行。原有撤下首页、零写入的断言仍见同文件 `:763`。 |
| `tests/project-approvals.test.ts:962` | **C-03**。建立两个真实项目、目录、文件、目录关联与符号链接，通过生产 `UnifiedPermissionService.check` 断言 `deny` 和 `floorId: C-03`。覆盖同前缀相邻目录、原始 `..`、链接跳出、悬空链接、目录 ID 不符、其他项目单独登记、根被链接替换和解除关联。对照断言验证可读目录自身和目录内文件放行。 |
| `tests/security-invariants-surface-home-text.test.ts:87` | **SCS-12 / C-09**。在原 HTTP 成功断言前把时钟推进 45 分钟。保留伪造、跨项目、缺原会话、更换安装和释放文案引用后的 HTTP 403 断言。此文件待统筹实跑。 |
| `tests/language-switch-reload.e2e.test.ts:106`；原 `tests/security-invariants-language-switch-lock.e2e.test.ts:14` 已删除 | **FSS-35，产品交互，无 C 编号**。同一套真实浏览器断言移入切语言测试，覆盖保存草稿时阻止鼠标、输入与焦点、所有者清除 `inert` 后仍锁定、放弃切换后恢复输入。产品锁实现未动。 |
| `apps/local-host/README.md:153`、`docs/system/SECURITY-INVARIANTS.md:69` | 宿主手册写明页面与原 WebSession 的 **C-09** 行为。当前基线的手册未出现“30 分钟空闲”原句，该旧句实际在下述 S-47 记录。安全索引第 69 行按 **C-05 / S-13** 校正。当前受控 SDK 保留记忆原文，以带不可信数据说明的 JSON 放进用户消息，系统提示词不含这段内容。依据为 `tests/prologue-memory-boundary.test.ts:80` 及 `vendor/prologue-sdk/prologue-sdk-0.1.0-rc.4.tgz.provenance.json:12`。 |

## 由拒变放

下列场景都以签发时的 WebSession、当前安装和相应页面授权仍然有效为前提。依据是第 113 批取消页面人工 TTL 的决定，撤销继续由 C-09 执行。

| 场景 | 旧行为 | 现在 |
| --- | --- | --- |
| 插件页普通请求、读取页面文案 | 最后一个请求结束后空闲超过 30 分钟，下一次请求或读取被拒。B12 还断言返回刷新提示和 `page_expired`。 | 页面可继续请求及读取属于该页的文案。 |
| 插件页终端、关闭时最后一次动作 | 同一空闲条件使终端授权或页面自身已声明的关闭动作被拒。 | 有效页面可以继续使用授权终端，离开时可以执行该动作一次。 |
| 首页上已显示文案的引用 | 从签发起满 30 分钟后再读被拒，页面期间有其他活动也一样。 | 原 WebSession、原安装及文案来源有效且引用未释放时继续可读。 |
| 已采用的生成首页、其只读预览 | 空闲超过 30 分钟，HTTP 绑定或按页面会话调用会被拒，并提示刷新。 | 有效首页继续调用原已批准动作，预览继续查询。 |

路径改动属于由放变拒。基线会以 `action_as_grant` 放行本人直接读取相邻项目的真实文件。现在即使是本人，只要文件越出目标项目登记的根，也返回 C-03。Home 作用域本身没有项目目录登记，带路径的读无法证明所属根时也返回 C-03。三语包核对后没有新增死键，`common.error.account-page-expired` 仍由账户 HTTP 路径使用，`actions.forbidden` 与 `home.session_invalid` 仍各有调用方。

## 已做验证

- Node `24.15.0`。在工作树源码的离线临时副本运行 4 个现有测试文件中的 8 个无宿主用例。使用生产页面授权、WebSessions、权限服务、项目目录模块、真实 SQLite 和文件系统。8 通过、0 失败、0 跳过。涵盖三项本次回归，以及 F-hc2-08、RAC-2442、WAS-05 和既有宿主 C-09 断言。
- 用同一组本次回归断言替换回基线源码，3 项均失败。两个页面各自在空闲 45 分钟处触发旧过期错误，路径用例读到同名前缀相邻目录时实际返回 `allow`。恢复改后源码再跑，三项均通过。
- `git diff --check`、8 个新增或修改的 TypeScript 文件的 Node 语法检查均通过。本工作树没有依赖和已构建产物，验证副本使用锁文件的离线依赖、源码包入口和测试加载需要的静态资源。未运行 `pnpm build`，未启动宿主、浏览器或监听端口。
- 源码模式的 `tsc --noEmit` 在基线与改后均报告 `modules/sync-replication/src/transport.ts:69` 的 TS2769（`Buffer` 与 `fetch` 请求体类型），两次诊断完整一致。正式产物构建和类型检查留给统筹。

## 需统筹跑的文件

按仓库流程完成构建后，用 `node scripts/run-tests.mjs <文件>` 跑以下文件。浏览器用公用 test-kit 的隔离测试浏览器。

| 文件 | 验收点 |
| --- | --- |
| `tests/security-invariants-plugin-pages.test.ts` | 页面闲置后继续用、登出和到期后拒绝、关闭动作与在途请求。 |
| `tests/home-pages-service.test.ts` | 生成首页、预览、HTTP 网关、撤下后零写入。 |
| `tests/project-approvals.test.ts` | 真实目录的 C-03 拒绝与现有统一权限回归。 |
| `tests/security-invariants-web-sessions.test.ts` | HTTP、WebSocket、事件流的实际会话续期、撤销及在途写入。 |
| `tests/security-invariants-plugin-terminals.test.ts` | 真实页面终端在关闭和撤权后的输入、输出。 |
| `tests/security-invariants-surface-home-text.test.ts` | 页面文案有效期、原会话与来源约束、释放后的 403。 |
| `tests/language-switch-reload.e2e.test.ts` | 草稿、输入锁、真实点击与输入、放弃切换和恢复。 |
| `tests/prologue-memory-boundary.test.ts` | 对当前 vendored SDK 验证索引第 69 行的说明。 |

## 存疑与交接

`docs/system/SECURITY-INVARIANTS.md:19` 指向分文件的安全表。任务的文件范围只列了索引，两条记录的实际路径均在范围外。已就这两个路径请求授权。只读运行现行 `securityInvariantProblems` 共报告以下 2 项，均和登记的测试引用有关。

1. `docs/system/security-invariants/S-language-switch-lock.md:5` 是切语言锁的唯一安全表行，仍指向已经迁走的测试。需删除这份单行记录。产品断言已在 FSS-35 中，锁继续工作。
2. `docs/system/security-invariants/S-47.md:7` 仍写“页面的授权在闲置三十分钟后失效”，并引用旧 B12 标题。需将该段改为“插件页面和页面文案随签发时的 WebSession 有效。原会话到期、登出或撤销后，新调用和在途副作用立即被拒。”对应测试标题是 `B12 S-47 S-web-sessions an idle plugin page follows its original WebSession and refuses effects after logout or session expiry`。同一长行还描述了另一套目录选择器授权，本次改动针对 B12 的页面授权段。

上述两项是文档引用检查。已运行的现行行为用例没有 S- 安全断言失败。
