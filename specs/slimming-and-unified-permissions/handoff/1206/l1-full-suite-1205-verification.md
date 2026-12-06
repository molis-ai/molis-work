# PR #2641 全量回归修复交付

代码已交付到 `d3a35bf6b6e94bc4a8b04274b09a57edae6f2efe`，CI 的重跑结果待统筹确认。已核对运行 [47582624442](https://github.com/molis-ai/molis-work/actions/runs/47582624442) 的失败分片和 48 个文件。19 个原红文件在本机整文件通过，共 146 项。其余 29 个的环境和证据列在下表。

## Git

- 起点为 `a8bfd93707d2a39ac3eec4a1e514f099d1d2d0e0`。已核对远端 main 为 `decb32d4fc8366fafd41167cbc2aff396de55397`。
- 普通合并提交为 `80fef68c922b5c75313ed757b07ec5f17e7b6b7f`。解开记忆服务与合同的四处冲突，保留 A2 的来源、撤回和批量操作语义，并保留 L1 正文和集合读取行为。合并后已运行 `pnpm merge:regenerate --all`。
- 原工作树的 `ORIG_HEAD.lock` 创建被沙箱拒绝。合并和修复在独立检出提交，两个提交都带指定的 Co-Authored-By。原工作树仍干净，分支仍在原起点。另一个干净检出从原起点导入 bundle 并执行了真正的快进，最终树与交付提交一致。
- bundle 只包含可从原起点快进的 Git 历史。无远端写入。

## 工程门禁

| 项目 | 实测 |
| --- | --- |
| Node 和 pnpm | 24.15.0 和 11.9.0 |
| 全仓构建 | `pnpm build` 退出 0 |
| 公开 API | `pnpm api:update` 更新 workspace 文件读取、动作执行上下文和插件公开动作类型三处快照，再次生成零差异 |
| 健康门禁 | `pnpm health:check --base origin/main` 通过，基线 decb32d4 |
| 测试类型门禁 | `pnpm typecheck:tests:check --base origin/main` 通过。诊断总数 3,379，与既有基线相同 |
| Git | `git diff --check` 和 `git bundle verify` 通过，最终树 `3cbbf87e23622a5a574354dd25ba1959d4bb68ff` |

## 根因和独立验证

1. Notes 的静态清单仍声明旧输入，SDK 还逐字比对输入和几个固定输出模板。现在校验必需字段及嵌套类型，允许插件扩展。官方、样例和夹具的读取把原始范围传给共享实现。实际 Schedule 提供方从超过 32,000 码点的正文中读取一个表情，修订号与整篇相同。打包 SDK 到示例安装的端到端文件通过。
2. 四个历史库的文件名都是 `molis-work.db`，它们是项目库。独立比对只发现 `plugin_overview_rows` 的两个文本约束有差异。重新生成相应建表语句，保留各库历史业务行。四个库均由真实 `LocalProjectDatabase` 成功打开并读到 Goals 记录。本轮无需迁移。
3. 分区库在核对基线之前切换 WAL，足以改动将被拒绝的文件，也让其他开库入口切回了固定版本库的持久日志模式。统一在核对基线和空间之后配置日志。普通库使用 WAL/NORMAL，参与共同提交的库使用 DELETE/EXTRA。在真实受管项目主库和 Pages 分区库之间提交一次，再在提交前注入一次失败。两个数据库重开后都只有成功记录。复制、预览、Cognia 和 Images 的源字节检查有独立实测。
4. 正常收集页面并不会注销提供方。症状来自 Kernel 将提供方的通用停止信号覆盖到调用方上下文，改变了身份和停用、撤权时可观察的拒绝原因。现在用 `execution_signal` 取消分页工作，调用方原信号及提供方自己的错误保留。29 项展示与分页合同测试通过，其中新回归在读完后再次调用，并分别验证调用方取消和提供方注销。个人预览的原安全用例也单独通过。
5. 材料阅读器原先依赖平台固定大小拒绝触发窗口模式。现在读取器对当次文件读取传入字节预算。实测默认整读以及跨 4 字节字符的分窗重组得到完全相同的正文。风险总览已按 `Page<T>` 消费，51 个对象通过两个页面全部读回。固定成果的来源 ID 恢复与现有模型编码器一致的拒绝，过期搜索游标恢复从第一页重读的提示。
6. 分屏失败时 CI 的 DOM 选区最终停在段末，编辑器只报告了锚点 9。该用例现在在焦点编辑器中使用真实方向键达到原断言的锚点 4。设置页只有用例总超时，无法确定卡在哪一步。两者均需专用浏览器重跑。

## 本轮补列的由拒变放

| 入口 | 行为与边界 |
| --- | --- |
| 插件文案和角色标题 | 插件名可完整保存 81 个双单元表情，语言包可读回 2,001 字符，角色标题可包含 1,001 个双单元表情。归属、有效引用、空值和标记校验继续生效。 |
| 角色工具和蓝图采纳查询 | 角色可声明第 101 个主机工具和第 101 个动作工具。一次蓝图读取可包含 129 个有效查询。重复工具、身份伪造和缺少操作类型仍会被拒绝。 |
| 草稿材料和上下文选择 | 模型草稿能收到第 60,001 个字符。上下文草稿保留第 601 个字符，候选接口接受 30 个选中目标。空白材料、缺字段和过时上下文仍有拒绝用例。 |
| 记忆原话 | 超过 400 个字符的原话可写入并逐字回读，包括中间的空格。原有记忆和敏感信息拒绝均有断言。 |
| 工作区、Git 和 Coding | Git 的文本差异可读回原 256 KiB 边界之后的末字。Coding 能读取 300,000 字符说明之后的 package.json 脚本，并能在有 1,100 个普通文件的目录发现项目清单。二进制、越界路径和损坏的 Git 索引仍按各自语义处理。 |
| 文档批次和工作流结果 | 宿主能解析超过 10 MiB 的普通文本并交付最后一个字符。Pages 可一次导入 101 篇合规文档。其单篇导入上限仍是 1,000,000 字节。工作流结果显示第 4,000 字之后的内容，脚本仍是普通文本。 |

Pages 对 50 个委托目标和 1,000,000 字节单篇导入的限制均保留。ZIP 仍检查条目总数、单项与合计解压字节和压缩比。未修改 S- 断言、超时或隔离名单。分屏用例涉及 S-30，仅更换光标输入方式。

## 48 个文件

| 原 CI 文件（均位于 tests/） | 整文件实测 | 原因与本轮处理 |
| --- | --- | --- |
| `action-read-history.test.ts` | Node 原生中止 | 预建 Goals 项目库的 overview 表约束落后。四个库均实开并读取历史记录。 |
| `agent-view-schema.test.ts` | 整文件通过，5 项 | 固定成果来源 ID 的注册端接受了模型边界会拒绝的值，现与既有编码器合同对齐。 |
| `assistant-card-outcomes.test.ts` | 整文件通过，8 项 | 动作执行覆盖调用方信号，破坏身份和取消结果，已分开两条信号。 |
| `blueprint-adoption-contract.test.ts` | 整文件通过，5 项 | 第 129 个采纳查询从旧拒绝改为正向合同断言。 |
| `clean-home-plugin-stores.test.ts` | 整文件通过，6 项 | 拒绝打开旧结构前已执行 WAL，文件头字节发生变化。现在先验基线。 |
| `coding-environment-boundaries.test.ts` | Node 原生中止 | 完整目录可含超过 1,000 项。新增末尾项目清单并验证 Coding 识别到 build 脚本。 |
| `coding-environment-failures.test.ts` | 监听 EPERM | 300,000 字符的合法清单可读，实际二进制和损坏索引仍应拒绝。 |
| `context-landing-flash-panes.e2e.test.ts` | 待专用浏览器 | CI 最终 DOM 和编辑器都停在行尾，唯一上报为锚点 9，预期 4。改用真实方向键到达锚点 4。待浏览器验证。 |
| `contextual-draft.test.ts` | 监听 EPERM，14 项通过 | 旧断言拒绝超过 600 字符的补充说明，现检查实际返回全文。原失败用例在内存 HTTP 传输上通过。 |
| `contextual-interaction.test.ts` | 监听 EPERM，44 项通过 | 旧断言拒绝 30 个目标，现断言 200 与对应候选。原失败用例在内存 HTTP 传输上通过。 |
| `dataset-actions.e2e.test.ts` | 待专用浏览器 | CI 固定版本计数为 0，失败位于发布路径。已修持久化日志模式，页面须复验。 |
| `form-actions.e2e.test.ts` | 待专用浏览器 | CI 固定版本计数为 0，发布路径依赖同一双库提交。页面须复验。 |
| `goal-event-document-history.test.ts` | Node 原生中止 | 历史 Goals 项目库与当前基线不符。四种历史库均已逐个实开。 |
| `goal-event-imported-requirements.test.ts` | 整文件通过，4 项 | 旧项目库夹具违反当前建表基线，保留原有历史数据重生 DDL。 |
| `goals-project-database-refusal.test.ts` | 整文件通过，12 项 | CI 实际在注册 Notes 示例时先被协议拒绝。原结构和版本拒绝用例整文件通过。 |
| `goals-query-actions.test.ts` | 整文件通过，4 项 | 查询动作打开历史项目库时遇到基线差异。改四份项目库夹具。 |
| `home-pages-service.test.ts` | Node 原生中止，此前 3 项通过 | 原个人预览把提供方信号误认为来访身份。原失败 S-home-page-authority 用例单独通过。 |
| `host-action-registration.test.ts` | 整文件通过，6 项 | 超过 60,000 字符的草稿材料允许传递。核对模型端收到的末字。 |
| `memory-service.test.ts` | 整文件通过，31 项 | 旧断言要求拒绝 400 字符以外的原话。核对持久化全文和既有记录。 |
| `pages-import-files.test.ts` | Node 原生中止 | 旧断言混合宿主普通文本、压缩档和 Pages 自身限额。直测 101 篇完整导入、宿主 10 MiB 以上正文和 Pages 单篇拒绝。 |
| `pages-mcp.test.ts` | Node 原生中止 | 固定版本共同提交曾因 SQLite 日志模式被重设而拒绝。受管主库和实际 Pages 库的提交、回滚均已实测，stdio MCP 端到端待复跑。 |
| `pages-project-binding.test.ts` | 监听 EPERM | 发布路径返回 503，使原本的项目绑定断言到不了。已修共同提交。 |
| `pages-publication.e2e.test.ts` | 待专用浏览器 | 中断与重试用例得到共同提交存储错误。底层双库验证通过，页面须复验。 |
| `plugin-development-artifacts.test.ts` | 整文件通过，9 项 | 开发安装先触发 Notes 示例的旧协议校验。 |
| `plugin-english-name-declaration.test.ts` | 整文件通过，7 项 | 长插件显示名从旧拒绝改为检查逐字保留。 |
| `plugin-messages.test.ts` | 整文件通过，4 项 | 长翻译从旧拒绝改为检查解析后全文。 |
| `plugin-sample-equal-standing.test.ts` | Node 原生中止，此前 1 项通过 | 示例旧 schema 被判定协议无效。其 Manifest 检查通过，带浏览器及宿主的部分须复跑。 |
| `plugin-sample.e2e.test.ts` | 整文件通过，1 项 | 打包后的示例在模块加载阶段因旧协议被拒。完整打包与安装路径已通过。 |
| `plugin-small-ux.e2e.test.ts` | 待专用浏览器 | Pages 返回页面后找不到刚固定的空文档。发布路径依赖共同提交，DOM 须复验。 |
| `ppt-actions.e2e.test.ts` | 待专用浏览器 | 固定版本与恢复流程失败。修共同提交并把可取消的列表读取接到执行信号。 |
| `risk-plugin.test.ts` | Node 原生中止，此前 1 项通过 | 消费者读旧 subjects 字段。现检查 items、游标、摘要、起始动作和正文范围，另实测 51 项分两页。 |
| `role-template-sdk.test.ts` | 整文件通过，9 项 | 长角色标题和工具列表改成正向验收，重复工具及伪造字段拒绝仍在。 |
| `runtime-provider-identity.test.ts` | 整文件通过，7 项 | 提供方身份测试被示例 Notes 注册错误抢先打断。 |
| `security-invariants-cognia-sync.test.ts` | 整文件通过，3 项 | 预期拒绝且源文件原样保留，原先过早切换 WAL。 |
| `security-invariants-images-sync.test.ts` | 监听 EPERM，2 项通过 | 错误版本的 Images 库在拒绝时已被写过。原 PCSYNC-12 在独立进程通过。 |
| `security-invariants-pages-delegation.test.ts` | Node 原生中止，此前 2 项通过 | Pages 自有的 50 个委托读取目标边界丢失。原读取、权限和拒绝用例单独通过。 |
| `security-invariants-plugin-install.test.ts` | 嵌套 sandbox-exec 被拒，34 项通过 | Notes 旧定义抢占了保留前缀的拒绝。对应 5 个用例单独通过。 |
| `security-invariants-plugin-materials.test.ts` | Node 原生中止 | 在途提取被停用时，通用的来源已停止错误抢占插件自己的拒绝。 |
| `security-invariants-plugin-owner-files-lifecycle.test.ts` | Node 原生中止 | 异步写入停用时通用提供方错误覆盖了真实调用拒绝，已恢复原检查顺序。 |
| `security-invariants-project-copy-preview.test.ts` | 整文件通过，8 项 | 预览会改变源插件库的字节。修正开库顺序和持久日志模式。 |
| `security-invariants-project-copy.test.ts` | 整文件通过，14 项 | 项目复制的源字节检查失败。修复与预览共用的开库路径。 |
| `security-invariants-sandbox-owner-files.test.ts` | 嵌套 sandbox-exec 被拒，3 项通过 | 安装停用后动作需保留插件自己的权限错误。执行取消已与调用身份分离。 |
| `settings-viewport.e2e.test.ts` | 待专用浏览器 | CI 的 1024×400 设置页面用例在 60 秒总时限中止，没有具体选择器或失败步骤。根因待集成专用浏览器核实。 |
| `side-materials-reader.e2e.test.ts` | 待专用浏览器 | 侧栏依赖旧平台文件大小拒绝才请求窗口，DOM 的下一段没有出现。改为阅读器显式选窗口大小。 |
| `system-materials-actions.test.ts` | Node 原生中止 | 窗口读取、引用指纹和截取内容应来自同一次实际读取。已验证跨 Unicode 字节边界拼回完整原文。 |
| `system-search-host.test.ts` | 监听 EPERM | 无效搜索游标的异常提示丢失恢复指引。恢复原提示与错误码。 |
| `workflows-action-steps.e2e.test.ts` | 待专用浏览器 | 旧断言只检查前 4,000 字并要求显示节选。现核对完整结果、惰性 HTML 和窄屏布局。 |
| `workspace-git-read.test.ts` | 整文件通过，3 项 | 旧断言要求大于 256 KiB 的差异报过大。现从真实 Git 工作树读取并逐字比较末尾。 |

## 复跑与环境

标准入口在创建隔离的回环服务时报告 `listen EPERM 127.0.0.1`。离线文件通过机器重任务槽逐文件调用同一 Node 测试运行器，每个文件使用独立 Home 和文件型测试 secret 后端。macOS 的 `/var/folders` 路径经过符号链接，记忆与安装包安全检查需要真实普通文件路径。用真实临时目录复跑后，记忆文件 31/31，插件安装文件 34 项通过，余下两项为嵌套 sandbox-exec 启动被拒。

浏览器组共 9 个文件，另有一个混合文件 `plugin-sample-equal-standing` 的浏览器场景留给统筹。环境中指定的独立测试浏览器不存在。原生中止为 Node 24.15.0 的 `InternalCallbackScope::Close` 断言，部分文件在运行到真正关心的断言之前就中止。对同一历史用例改用 Node 的另一种 AsyncLocalStorage 实现或单进程测试隔离也得到原生中止。专用浏览器、真实回环端口及允许启动 ExtensionHost 的机器须复跑表中未整文件通过的 29 项，并在集成分支跑全套。

另行单跑的原断言包括 Pages 委托显示、图片错误基线拒绝、个人预览身份和保留前缀拒绝。两个 Contextual HTTP 原失败用例通过内存中的 IncomingMessage/ServerResponse 传输执行，验证了实际处理器、JSON 响应、601 字符和 30 个目标。真实监听仍在交接范围。

生产路径脚本可从已构建的仓库根目录运行。脚本只操作临时 Home 和两个临时数据库。

```sh
notes="/Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f"
node scripts/machine-slot.mjs run test --label l1-handoff-probes -- \
  node --import tsx --input-type=module < "$notes/l1-full-suite-1205-probes.mjs"
```

## 快进原工作树

```sh
repo="/Users/yijun/code/molis-work/.claude/worktrees/113-l1-paging-1205"
notes="/Users/yijun/Library/Application Support/Claude/side-session-notes/local_cda38eb8-f465-4782-b1f0-2e096bb6802f"
git -C "$repo" fetch "$notes/l1-full-suite-1205.bundle" refs/heads/s/113-l1-paging-1205 &&
  git -C "$repo" merge --ff-only FETCH_HEAD
```
