# 去签名分支合并报告

负责人 Codex。工作树为 `/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58`，分支为 `x/113-x-designing-tail-1205`。原分支头为 `ddb47a4c96`，本次合入的 `MERGE_HEAD` 与本地 `origin/main` 均为 `decb32d4fc`。

30 个冲突文件的工作树内容已合并。插件按 UUID 找到安装，按已确认的内容摘要读取包。相同内容可直接识别，内容变化走替换确认。作者名保留作展示。main 的角色保存、Coding 分区、设置目录、会话授权、能力发现分页和开发期提醒均保留在各自路径上。

## 逐文件处理

| 文件 | 合并结果 |
| --- | --- |
| `apps/local-host/src/agent-definitions/kit-report.ts` | 能力包里的角色和提示词采用 main 的分区启用状态 `kitEnabled`，保留受保护提示词的过滤和多语来源名称。来源只取安装记录、清单与显示名称。 |
| `apps/local-host/src/agent-definitions/skill-catalog-host.ts` | 本机自编技能包按作用域 UUID 与本机创作记录识别，按安装摘要读取包。保留 main 对目录展示和实际执行状态的分别判断。 |
| `apps/local-host/src/agent-definitions/skill-catalog.ts` | 本人浏览技能目录和能力包时共用分区展示状态，回合发现和正文读取仍核对安装是否运行。整包导出取决于实际持有的内容包。 |
| `apps/local-host/src/assistant/assistant-round-materials.ts` | 保留 main 的材料顺序、完整角色材料与资源预算处理。目录中的短句柄映射到本轮冻结的 `SkillSelection`，插件角色仍按插件 UUID 和角色 ID 选择。 |
| `apps/local-host/src/kit-actions.ts` | 活跃包采用 `kitEnabled` 和安装记录的 `last_package_change`。卸载且留存数据的包从安装摘要指向的清单取名，读不到清单时显示 UUID。 |
| `apps/local-host/src/platform-sync-catalog.ts` | 角色同步切到 main 的 `records` 集合。同步选择项沿用插件 ID、集合 ID 和协议所需的 `schema_version`。 |
| `apps/local-host/src/plugin-actions-client.ts` | 保留 main 对本人直接粘贴链接的判断，调用链继续传递本轮选中的 `SkillSelection`。 |
| `apps/local-host/src/plugin-default-bindings.ts` | 默认端口按来源 UUID 和端口核对授权，通过 main 的连线接口查找本实例及同分区其他实例的来源。撤权后拆除自动连线，保留本人选择。 |
| `apps/local-host/src/plugin-trust-actions.ts` | 安装提供方使用 main 的多语标题，本机技能导入继续使用普通内容包。保留已有安装、预览和确认动作，删除本机签包动作。 |
| `apps/local-host/src/workbench-renderer.ts` | 保留 main 的舞台渲染接口及精确安装引用，注释使用已安装插件包的表述，并与当前接口参数一致。 |
| `apps/workbench/src/settings-prompts.ts` | 采用与 main 相同的提示词页，保留系统与插件两组、筛选、编辑、恢复默认和来源名称。已核对页面没有署名指纹展开区。 |
| `docs/platform/PROLOGUE-AI.md` | 保留按运行时资源配置整份交付材料的说明。技能按 `SkillSelection` 冻结，插件定义按 UUID 及作用域中的安装记录登记。 |
| `docs/system/security-invariants/S-105.md` | Agent 声明里的未知字段在预览中忽略、开发时提醒，安全块继续严格校验。交付复核改用插件 UUID、所读内容、安装世代、作用域与用户修订，对应测试引用一并保留。 |
| `docs/system/security-invariants/S-18.md` | 保留 main 的角色保存事务和提交前撤权回滚，合入本分支对已安装代码包后台运行及分区库的表述与测试标题。 |
| `docs/system/security-invariants/S-47.md` | 保留页面与文案绑定原 WebSession、本机控制凭据隔离、撤销后阻止在途副作用的用例。已装包舞台与懒加载测试引用使用本分支的真实标题。 |
| `docs/system/security-invariants/S-partition-isolation.md` | 保留同一 UUID 确认替换后的归属，加入 main 的同分区事件投递、端口发现、跨分区拒绝及对应测试。 |
| `docs/system/security-invariants/S-sandbox-presentation.md` | 保留 main 允许输出附加字段的规则，以及对写入、联网、模型调用和计费的拒绝。动作的外发标志经包内容校验与宿主读取保留。 |
| `horizontal/agent-host/src/adapters/prologue-action-gateway.ts` | 能力搜索保留 main 的游标与分页大小。读取工具的说明与实现统一使用本轮句柄或完整的 `SkillSelection`。 |
| `packages/plugin-runtime/src/supervisor-releases.ts` | 默认连线通过 main 的回调查本实例及同分区其他实例，按来源 UUID 判断是否由宿主构建提供。安装参数只消费这个布尔结果。 |
| `plugins/native/coding/src/start-round.ts` | Coding 按 main 的路径从当前角色读取工具，去掉按旧角色版本复用工具的导入。技能参数继续使用冻结的 `SkillSelection`。 |
| `skills/molis-prologue-ai/SKILL.md` | 同时保留 UUID、已审包内容和技能选择的指引，以及 main 对本人粘贴地址、Agent 再次读取公网地址和系统代理的说明。 |
| `tests/fixtures/goal-event-history/approved-completed.sql` | 项目库只保留四个插件的无签名登记，移除 Coding 的旧登记。17 个目标、7 条工作事件与 main 一致。 |
| `tests/fixtures/goal-event-history/approved.sql` | 同步采用 UUID 登记并移除 Coding 的旧登记。17 个目标、8 条工作事件与 main 一致。 |
| `tests/fixtures/goal-event-history/imported.sql` | 同步采用 UUID 登记并移除 Coding 的旧登记。16 个目标、1 条工作事件与 main 一致。 |
| `tests/fixtures/goal-event-history/mixed.sql` | 同步采用 UUID 登记并移除 Coding 的旧登记。17 个目标、5 条工作事件与 main 一致。 |
| `tests/kit-catalog.test.ts` | 合并个人角色始终引用当前内容、其他有版本条目显示标签、分区隔离、多语、导出权限及来源无信任档位的断言。main 新增的安装场景改用普通内容包夹具。 |
| `tests/personal-sync-creative.test.ts` | 在真实同步场景中按 UUID 选择角色的 `records` 集合，保留 A2 的角色创建、传输和接收端内容断言。 |
| `tests/project-plugin-database-refusal.test.ts` | 采用 main 搬库后的场景，用 Feed 的项目表验证列结构损坏，用 Schedule 验证库结构版本不符。保留只停故障插件、Coding 仍能打开和数据库原样保留的断言。 |
| `tests/security-invariants-sandbox-agent-bodies.test.ts` | 用同一作者标签的普通包比较加入未知 Agent 字段前后的正文、声明和权限，保留干净包的角色 ID 断言、预览零写入及安全块拒绝断言。 |
| `tooling/plugin-cli/src/cli.ts` | `pack` 返回 UUID、输出路径和 main 的作者提醒。`validate` 保留同类提醒，打包输出和命令列表均去掉包签名操作。 |

## 验证

| 检查 | 结果 |
| --- | --- |
| 全仓冲突标记 | `git grep -n '^<<<<<<<\|^>>>>>>>'` 无输出，退出码 1 表示没有匹配。另外逐一检查了这 30 份工作树文件中的三种标记。 |
| 构建 | 使用 Node `v24.15.0`、pnpm `11.9.0`，运行 `node scripts/machine-slot.mjs run build --label codex-merge -- pnpm build`，退出码 0。首次构建完成 71 个包，最后两处注释整理后复跑也通过。终端客户包有两条 xterm 默认导出的 esbuild 警告，首次全量包构建另有一条设计系统副作用导入警告。 |
| 模块边界 | `pnpm boundary:check` 退出码 0。检查了 71 个包、4,357 个源文件、24,296 条导入和 251 条依赖边，`errors` 为空。 |
| S-20 | 对工作树调用现有 `securityInvariantProblems`，以 `git ls-files --deduplicate` 保证合并索引的多个 stage 只按一个文件计算，得到 0 个问题。五份 S- 文档的正文引语为 0，测试列的 166 个标题片段逐一匹配对应测试文件。 |
| SQL 夹具 | 四份 SQL 与各自的 main 版本分别载入空 SQLite 库。逐行比对所有 `goal*` 表与去签名后的插件登记，每份均一致。每份项目库都有 4 条插件登记，Coding 项目表和登记均为 0。 |
| 差异 | 对 HEAD、MERGE_HEAD 分别运行这 30 个文件的 `git diff --check`，均通过。 |

另有 **44 条原有定向用例通过**，所执行用例失败数为 0。

| 测试文件 | 通过 | 覆盖内容 |
| --- | ---: | --- |
| `security-invariants-sandbox-agent-bodies.test.ts` | 12 | S-105 预览、未知字段、权限与正文、拒绝和零写入 |
| `plugin-authoring.test.ts` | 7 | 作者在校验、打包与 CLI 中得到提醒 |
| `project-plugin-database-refusal.test.ts` | 4 | 独立分区的 Coding 打开、共享项目库故障隔离 |
| `personal-sync-creative.test.ts` | 5 | 角色记录与其他集合跨 Home 同步 |
| `kit-catalog.test.ts` | 2 | 角色声明校验与目录汇总 |
| `plugin-trust-view.test.ts` | 1 | UUID-10 替换说明的中、英、日文，含作者变化、继承的数据与权限、已连接账号及先卸载选项 |
| `security-invariants-plugin-install.test.ts` | 3 | UUID-02 相同内容重装、内容变化确认、作者名变化及失败恢复 |
| `security-invariants-default-consent.test.ts` | 8 | 默认来源的 UUID 授权、撤权、重启及本人选择保留 |
| `plugin-events.test.ts` | 2 | B1 的 PEV-X02 与 PEV-X03，验证跨分区拒绝及同分区实例停用、恢复时的投递 |

另在临时 Home 上直接调用真实宿主动作验证了个人空间的目录路径。能力包与技能目录都列出 Todo 的两个已启用技能，二者条目一致，来源只带类型与 UUID。在 Home 实例尚未运行时读取两份正文，均返回 `plugin_disabled`。

## 需区分的边界与未验证项

- `SkillRef` 的稳定身份只有插件 UUID 和技能 ID。`SkillSelection.version`、安装 ID 和安装世代用于核对本轮实际选择。提示词显示标签、同步的 `schema_version` 和数据库结构版本也各有现行消费者，本次按各自合同保留。
- `supervisor-releases.ts` 的 Native 发行物恢复仍有一段按版本选取兼容发行物的逻辑，两侧原先都存在，该文件将其归到 X-5a。舞台的既有安装引用也仍核对版本、安装世代和摘要。本次只合并来源查找与去签名的改动，未改写这两条既有合同。
- 仓库测试运行器初始化临时 Home 时需要监听回环端口，沙箱返回 `listen EPERM 127.0.0.1`。定向测试使用同一 Node 测试入口、独立临时 Home 和文件凭据存储。能力包文件中需要真实 HTTP 的 9 条原用例未运行，其中包括设置页操作及项目间可见性。

## Git 状态

Git 保持未提交的 merge 状态。30 个文件在索引中仍是 `UU`，各 stage 与开始时相同。回放脚本、夹具和测试保留既有删除。CI 权重文件与 `MERGE_HEAD` 内容一致，第 19 行仍是 `tests/replay-plugins.test.ts`。
