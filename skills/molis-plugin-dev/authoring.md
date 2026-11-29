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

`PluginStartContext`：`requireGrant(permission)`；`install_id` 加 `installation_generation` 是这个实例（双实例插件的两半 `install_id` 相同、世代不同）；`services` 仅在应用 Host 里有：

| services | 何时有 | 做什么 |
| --- | --- | --- |
| `storage` | 声明了 `storage:private`，安装持有授权 | get/set/delete；可选 `compareAndSet`。需要冲突检测时 Host 没有该方法就拒绝，不要用 get+set 假装原子 |
| `artifacts` | 有真实项目的执行器；Home 不提供 | publish 固定一版成果：除内容外必须写 `origin`（`{kind:"pinned", subject:{kind,id}, revision}` 或导入文件 `{kind:"imported", file_name}`）、`title`、真实 `media_type`，可选 `trace`（来自哪些过程项）；按 id+version read 成果或过程项；`listConsumable()` 返回所有可消费固定版本摘要（成果在前、过程在后），每行带平台记下的生产插件 `producer_plugin_id`，不含正文/owner/路径；传 `{ producer_plugin_id }` 或 `{ artifact_type_id }` 只取某一家或某一类，条件只缩小名单。Host 绑定项目、用户、生产者。有项目库的插件另有 `join(transaction, writer => …)`：在自己 `services.project_database` 的写事务里固定成果版本，与自己的行同一次提交或回滚；动作要是并发的、声明 `artifact:write`，写入器每次都重新认调用方，事务结束后失效 |
| `processItems` | 有真实项目的执行器；方法按权限与声明检查 | 项目执行器的 `record` 记下过程项（不进成果库）；`head/readOwn` 核 producer id、签名与个人 owner 后读取自己的版本供恢复，允许同签名升级及归档/unavailable，不要求 consumes；读需 `artifact:read`。端口 `outputs.publish` 也是过程项；Home 尚不提供 |
| `ui` | 一直在 | register/unregister Manifest 声明过的 contribution；`invalidate()` 让自己已打开的页面重新读取（声明了 `ui.views` 就能调，激活停了再调被拒，见 [ui.md](ui.md)） |
| `events` | 声明了 publishes | `publish({ event_type_id, type_version, payload })`。没声明就没有这个 client |
| `inputs` / `outputs` | 声明了端口 | 输入读绑定和 `selectedGroup`。输出是 `publish`、`invalidate`、`retain`。`scope_key` 由 Host 创建 client 时附上，见 [elements.md](elements.md) |
| `actions` | 声明了 actions 或消费了宿主动作 | 调用本插件已注册的公开动作；Host 绑定用户，停用后失效。HTTP 用 `bindPluginActionRoute` 薄转发，不另写业务实现 |
| `capabilities` | 声明了 consumes | `invoke` 已 grant 的 Capability |

动作处理器的 `ActionCallContext.actor_id` 是可信调用主体，MCP 授权按此客户端身份判断。`audit_actor_id` 由可信 Host 写入本次写入的作者：经 MCP 是 `<客户端>:<会话>`，助理是 `assistant:<work_id>`，生成插件是「插件「名称」」；声明 `authorship: "session"` 的动作从这里读作者。它不参与授权，不得从业务 JSON 覆盖。跨进程 Host 只根据固定客户端和可信会话元数据推导审计作者，不接受任意作者 ID。`actor_kind` 是可信审计分类，`null` 表示可信调用方不知道，不授予用户决策权限。公共输入只声明业务数据，项目、权限及身份从调用上下文取得。Goals 的目录/创建/便笺可通过其 `goalsActions` 引用；创建 Goal 的来源由调用主体决定：`audience` 不是 `user` 的调用一律记为 runtime，指定别的渠道会被拒绝；本人不指定时记为 web。

作者不碰 Store、SQL、数据库路径。缺权限、停用的旧上下文、未声明的类型/界面都会被 owner 拒绝。

`PluginDefinition` 还可带 `event_types`、`agent_prompts`、`agent_skills`、`instructions`、`methods`：Agent 块声明的每段 Prompt 都要在 `agent_prompts` 里有正文，模型指令与给别的 Agent 的方法正文也都随定义走，插件运行时 Host 登记它们（PG-051）。可选 `stop` / `health`。

Manifest 的 `agent.prompts` 只声明提示词标识、版本等元信息；作者在 `PluginDefinition.agent_prompts` 提供对应的正文，按 `prompt_id` 和 `version` 与声明配齐。运行中的非沙箱插件会由 Host 登记角色和提示词；角色引用的提示词缺少正文时，登记报 `agent_definitions.invalid`，整个插件启动失败。当前检查针对角色引用的提示词，不保证所有未被角色引用的声明都经过同样检查。内置目录的过渡安排见 [elements.md 的 agent 块](elements.md#agent-块)。

持久状态用 SDK 的 `/state-machine` 定义；命令校验会显示 Manifest 的状态机声明。见[状态与转换](state-machine.md)。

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

从空目录创建新的开发样例。用临时 Home 和状态目录可以再次运行同一条 `dev`，核对版本从 1 增到 2。

```bash
"$molis_cli" plugin create "$plugin_dev_dir/sample" com.example.notes local-developer local-development-binding
npm --prefix "$plugin_dev_dir/sample" install --offline --ignore-scripts --no-audit --no-fund \
  "$contracts_tgz" "$plugin_sdk_tgz"
"$molis_cli" plugin validate "$plugin_dev_dir/sample/manifest.json"
MOLIS_WORK_HOME="$plugin_dev_dir/home" MOLIS_WORK_SECRET_BACKEND=file \
  "$molis_cli" plugin dev "$plugin_dev_dir/sample" "$plugin_dev_dir/state" \
  storage:private,artifact:write,artifact:read,ui:register --allow-unsigned-development --locale zh
```

如果业务代码导入 `@molis-ai/molis-work-plugin-sdk/rich-text`，还需安装它声明的三个可选 peer：`micromark`、`micromark-extension-gfm`、`sanitize-html`。基础样例只使用上面两个平台包。

`dev`：真实安装、启动、poll 一次、渲染已注册 UI、卸载并撤 UI/授权。退出码 0 只表示这次健康检查和 poll 成功，**不是**浏览器交互已验收。状态目录必须是新目录、空目录或已有 `.molis-work-plugin-development.json` 的开发目录。不要用正式项目目录。

空 grant `""` 应被拒。没有 `--allow-unsigned-development` 不会执行插件。开发 JS 仍能碰进程和磁盘；Host grant 只限制提供给插件的 API。

### 从源码树构建

在仓库根目录先构建，再把两个公开包打到同一临时目录。

```bash
pnpm build
plugin_packages_dir="$(mktemp -d)"
pnpm --dir packages/contracts pack --pack-destination "$plugin_packages_dir"
pnpm --dir packages/plugin-sdk pack --pack-destination "$plugin_packages_dir"
```

沿用上面的开发步骤，把两个压缩包路径指到这个目录，并用 `node dist/cli/main.js` 代替 `"$molis_cli"`。源码树内的独立工具 `molis-work-plugin` 也提供 `validate`、`create`、`pack`、`identity`、`sign`、`verify`，它没有 `dev` 或 `install` 所需的 Host。[源码树的完整命令](../../docs/platform/PLUGIN-DEVELOPMENT.md#创建和运行)

## 打包与签名

`molis-work plugin pack <源目录> <bundle.json>` 打包 `package.json` 的 `files`、`package.json`、`manifest.json` 及 Manifest 声明的语言文件。拒绝 `..` 和符号链接，不执行安装脚本或收集依赖。JSON 包上限 64 MiB，输出不覆盖已有文件。

下面沿用刚试跑的目录。发布者准备 Ed25519 密钥，将开发样例的副本绑定到发布公钥，核验方只持有经独立渠道信任的公钥和待验包。生产使用时保管好原私钥，以下命令在新的临时目录演示这两种角色。

```bash
mkdir "$plugin_dev_dir/author" "$plugin_dev_dir/receiver"
node --input-type=module - "$plugin_dev_dir" <<'JS'
import { generateKeyPairSync } from "node:crypto";
import { writeFileSync } from "node:fs";
const work = process.argv[2];
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
writeFileSync(work + "/author/sign.pem", privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600, flag: "wx" });
writeFileSync(work + "/receiver/trusted.pem", publicKey.export({ format: "pem", type: "spki" }), { flag: "wx" });
JS
binding="$("$molis_cli" plugin identity "$plugin_dev_dir/receiver/trusted.pem" | node -pe 'JSON.parse(require("node:fs").readFileSync(0,"utf8")).publisher_identity')"
node --input-type=module - "$plugin_dev_dir" "$binding" <<'JS'
import { basename, join } from "node:path";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
const [work, binding] = process.argv.slice(2);
const release = join(work, "release");
cpSync(join(work, "sample"), release, { recursive: true, filter: file => basename(file) !== "node_modules" });
const file = join(release, "manifest.json");
const manifest = JSON.parse(readFileSync(file, "utf8"));
manifest.publisher.signature = binding;
writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n");
JS
"$molis_cli" plugin validate "$plugin_dev_dir/release/manifest.json"
"$molis_cli" plugin pack "$plugin_dev_dir/release" "$plugin_dev_dir/author/source.json"
"$molis_cli" plugin sign "$plugin_dev_dir/author/source.json" "$plugin_dev_dir/author/sign.pem" "$plugin_dev_dir/receiver/signed.json"
"$molis_cli" plugin verify "$plugin_dev_dir/receiver/signed.json" "$plugin_dev_dir/receiver/trusted.pem"
```

`verified: true` 确认这个源码包和发布者身份。产品安装入口接受沙箱应用、沙箱集成和技能内容包；本机源码开发继续使用最初的开发副本。

沙箱包用 `molis-work plugin pack-sandbox`，只有技能的内容包用 `molis-work plugin pack-content`。在安装版 CLI 运行 `molis-work plugin --help` 查看参数。公开 SDK 的 `sandboxPluginManifest`、`sandboxIntegrationManifest`、`effectsFromContract` 与 CLI 共用清单和效果的生成逻辑。角色资料与方法可在随包手册查看，完整格式留作源码树参考。[签名 app 包的文字资料](#签名-app-包的文字资料) · [源码树的沙箱包格式与安装](../../docs/platform/PLUGIN-DEVELOPMENT.md#沙箱包格式与安装)

## 生命周期与对象状态

插件的启动生命周期与对象各自管理。对象转换与旧状态升级按[状态与转换](state-machine.md)处理（状态机为按需自愿申报，运行期仅硬拦越权非法状态转移）。

状态：`installed` → `running` / `disabled` / `crashed` / `quarantined` / `uninstalled`。一个插件启动失败只影响自己，崩溃不会把用户已写好的提示词改写为 `disabled`。卸载不删已形成的 Artifact/Signal（选择清数据卸载后可解锁重选安装范围）。当前项目的插件市场支持 Runtime 插件手动升级：兼容判定采用向后兼容子集校验与 SemVer 小版本默认兼容（平台新增可选字段不破坏旧签名插件，减少权限的升级直接放行）；`quarantined` 隔离态允许原地升级自救并保留配置，同时保留 1 份旧包支持一键回退；需要数据迁移的跨代版本实现只读 `validateUpgrade`。升级保留 `install_id` 与既有 grant。独立进程沙箱和 Server entry 仍不是已上线承诺。[随包的版本升级约定](elements.md#版本升级) · [源码树的升级流程与 Manifest 片段](../../docs/platform/PLUGIN-DEVELOPMENT.md#插件版本升级)

### 发布前自查（硬门禁与防线前移软检查）

平台运行期只强制守住 `C-01..C-12` 硬安全底线，不再以 60 秒累计 CPU SIGKILL、3 秒 SQL 强杀、进程组强杀或字面风格拦截惩罚终端用户（决定 70）。发布与打包前请区分两类检查：

- **硬门禁（必过）**：安全边界（无密钥泄露、无 `..` 路径逃逸、禁 npm 安装脚本、第三方 Ed25519 签名与沙箱隔离）、Manifest 基本结构合法、包体完整且插件能正常启停。
- **构建期软检查与作者自查（防线前移）**：运行 `molis-work plugin validate` 清理全部告警，确认列表查询带索引与 `LIMIT`/分页、长耗时任务尊重 `AbortSignal` 协作取消、跨动作引用与可选状态机完整、多语词包与报错文案友好清晰、且非破坏性操作优先即时生效加撤销（完整清单见 [SKILL.md](SKILL.md#防线前移插件性能存储与顺畅体验最佳实践)）。

## 测试

每个测试对应合同、状态转换或真实故障，直接调用生产代码或公共 CLI。下表和构建命令供源码树中的验证使用。

| 路径 | 测什么 |
| --- | --- |
| `tests/plugin-sample.e2e.test.ts` | CLI create、SDK tarball、两进程 poll、权限、目录边界 |
| `tests/plugin-package.test.ts` | 签名与篡改拒绝 |
| `tests/<plugin>-plugin.test.ts` | 该插件 HTTP/UI/MCP |
| `tests/plugin-declarative-mounting.test.ts` | 插件切换 / 常驻（island）/ 内置插件名单 |
| `tests/creative-tools-plugins.test.ts` | 市场分类与工具插件名单 |
| `tests/uninstall.test.ts` | `{home}` 下私人库名 |
| `tests/list-silent-refresh.test.ts` | 有列表时的 factory / `loadList` |
| `node scripts/workspace-packages.mjs` | 包名、依赖、contracts export、README/tsconfig/index |
| 本机浏览器 | 改了可见 UI 之后 |

构建后：

```bash
node --import tsx --test tests/plugin-sample.e2e.test.ts tests/plugin-package.test.ts
```


## 签名 app 包的文字资料

wire 的 `agent` 是只含 `{ name, purpose, body }` 的数组，正文放在已签名包内的 agent/ 资源中；不是完整 AgentManifest。名字 80、用途 300、正文 8000 UTF-16 单元，正文资源先限 32,000 字节。`methods` 是完整的方法声明，与内置插件写的一样：自己写 `skill_id`、`version`、`description`（什么时候用）、`applies_to`（`assistant`、`both` 或插件声明的 `memory_scene`，如 `coding`），`body` 写 `skills/<skill_id>/SKILL.md`，`tools` 为空；宿主不派生 id、不编默认值，旧的 `{ name, purpose, body }` 方法会被拒。两者合计 64 项。用 SDK 的 `parsePluginPackageManifest` 及唯一派生 helper，不能自行取短 hash、截名字或把包 SemVer 写成 Agent 数字版本。宿主会在安装预览中显示每条名字与节选，并用全文判断升级变化。

角色资料和方法通过助理材料/读取动作消费，元数据与正文均为带签名来源的不可信 JSON；无工具、目录、执行或子 Agent 授权。角色的用户覆盖标明 effective/user_revision，不能称为发布者签名原文；方法不提供编辑。SDK 的 `sandboxAgentDeclarations` 负责派生。安装版 CLI 的入口在本手册，完整包格式留作源码树参考。[打包与签名](#打包与签名) · [源码树的包格式](../../docs/platform/PLUGIN-DEVELOPMENT.md#沙箱包格式与安装)

### 给签名应用加判断、审查和成果

在签名包的 `SandboxPluginContract` 中声明这些能力。以下入口均沿用包的签名、安装和用户授予的权限。完整样例使用同一把固定测试公钥，从安装确认一直走到消费。[签名应用实测](../../tests/plugin-sample-equal-standing.test.ts)

- **个人来源与项目。** 应用可以在 `home_source` 声明 `integrations`、`connection_services` 和来源呈现。一次安装后由 Home 运行来源。需要项目实例的普通操作声明 `project_instance: true`。停用一个项目会撤下该项目的页面和动作，停用整份安装也会撤下个人来源。
- **Functions 判断。** `scenes` 为每个场景提供本地 `id`、标题、用途、触发条件、判断指引、对象类型及有限选项。前台操作在 `effects.scenes` 列出要调用的本地编号。用户在 Functions 采用规则并授予所需权限后，该操作可调用 `sdk.scenes.run(id, { content })`，按声明的选项读取结果。
- **助理审查卡。** `agent_scenario` 提供场景名、使用指引和工具列表。每个工具的 `operation` 指向本包操作。命令可加 `review`，给出审查种类、标题及需要逐项展示的字符串输入字段。例如校对命令以 `{ kind: "wording", title: "接受改稿", fields: [{ field: "word", label: "拟采用的文字" }] }` 展示修改。助理可按场景名发现原工具，工作台显示原操作和待确认的值。用户批准当前提案后才执行，原安装和授权还须有效。
- **可检索成果。** 在 `artifact_types` 声明类型、版本、标题、预览操作及 `searchable_fields`。授权后调用 `sdk.artifacts.put` 固定版本，用户可以按已声明的正文文本字段搜索。预览操作归该签名提供方。
- **为创作台配图。** 同一安装的四个操作分别声明 `action_protocol: { kind: "image_generation", role }`。角色依次是 `services.list`、`generate`、`generations.get` 和 `image.read`，输入输出遵循公开的 `IMAGE_GENERATION_SCHEMAS`。连接、任务和图片归原安装。原连接失效时，用户可以明确选择新连接重新生成。[四角色签包样例](../../tests/fixtures/signed-image-service.ts)

### 日评 A-1 公开复用入口

插件 ID 的完整格式由 SDK 根入口 `PLUGIN_ID` 定义，路由与作者校验共用。执行生命周期与动作声明检查也可从 `@molis-ai/molis-work-plugin-sdk/execution` 读取，与根入口是同一实现。subjectContext 的分页 offset/length 按 Unicode 码点计数，调用方按同一单位推进；不自行按 UTF-16 长度换算。
