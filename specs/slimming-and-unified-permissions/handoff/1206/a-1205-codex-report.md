# 第 113 批 A 线执行报告（写手 Codex，统筹负责合并与验收）

后台审查可以完整交到主线。保存自动化建议时，项目有多个文档插件就让本人选。项目引导的分批逻辑已经存在，本次另修了采用长标题材料时会被成果库拒收的问题。改动留在 `a/113-a-1205` 工作树，基点 `d860e21137`。真实宿主保存和浏览器操作等待统筹验证。

## 1. SUP-09　把提供方给出的审查完整交到主线

队列按项目、安装和会话找出全部待审 ID，主线保留任务的全部有效决策和明细。助理也会一并报出自己的待审操作与待验收项。任务卡已有逐项渲染和滚动区，见 `apps/workbench/src/browser/work-tasks.ts:245`、`:281` 及 `apps/workbench/src/styles/work-line.ts:260`。

下表用**修改前的行号**定位删除项。

| 文件与原行号 | 删除项 |
| --- | --- |
| `packages/contracts/src/platform/reviews.ts:6`、`horizontal/agent-host/src/reviews.ts:5,543` | 删除 `BACKGROUND_TASK_MAX_HELD_REVIEWS = 10`、导入和只收前十个 ID 的条件。 |
| `packages/contracts/src/platform/background-tasks.ts:5,52,104–121,142` | 删除常量导入和转出，删除待审 ID 数量 10、明细 8、服务对象 20、命令 50、决策 10、变更项 20、任务 500 及回答数组 3 的 Schema 上限。移除标题、步骤、执行者、动作摘要、提问、理由、变更标签和值的展示字数上限。 |
| `packages/contracts/src/services/agent-host-capabilities.ts:3,596–598`、`packages/contracts/src/services/agent-host.ts` | 删除每个会话待审 ID 的 `maxItems`。原有的单次 500 个会话批量由 `PENDING_REVIEW_SESSIONS_PER_QUERY` 公开给调用方，动作仍拒绝一次提交过多会话。 |
| `plugins/native/coding/src/home-background.ts:77` | 原调用把所有等待会话塞进一次请求，超出单次批量时会把整组当成空结果。现在按接口批量读到最后一个会话，合并各会话的完整待审列表。 |
| `horizontal/mainline/src/index.ts:29,35,44,71–75,84,109–112,417` | 移除按展示文字长短、明细数、关联数、决策数、回答数和变更项数丢行的条件。合并提供方决策与权威审查时按 ID 集合匹配。 |
| `packages/contracts/src/services/mainline.ts:259,263,321` | 移除行投影的 20 个决策上限、命令摘要 1000 字上限及安放响应里 20 个服务对象上限。 |
| `apps/local-host/src/assistant/assistant-line-actions.ts:69,136–161` | 移除助理任务副本的 500 行 Schema 上限、只报前十个审查、十个时略去验收、只列前二十个变更，以及截短提问、变更和验收说明的逻辑。 |
| `apps/local-host/src/agent-review-http.ts:11,169` | 权威审查投影到同一张任务卡时也展示完整提问，删除最后一处 1000 字截取和专用导入。 |

仍按原规则核对对象类型、项目与安装归属、决定版本、有效的答复角色及其唯一性。结构化 ID、路由标记、时间字段保留原有格式核对。这次触及的任务行读取器没有单独的嵌套深度上限。合同变更登记在 `docs/system/CONTRACT-CHANGES.md:671`。已重生成 `tooling/gates/api/contracts/platform/{actions,plugin}.txt` 和 `tooling/gates/api/contracts/services/{agent-host,automation-recommender,mainline}.txt`，没有修改门禁逻辑。

新增回归在 `tests/agent-review-decisions.test.ts:12`、`tests/mainline-background-tasks.test.ts:34`、`tests/assistant-line.test.ts:188`。分别覆盖同一会话的十二项有效审查且排除已取消和其他会话的记录、主线返回超出旧上限的整行及完整长文、助理在十二项审查之外仍保留验收和全部变更。`tests/coding-background-tasks.test.ts:30` 另经真实动作输入校验测试 501 个会话，验证第一批与最后一批的待审记录都在。原有“超过十项仍出现”的断言继续保留。没有找到只用于锁住旧上限的测试断言，没有删断言。

权威投影另有 `tests/agent-review-surface.test.ts:53`，断言任务卡能显示待改文件路径的完整末尾。

## 2. BLIND-28　保存由本人选中的文档插件承接

`packages/contracts/src/services/automation-recommender.ts` 为保存动作声明可选 `plugin_uuid` 和两种返回形状。`apps/local-host/src/{automation-project,automation-recommendations,onboarding-takers,project-host}.ts` 按项目启用情况发现 `documents` 承接声明，也能只读查安装记录。一个插件时直接保存。多个插件且未选择时返回 `selection_required`、候选名称与 UUID，此时没有文稿写入。选定后持原报告令牌重新核对项目，只调被选安装的动作。零候选提示先启用文档插件，所选 UUID 不在本项目时继续拒绝。

`apps/workbench/src/automation-recommendations.ts` 和 `apps/workbench/src/scripts/client/automation-recommendations.ts` 使用组件板已有选择菜单。同名候选显示 UUID 以便区分。选择、零候选和插件失效的文字均在 `apps/workbench/resources/locales/{zh,en,ja}.json`。`horizontal/automation-recommender/src/index.ts` 沿用原报告快照和重试身份。`horizontal/automation-recommender/src/preferences.ts:25`（旧行号）删掉 `choices.length > 200`，重复选择 ID 仍会被识别。调用方说明已更新到 `docs/horizontal/automation-recommender.md` 和包的 `horizontal/automation-recommender/README.md`。

新增 `tests/automation-recommendations-studio.e2e.test.ts:28`，通过真实安装入口增加第二个文档插件，检查没选时只列候选且两个插件都没有文稿、界面选定后只有该插件写入、另一个只启用 Pages 的项目拒绝这个 UUID。新增 `tests/automation-preferences.test.ts:8`，第 201 项偏好能保存、重开能读回，修改后其余各项仍在。

## 3. SUP-11　材料可以单独成批，采用时由成果库使用短显示名

`apps/local-host/src/context-onboarding-service.ts:428,470,475` 已将放不进当前批次的材料放进下一批，单份过大时独立成批。实际遗漏在 `apps/local-host/src/context-onboarding-adopt.ts:49` 附近。旧代码把材料标题直接用作成果库名称，`modules/artifacts/src/validation.ts:26,55` 按 200 个 UTF-16 单元检查。现在材料与摘要共用已有的成果库短显示名规则，末尾用省略号，保留完整字符。文档插件收到导入时读到的原标题，普通材料的成果正文保留该标题和原文件，选择脱敏的材料沿用脱敏正文。

新增 `tests/context-onboarding.test.ts:258`，使用含 108 个双单元字符的 HTML 标题走到整理与采用，断言短显示名、完整标题、正文及原文件。通用材料读取器已有的标题字段取前 500 个字符（`apps/local-host/src/material-text.ts:116`、`apps/local-host/src/context-onboarding-documents.ts:128`），这里的完整标题指进入引导流程的字段，原文件保留原字节。该文件两个测试辅助函数改用 Node 的 `TestContext` 类型。

## 4. 图片提示

`apps/workbench/resources/locales/{zh,en,ja}.json` 中的 `common.error.image-over-runtime-size`、`common.error.images-over-runtime-total`、`common.error.runtime-room-full` 改为直说这次发生了什么、用户可以怎样继续。图片处理逻辑没有变动。

## 验证与交接

每条 shell 命令均先执行 `export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH`，Node 实测为 `v24.15.0`。

- `pnpm api:update` 已生成五个公开 API 快照。
- `pnpm boundary:check` 通过，71 个包，边界错误为 0。`git diff --check` 通过。
- 最终工作树上四包通过 `tsc --noEmit`。实际执行 `node scripts/machine-slot.mjs run health --label '113-A final scoped types' -- pnpm --filter @molis-ai/molis-work-contracts --filter @molis-ai/molis-work-service-mainline --filter @molis-ai/molis-work-service-agent-host --filter @molis-ai/molis-work-service-automation-recommender --workspace-concurrency=1 exec tsc -p tsconfig.json --noEmit`。
- 工作台浏览器脚本经 `node:vm` 语法校验，中英日相关词条和同名候选的两个插值均通过检查。
- 对 20 个改动源码入口和 8 个测试入口做了源码级 TypeScript 对照，使用相同配置分别读取基点 `d860e21137` 和工作树。两边的生产源码都有 `modules/sync-replication/src/transport.ts:69` 的同一项 `TS2769`（`Buffer` 与 `fetch` 请求体类型）。测试入口的既有诊断从 88 项降到 49 项。两组均无新增诊断。这个补充检查使用临时类型映射，没有构建原生宿主。
- 运行器在执行下列两份纯单测的断言之前都返回 `Error: listen EPERM: operation not permitted 127.0.0.1`。`scripts/ci-linux-probe/run.mjs:26` 为隔离环境预检绑定回环端口。两条命令在首次结果返回前均已进入共用槽位队列，收到错误后没有重试或更换运行器。命令中的临时配置只将未构建的三个服务包指向本工作树源码。

```sh
export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH
TSX_TSCONFIG_PATH='/private/tmp/molis-113-a-check.nnP855/pure.json' node scripts/run-tests.mjs tests/agent-review-decisions.test.ts
TSX_TSCONFIG_PATH='/private/tmp/molis-113-a-check.nnP855/pure.json' node scripts/run-tests.mjs tests/automation-preferences.test.ts
```

统筹先在可构建宿主的环境运行 `pnpm build`，然后按仓库约定逐文件用 `node scripts/run-tests.mjs <文件>` 验证。以下从 `node scripts/affected-tests.mjs --list` 的结果中按本次实际路径选取。

| 范围 | 定向文件 |
| --- | --- |
| 审查、任务与呈现 | `tests/agent-review-decisions.test.ts`、`tests/agent-review-surface.test.ts`、`tests/mainline-background-tasks.test.ts`、`tests/assistant-line.test.ts`、`tests/coding-background-tasks.test.ts`、`tests/work-line-event-tab.e2e.test.ts` |
| 多插件保存与偏好 | `tests/automation-preferences.test.ts`、`tests/security-invariants-automation-recommender.test.ts`、`tests/automation-recommendations-studio.e2e.test.ts`、`tests/automation-recommendations.e2e.test.ts` |
| 采用与提示 | `tests/context-onboarding.test.ts`、`tests/context-onboarding-sessions.test.ts`、`tests/coding-images-http.test.ts`、`tests/action-error-model.test.ts` |

按动作权限记，唯一由拒变放的是多文档插件保存，由原先整项拒绝改为本人选择后保存，依据是 11 月 30 日“保存时让我选”和 BLIND-28。审查、偏好和标题的改动处理原已获准的数据。已有 `S-` 用例和断言未改，尚无运行结论。宿主构建、真实浏览器、完整测试、评审与合并归统筹。没有需要另行拍板的产品问题。
