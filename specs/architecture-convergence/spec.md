# 全仓架构收敛

状态：执行中。负责人 Codex。以 2026-11-28 的 `0587346653` 为基线，各批在隔离分支提交。工程目标是同一条规则有一个实现，调用者可以从登记、公开合同和包文档找到它。未合入主干的证据单列。

## 地图与核查范围

包归属、成熟度与公开入口沿用[事实总账](../../docs/SSOT-MATRIX.md)及[包边界](../../docs/system/PACKAGE-BOUNDARIES.md)。[依赖图](dependencies.md)列出此次测量的所有包和边。[重复清单](duplicates.md)记录初筛原样本。下表说明各方向应沿哪条真实路径追到写入者，以及候选涉及的位置。

| 方向 | 状态、技术与约束的主人 | 本轮入口与偏离线索 |
| --- | --- | --- |
| 界面与设计 | Design System 的基线资源，Workbench 组装外壳，插件渲染各自的内容 | `packages/design-system/resources`、`apps/workbench/resources/languages.json`；目录语言引用在插件重复拼装 |
| 业务与领域模型 | Module、插件各自的动作与存储，主线现读各主人 | [架构与调用链](../../docs/system/CALL-CHAINS.md)；108/109 已迁分区，部分说明仍按旧 Home 库描述 |
| API 与数据合同 | contracts 给出动作定义、数据和 UI 形状，SDK 负责作者侧运行工具，Kernel 调度 | `packages/contracts/src/platform`、`packages/plugin-sdk/src`、`packages/kernel/src`；插件动作清单装饰需与原始定义逐项对账 |
| 状态与数据流 | [公开状态词表](../../docs/platform/STATE-VOCABULARY.md)、插件 Manifest 申报、各插件提交转换与流水 | `system.state-machines` 投影；Agent 运行结束谓词出现两次，先查 SDK 会话状态 |
| 访问与缓存 | storage 打开 SQLite；各 owner 写自己的表，搜索持有可重建索引 | [数据归属图](../../docs/system/HOME-DATA.md)与 `tooling/gates/table-owners.json`；框内表面缓存见 BL-458 |
| 配置与环境 | Home 路径由 storage 解析；发行合同、安装与服务配置由安装器读写 | `apps/local-host/src/installer`；同名 pathState 分别跟随链接、读取链接本身 |
| 错误与重试 | 动作错误码由合同与错误归属登记约束；调度租约和重试归 scheduler | `tooling/gates/error-owners.json`；同步错误有三处同体函数，核对错误类型和依赖方向 |
| 日志与观测 | 动作结算出口、ObservationSink、上报动作；采集归 observation | [观测覆盖](../../docs/horizontal/observation.md)；查询与持有入口各自包装打开存储 |
| 权限与身份 | Kernel 裁决，Host 建立调用上下文和请求有效期，账号合同来自 Auth | [安全不变量](../../docs/system/SECURITY-INVARIANTS.md)；设置入口与一般页面的权限范围不同，见 BL-settings-doors-web-entry |
| 命名与边界 | [词汇](../../docs/system/GLOSSARY.md)、包登记、导入门禁 | 本次遍历 75 个登记包的运行依赖无环；运行时调用、模块内 import 不在此结论内 |
| 公共工具 | SDK 提供跨 owner 的公开运行工具；contracts 保持底层 | `whole-units` 按码点和码元分别截断，BL-977 仍有复制 |
| 构建与测试 | pnpm/TypeScript、机器槽、定向测试运行器；原生 macOS 辅助程序和 Rust 同步另有构建入口 | `scripts/build-workspace.mjs`、`scripts/run-tests.mjs`；两份原生构建脚本递归计算源码修改时间 |

## 本批决策与验收

1. AC-01：依赖图含登记的所有包与运行边；源码检查以既有 boundary 命令验证。状态与责任链接回 owner，避免复制一份可编辑的规范。
2. AC-02：插件的动作文案、权限说明、权限是否必需、动作顺序和清单其余字段均保持。比较基线与迁移后真实登记的完整清单，并运行目录文字、Manifest 与翻译测试。采用 SDK 作者侧约定，只处理显式选择它的插件。手写明细可直接表达有独立语义的字段。
3. AC-03：安装器读取缺失文件返回空、其他 I/O 失败上抛，探测符号链接时保留各调用方的跟随策略。运行隔离临时目录上的链接、缺失和错误回归。
4. AC-04：共用文本前缀规则从 SDK 导入，按调用方的既有码点/码元、长度、扩展名和省略规则验证。
5. AC-05：Agent Run 的四种终态由现有公开合同判断。另一个判断明确包含待核对状态，用于展示停止推进或通知有待核对的轮次。向纯查询开放字符串输入，未知值返回假；页面可以移除类型强转。Prologue 原生 Run 事件、子任务和审批副作用仍服从各自合同。验证全部公开状态及未知值，核对恢复、晚到事件、Coding 报告和待核对事件的既有断言。
6. AC-06：消除动作合同公共入口及其子协议之间的静态运行值依赖环。子协议直接从错误定义取 ActionError；嵌套动作的客户端、授权组合和最终同步检查按已有职责归属。外部导出、错误类身份、冻结的提供方、权限校验顺序与回调次数保持。复量依赖，比较公共快照，运行嵌套授权、固定成果和动作调度回归。
7. AC-07：按一骏本次确认，在现有包边界检查中仅拒绝经过动作公共入口的静态运行值循环。回边可以跨多个文件；类型边与其他分量不受此规则限制。用真实打包依赖验证生效，包括包名自引用和仅用于类型的导入。
8. AC-08：Schedule 的遗漏运行处理器、Coding 的上手接手处理器和创作台的同步 owner 均可在新 ESM 进程里先于公开包入口加载。清单从动作声明或自身的同步声明取得数据，处理器只消费同一份声明；根导出、三份清单、动作、同步格式与权限沿用。先冷加载复现，再验证构建产物、清单与对应行为回归。
9. AC-09：记录查询、评测留存与管理动作在读库前刷新待写队列，打开失败一律报告 observation.store_unavailable。偏好快照仍直接读取已存设置，自动清理在库不可用时仍返回空。保留无库时释放留存的早退，以及写入前的授权与事务顺序。以隔离目录中的未落盘记录、不可打开的库与已有留存/管理回归验证。
10. 每批先核对替代方案和实际消费者，再迁移、删除、独立复审、构建和定向验证。各批证据及开放项在[进度与任务池](progress.md)。合并、发布、真实 Home、CI 和产品决定按仓库授权边界处理。
