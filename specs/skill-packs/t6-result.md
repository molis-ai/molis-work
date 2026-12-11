# T6 个人空间的两层技能设置

分支 `lane/110r-skills`，基线 `b6b6381d33`。用户 2026-12-11 裁定，推翻 R22。功能已实现，个人空间、普通项目、本人层与设置页面的 HTTP 行为已用隔离 Home 验证。

## 改动与验收

| 任务 | 实现位置 | 实际结果 |
| --- | --- | --- |
| 1、3　读写哪一层 | `apps/local-host/src/agent-definitions/skill-settings.ts`、`skill-catalog.ts` | 删除将 `personal` 映射到 `home` 的两个特例。分区入口的 `project` 写自己的 ID，`home` 写本人层。没有当前分区时写 `project` 仍被拒绝。个人空间专属的旧拒绝文本已删除，三语包中没有该文本的专用键。 |
| 2　继承与覆盖 | 同目录的 `skill-settings.ts`、`skill-catalog.ts`，以及 `apps/local-host/src/automation-candidates.ts`、`plugin-trust-actions.ts` | 目录、正文、资源、回执、安装预览与推荐修订检查共用有效设置。先读分区，再读本人，最后用包默认值。本空间明确选「关」也能覆盖本人设置。基线中普通项目只读本层，本次按裁定加入继承。 |
| 3　撤销恢复原层 | `packages/contracts/src/services/skills.ts`、`skill-setting-receipt.ts`、`automation-adoption.ts`、`automation-recommender/offers.ts` | `local_state` 给出当前层自己存的选择。沿用现有撤销操作，原先没有选择时用 `state: "inherit"` 删除这次覆盖。撤销后仍会跟随本人层的后续修改。自动化采用也记录写入前的选择，供失败回滚和撤销使用。 |
| 4　记录用在哪里 | `skill-catalog.ts`、`skill-settings.ts` | 自动选读与接受回执都按调用发生处分账。即使设置来自本人层，个人空间的使用仍记为 `personal`。普通项目记项目 ID，无分区调用记 `home`。最近使用和次数在三处独立查询。 |
| 5　设置页与 HTTP | `apps/workbench/src/settings-navigation.ts`、`settings-skills.ts`、`browser/kit/authoring.ts`，以及宿主的 `skill-settings-http.ts` | 两层沿用项目页已有的范围切换、三档控件和文案，中文按钮为「全局」「本空间」。「全局」对应用户所说的「我的」。在能力包页切换时会直接打开另一层的能力包页。测试走桌面 HTTP 路由，核对了两页的链接和目标分区，又实际写入和重新读取了设置。动作说明跟随 zh/en/ja。 |
| 6　规则与归属 | 本目录的 `spec.md`、`contract-design.md`，`specs/unified-partition-plugins/spec.md`、`specs/capability-pack/spec.md`、`docs/SSOT-MATRIX.md`、`docs/system/GLOSSARY.md`，以及原型与历史说明 | 标注新裁定。宿主的 `skill-catalog-host.ts`、`skill-authoring.ts`、`skill-workshop.ts` 注释区分包的可见性、创作归属与启用设置。 |
| 7　回归 | `tests/skill-settings-layers.test.ts`、`skill-catalog-runtime.test.ts`、`skill-catalog-actions.test.ts`、`security-invariants-skill-authoring-ownership.test.ts` | 新增跨层行为测试与真实包 HTTP 测试，覆盖个人空间和普通项目互相隔离、本人设置继承、选读与回执记账、撤销继承和保留数据卸载后的设置清理。旧的 R22 预期已替换。 |

## 验证记录

使用 Node 24.15.0、pnpm 11.9.0。宿主构建将 Swift 和 Clang 模块缓存指向临时目录。下列构建及门禁均通过。

```sh
source ~/.nvm/nvm.sh && nvm use 24.15
pnpm --filter @molis-ai/molis-work-contracts run build
pnpm --filter @molis-ai/molis-work-app-workbench run build
pnpm --filter @molis-ai/molis-work-app-local-host run build
pnpm health:check
pnpm boundary:check
pnpm lint:ci
```

按要求调用标准测试入口。两个批次都在测试框架准备隔离环境、向 `127.0.0.1` 申请临时端口时收到 `listen EPERM`，没有进入测试。

```sh
MOLIS_WORK_TEST_JOBS=1 node scripts/run-tests.mjs tests/skill-settings-layers.test.ts tests/security-invariants-skill-authoring-ownership.test.ts tests/security-invariants-skill-catalog.test.ts
MOLIS_WORK_TEST_JOBS=1 node scripts/run-tests.mjs tests/skill-settings-layers.test.ts tests/skill-catalog-runtime.test.ts tests/skill-catalog-actions.test.ts
```

直接调用同一 Node 测试引擎，使用独立临时 `MOLIS_WORK_HOME`、`MOLIS_WORK_TEST_JOBS=1`、`NODE_ENV=test` 和文件凭据后端。第一批 **27/27 通过**。第二批 **10/11 通过**，合计 **37 通过，1 条受环境阻塞**。

```sh
node --import tsx --test --test-concurrency=1 tests/skill-settings-layers.test.ts tests/skill-catalog-actions.test.ts tests/security-invariants-skill-authoring-ownership.test.ts tests/security-invariants-skill-catalog.test.ts tests/system-skill-packs.test.ts
node --import tsx --test --test-concurrency=1 --test-name-pattern='Home Skills follow|a body read of many references|S-skill-catalog|SKL-02|§7 AUT-02' tests/skill-catalog-runtime.test.ts tests/security-invariants-skill-selection.test.ts tests/automation-adoption.test.ts
```

第二批中，`Home Skills follow the personal setting until overridden and removed Skills lose settings` 走过了真实安装、继承、覆盖、升级和移除技能的断言，最后在卸载夹具监听端口时退出。第一批的 HTTP 用例另行通过桌面的实际请求处理器完成了真实包的安装、设置、卸载和清理断言，全程在进程内分发 HTTP 请求。

附加类型检查中，针对上述四个改动测试文件和 `automation-adoption.test.ts` 的 `tsc` 通过。仓库级 `pnpm typecheck:tests` 在本工作树报告 97 条错误，包括 CLI 启动器对服务端导出的引用和其他测试的类型错误。此项保留失败结果。

## 边界

- 带 `S-` 编号的用例没有修改断言。安全测试文件中更新的是未带 `S-` 的 `UPP-31` 设置用例，关于已知答案、内容包保存／导入、权限与缺失技能的拒绝仍有断言。
- 本次沿用原表，没有数据迁移。自写包和导入包的创作、安装范围仍按各自动作的合同处理。未触及 T2 或其他任务的保留文件。
- 按约定未运行全量测试、浏览器批或本人视觉验收。提交仅在本地分支，无推送、PR 或合并。目前没有需要产品补充裁定的事项。
