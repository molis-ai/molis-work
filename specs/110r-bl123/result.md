# T5 · BL-123 交付结果

基线 `3c74bbcf70`，分支 `lane/110r-bl123`。storage 源码对服务合同的引用已清零，四个改动包构建和三项门禁通过。95 个定向测试文件中 47 个整文件通过，48 个未全绿。核心账本、遗忘和证据持有的四份文件 44/44 通过。

## 改动与归属

| 任务 | 位置 | 结果 |
| --- | --- | --- |
| 记忆存储 | [三个适配器](../../horizontal/memory/src/storage/)、[记忆包入口](../../horizontal/memory/src/index.ts)、[storage 入口](../../packages/storage/src/index.ts) | `memory-ledger.ts` 管旁表与事务，`memory-ledger-retention.ts` 管留存清理，`memory-forgetting.ts` 管遗忘文件。原来从 storage 公开的 12 个记忆接口均改由记忆包导出。只读快照经 storage 既有的 `openHomeSqliteFile(path, { readOnly: true })` 打开私有副本。 |
| 记忆调用方与依赖 | [Host 登记](../../apps/local-host/src/home-stores.ts)、`apps/local-host/src/{installer/home,memory/memory-host,memory/memory-initialization,project-deleted-owners}.ts`、`scripts/memory-evaluation/environment.mts`、测试和夹具 | Host 将记忆表与遗忘文件登记给记忆服务，共用 Home 数据库块仍由 storage 管理。记忆包的 `package.json`、`pnpm-lock.yaml` 及工作区包清单均声明 storage。storage 原有的 contracts 和 plugin-sdk 仍有生产调用。 |
| 证据账本 | [evidence-ledger.ts](../../packages/storage/src/adapters/evidence-ledger.ts)、[平台权限合同](../../packages/contracts/src/platform/plugin-source-pull.ts)、`packages/contracts/package.json`、`tests/feed-evidence-holds.test.ts` | `EvidenceHolder`、`EvidenceHoldRecord` 由账本定义并从 storage 根导出。账本的两个回收入口和原测试都读取 `PLUGIN_EVIDENCE_COLLECT_PERMISSION`。删除 `services/evidence.ts`、其子路径导出及重复权限名。 |
| 文档与 BL | [包边界](../../docs/system/PACKAGE-BOUNDARIES.md)、[SSOT](../../docs/SSOT-MATRIX.md)、三个包的 README、记忆服务文档、S-07 与 S-memory-pair-query 的代码路径 | 依据 `git log --grep='结清 BL'` 中的 `c2f8104776` 先例删除活条目，在[墓碑主表](../../docs/backlog-removed.md)末行登记。项目副本已在基线归入 `modules/sync-replication`。 |

## 计数与检查

| 检查 | 结果 |
| --- | --- |
| `git grep -n 'contracts/services' 3c74bbcf70 -- packages/storage/src` 与当前树同范围比较 | 从 4 文件、6 处降至 0 文件、0 处。当前查询输出为空，退出码为 1。 |
| `packages/contracts/package.json` 的实际导出 | 子路径 100 → 99，加根入口共 101 → 100。旧 SSOT 记为 97 个子路径、98 个键，已按实际值校正。 |
| `pnpm health:check` | 通过，含安全不变量与表所有权检查。 |
| `pnpm boundary:check` | 通过，67 个包、99 个合同子路径、0 个错误。初跑发现一处包清单与 manifest 的依赖声明不一致。在 `scripts/workspace-packages.mjs` 的 `horizontal/memory` 条目如实登记 storage 后通过。此处改动仅一条包元数据，门禁规则和例外清单改动均为零。 |
| `pnpm lint:ci` | 通过，检查 4,459 个文件。 |
| 构建产物与基线比对 | 从构建后的两个包根逐个检查了 12 个记忆接口，核实 Host 登记的主人及旧证据子路径拒绝导入。记忆和证据的两段建表 SQL 均与基线逐字相同。 |
| 测试与安全断言差异 | 48 个测试文件和 4 个夹具更新导入或权限常量名。对照基线，移除这些名称差异后，测试正文相同。7 个 `security-invariants-*.test.ts` 文件只换导入，所有 S 编号断言保留。 |

Node 为 `v24.15.0`，pnpm 为 `11.9.0`。四个改动包的构建命令如下。为启动 Host 测试，还按依赖顺序构建了工作区依赖、桌面与服务端、根启动器、内容包和内置插件。

```sh
source ~/.nvm/nvm.sh && nvm use 24.15
pnpm --filter @molis-ai/molis-work-contracts run build
pnpm --filter @molis-ai/molis-work-storage run build
pnpm --filter @molis-ai/molis-work-service-memory run build
pnpm --filter @molis-ai/molis-work-app-local-host run build
```

本机验证使用已有的依赖。沙箱内 pnpm 无法写入原全局 store，离线安装的供应链元数据校验也无法访问 registry。本工作树补了记忆包指向既有 storage 包的本地链接，构建时设置 `pnpm_config_verify_deps_before_run=warn`，Swift 与 Clang 缓存指向临时目录。新环境从头安装依赖未验证。

## 定向测试

仓库入口按要求执行了以下命令。它在准备隔离环境时尝试监听空闲回环端口，返回 `listen EPERM 127.0.0.1`，未启动测试文件。

```sh
MOLIS_WORK_TEST_JOBS=1 node scripts/run-tests.mjs tests/memory-forgetting-facts.test.ts
```

补验使用同一 Node 与 tsx 测试入口，每次一个文件、一个机器槽和一个独立 Home，串行运行。下面的命令可从工作树根复现单份文件的补验。临时目录先解析到真实路径，以满足快照文件原有的路径校验。

```sh
t5_case() (
  t5_tmp=$(mktemp -d) || exit 1
  t5_tmp=$(cd "$t5_tmp" && pwd -P) || exit 1
  trap 'rm -rf -- "$t5_tmp"' EXIT
  mkdir "$t5_tmp/home"
  node scripts/machine-slot.mjs run test --label T5 -- env \
    NODE_ENV=test TMPDIR="$t5_tmp" MOLIS_WORK_HOME="$t5_tmp/home" \
    MOLIS_WORK_WEB_URL=http://127.0.0.1:0 MOLIS_WORK_TEST_JOBS=1 \
    MOLIS_WORK_SECRET_BACKEND=file MOLIS_WORK_ENCRYPTION_KEY= \
    node --import tsx --test --test-reporter=tap --test-concurrency=1 "$1"
)
t5_case tests/memory-ledger-transaction.test.ts
```

- 四份核心文件分别为遗忘事实 25/25、账本事务 8/8、干净 Home 基线 3/3、Feed 证据持有回收 8/8。另有遗忘服务 16/16、项目遗忘并发 6/6、证据共享密钥 8/8。分区服务文件中，跨分区持有、未授权回收及卸载清理相关用例通过；该文件随后在 S-98 的真实 Host 阶段进程中止，四个 S-98 用例未能完成验证。
- 共记录 **703 个通过项、101 个失败记录**。其中，15 个文件的 68 项遇到回环监听被拒。32 个文件各产生 1 条进程级失败，Node 在 `InternalCallbackScope::Close` 的断言处收到 `SIGABRT`，中止后剩余用例未执行。这些文件的失败条目不能换算成业务断言数，进程中止原因未独立确认。
- 最后一条为 `security-invariants-home-snapshot-entries.test.ts` 的 `RAC-105-S-07`。快照 CLI 实际返回 `actions.transport_invalid`，用例期望存储所有权占用，未能验证这条拒绝路径。保留原断言。
- 账本事务和干净 Home 首跑时，临时目录经过 macOS 的符号链接，原有快照校验拒绝读取。改用真实临时路径后两份通过。安装用例首次发现构建清单早于源码变更，刷新本工作树的构建清单后 27/27 通过。以下只统计复跑的最终结果。

<details>
<summary>95 份文件的命令参数及结果</summary>

下表文件均位于 `tests/`，将路径作为上面 `t5_case` 的唯一参数。通过／失败列取自各文件的 TAP 汇总。

| 文件 | 通过 | 失败记录 | 结果 |
| --- | ---: | ---: | --- |
| `agent-memory-class-control-http.test.ts` | 0 | 1 | Node 进程中止 |
| `assistant-memory-error-model.test.ts` | 0 | 1 | Node 进程中止 |
| `assistant-memory.test.ts` | 0 | 1 | Node 进程中止 |
| `blueprint-memory-preferences.test.ts` | 0 | 1 | Node 进程中止 |
| `clean-home-memory-baseline.test.ts` | 3 | 0 | 通过 |
| `coding-memory-learning.test.ts` | 0 | 15 | 回环监听被拒 |
| `feed-evidence-holds.test.ts` | 8 | 0 | 通过 |
| `home-store-baselines.test.ts` | 7 | 0 | 通过 |
| `install.test.ts` | 27 | 0 | 通过 |
| `issue-home.test.ts` | 10 | 0 | 通过 |
| `memory-actions.test.ts` | 0 | 1 | Node 进程中止 |
| `memory-agent-runs.test.ts` | 2 | 1 | Node 进程中止 |
| `memory-authorize-per-operation.test.ts` | 5 | 0 | 通过 |
| `memory-class-commit-fence.test.ts` | 7 | 0 | 通过 |
| `memory-class-current-access.test.ts` | 1 | 1 | Node 进程中止 |
| `memory-class-formation.test.ts` | 17 | 0 | 通过 |
| `memory-class-list-authority.test.ts` | 11 | 0 | 通过 |
| `memory-class-restrictions.test.ts` | 10 | 0 | 通过 |
| `memory-class-runtime-policy.test.ts` | 6 | 0 | 通过 |
| `memory-classification-edit.test.ts` | 13 | 0 | 通过 |
| `memory-clear-restart.test.ts` | 3 | 0 | 通过 |
| `memory-command-context.test.ts` | 0 | 1 | Node 进程中止 |
| `memory-edit-retry.test.ts` | 8 | 0 | 通过 |
| `memory-evaluation-baseline.test.ts` | 7 | 0 | 通过 |
| `memory-evaluation-dispatch.test.ts` | 0 | 5 | 回环监听被拒 |
| `memory-evaluation-report.test.ts` | 1 | 0 | 通过 |
| `memory-evaluation-scale.test.ts` | 0 | 2 | 回环监听被拒 |
| `memory-evaluation-sequence.test.ts` | 1 | 5 | 回环监听被拒 |
| `memory-evaluation.test.ts` | 2 | 8 | 回环监听被拒 |
| `memory-forgetting-facts.test.ts` | 25 | 0 | 通过 |
| `memory-forgetting-service.test.ts` | 16 | 0 | 通过 |
| `memory-formation.test.ts` | 18 | 0 | 通过 |
| `memory-initialization.test.ts` | 16 | 1 | 回环监听被拒 |
| `memory-learning.test.ts` | 10 | 1 | Node 进程中止 |
| `memory-ledger-transaction.test.ts` | 8 | 0 | 通过 |
| `memory-list-revocation.test.ts` | 0 | 1 | Node 进程中止 |
| `memory-management-forgetting.test.ts` | 12 | 0 | 通过 |
| `memory-management-page-http.test.ts` | 0 | 1 | Node 进程中止 |
| `memory-management-pages.test.ts` | 7 | 0 | 通过 |
| `memory-mcp.test.ts` | 0 | 1 | Node 进程中止 |
| `memory-new-classification.test.ts` | 5 | 0 | 通过 |
| `memory-operations-discovery.test.ts` | 2 | 0 | 通过 |
| `memory-owner-routing.test.ts` | 0 | 2 | 回环监听被拒 |
| `memory-plugin-save.test.ts` | 5 | 0 | 通过 |
| `memory-plugin-scene-installed.test.ts` | 2 | 0 | 通过 |
| `memory-presets.test.ts` | 3 | 1 | Node 进程中止 |
| `memory-promotion.test.ts` | 10 | 0 | 通过 |
| `memory-renewal-http.test.ts` | 0 | 1 | Node 进程中止 |
| `memory-renewal.test.ts` | 14 | 0 | 通过 |
| `memory-retention-roundtrip.test.ts` | 20 | 0 | 通过 |
| `memory-review-forget-revocation.test.ts` | 0 | 1 | Node 进程中止 |
| `memory-review-remember-cancellation.test.ts` | 0 | 1 | Node 进程中止 |
| `memory-run-expansion-authority.test.ts` | 0 | 1 | Node 进程中止 |
| `memory-run-expansion-boundaries.test.ts` | 5 | 9 | 回环监听被拒 |
| `memory-run-expansion-lifecycle.test.ts` | 0 | 8 | 回环监听被拒 |
| `memory-run-expansion.test.ts` | 0 | 1 | 回环监听被拒 |
| `memory-run-recipe.test.ts` | 1 | 0 | 通过 |
| `memory-runtime-policy-batch.test.ts` | 8 | 0 | 通过 |
| `memory-runtime-policy.test.ts` | 22 | 0 | 通过 |
| `memory-scopes.test.ts` | 2 | 1 | Node 进程中止 |
| `memory-service-cas.test.ts` | 92 | 0 | 通过 |
| `memory-service.test.ts` | 33 | 0 | 通过 |
| `memory-session-binding.test.ts` | 2 | 1 | Node 进程中止 |
| `memory-session-clear.test.ts` | 9 | 4 | 回环监听被拒 |
| `memory-source-owner.test.ts` | 0 | 1 | Node 进程中止 |
| `memory-source-snapshot-withdrawal.test.ts` | 0 | 1 | Node 进程中止 |
| `memory-spoken.test.ts` | 12 | 0 | 通过 |
| `memory-text.test.ts` | 17 | 0 | 通过 |
| `memory-unknown-facts.test.ts` | 5 | 0 | 通过 |
| `memory-upkeep.test.ts` | 34 | 1 | Node 进程中止 |
| `memory-use-receipts.test.ts` | 2 | 0 | 通过 |
| `partition-platform-services.test.ts` | 21 | 1 | Node 进程中止 |
| `plugin-development-artifacts.test.ts` | 9 | 0 | 通过 |
| `project-deletion-memory.test.ts` | 5 | 0 | 通过 |
| `project-deletion-processes.test.ts` | 11 | 2 | 回环监听被拒 |
| `project-memory-forgetting-concurrency.test.ts` | 6 | 0 | 通过 |
| `prologue-memory-boundary.test.ts` | 0 | 1 | Node 进程中止 |
| `prologue-memory-child-identity.test.ts` | 0 | 4 | 回环监听被拒 |
| `prologue-memory-class-policy.test.ts` | 0 | 1 | Node 进程中止 |
| `prologue-memory-current-authority.test.ts` | 11 | 0 | 通过 |
| `prologue-memory-formation.test.ts` | 4 | 1 | 回环监听被拒 |
| `prologue-memory-promotion.test.ts` | 7 | 0 | 通过 |
| `prologue-memory-receipts.test.ts` | 4 | 0 | 通过 |
| `prologue-memory-run-context.test.ts` | 0 | 1 | Node 进程中止 |
| `prologue-memory-start-abandon.test.ts` | 0 | 1 | Node 进程中止 |
| `security-invariants-assistant-memory-candidates.test.ts` | 0 | 1 | Node 进程中止 |
| `security-invariants-assistant-memory-management.test.ts` | 0 | 1 | Node 进程中止 |
| `security-invariants-evidence-shared-key.test.ts` | 8 | 0 | 通过 |
| `security-invariants-evidence.test.ts` | 7 | 0 | 通过 |
| `security-invariants-home-snapshot-entries.test.ts` | 20 | 1 | 快照 CLI 拒绝原因与预期不同 |
| `security-invariants-injection.test.ts` | 0 | 1 | Node 进程中止 |
| `security-invariants-memory-candidate-expiry.test.ts` | 0 | 1 | Node 进程中止 |
| `security-invariants-memory-pair-queries.test.ts` | 0 | 1 | Node 进程中止 |
| `security-invariants-project-metadata-sync.test.ts` | 19 | 1 | 回环监听被拒 |
| `uninstall.test.ts` | 5 | 0 | 通过 |

</details>

本次交付限本地提交。未跑全量或浏览器批次，未推送、开 PR 或合并。存储归属已有裁定，没有新增需要产品拍板的事项。上述未通过或未执行的用例仍需复验。
