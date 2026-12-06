# 113 批 X 线 · 插件命令行工具 · 执行写手 Codex

**四条作者命令已接通。真实未签名包安装仍待 W1-f ② 和统筹实测。** 分支 `x/113-x-cli-1205`，起点 `origin/main@6c88b6ca62`。改动留在本工作树，供统筹合并。需求依据是 `specs/slimming-and-unified-permissions/spec.md:531` 和 §5.9 决定 70。

## 作者能做什么

| 命令 | 行为与实现位置 |
| --- | --- |
| `create <dir> [--name <名称>]` | 接受新目录或已有空目录。SDK 生成新的 UUID，动作、状态机、词包都使用这个身份。自选名称保留原文。已有文件原样保留。`tooling/plugin-cli/src/create.ts:48` |
| `dev <dir>` | 先验证 Manifest 和声明的语言文件，从 Manifest 取得开发权限，在隔离开发宿主试跑。默认使用自己的临时目录，在成功或失败后清理。显式 `--state-dir` 可跨次保留状态，`--locale` 可选预览语言。`tooling/plugin-cli/src/cli.ts:95` |
| `pack <dir> [out]` | 校验清单后读取安装格式指定的文件，代码包和纯内容包共用一个入口。默认写在源目录旁的 `<目录名>.json`，用独占创建保护已有输出。坏 JSON 会点名 `manifest.json`，坏字段保留 SDK 的错误码和诊断，退出码 1。`tooling/plugin-cli/src/package-files.ts:73`、`:85` |
| `install <dir-or-bundle> [project]` | 源码目录先用同一打包函数生成临时包，已有包文件直接提交；两者只向当前账号的常驻宿主提交一次安装。省略项目时选择个人空间分区 `personal`，依据 `packages/contracts/src/platform/placement.ts:19`。应用入口适配现有宿主内部参数。`tooling/plugin-cli/src/cli.ts:84`、`apps/desktop/launchers/cli/main.ts:19` |

仓库独立工具 `molis-work-plugin` 提供 `create` 和 `pack`，应用入口 `molis-work plugin` 提供全部四条。代码包沿用已有的安装文件格式和自包含 `index.mjs` 约定。SDK 开发样例使用公开包；真实安装用例使用自包含插件。此次没有加入通用 npm 打包器。命令输出沿用原有语言。

## 随应用带上的技能包

- 普通构建从 `package.json:50` 进入 `scripts/build-bundled-drafts.mjs:8`。循环在 `:39`、`:48` 直接调用公开子入口 `@molis-ai/molis-work-plugin-cli/build` 的 `packSystemPack` 和 `packBundledDraft`。真实系统技能进入 `dist/system-skills/`，可选内容包草稿进入 `dist/bundled-plugins/`。基线的根脚本本来就没有调用作者 CLI。
- macOS 发行从 `apps/desktop/tooling/prepare-macos-runtime.sh:41` 进入 `tooling/release/prepare-runtime-payload.mjs:25`，直接等待 `packBundledReleasePackages`；后者在 `tooling/release/pack-bundled.mjs:32` 调 `packBundledContent`。发行配置负责提供原有密钥，作者 CLI 不读密钥。发行入口移到同目录后无需新增桌面包依赖。发行侧现有缺密钥拒绝保留在 `tests/release-profile.test.mjs:108`。
- `tooling/plugin-cli/src/build.ts:61`、`:78`、`:95` 是上述构建函数；`tooling/plugin-cli/package.json:20` 导出 `./build`。文件名 `pack-content.json` 是已有构建配置。命令用法已同步到 CLI README、开发手册、插件 Skill、样例说明和相关包 README。回放工具的安装改用一次 CLI 调用，预览经宿主原有只读动作，继续验证预览不会安装或改变数据。

## 删除清单

以下位置按改前基点 `6c88b6ca62` 引用，可用 `git show 6c88b6ca62:<路径>` 查找。

| 删除或替换 | 改前位置 |
| --- | --- |
| 独立 `validate`、`identity`、`sign`、`verify`；清单和语言检查并入 `dev`、`pack`。删除文件 `src/validate.ts`、`src/package-signing.ts`，移除根导出与仅签名需要的读包函数 | `tooling/plugin-cli/src/cli.ts:13`、`:19`、`:111`、`:120`、`:136`；`src/validate.ts:1`、`src/package-signing.ts:7`、`src/package-files.ts:12`、`src/index.ts:3`（均相对 `tooling/plugin-cli/`） |
| `pack-content`、`pack-bundled`，连同前者的 `--plugin-id/--name/--version/--publisher-id/--publisher-key-id/--scope/--compatible-from`、后者的 `--draft/--publisher-key`、缺键错误 `plugin.publisher_key_missing`。专用 pack 命令分支和参数解析已删。原 `src/pack-bundled.ts` 的构建函数迁入 `src/build.ts` | `tooling/plugin-cli/src/cli.ts:16`、`:65`、`:78`；`src/pack-content.ts:55`、`:99`；`src/pack-bundled.ts:18`、`:86` |
| `create` 的手填 UUID、发布者与签名位置参数；`dev` 的必填状态目录、逗号权限串、`--allow-unsigned-development` 及 `plugin.unsigned_development_required`；`install --confirm`、默认干跑、再次运行的提示 | `tooling/plugin-cli/src/cli.ts:14`、`:22`、`:40`、`:105`、`:178`；`src/create.ts:8`。两个退役的 CLI 错误码均无中英日词条 |
| 只锁旧命令的断言，包括独立 validate、CLI PEM 身份／签／验命令、作者手填 UUID、漏写免签开关、pack-bundled 缺键、安装预览后带旗标重跑 | `tests/plugin-authoring.test.ts:74`；`tests/plugin-package.test.ts:106`；`tests/plugin-sample.e2e.test.ts:35`、`:162`；`tests/security-invariants-bundled-packages.test.ts:146`；`tests/security-invariants-plugin-install-cli.test.ts:91`、`:151`、`:185`；`tests/security-invariants-skill-import.test.ts:278`；`tests/probe-plugin-installed.test.ts:57` |
| 原用 validate 来验状态机、侧栏及语言包的用例改从 pack 检查同一行为；账号隔离和回放改用新安装入口 | `tests/security-invariants-state-machine-declarations.test.ts:79`、`tests/side-panel-platform.test.ts:321`、`tests/ui-text-locale-files.test.ts:196`、`:365`、`tests/account-process-connection.test.ts:97`、`scripts/replay-plugins.mjs:58` |

宿主的 S-84 未签名拒绝、错误公钥与内容篡改、越界／符号链接、账号隔离、不可用宿主、未授权开发写入的断言继续保留。未修改宿主、CI、门禁脚本或隔离名单。

## 新用例

- `tests/plugin-authoring.test.ts:77` 和 `:105` 验空目录、独立 UUID、名称、原文件留存，以及坏 JSON／字段的退出码、诊断、没有半成品且未执行插件代码。`:161` 和 `:194` 验两种安装输入传同一份字节、临时包清理、开发权限来源、临时与显式状态目录。
- `tests/plugin-package.test.ts:110` 验默认输出、包内代码和三语文件、重复打包及链接拒绝。`tests/security-invariants-skill-import.test.ts:279` 验项目／个人范围的内容包和资源，保留原始技能目录读法对链接的拒绝。
- `tests/security-invariants-plugin-install-cli.test.ts:91` 验真实常驻宿主上的一次安装和服务断开。`:157` 的两个场景分别用 CLI 打出的无签名包和源码目录安装，读取同一项目的运行记录。两者均需要 W1-f ② 后的真实宿主。

## 留给 W1-f ② 与统筹

1. 安装预览的硬验签在 `apps/local-host/src/plugin-install-service.ts:243`。宿主读回和保存安装包在 `apps/local-host/src/plugin-package-store.ts:183`、`:206` 再验；官方包读取在 `apps/local-host/src/bundled-packages.ts:59`、`:146` 再验。实际拒绝空签名的是 `packages/plugin-runtime/src/package-verification.ts:112`。宿主本机签发在 `apps/local-host/src/plugin-trust-actions.ts:47`、`:168`。
2. `apps/local-host/src/plugin-install-client.ts:34` 的断线提示还提到旧 `--confirm`；宿主网关在 `plugin-install-gateway.ts:49`、`:50` 预览再确认。开发宿主在 `plugin-development.ts:24` 仍要求内部免签字段。宿主注释 `bundled-packages.ts:98`、`skill-import.ts:4` 还引用旧命令，可随宿主那一刀收尾。
3. 当前 SDK 在 `packages/plugin-sdk/src/manifest.ts:55` 校验版本和发布者字段，脚手架在 `create.ts:54` 用新 UUID 填充其要求的标识。这里没有私钥或密码学签名。统筹合并合同及宿主变更后，复核脚手架元数据、发行密钥前置条件和对应 S 用例，再验真实安装。默认个人分区、输出位置和调试状态覆盖项均见上表，其余没有待拍板的产品选择。

## 本机验证和环境限制

全部命令前使用 `export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH`，`node --version` 返回 `v24.15.0`。类型检查及测试经 `scripts/machine-slot.mjs` 取槽。

| 结果 | 命令与所得证据 |
| --- | --- |
| 通过 | `pnpm_config_verify_deps_before_run=warn pnpm boundary:check`，71 个包，`errors: []`。常规前置构建只涉及该门禁自己的四个依赖包。 |
| 通过 | `pnpm_config_verify_deps_before_run=warn pnpm --filter @molis-ai/molis-work-plugin-cli exec tsc -p /private/tmp/113-x-cli-check-avgrjiev/tsconfig.json --noEmit`。临时配置将本工作树的 CLI、contracts、SDK、plugin-runtime 公开入口指向本树源码。 |
| 通过 | `TSX_TSCONFIG_PATH=/private/tmp/113-x-cli-check-avgrjiev/tsconfig.json node --import tsx --test --test-name-pattern='BLIND-13 directory and bundle\|BLIND-13 dev validates\|public Manifest parser preserves' tests/plugin-authoring.test.ts`，3/3。测试宿主收到相同包字节、正确分区和权限，失败后临时目录消失。 |
| 通过 | `TSX_TSCONFIG_PATH=/private/tmp/113-x-cli-check-avgrjiev/tsconfig.json node --import tsx --test --test-name-pattern='RAC-382-T1' tests/plugin-package.test.ts`，4/4。覆盖运行时错误公钥、签名篡改与签名封装检查。以上两组共 7 个纯用例。 |
| 通过 | 源码 CLI 子进程检查实际退出码、包文件和诊断。普通与发行构建库分别处理仓内 `planning-methods` 和 `design-accessibility`；临时发行密钥产物通过公开验签，缺密钥路径没有写出文件。下方列出运行原文。 |
| 通过 | `git diff --check`、`bash -n apps/desktop/tooling/prepare-macos-runtime.sh`、两个发行 `.mjs` 的 `node --check`。TypeScript 解析了当前改动的 31 个源码及测试文件，语法诊断为 0。 |
| 普通包检查待构建复跑 | `pnpm --filter @molis-ai/molis-work-plugin-cli exec tsc -p tsconfig.json --noEmit`。pnpm 默认尝试重装并报 `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`。`pnpm_config_verify_deps_before_run=warn` 保留预装依赖后，常规解析报告 SDK 缺 `mintPluginUuid`、旧声明使用 `plugin_id` 及 `ActionMetadata.effect` 不一致。本树源码及 SDK 声明含新导出，plugin-runtime 的本树 `dist/` 未生成。请统筹构建后复跑普通命令。 |
| 缺工具 | `node scripts/gates/native-checks.mjs shell` 返回 `shell: shellcheck --version did not run (ENOENT)`。仅 `bash -n` 已通过，ShellCheck 交 CI。 |
| 已按分工留给统筹 | `pnpm build`、编译后二进制、常驻宿主和完整回归。此次未启动监听测试，未触发 `listen EPERM`、Git 写权限或 clang 缓存错误。没有运行出红灯的 S 编号用例。 |

源码冒烟命令使用以下一次性检查文件，交付前已清理。下节的仓库用例用于复跑。

```sh
export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH
export TSX_TSCONFIG_PATH=/private/tmp/113-x-cli-check-avgrjiev/tsconfig.json
python3 /private/tmp/113-x-cli-check-avgrjiev/smoke.py
node --import tsx --input-type=module < /private/tmp/113-x-cli-check-avgrjiev/skills-smoke.mjs
node --import tsx --input-type=module < /private/tmp/113-x-cli-check-avgrjiev/release-smoke.mjs
```

## 统筹的定向复跑

`node scripts/affected-tests.mjs --list` 最终列出 96 个文件。含 SDK 注释和文档引用带来的间接关联。构建后优先运行以下直接调用方，macOS 的真实安装组请在合入 W1-f ② 后执行。

```sh
export PATH=/Users/yijun/.nvm/versions/node/v24.15.0/bin:$PATH
pnpm build
pnpm --filter @molis-ai/molis-work-plugin-cli exec tsc -p tsconfig.json --noEmit
node scripts/run-tests.mjs tests/plugin-authoring.test.ts tests/plugin-package.test.ts tests/npm-package.test.ts tests/plugin-declaration-rules.test.ts tests/action-artifact-references.test.ts tests/plugin-sample.e2e.test.ts tests/ui-text-locale-files.test.ts tests/security-invariants-state-machine-declarations.test.ts tests/side-panel-platform.test.ts
node scripts/run-tests.mjs tests/design-accessibility-pack.test.ts tests/system-skill-packs.test.ts tests/security-invariants-skill-import.test.ts tests/security-invariants-bundled-packages.test.ts tests/release-profile.test.mjs tests/runtime-payload.test.ts tests/sqlite-version-notice.test.ts
node scripts/run-tests.mjs tests/security-invariants-plugin-install-cli.test.ts tests/security-invariants-plugin-install.test.ts tests/account-process-connection.test.ts tests/probe-plugin-installed.test.ts tests/replay-plugins.test.ts
```

<details><summary>本工作树变动文件（含移动前后路径）</summary>

```text
 M apps/desktop/launchers/cli/main.ts
 M apps/desktop/tooling/prepare-macos-runtime.sh
 D apps/desktop/tooling/prepare-runtime-payload.mjs
 M docs/SSOT-MATRIX.md
 M docs/backlog-removed.md
 M docs/cli-and-development.en.md
 M docs/cli-and-development.md
 M docs/platform/PLUGIN-DEVELOPMENT.md
 M docs/platform/PLUGIN-PLATFORM.md
 M docs/platform/PROLOGUE-AI.md
 M docs/system/CALL-CHAINS.md
 M docs/system/CONTRACT-CHANGES.md
 M docs/system/EXTENSION-POINTS.md
 M docs/system/THIRD-PARTY-PLUGINS.md
 M docs/system/security-invariants/S-84.md
 M docs/system/security-invariants/S-bundled-packages.md
 M docs/system/security-invariants/S-skill-import.md
 M docs/system/security-invariants/S-state-machine-declarations.md
 M examples/plugin-sample/README.md
 M packages/plugin-sdk/README.md
 M packages/plugin-sdk/src/skill-folder.ts
 M packages/plugin-sdk/src/skill-frontmatter.ts
 M plugins/content/README.md
 M scripts/build-bundled-drafts.mjs
 M scripts/replay-plugins.mjs
 M scripts/replay-plugins/signed-session.mjs
 M skills/molis-plugin-dev/SKILL.md
 M skills/molis-plugin-dev/authoring.md
 M skills/molis-plugin-dev/continuity.md
 M skills/molis-plugin-dev/elements.md
 M skills/molis-plugin-dev/examples.md
 M skills/molis-plugin-dev/host.md
 M skills/molis-plugin-dev/process.en.md
 M skills/molis-plugin-dev/process.md
 M skills/molis-plugin-dev/skills-and-kits.md
 M skills/molis-plugin-dev/state-machine.md
 M skills/molis-plugin-dev/text-and-appearance.md
 M skills/molis-plugin-dev/ui.md
 M tests/account-process-connection.test.ts
 M tests/design-accessibility-pack.test.ts
 M tests/plugin-authoring.test.ts
 M tests/plugin-package.test.ts
 M tests/plugin-sample.e2e.test.ts
 M tests/probe-plugin-installed.test.ts
 M tests/replay-plugins.test.ts
 M tests/runtime-payload.test.ts
 M tests/security-invariants-bundled-packages.test.ts
 M tests/security-invariants-plugin-install-cli.test.ts
 M tests/security-invariants-skill-import.test.ts
 M tests/security-invariants-state-machine-declarations.test.ts
 M tests/side-panel-platform.test.ts
 M tests/sqlite-version-notice.test.ts
 M tests/system-skill-packs.test.ts
 M tests/ui-text-locale-files.test.ts
 M tooling/plugin-cli/README.md
 M tooling/plugin-cli/package.json
 M tooling/plugin-cli/src/cli.ts
 M tooling/plugin-cli/src/create.ts
 M tooling/plugin-cli/src/index.ts
 D tooling/plugin-cli/src/pack-bundled.ts
 M tooling/plugin-cli/src/pack-content.ts
 M tooling/plugin-cli/src/package-files.ts
 D tooling/plugin-cli/src/package-signing.ts
 M tooling/plugin-cli/src/sample-source.ts
 D tooling/plugin-cli/src/validate.ts
 M tooling/release/pack-bundled.mjs
?? tooling/plugin-cli/src/build.ts
?? tooling/release/prepare-runtime-payload.mjs
```

</details>
