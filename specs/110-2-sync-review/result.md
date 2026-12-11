# T3 · 110-2 同步收窄复查结果

工作分支 `lane/110r-sync`，起点 `a6703b7fc5`。实现及测试截至 `c55be92e43`。五个改动包构建成功，三个仓库检查通过。定向行为测试按不同用例计共 97 项，85 项通过，12 项在受限环境中失败。真实外装包在关闭分区后的上传仍待验证。

## 逐项交付

下表中的 Host 文件位于 `apps/local-host/src/`，语言包是 `apps/workbench/resources/locales/{zh,en,ja}.json`。

| 项目 | 实现与文件 | 行为验证 |
| --- | --- | --- |
| S1 · 统一准备 | `plugin-platform.ts` 新增只用于分区目录的 `PartitionPluginEntry`，要求每个条目提供 `preparePartitionSync()`。`home-side.ts` 为进程内夹具提供空操作。`installed-code-definition.ts`、`native-plugin-release-artifact.ts`、`partition-installed-entries.ts`、`project-plugins.ts` 将代码包已有的准备函数交给条目。`partition-plugin-host.ts` 从同一条目交出准备函数与数据绑定，移除了可选方法的类型断言和重复查找。`runtime-sync-discovery.ts` 逐插件准备，在既有 `hostLog.warn` 通道记录分区、插件和错误码。普通异常使用 `sync.unavailable`，账号撤销直接中止。 | `tests/builtin-sync-bindings.test.ts` 的故障用例通过。关闭分区后，第一个夹具加载失败，第二个夹具的数据经同步协调器到达测试服务并收到回执。另验了无码异常、诊断不含异常正文、撤权中止以及分区保持关闭。外装代码包的已有测试扩展到真实安装、出站数据、上传回执和停用，当前环境在安装时拒绝启动扩展进程。同步包装夹具 `tests/runtime-sync-reference.test.ts` 也已接上正式合同。 |
| S2 · 启用清单拒绝文案 | `sync-error-keys.ts` 和三语语言包增加 `catalog.sync_enablement_invalid`、`catalog.sync_enablement_scope`、`catalog.sync_enablement_waiting` 的映射及文案。 | `tests/sync-catalog-locales.test.ts` 通过同步 HTTP 处理器按请求语言核对每个码及其拒绝文案。 |
| S3 · 普通异常改为有码拒绝 | `personal-catalog-sync.ts` 对非本人空间使用现有的 `catalog.sync_project_scope`。`project-catalog-contract.ts` 定义项目资料和启用清单各自的不可用错误。`personal-catalog-sync.ts`、`personal-enablement-sync.ts` 分别抛出这两个 `ActionError`。`sync-error-keys.ts` 和三语包提供相应文案。 | `tests/security-invariants-project-metadata-sync.test.ts`、`tests/security-invariants-partition-enablement-sync.test.ts` 验证异空间与不可用资料库的错误类别和码。损坏资料库原件的字节检查保留。三语 API 测试通过。 |
| S4 · 两条等待路径 | `modules/projects/src/partition-enablement.ts` 和 `index.ts` 提供同一个数据库断言 `assertPartitionEnablementReady`。`project-catalog.ts` 用当前目录连接调用它。`personal-enablement-sync.ts` 的接收准备与 Projects 的事务内写入共用同一判断、错误码和 `details.sync_waiting: true`。回收分区已有记录，仍能接收启用清单。 | `tests/security-invariants-partition-enablement-sync.test.ts` 8/8。未就绪时准备与写入均得到预期等待标记。实际接收把记录列入等待，目录到达后重试成功，等待项清除且无回传。 |
| S5 · 单一文档范围 | 已核对 `packages/contracts/src/platform/plugin-sync-registration.ts`，`BuiltinSyncBinding.scope` 已收窄为 `home-document`。正式平台目录只绑定 Shelf 的 `copies`。`sync-activation.ts` 删除不可达判断，继续按插件身份及声明文件检查。`tests/builtin-sync-bindings.test.ts` 的两个旧夹具改用正式合同。 | 绑定标识、乱序、依赖、授权无副作用及 Shelf 文件归属检查通过。 |
| S6 · 集合名随语言 | `personal-catalog-sync.ts`、`personal-enablement-sync.ts` 构造时从三语包取名。`modules/sync-replication/src/index.ts` 提供集合状态及带集合标识的问题。`personal-sync-words.ts` 在返回设置页和错误摘要时按请求语言取名。工作台 `apps/workbench/src/settings-sync.ts` 在同步选择、冲突详情、历史列表使用该标题。 | `tests/sync-catalog-locales.test.ts` 用同一个服务和两份注册连续请求英、日、中三种语言，核对每个标题。 |
| S7 · 日志包错误码 | `packages/sync-journal/src/project-replica-sync-errors.ts` 将八个自有错误改为 `sync_journal.sync_*`。`modules/sync-replication/src/index.ts` 同步更新丢回执后的解码判断。`sync-error-keys.ts`、三语包与五份旧码消费测试均已更新。运行代码中这八个旧码的引用为零。 | `tests/sync-catalog-locales.test.ts` 验证八个顶层码、细分原因与每种语言的呈现。另验了丢回执重试、繁忙、冲突、范围拒绝、超限及复制等待。对应文件与未跑通场景见下表。 |

## S1 需要确认的基线差异

工单描述内置插件将在 129-1 才加载进扩展进程。起点代码的实际调用链已经是 `registeredNativePlugin → builtinCodeDefinition → extensionCodeDefinition`。关闭分区后，内置插件的同步实现也依赖该定义加载的 worker。当前提交保留基线已有的真实加载，进程内夹具立即完成准备，发现方对两类都调用同一必填方法。工单中“内置插件立即空操作”这一项仍待一骏确认。129-1 的迁移工作未在此批实施。

## 构建与检查

使用 `source ~/.nvm/nvm.sh && nvm use 24.15`，实际 Node 为 24.15.0，pnpm 为 11.9.0。新工作树先按工作区依赖顺序构建所需产物。Swift 默认模块缓存被环境拒写后，将 `CLANG_MODULE_CACHE_PATH` 指向临时目录，原生助手随 Local Host 正常完成编译。

| 命令 | 结果 |
| --- | --- |
| `pnpm --workspace-concurrency=1 --filter @molis-ai/molis-work-sync-journal --filter @molis-ai/molis-work-module-sync-replication --filter @molis-ai/molis-work-module-projects --filter @molis-ai/molis-work-app-workbench --filter @molis-ai/molis-work-app-local-host run build` | 5 个包均成功，构建经 machine-slot 排队 |
| `pnpm health:check` | 通过，含安全不变量、翻译与拒绝断言检查 |
| `pnpm boundary:check` | 通过，67 个包，0 个错误 |
| `pnpm lint:ci` | 通过 |
| `git diff --check a6703b7fc5` | 通过 |

## 定向行为测试

首先运行了以下仓库命令。测试入口在为每个文件探测空闲端口时收到 `listen EPERM 127.0.0.1`，该次没有执行用例。

```sh
MOLIS_WORK_TEST_JOBS=1 node scripts/run-tests.mjs --verbose \
  tests/sync-catalog-locales.test.ts \
  tests/security-invariants-partition-enablement-sync.test.ts \
  tests/security-invariants-project-metadata-sync.test.ts
```

补验采用相同 Node 和底层测试入口 `node --import tsx --test --test-concurrency=1 [筛选参数] tests/<文件>`，每次一个文件、独立临时 Home、`NODE_ENV=test`、`MOLIS_WORK_TEST_JOBS=1`、文件密钥后端与空加密密钥，并将测试 Web URL 指向 `http://127.0.0.1:0`。未运行全量或浏览器批。复跑相同用例计一次。

| tests/ 下的文件 | 通过 / 执行 | 失败或筛选说明 |
| --- | ---: | --- |
| sync-catalog-locales.test.ts | 3/3 | 目录拒绝、两个标题与八个日志错误码的三语呈现 |
| security-invariants-partition-enablement-sync.test.ts | 8/8 | 含等待恢复与两处标记 |
| security-invariants-project-metadata-sync.test.ts | 19/20 | 个人回收 HTTP 服务器监听回环被拒 |
| builtin-sync-bindings.test.ts | 5/7 | 故障隔离、继续上传和撤权通过。真实内置集合及外装包用例各一项失败，macOS 拒绝嵌套 sandbox-exec |
| runtime-sync-reference.test.ts | 0/1 | 筛选 B2R-07，内置 Todo 的 worker 启动受限，未取得数据绑定 |
| plugin-sync-foundation.test.ts | 12/12 | 含日志繁忙及冲突 |
| security-invariants-coding-sync.test.ts | 8/9 | S-116 新码与冲突类别通过。SDK 会话往返的回环服务监听被拒 |
| security-invariants-images-sync.test.ts | 2/6 | 超限码通过。四个图像服务夹具监听回环被拒 |
| security-invariants-project-copy.test.ts | 16/19 | 四个本地主人的复制范围及类别拒绝通过。三个图像复制用例监听回环被拒 |
| security-invariants-project-copy-journal.test.ts | 11/11 | 含依赖等待与回执保留 |
| personal-sync.test.ts | 1/1 | 筛选 `lost upload receipt`，重试后无重复写入且保留较新编辑 |
| **合计** | **85/97** | **9 项回环监听受限，3 项扩展进程受限** |

## S- 用例改动

- **S-sync-enablement-own-choice** 加严了两个已有用例。分区缺席的模块用例核对等待类别、标记及日志的自动重试恢复。Host 用例核对准备时同一码和标记，也验证了不可用清单的有码拒绝。已有无越权、无代建、无回传断言保留。
- **S-116 PCSYNC-22/23** 将预期繁忙码换为 `sync_journal.sync_busy`，新增 `kind === 'conflict'`，定向通过。
- **S-123 图像复制** 将源端写入拒绝改为精确匹配 `sync_journal.sync_scope` 和 `kind === 'forbidden'`。该用例在启动回环夹具时受阻，本机未到达这条断言。

本批未新增生产数值常量。提交均在当前工作分支，未推送、开 PR 或合并。
