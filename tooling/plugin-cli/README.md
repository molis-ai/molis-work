# Plugin 开发与打包命令

给 Plugin 作者提供四条零仪式命令（BLIND-13）：`create`、`dev`、`pack`、`install`；`dev`、`install` 经 Host 运行。

包名：`@molis-ai/molis-work-plugin-cli`。工作区内部包，通过仓库构建和 Host 装配使用。

`create` 使用同一个插件模板。`--source local-results` 给模板加上本地服务和轮询来源。Manifest 注册健康查询、个人结果读取和保存动作；生成代码从这份定义绑定 handler，轮询调用同一个注册保存动作。健康查询可单独授权给 MCP，个人成果入口保留本地 owner 限制。原私人计数、Artifact 版本和 UI 仍由原服务持有；生成模板不会给未知消费者伪造场景或业务触发。需要判断场景时按 [SDK 合同](../../packages/plugin-sdk/README.md#动作与判断消费场景)声明真实 targets、绑定和消费。

## 一次典型调用

runPluginCli 分发命令；pack 边查边打包：用公开 SDK 的 `parsePluginManifest` 查清单，与 dev 共用翻译检查，缺词或语言间参数不一致会失败，源码中的无效编号、越界取词、未引用和动态取词放进 `locale_notes`，生成显式文件列表的 JSON bundle，声明的语言文件自动带上、不用写进 `files`，同一套规则不过就不写输出。目录里有 `pack-content.json` 与 `skills/` 的打成只有技能的内容包，同样检查声明的语言文件。dev 通过注入的 PluginCliHost 使用真实 Local Host；独立的 `molis-work-plugin` 没有 Host，`dev`、`install` 报 `plugin.host_required`。

检查器递归读取插件目录中的 `.ts`、`.tsx`、`.mts`、`.cts`、`.js`、`.jsx`、`.mjs` 和 `.cjs`。跳过类型声明文件、`*.test.*`、`*.spec.*`、`*.story.*`、`*.stories.*`，以及隐藏目录、`test`、`tests`、`__tests__`、`spec`、`specs`、`story`、`stories`、`fixtures`、`dist` 和 `node_modules`。源码扫描不跟随符号链接，单独计算 64 MiB 上限，超出剩余额度的文件会跳过并在 `locale_notes` 中列出路径。

`dev` 允许清单和语言文件的符号链接指向项目内的文件。取词调用从 SDK `/ui` 导入的 `t` 开始追踪。只有声明的插件和内容包不扫描源码。

Author tools can pass a callback to `validatePluginManifestFile(file, report)` and `packPluginProject(directory, output, report)` to receive the SDK’s refresh advisories. The callback receives the list separately from the validated manifest or the written bundle. [Author checks](../../skills/molis-plugin-dev/authoring.md#check-refresh-declarations-during-development)

## 从哪里读代码

公开入口是 [src/index.ts](src/index.ts)。生产调用使用包名或 package.json 声明的子路径；下列链接用于定位实现，不是深层导入示例。

| 文件 | 用途 |
| --- | --- |
| [src/cli.ts](src/cli.ts) | 命令与输出 |
| [src/create.ts](src/create.ts) | 示例项目生成 |
| [src/package-files.ts](src/package-files.ts) | 文件打包 |

可对照现有调用方 [apps/desktop/launchers/cli/main.ts](../../apps/desktop/launchers/cli/main.ts) 阅读装配方式。

## 接入与边界

构建后再运行 bin。create 要求父目录已存在、目标不存在或为空目录；pack 不覆盖输出，拒绝 symlink、越界路径及超过 64 MiB 的包；分发文件必须用 `package.json` 的 `files` 明确列出，不执行 glob 或生命周期脚本。安装和修复使用同一份包及其内容摘要。

工作区依赖：`@molis-ai/molis-work-plugin-runtime`、`@molis-ai/molis-work-contracts`。其他运行依赖见 [package.json](package.json)。

## 本地开发

以下命令在**仓库根目录**执行，使用 Node.js 24+ 与仓库配置的 pnpm。首次准备运行 `pnpm install --frozen-lockfile` 和 `pnpm build`；之后可单独检查此包。

```bash
pnpm --filter @molis-ai/molis-work-plugin-cli typecheck
pnpm --filter @molis-ai/molis-work-plugin-cli build
```

已有行为示例与回归：[plugin-package.test.ts](../../tests/plugin-package.test.ts)、[plugin-authoring.test.ts](../../tests/plugin-authoring.test.ts)。完成上述构建后运行：

```bash
node scripts/run-tests.mjs tests/plugin-package.test.ts tests/plugin-authoring.test.ts
```

阅读测试中的输入与断言，可以看到接入方式、结果和错误分支。

用仓库自带的样例打一次包（输出写到当前目录的 `plugin-sample.json`）：

```bash
node tooling/plugin-cli/dist/main.js pack examples/plugin-sample
```

A successful pack exits with status 0 and reports the plugin UUID and output file. Run `molis-work plugin dev` to try the plugin, or `molis-work plugin install` to install it.

## 打包与安装

`create <directory> [--name <name>] [--source <id>]` creates a plugin with a new UUID in a new or empty directory. `pack <directory> [<output.json>]` checks and assembles its manifest, entry point, client and language files; without an output it writes `<directory-name>.json` in the current directory. It refuses links and existing output files.

A directory with `pack-content.json` (`plugin_uuid`, `name`, `publisher_id`, optional `summary`, `locales`, `scope`) and `skills/` packs into a content package. Each Skill folder provides one `SKILL.md` and its resources. Use [the SDK frontmatter fields](../../docs/platform/PLUGIN-DEVELOPMENT.md#skill-frontmatter). Put translated display words in the package locale files. The CLI rejects alternate bodies.

Packs shipped with the app are built by `packBundledContent` from the same `pack-content.json`; the release lists the UUID and digest. `install <directory | package.json> [<project-id>]` installs in one step through the resident Host (the command is the person's intent; without a project it installs into the personal space). A source directory is packed in memory first. Identical content under the same UUID reuses the installation. Changed content uses the ordinary confirmation and carries over data, permissions and existing connections. The package supplies the displayed author label.

## 开发要求

- 负责：插件的创建、本地调试、打包（含 Manifest 与合同校验）和安装命令。
- 不负责：SDK 与插件生命周期的实现。
- 公开入口：`@molis-ai/molis-work-plugin-cli`（`src/index.ts`，经 `dist` 导出，不深入 `src/` 导入）；合同 `@molis-ai/molis-work-contracts/platform/tooling`。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-runtime`、`@molis-ai/molis-work-plugin-sdk`（Manifest 解析）、`@molis-ai/molis-work-translation-check`（取词和语言文件检查）。方向：工具层使用合同、SDK 与插件运行时（[包边界规则](../../docs/system/PACKAGE-BOUNDARIES.md)第 1 节）。
- 不变量：
  - `create` 要求父目录已存在、目标不存在或为空目录；`pack` 不覆盖输出，拒绝 symlink、越界路径与超过 64 MiB 的包；分发文件必须用 `package.json` 的 `files` 明确列出，不执行 glob 或生命周期脚本。
  - `pack` 只读源码目录，不启动插件；没有单独的 `validate` 命令。
  - `dev` 不写 `--state` 时用新的临时状态目录，授予 Manifest 声明的全部权限。
  - `dev`、`install` 只经注入的 `PluginCliHost` 跑；独立的 `molis-work-plugin` 没有 Host，这两条报 `plugin.host_required`（`unavailable`），在建任何状态目录之前；帮助按入口列命令，独立工具把这两条写成 `molis-work plugin …`。
  - 生成的模板不给未知消费者伪造场景或业务触发。
- 改动后必跑：`node scripts/run-tests.mjs tests/plugin-authoring.test.ts tests/plugin-package.test.ts tests/npm-package.test.ts tests/plugin-declaration-rules.test.ts tests/action-artifact-references.test.ts`
- 加跑：`node scripts/run-tests.mjs tests/plugin-sample.e2e.test.ts`（不开浏览器，要 `pnpm pack` 加 npm 离线安装，只在本机跑，不在 CI 里，见 BL-124）
- 相关手册：[skills/molis-plugin-dev/SKILL.md](../../skills/molis-plugin-dev/SKILL.md)、[docs/platform/PLUGIN-DEVELOPMENT.md](../../docs/platform/PLUGIN-DEVELOPMENT.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。

## 进一步阅读

- [职责与接入说明](../../docs/platform/PLUGIN-DEVELOPMENT.md)
- [架构与当前实现索引](../../docs/SSOT-MATRIX.md)


上述状态用于追踪架构实现范围；当前行为以本包公开入口、调用方和对应测试为准。
