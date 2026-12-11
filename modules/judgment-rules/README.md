# 判断函数与一次判断

拥有判断规则（一条规则一份，保存即生效）、删除记录、样本和判断记录。系统能力服务通过动作合同调用本模块；编辑器位于 Workbench 的 `src/judgment-rules`，没有独立 Functions 插件包。

包名：`@molis-ai/molis-work-module-judgment-rules`。

公开入口是 [src/index.ts](src/index.ts)。Host 注入 TypeSafe provider 与当前目录校验，已删除无生产调用者的 judge/行为白名单执行分支。

`createFunctionsService({ home, credential, … })` 自己按 `home` 打开判断库，`close()` 关库；包入口不导出库类（`FunctionsStore`、`openFunctionsStore`）。本包自己没有任何规则：场景（Manifest 的 `action_scenes`，宿主自己的场景同理）用 `default_rule` 声明自己的规则，宿主在场景登记时先调 `admitDeclaredRulesIn(home, rules)` 查（只读库文件，没有库就没有冲突）、再调 `seedDeclaredRules(rules, sceneMap)` 写入，装上的插件与内置插件一样；一个 `function_key` 属于最先声明它的插件（行 id 是 `declared:<声明者>:<function_key>`，不加列），别的插件声明已被占的键，查时抛 `functions.rule_key_taken`、什么都不写；同一个键已在库里就原样保留，用户改过的不被覆盖。宿主自带场景（Feed 的 `feed.capture`、Inbox 的 `inbox.next`、首页的 `home.dock`）声明的键归宿主：别的提供方登记时声明这些键，查时同样抛 `functions.rule_key_taken`（`apps/local-host/src/scene-rule-admission.ts` 的 `admitProviderRules`）；别的插件在 Manifest 里声明这些键，安装被拒 `plugin.rule_key_reserved`（`packages/plugin-runtime/src/install-identity.ts` 的 `assertOwnedNames`：每个键一个主人，主人表由宿主以 `PluginOwners.ruleKeyOwners` 交给 Runtime，拒在写任何安装记录之前，第 113 批 X-1a 起不再按信任豁免），所以后装的插件抢不走宿主规则。插件卸载不留数据、或重装丢弃时，宿主调 `forgetDeclaredRulesIn(home, 声明者, 项目, keepRules)` 删指向该插件所声明规则的场景绑定，并在 `keepRules` 为假时删规则本身（别处还有该插件的安装、或别的项目的绑定仍指着的规则留着，一条不删；用户自己的规则、别的插件的、判断记录不动；`keepRules` 由宿主按安装记录回答，Functions 不读安装记录）。规则的选项目标（`sceneMap`）由组装根在规则第一次写入时给，已写下的规则不再询问；Host 对「推荐其他插件事项动作」的场景（`recommendation_source: "subject-offers"`）的答案按宿主上已登记的事项动作声明算出，内置与装上的插件一样，不点插件 id（PG-010）；后装的插件登记了规则还没有目标的选项时，宿主调 `completeDeclaredRuleTargetsIn(home, rules, sceneMap)` 只补没写下目标的选项键，已写下的不改（BL-531）。

首页默认规则的选项和对象类型来自生效 Manifest 的 `default_rule.joins`。宿主收到本 Home 的 `plugin.changed` 后，通过同一补全入口更新声明者自己的规则行，移除已退出的选项及其映射，保留样例和场景绑定。规则库仍只有一条首页规则。项目内的可调用动作使用该项目生效的加入声明和登记的事项目标，绑定检查和模型判断共用这份选项。各项目独立刷新动作，判断记录保存模型实际使用的配置哈希。

包内部按职责分文件：`store.ts`（库类）、`store-schema.ts`（表与 Home 库登记）、`declared-rules.ts`（按声明播规则）、`record-rules.ts`（校验与规整）、`record-rows.ts`（行与记录互转）、`judgments.ts`（判断记录与场景绑定）。

`actions.ts` 定义生效规则的查询与执行，`authoring-actions.ts` 定义管理动作。规则管理要求 `functions:manage`，试跑同时要求 `functions:invoke`；HTTP 和内部客户端共用同一 provider 注册、参数校验及原有业务实现。

判断规则的提供方 id 由 `actions.ts` 的 `FUNCTIONS_PROVIDER_ID` 持有，经本包入口导出；Host 的权限表与登记、引用使用同一常量，权限从上述动作声明读取。

Functions 只经动作工具对外：查询遵守公共能力及逐客户端撤权；执行必须在“能力 → 对外接入”授予该客户端 `functions.invoke` 动作；正式 stdio 入口由常驻 Host 执行，客户端授权、后端连接和规则状态一致。模型返回后，动作通过内部 `before_result` 回调复查原权限，取消或撤权后不保存判断历史、不返回成功结果。规则身份与原历史保持，判断记录记下当时的 `config_hash`。Agent 的 Choice/Noul 可保存可选 `action_map`，每个输出键对应 `{ capability_id, provider_id }`。调用返回 `recommended_actions`，不填充业务参数、不执行目标动作。未映射项只返回原判断数据；Score 暂只返回评分。调用前后验证准确能力和当前授权（推荐目标的存在与兼容在调用时核对，场景兼容在绑定时核对），生效规则通过 `required_actions` 声明依赖。推荐随原判断历史保存，数据库仅新增字段。旧字符串结果不推断成能力身份。

```bash
pnpm --filter @molis-ai/molis-work-module-judgment-rules typecheck
pnpm --filter @molis-ai/molis-work-module-judgment-rules build
node scripts/run-tests.mjs tests/functions-system-capability.test.ts
```

- Contract: `@molis-ai/molis-work-contracts/modules/functions`
- Migration: `goal-reorg-f2`
- SSOT: `specs/archive/functions-system-capability/spec.md`；事件去向动作范围 `specs/archive/function-scene-action-scope/spec.md`

## 开发要求

- 负责：判断规则（保存即生效）、样本与判断记录。
- 不负责：TypeSafe HTTP、插件界面、场景执行。
- 公开入口：`@molis-ai/molis-work-module-judgment-rules`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/modules/functions`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-storage`、`@molis-ai/molis-work-sync-journal`、`@molis-ai/molis-work-plugin-sdk`（动作声明 `createActionDefinition`、`objectSchema`，对象判断 `isRecord`，排序 `compareCodeUnits`）。方向：依赖公共合同及底层共享包；不导入另一个 Module 的实现或 Store，自己的库也不出包入口（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - 一条规则一份，保存即生效（D-16）：`update(id, patch)` 后保存的为准，没有草稿/发布、版本号或比对版本的拒绝；输入里多带的 `updated_at`、`expected_updated_at` 忽略不拒。规则内容齐全（`isReadyToEvaluate`）才登记为 `functions.rule.<key>`，不齐的调用得 `functions.not_found`。
  - 试跑可选，不是生效前提；`last_preview` 只在 `config_hash` 与当前规则一致时保留。
  - 删除返回规则的完整内容，不留删除记录；撤销用 `create` 带这份 `definition`（可加 `samples`）按原 key 再存，得新 ID、不带试跑结果，key 已被占用时得 `functions.key_conflict`。场景绑定和判断记录都按 key 找规则，所以再存后自然接上；本 Home 规则库里确实没有这个 key 时（管理提供方经 `ActionProviderRegistration.deleted` 回答），用到它的已存绑定在使用位置与所在动作上显示为 `actions.judgment_deleted`（场景不匹配码 `judgment_deleted`）；规则还在只是没登记、调用方看不见或插件判断已停，仍是 `actions.binding_invalid`（`judgment_missing`，不存在或不可访问）；新绑定一个从未存在的判断仍是 `actions.scene_incompatible`。`create` 不收外来 ID。
  - TypeSafe 原生 Choice 回答在转换边界核对本次声明的 criteria；非空的非法选项拒绝，不保存试跑或成功判断。null 保持 needs_review。
  - 执行要在“能力 → 对外接入”授予该客户端 `functions.invoke`。
  - 模型返回后经 `before_result` 复查权限；取消或撤权后不保存判断历史、不返回成功。
  - 编辑器在 Workbench 的 `src/judgment-rules`，没有独立的 Functions 插件包。
  - 项目被删除时宿主按 `FUNCTIONS_HOME_TABLES.forgetProject`（`src/store-schema.ts`：确认框里的标签与要删的行；登记在宿主的 `HOME_DATABASE_TABLES`）清掉这个项目的场景绑定与判断记录；规则本身是本人的，保留；只读库文件，库不存在时不创建，重复运行没有副作用。
- 改动后必跑：`node scripts/run-tests.mjs tests/functions-authoring-actions.test.ts tests/functions-version-contract.test.ts tests/functions-system-capability.test.ts tests/functions-draft-retention.test.ts tests/project-deletion-owners.test.ts tests/functions-plugin.test.ts tests/functions-choice-validation.test.ts`
- 相关手册：[specs/archive/functions-independent-authoring/spec.md](../../specs/archive/functions-independent-authoring/spec.md)、[skills/molis-prologue-ai/SKILL.md](../../skills/molis-prologue-ai/SKILL.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

`functions.connection.usages` 通过 Host 的 `connectionStatus` 端口一次读取当前 TypeSafe 连接 id 与可用性，整份列表复用这次快照、下次请求重新读取；列出生效规则及其原动作；不用环境变量或测试凭据覆盖时才归到该账号。内容不齐的规则不返回，读取不会执行判断或暴露凭据。连接状态由原 credential availability 与派出检查决定。
