# 包的开发要求

每个工作区包的 `README.md` 必须包含 `## 开发要求` 一节（由 `scripts/package-dev-requirements.mjs` 在 `pnpm boundary:check` 校验，并由 `scripts/affected-tests.mjs` 读取测试清单）。仓库总则见 [`AGENTS.md`](../../AGENTS.md)，工程品味与平台常量登记表见 [`CODE-QUALITY-AND-ANTICORRUPTION.md`](CODE-QUALITY-AND-ANTICORRUPTION.md)，自动化门禁见 [`tooling/gates/README.md`](../../tooling/gates/README.md)。

## 必填行（机器核对）

| 行 | 要求 |
| --- | --- |
| `- 负责：` | 该包唯一拥有的事实或职责（一句话） |
| `- 不负责：` | 最容易被误放进来的边界外职责 |
| `- 公开入口：` | 须包含包名（`@molis-ai/molis-work-*`）与公开子路径 |
| `- 依赖：` | 与 `package.json` 的工作区依赖严格一致（组合根写「组合根」） |
| `- 不变量：` | 至少一条 `  - ` 长期架构/安全不变量（严禁粘贴 PR 流水账或单次修复日记；包 README 控制在 `<= 20 KB`） |
| `- 改动后必跑：` | `node scripts/run-tests.mjs …`（路径必须存在；`affected-tests` 总是选中） |
| `- 界面改动加跑：` | 可选；`再加跑` 之前的测试仅在 UI 改动时选中 |
| `- 相关手册：` | 指向现行手册/Skill/spec（相对链接必须存在） |

## 写法与边界约束

新增或调整平台能力、插件或后台任务时，若工作结果、证据或用途发生变化，按[工作记录接入说明](../horizontal/observation.md#integration)判断已有事实是否够用。公共过程由平台一次记录，专有结果由业务主人确认。变更记录含义时同步受影响的消费者，按[实际使用场景](../../specs/observation-collection/spec.md#platform-requirements)验证。无需新增包 README 必填行。

- 写事实和长期规矩，不重抄其他手册，不记录单次修复流水账。
- `horizontal/permissions` 归属平台产品服务（可持策略与审批记录，不拥有业务事实）；`tooling/*` 不进生产载荷（`tooling/design-board` 仅作开发期 `devDependency`）。
- 跨模块 DOM `CustomEvent` 在 `packages/contracts/src/platform/dom-events.ts` 同步登记。
- 动作收什么只写在它的 schema 里：处理器、存储与路由的输入类型都从 schema 读（`InferActionInput` + `bindActionHandler`），不写 `input as X`，不另写同形接口，也不重复 schema 已经做的检查。例外只有两种：`packages/contracts` 的公开合同保留手写接口，由 `inputSchemaFor` 与 schema 核对；运行时才知道形状的输入保持 `unknown`，原样转发。写法见[插件作者指南](../../skills/molis-plugin-dev/authoring.md#one-schema-per-action-input)。
