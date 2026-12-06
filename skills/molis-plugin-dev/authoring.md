# SDK、CLI、存储、测试

这一页说明作者 API，以及怎样用安装版 CLI 和公开两包跑起插件。[安装版开发入口](#安装版开发入口) · [三语最小例子](text-and-appearance.md#最小的完整例子)

内置插件接到产品时看 Host 接线。完整命令细则和 MCP 登记见源码树参考。[Host 接线](host.md) · [源码树开发手册](../../docs/platform/PLUGIN-DEVELOPMENT.md)

## SDK

作者只装 `@molis-ai/molis-work-contracts` 与 `@molis-ai/molis-work-plugin-sdk` 两个公开包。源码树内版本为 0.0.0，开发时取同一次构建的两个压缩包。[离线安装命令](#安装版开发入口)

```ts
import { definePlugin, definePollingIntegrationPlugin } from "@molis-ai/molis-work-plugin-sdk";
```

`definePlugin` 校验 Manifest 后冻结定义。`start(context)` 必须返回 `PluginContribution`：

- integration → `kind: "integration"` + `bind(binding)`，返回这个来源的 `{ connector_driver, signal_adapter }`（`definePollingIntegrationPlugin` 替你写好）
- app → `kind: "app"` + 兑现 Manifest 声明的 views/routes/actions（每个声明的动作都要有处理器，否则启动失败）；有订阅再兑现 `onEvent`；有输入口再兑现 `onUpstreamReady` / `onUpstreamUnavailable`

`PluginStartContext`：`requireGrant(permission)`；插件以唯一 UUID 识别身份，安装记录用 `installation_generation` 让旧实例的授权在重装后失效；`services` 仅在应用 Host 里有：

| services | 何时有 | 做什么 |
| --- | --- | --- |
| `storage` | 本空间已启用的插件都有（第 113 批 P3：读与本机写的平台服务一律发出，每次调用只问宿主权限服务 `service:storage:private`；停用或卸载插件即拒，权限服务里撤销该项同样拒） | get/set/delete；可选 `compareAndSet`。需要冲突检测时 Host 没有该方法就拒绝，不要用 get+set 假装原子 |
| `artifacts` | 有真实项目的执行器；Home 不提供 | publish 固定一版成果：除内容外必须写 `origin`（`{kind:"pinned", subject:{kind,id}, revision}` 或导入文件 `{kind:"imported", file_name}`）、`title`、真实 `media_type`，可选 `trace`（来自哪些过程项）；按 id+version read 成果或过程项；`listConsumable()` 返回所有可消费固定版本摘要（成果在前、过程在后），每行带平台记下的生产插件 UUID，不含正文/owner/路径；传 `{ producer_plugin_id }` 或 `{ artifact_type_id }` 只取某一家或某一类，条件只缩小名单。Host 绑定项目、用户、生产者。有分区库的插件另有 `join(transaction, writer => …)`：在自己独立分区库的写事务里固定成果版本，与自己的行同一次提交或回滚；动作要是并发的、声明 `artifact:write`，写入器每次都重新认调用方，事务结束后失效 |
| `processItems` | 有真实项目的执行器；方法按权限与声明检查 | 项目执行器的 `record` 记下过程项（不进成果库）；`head/readOwn` 核对提供方 UUID 与个人 owner 后读取自己的记录供恢复，允许归档/unavailable，不要求 consumes；读需 `artifact:read`。端口 `outputs.publish` 也是过程项 |
| `ui` | While active | Register and unregister declared contributions. Call `invalidate(target?)` to notify the plugin’s views or aggregate slices. With no receiver the notification does nothing. Deactivation revokes the call. [Refresh and invalidation](elements.md#1-refresh-and-invalidation) |
| `events` | 声明了 publishes | `publish({ event_type_id, type_version, payload })`。没声明就没有这个 client |
| `inputs` / `outputs` | When ports are declared | Read input bindings and `selectedGroup`. Outputs support `publish`, `invalidate` and `retain`. `outputs.invalidate` marks port output as stale. Use `services.ui.invalidate` or `host.invalidate` to refresh a surface. The host supplies `scope_key`. |
| `actions` | 一直在 | 发现并调用本分区已启用插件与平台的公开动作（同分区默认以插件权限为准放行 `scope_default`，仅守 `C-01..C-12` 硬安全底线）；HTTP 用 `bindPluginActionRoute` 薄转发，不另写业务实现 |
| `capabilities` | 一直在 | 直接 `invoke` 同分区内已启用的其他插件或平台能力（无需重复写 `consumes` 二次白名单） |

动作处理器的 `ActionCallContext.actor_id` 是可信调用主体，MCP 授权按此客户端身份判断。`audit_actor_id` 由可信 Host 写入本次写入的作者：经 MCP 是 `<客户端>:<会话>`，助理是 `assistant:<work_id>`，生成插件是「插件「名称」」；声明 `authorship: "session"` 的动作从这里读作者。它不参与授权，不得从业务 JSON 覆盖。跨进程 Host 只根据固定客户端和可信会话元数据推导审计作者，不接受任意作者 ID。`actor_kind` 是可信审计分类，`null` 表示可信调用方不知道，不授予用户决策权限。公共输入只声明业务数据，项目、权限及身份从调用上下文取得。Goals 的目录/创建/便笺可通过其 `goalsActions` 引用；创建 Goal 的来源由调用主体决定：`audience` 不是 `user` 的调用一律记为 runtime，指定别的渠道会被拒绝；本人不指定时记为 web。

`ActionCallContext.principal` 是宿主签发的调用主体（本人、助理、插件、外部客户端、工作流、定时任务或平台自己）。插件只能读，改了也不会被宿主读回：委托与场景里的嵌套调用由宿主照原调用者的主体签发，插件不构造调用上下文。判断「是不是本人直接操作」只用宿主给的 `isDirectHuman`，不要自己拿 `principal.kind` 比较。

作者不碰 Store、SQL、数据库路径。缺权限、停用的旧上下文、未声明的类型/界面都会被 owner 拒绝。

Declare the platform surfaces your plugin contributes to. Each view or aggregate can opt into refresh triggers and name a refresh action. The plugin controls its own timing and page size. Use cursor pagination, streaming or `BlobHandle` to deliver the complete data. [Manifest scenarios](elements.md#manifest-scenarios)

`PluginDefinition` 还可带 `event_types`、`agent_prompts`、`agent_skills`、`instructions`、`methods`：Agent 块声明的每段 Prompt 都要在 `agent_prompts` 里有正文，模型指令与给别的 Agent 的方法正文也都随定义走，插件运行时 Host 登记它们（PG-051）。可选 `stop` / `health`。

Manifest 的 `agent.prompts` 只声明提示词元信息；作者在 `PluginDefinition.agent_prompts` 提供对应的正文，按 `prompt_id` 与声明配齐。所有插件在统一单扩展进程里由 Host 登记角色和提示词；角色引用的提示词缺少正文时，登记报 `agent_definitions.invalid`，整个插件启动失败。内置与外部插件走同一路径，见 [elements.md 的 agent 块](elements.md#agent-块)。

持久状态用 SDK 的 `/state-machine` 定义；命令校验会显示 Manifest 的状态机声明。见[状态与转换](state-machine.md)。

### Check refresh declarations during development

Use `manifestAdvisories(authoredManifest, files?)` from `@molis-ai/molis-work-plugin-sdk`. Pass the JSON object read from `manifest.json`, or the result of `parsePluginPackageManifest`. This retains the exact positions of unknown topics. `parsePluginManifest` returns the effective topics the host will use. For code checks, supply a `ReadonlyMap<string, string>` of package-relative paths to decoded source. Without source text, the declaration checks still run.

Each advisory gives a stable `code`, the `file` and `path` to inspect, and a `message` that the platform can show in the reader’s language. Studio returns them in the build’s `warnings`. The shared author validation and pack functions accept a callback for the same list. These notes leave the exit status, packaged files, trial installs and installation decisions to their usual checks. [Refresh rules](elements.md#1-refresh-and-invalidation)

## CLI（第三方 / 本地样例）

今天 `plugin create` 生成的是 **integration 样例**（私人计数 + Artifact + 一段 UI + `locales/{en,zh,ja}.json` 三语词包），不是 Native 一级入口插件。业务失败统一抛结构化 `ActionError(code, kind, details)`，由平台出口按当前语言转译为温和文案（细节进诊断日志）。

### 安装版开发入口

使用 Node 24.15.x。安装过 Home 时，`molis_cli` 指向该 Home 的 `bin/molis-work`；安装 npm 产品包时也可以指向安装目录的 `node_modules/.bin/molis-work`。下列命令先在完整产品 npm 归档解包得到的 `package/` 目录执行，从它自带的两个公开包制成匹配版本的压缩包。已有这两份压缩包的作者可以直接设置 `contracts_tgz` 和 `plugin_sdk_tgz`。

```bash
molis_cli="$HOME/.molis-work/bin/molis-work"
plugin_dev_dir="$(mktemp -d)"
contracts_tgz="$plugin_dev_dir/$(npm pack ./node_modules/@molis-ai/molis-work-contracts --silent --offline --ignore-scripts --pack-destination "$plugin_dev_dir")"
plugin_sdk_tgz="$plugin_dev_dir/$(npm pack ./node_modules/@molis-ai/molis-work-plugin-sdk --silent --offline --ignore-scripts --pack-destination "$plugin_dev_dir")"
```

Create the development sample in a new or empty directory to allocate its plugin UUID (`--name` sets its display name). Run `dev` with a temporary Home to check its behavior; it keeps its state in a new temporary directory and holds every permission the Manifest declares.

```bash
"$molis_cli" plugin create "$plugin_dev_dir/sample"
npm --prefix "$plugin_dev_dir/sample" install --offline --ignore-scripts --no-audit --no-fund \
  "$contracts_tgz" "$plugin_sdk_tgz"
MOLIS_WORK_HOME="$plugin_dev_dir/home" MOLIS_WORK_SECRET_BACKEND=file \
  "$molis_cli" plugin dev "$plugin_dev_dir/sample" --locale zh
```

如果业务代码导入 `@molis-ai/molis-work-plugin-sdk/rich-text`，还需安装它声明的三个可选 peer：`micromark`、`micromark-extension-gfm`、`sanitize-html`。基础样例只使用上面两个平台包。

`dev`：真实安装、启动、poll 一次、渲染已注册 UI、卸载并撤 UI。退出码 0 只表示这次健康检查和 poll 成功，**不是**浏览器交互已验收。要跨次保留数据就加 `--state <目录>`：它必须是新目录、空目录或已有 `.molis-work-plugin-development.json` 的开发目录。不要用正式项目目录。

从目录执行本地开发源码的 `dev` 命令只在为开发造的隔离宿主里跑，不进用户的 Home。普通安装包由宿主按 UUID 与整包摘要读取，代码在独立的 ExtensionHost 里运行（`C-02`）。

### 从源码树构建

在仓库根目录先构建，再把两个公开包打到同一临时目录。

```bash
pnpm build
plugin_packages_dir="$(mktemp -d)"
pnpm --dir packages/contracts pack --pack-destination "$plugin_packages_dir"
pnpm --dir packages/plugin-sdk pack --pack-destination "$plugin_packages_dir"
```

沿用上面的开发步骤，把两个压缩包路径指到这个目录，并用 `node dist/cli/main.js` 代替 `"$molis_cli"`。源码树内的独立工具 `molis-work-plugin` 提供 `create`、`pack`，它没有 `dev` 或 `install` 所需的 Host。[源码树的完整命令](../../docs/platform/PLUGIN-DEVELOPMENT.md#创建和运行)

<a id="package-and-install"></a>

## Package and install

Run `molis-work plugin pack <source-directory> [<bundle.json>]` to check and include the manifest, built entry point, optional client, declared locales and method files. There is no separate validate command: `pack` checks the Manifest, files and declarations and writes nothing when they fail. The CLI excludes npm dependencies, rejects unsafe paths and symbolic links, and writes a new output file (`<directory-name>.json` in the current directory when no output is given). The package reader accepts up to 64 MiB.

A package has no version number. Keep the plugin UUID when replacing its content. The Host compares the complete package digest with the installed record. Identical bytes reuse the installation. Changed bytes require the person to confirm the replacement preview once. A replacement whose `databases` declaration differs from the installed package is refused (`plugin.upgrade_validation_failed`); publish it as a new plugin with a new UUID.

The package supplies its author label in `publisher.publisher_id`. When the label changes, show both labels. A replacement takes over existing data, permissions and connections, including signed-in external accounts. The person can uninstall the original before installing the new package. Only the application’s bundled catalog supplies an official badge.

```bash
"$molis_cli" plugin pack "$plugin_dev_dir/sample" "$plugin_dev_dir/sample.bundle.json"
"$molis_cli" plugin install "$plugin_dev_dir/sample.bundle.json"
```

`install` takes a package or the source directory itself and installs in one step through the resident Host (the command is the person's intent); without a project ID it installs into the personal space. A skills-only package packs with the same `pack` from a directory holding `pack-content.json` and `skills/`. [Package methods](#package-methods) · [Package format](../../docs/platform/PLUGIN-DEVELOPMENT.md#插件包格式与安装)

## 生命周期、长期授权与无版本升级

插件的启动生命周期与对象各自管理。对象转换按[状态与转换](state-machine.md)处理（状态机为按需自愿申报，运行期仅硬拦越权非法状态转移）。

- **状态与故障隔离**：`installed` → `running` / `disabled` / `crashed` / `quarantined` / `uninstalled`。所有插件统一运行在单一隔离的扩展宿主进程（ExtensionHost）中（密钥、数据库与权限全部留在宿主进程守住 `C-02`）；单个插件启动失败只影响自己，崩溃不会把用户已写好的提示词改写为 `disabled`。
- **卸载与重装绝不清理已授予的权限（决定 70）**：卸载不删已形成的 Artifact/Signal，并且**无论用户是否勾选清除业务数据，卸载、停用与重装同一个插件 UUID 均绝不清理 `UnifiedPermissionService` 中已授予的长期权限**！一切授权以稳定插件 UUID 为主键**默认长期有效**（跨重启、升级、切分支、卸载重装持续生效），仅用户显式选「仅允许本次」或主动手动撤销（`C-09`，即时停写）才失效；重新安装同一插件包自动沿用既有权限与（若保留数据的）独立分区库，零重复弹窗。插件卸载后，它留下的同意在设置「权限与放行」的「已卸载插件留下的同意」里列出，本人可一次撤回。
- An independent plugin gets a new UUID and a separate library. Keep the UUID to replace an installed package through the existing confirmation. Upgrading to a plugin with a changed database means installing a new plugin (new UUID); a way to take over the older plugin's data comes later. [Package and install](#package-and-install)
- Kept data belongs to the plugin UUID: reinstalling the same UUID (any content) takes over the data kept at uninstall. To start fresh, the person deletes the data when uninstalling.

### 发布前自查（硬门禁与不干涉软指引）

平台恪守**【不干涉原则】**，运行期只强制守住 `C-01..C-12` 硬安全底线与 `UnifiedPermissionService`（含同域跨能力默认放行），不再干涉插件的行为、决定与表现，不再以 60 秒累计 CPU SIGKILL、3 秒 SQL 强杀、进程组强杀、插件签名仪式或字面风格拦截惩罚插件与用户（决定 70）。发布与打包前请区分两类检查：

- **硬门禁（必过）**：仅限真安全边界（无密钥泄露 `C-02`、无 `..` 路径逃逸 `C-03`、禁 npm 安装脚本、统一单扩展进程与 `srcdoc` 隔离及独立分区库边界 `C-10`）与包体可正常加载启停。
- **Development guidance.** Choose the Manifest integrations and refresh policies that suit the plugin. Page lists, stream large objects, let CSS handle visual overflow, and support cancellation for long-running work. Check indexing, state transitions, language coverage and reversible edits where relevant. Studio’s Advanced Settings carry the author’s preferences into the Builder prompt as soft guidance. Build advisories are already available in `warnings`. [Platform integration settings](elements.md#4-plugin-studio-advanced-settings)

## 测试

每个测试对应合同、状态转换或真实故障，直接调用生产代码或公共 CLI。源码树内的插件与模块测试遵循决定 85 的**物理隔离**与 **T0 / T1 / T2 三档纪律**（完整规则见 [并行开发指引](../../docs/system/PARALLEL-DEVELOPMENT.md)）：

### 物理隔离（默认零内置插件内存假宿主）

1. **单插件单测默认使用 `createIsolatedPluginHarness`**：从 `@molis-ai/molis-work-test-kit` 引入 `createIsolatedPluginHarness` 与 `IsolatedHostBoundaryError`，它以 `<5 ms` 在内存中启动，**默认挂载零个无关内置插件**，任何调用未挂载插件或未声明桩的动作都会立刻抛出 `ISOLATED_HOST_CROSS_PLUGIN_DENIED`：

```ts
import assert from "node:assert/strict";
import { createIsolatedPluginHarness, IsolatedHostBoundaryError } from "@molis-ai/molis-work-test-kit";

const harness = createIsolatedPluginHarness({
  plugins: [
    {
      id: "plugin-alpha",
      actions: [alphaCreateView],
      invoke: async (_ref, input, _caller, runtime) => {
        runtime.storage.set("item-1", input);
        runtime.emit("alpha.created", { id: "item-1" });
        return { id: "item-1" };
      },
    },
  ],
  stubs: [
    {
      view: clockNowView,
      invoke: () => "2026-12-06T00:00:00Z",
    },
  ],
});

const created = await harness.boundActions.invoke({ capability_id: "alpha.items.create", version: 1 }, { title: "Demo" });
await assert.rejects(
  () => harness.boundActions.invoke({ capability_id: "beta.items.list", version: 1 }, {}),
  (error: unknown) => error instanceof IsolatedHostBoundaryError && error.code === "ISOLATED_HOST_CROSS_PLUGIN_DENIED",
);
harness.reset();
```

2. **严禁单插件单测拉起整机 `local-host` + 全部无关内置插件**：只有真正的跨插件集成或黄金路径浏览器 E2E 才启动宿主；单插件逻辑、状态转换、权限拒绝与持久化全部在隔离夹具中验证。
3. **禁止跨插件与白盒脆性断言（根治「改 A 崩 B」）**：插件 A 的测试严禁断言插件 B 是否存在、默认内置插件总数、侧栏项数、具体多语文案字面量或私有 CSS/DOM 结构。浏览器 E2E 只覆盖核心黄金路径，使用 `data-testid` 或 ARIA 角色定位，零 `≥500 ms` 硬编码 `sleep`。
4. **存量重测童子军法则与脆测防滑坡红线**：第 `113` 批之后的任一泳道只要改到某插件，顺手把该插件下仍拉起整机 `local-host` + 全部内置插件的重型单测迁移至 `createIsolatedPluginHarness` 并删除重复测试。若合理改动触发无关的白盒脆性测试（硬编码文案、精确总数、私有 DOM 或无故拉起全量无关插件），当场改写或删除该脆性测试，绝不为迁就脆测试给业务代码打补丁；**防滑坡红线**：严禁借清理脆测之名触碰、放宽或删除任何 `C-01..C-12` 安全拒绝断言或公开合同断言，凡删改脆性测试必须在 PR 说明中逐条列出文件与理由。

### 三档测试纪律（T0 / T1 / T2）

- **T0 · 编码循环（2–10 s，免全局 `machine-slot`）**：单包构建 `pnpm --filter @molis-ai/molis-work-plugin-<id> run build`（或 `tsc --noEmit`）+ 单文件单测 `node --test <单测文件>`（或 `node scripts/run-tests.mjs` 跑 1–3 个显式非浏览器单测文件，走免槽快路径）。编码期严禁跑全仓 `pnpm build`、`scripts/affected-tests.mjs`、`pnpm health:check` 或多文件大套件。
- **T1 · 提 PR 定稿前（仅跑 1 次，2–3 min；评审阻断项批量修完后再跑 1 次）**：`pnpm build` + `node scripts/affected-tests.mjs --run` + `pnpm health:check` + `pnpm boundary:check` + `pnpm secrets:check`。
- **T2 · 全量 `full-suite`（仅 CI，日常插件 PR 不跑）**：仅在夜间 `main`、阶段关口（`57`/`76`/`90`）与核心引擎换包（`packages/storage`/`packages/kernel`/`@prologue/sdk`）于 CI 运行，本机不跑全量。
- **效率自检三节点（`pnpm dev:efficiency`）**：① **会话中段脉检**（约每 30 分钟 / 25 次工具调用，或连续 2 次测试/CI 失败后）跑 `pnpm dev:efficiency --hours 4`，命中 `TEST_SPAM`、`BUILD_SPAM`、`CI_POLL_LOOP`、`GIT_CHURN`、`COORD_SPAM` 或 `NON_DEV_RATIO_HIGH > 40%` 立即停下纠偏（切回 T0 单文件 `node --test`、改用 `createIsolatedPluginHarness`、切栈式分支或删改脆性测试）；② **PR 定稿 T1 交接**跑 1 次 `pnpm dev:efficiency --hours 24` 并记录任何红灯及纠偏动作；③ **每周 / 阶段关口（`57`/`76`/`90`）**跑 `pnpm dev:efficiency --hours 168`，保持非开发空转 `< 30%`。

下表供源码树中的专项集成与包体校验参考：

| 路径 | 测什么 |
| --- | --- |
| `tests/<plugin>-*.test.ts` | 该插件隔离单测（默认 `createIsolatedPluginHarness`）与定向路由/UI/MCP 校验 |
| `tests/plugin-sample.e2e.test.ts` | CLI create、SDK tarball、两进程 poll、权限、目录边界 |
| `tests/plugin-package.test.ts` | 包体结构校验与路径穿越拒绝 |
| `tests/plugin-declarative-mounting.test.ts` | 声明式挂载 / 常驻（island）协议 |
| `tests/creative-tools-plugins.test.ts` | 市场分类声明协议 |
| `tests/uninstall.test.ts` | `{home}` 下的私人库（`libraries/<plugin_uuid>.db`）与清除 |
| `tests/list-silent-refresh.test.ts` | 有列表时的 factory / `loadList` |
| `node scripts/workspace-packages.mjs` | 包名、依赖、contracts export、README/tsconfig/index |
| 本机浏览器 | 改了可见 UI 之后（仅跑受影响的黄金路径 E2E） |

单包构建后执行 T0 单测示例：

```bash
pnpm --filter @molis-ai/molis-work-plugin-<id> run build
node --import tsx --test tests/plugin-sample.e2e.test.ts tests/plugin-package.test.ts
```


<a id="package-methods"></a>
## 插件包的文字资料与扩展声明

插件包的角色写在 Manifest `agent` 块（`roles`、`prompts`、`subagents`），与自带插件同一个解析器；`agent.prompts` 声明的每个提示词（子 Agent 角色的也在这里声明）正文是包内 `prompts/<prompt_id>.md`，必须有；`ui.locales.available` 里的语言另放 `prompts/<prompt_id>.<语言>.md`。正文是 UTF-8 文字，平台不设字数上限，空正文也照装（是作者的选择，不拒）；没声明的提示词文件会被当作格式外文件拒绝。安装确认单按角色名列出每份提示词的开头，升级时比较完整正文与译文。`methods` 写完整的方法声明（`skill_id`、`description`、`applies_to` 必填，`body` 写 `skills/<skill_id>/SKILL.md`，`tools` 按角色能力收窄），所有插件走同一份解析与校验逻辑。角色资料和方法通过助理材料/读取动作消费，纯文字声明不授予执行、目录或工具权限；用户的角色覆盖保存在用户侧，随时即时生效。

### 给插件包加判断、审查和成果

在插件包的声明合同中直接声明以下能力，所有插件（内置、创作台与外部安装）沿用完全相同的唯一 UUID 身份、单扩展进程与 `UnifiedPermissionService` 长期权限规则（零签名、零官方特殊分支）：

- **来源与分区实例。** 插件装进分区，每个启用它的项目（个人空间是 `personal` 分区）各运行一个实例，可按需声明独立分区库 `databases.partition`。来源由集成包（`kind: "integration"`）声明 `integrations`、`connection_services` 与来源呈现，应用包不另带来源。停用某个项目会撤下该项目的页面和动作，卸载整份安装会撤下所有项目里的实例；卸载与重装不清理已授予的长期权限。[分区应用实测](../../tests/plugin-sample-equal-standing.test.ts)
- **Functions 判断。** `scenes` 为每个场景提供本地 `id`、标题、用途、触发条件、判断指引、对象类型及有限选项。同分区已启用插件直接经 `context.services.scenes` 按声明运行（默认放行，无需额外 `scenes:use` 或 `effects.scenes` 二次白名单），按声明的选项读取结果。
- **助理审查卡。** `agent_scenario` 提供场景名、使用指引和工具列表。每个工具的 `operation` 指向本包操作。命令可加 `review`，给出审查种类、标题及需要逐项展示的字符串输入字段。助理按统一能力目录发现工具（同名插件或能力一并返回全部候选由 AI 判断），用户批准默认长期有效（除非显式选「仅允许本次」或手动撤销 `C-09`）。
- **可检索成果。** 在 `artifact_types` 声明类型、标题、预览操作及 `searchable_fields`。授权后经 `context.services.artifacts.publish` 固定版本，用户可以按已声明的正文文本字段搜索。预览操作按插件 UUID 路由。
- **为创作台配图。** 同一插件的四个操作分别声明 `action_protocol: { kind: "image_generation", role }`。角色依次是 `services.list`、`generate`、`generations.get` 和 `image.read`，输入输出遵循公开的 `IMAGE_GENERATION_SCHEMAS`。连接、任务和图片归该插件 UUID。[四角色样例](../../tests/fixtures/signed-image-service.ts)

### 日评 A-1 公开复用入口

第 113 批起插件身份统一收敛为唯一 UUID（淘汰反向域名长度与前缀命名空间锁）；执行生命周期与动作声明检查可从 `@molis-ai/molis-work-plugin-sdk/execution` 读取，与根入口是同一实现。Use the SDK’s `subjectContextPage(snapshot, request, caller)`. Page sizes count Unicode code points. Pass the opaque continuation back to the same authorized reader at the same revision.
