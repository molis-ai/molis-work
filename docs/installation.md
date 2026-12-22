# 安装与维护（Molis Work）

> 详细安装、更新、启动、卸载与演示数据说明。快速上手见 [README](../README.zh.md) 的「3 分钟体验」。

## macOS Desktop 安装包

安装实现已迁至 Local Host；从源码安装前需运行整体 `pnpm build`：workspace 包按构建记录增量重建，根入口与安装指纹重新生成；需要强制整体重建时用 `pnpm build:clean`。旧构建会被拒绝，已有安装不受这次拒绝影响。当前分发验收、实际 App 升级/恢复和独立 npm 消费证据集中在 [DV4 验收报告](../specs/archive/molis-work-architecture-reorganization/dv4-validation.md)。本机内部包验证不代表 Apple 公证、Intel 实机或公开发布资格。

产品目前处于**开发前阶段（2026-11-26 定）**：产品与内置插件版本为 0.1.0，所有持久化库与带版本文件固定为干净 v1 基线，无旧 Home 迁移或历史兼容；本机旧开发 Home 可随时删除并干净重建。原 v0.3.0 候选只作历史记录，已发布的 GoalBoard v0.2.0 只有源码。当前试用走下面的仓库构建路径；发布范围与缺口见 [0.1.0 候选记录](releases/v0.1.0.md)。公开安装包发布后，再从 [GitHub Releases](https://github.com/molis-ai/molis-work/releases) 按实际附件下载 `macos-arm64`（Apple Silicon）或 `macos-x64`（Intel）DMG，把 Molis Work 拖入 Applications 后启动。App 内含匹配架构的 Node、Molis Work Core 和生产依赖；首次打开才调用同一套 `molis-work install` 服务写入 `~/.molis-work`，随后启动本地 Web。它不会在首次启动时创建项目、接入 Runtime、创建 demo 或修改用户项目。

开发者可以从仓库运行：

```bash
pnpm desktop:build:macos    # release/macos 中生成 DMG、App zip 与 SHA256
pnpm desktop:install:macos  # 安装到 ~/Applications；旧 Molis Work / 已确认归属的旧版桌面 App 先移入废纸篓
pnpm desktop:start:macos    # 启动已安装 App
```

自动化或验收时可设置 `MOLIS_WORK_SKIP_OPEN=1`，只安装、不立即打开窗口；也可以用 `MOLIS_WORK_APP_DIR` 指定其他用户级安装目录。

打开 App 时，App 自带的程序比 Home 里装的新才装进 Home：版本更高，或版本相同但构建更晚（比两边 `dist/.molis-work-build.json` 的 `created_at`）。所以开发期重装同版本的新构建，打开后就换上新程序，只换一次；构建更早的 App 不会盖掉之后 `pnpm install:local` 装进来的新构建。

构建脚本下载固定的 Node LTS，并使用 Node 官方 `SHASUMS256.txt` 校验后再生成 payload。Apple Silicon 与 Intel 分别构建，不能把两个架构的 native addon 混成一个伪 universal 包。未显式提供 `APPLE_SIGNING_IDENTITY` 时，脚本固定使用 `-`（内部 ad-hoc），避免 Tauri 自动选择本机其他开发证书；指定身份则原样保留。产物通过 codesign 完整性验证后，输出实际签名信息。签名完整不代表 Apple 公证或 Gatekeeper 放行；脚本不会替用户删除 quarantine 标记。

当前 [发布 workflow](../.github/workflows/release-macos.yml) 仅手动触发，自动 tag 触发已暂停。恢复自动 `v*` 发布前需要另行修改触发器，并配置完整 Apple Secrets；既有公开发布条件要求 Developer ID 签名与 Apple 公证。此重组不修改触发器、不上传发行物，也不把内部验证产物视为公开可发布版本。

## 安装边界

开发者分发 npm 安装包时，先在仓库执行 `pnpm package:npm`，命令会打印 `@molis-ai/molis-work` 的实际归档路径。消费者用该路径在自己的目录运行 `npm install "<打印的归档绝对路径>"`，然后使用 `npx --no-install molis-work --help` 或 `npx --no-install molis-work install`。npm 路径要求已有 Node 24.15.x（`engines` 为 `>=24.15.0 <24.16.0`；项目库用它自带的 SQLite，换别的 Node 跑服务，项目库里的插件语句全部被拒，数据不受影响），会正常安装当前平台的原生依赖；不要使用 `--ignore-scripts`。飞书/Lark MCP 连接器的包 `@larksuiteoapi/lark-mcp` 在归档里是固定版本的注册表依赖，由 `npm install` 从注册表取，随之有两件已知的事，用户 2026-10-10 决定接受并如实写明（见本节末尾的小节）。它不依赖源码仓库，也不要求单独发布私有 workspace 子包。安装 npm 包本身不会启动服务或连接 Runtime；`molis-work install` 才写入下面说明的 Home。

`molis-work install` 只维护 `~/.molis-work`：版本化程序与共享 Skill、MCP/Web/CLI 启动入口、项目 DB 根目录、日志和安装清单。它不会创建或启动项目，不会写入用户项目，也不会修改任何 Runtime 的用户级配置。之后若要把 MCP 入口注册到某个 Runtime，必须走用户确认的 Runtime 集成流程。

从仓库本地安装请使用 `pnpm install:local`；这个唯一入口会先重新构建，再安装当前内容。直接对带 `src/` 的仓库执行 `molis-work install --source ...` 时，安装器会核对构建指纹，源码与 `dist` 不一致就停止，不会悄悄复制旧构建。release 同时记录内容摘要：版本相同但程序或 Skill 内容变化时会原子刷新，内容完全相同才返回“已经是最新状态”；刷新失败会恢复上一份 release，项目数据不参与替换。

项目使用不可变的 `project_id` 区分，显示名称可以改名或重名；每个项目都有自己的 `molis-work.db` 及按插件隔离的 `libraries/<plugin_uuid>.db` 分区库（个人空间位于 `projects/personal/`）。`projects/catalog.db` 保存项目身份、可选 Session 绑定、workspace 与多个项目的历史关联、可选目录默认（`workspace_default`），以及删除收据；项目库位置从 Home 与 project_id 推导（catalog1），不复制 Goal 事实，也不依赖 Git。MCP 连接支持显式设置 `binding_scope=workspace_default` 以在同目录新 Session 自动衔接，普通选择则记录候选历史。解绑关联不删除项目；删除项目及其 DB 必须单独确认。

旧 Sessions 插件已下线；外部 AI 会话的只读发现与历史由横向服务 `horizontal/sessions` 承担（`home/home.db` 的 `external_sessions` / `session_*`），不替代实际访问与执行的有效授权。本页安装及 MCP 接入步骤描述现行行为。

### npm 路径上的飞书/Lark 连接器：两件已知并接受的事

用户 2026-10-10 的决定：接受这两件事，写进安装说明和发布前检查，npm 路径照旧。归档的 `package.json` 不写 `overrides`，也不把 `@larksuiteoapi/lark-mcp` 的依赖树放进 `bundledDependencies`（决定记录见 [spec.md](../specs/archive/repository-anti-corruption/spec.md) §1，连接器在本机怎样启动见 [apps/local-host/README.md](../apps/local-host/README.md)，发布前怎么核对见 [发布前检查](releases/CHECKLIST.md)）。这两件事只在这条 npm 归档路径上存在。

- **`basic-ftp` 的高危公告没有修，但只在一种配置下才会走到。** 连接器的包经 `proxy-agent`、`pac-proxy-agent`、`get-uri` 带进 `basic-ftp`，`npm install` 装出来的是 5.x（现在是 5.3.1），带公告 GHSA-c475-qrg2-pj4r（`Client.list()` 的解析器耗时随输入呈二次方增长，6.2.1 起修复）。仓库的 `pnpm-workspace.yaml` 把它覆盖到 6.2.6（同时带上 6.2.3、6.2.4 修掉的两条中危公告 GHSA-r4jh-29pc-gfqr、GHSA-5pm8-86m8-9m6r），但 npm 不读这个文件，也不认被装进来的依赖里写的 `overrides`，所以 6.2.6 只在仓库检出、从它复制出去的 Home release 与桌面安装包里，npm 归档里没有。这个 FTP 客户端只有在代理被配置成指向 FTP 上的 PAC 文件（代理环境变量 `HTTPS_PROXY` 一类写成 `pac+ftp://…`）时才会用到；连接器自己不设置这种代理，它只把你已经设置的代理变量传给子进程。没有这种配置，就走不到这个缺陷。
- **`keytar` 在 Home 之外留下一项钥匙串和一个数据目录。** `keytar` 是 `lark-mcp` 的普通（不是可选）依赖，也是原生模块：`npm install` 时它运行自己的安装脚本（先下载预编译文件，默认来自 GitHub 发布页；下载不到再用 node-gyp 编译，需要编译工具链），两步都失败则整个 `npm install` 失败，即使你不用飞书/Lark 连接器。按该包 0.5.1 的代码（没有在构建出 `keytar` 的机器上实测），装好之后连接器每启动一次这个 MCP 子进程，该包都会读系统凭据库里服务名 `lark-mcp`、账户名 `encryption-key` 的一项（macOS 是登录钥匙串），没有就生成一个加密密钥写进去，并建出它的数据目录（macOS 是 `~/Library/Application Support/lark-mcp-nodejs`，其他系统在各自的用户数据目录下）。这是该包自己的行为，与是否保存登录无关；Molis Work 用环境变量传令牌，不会往那个目录写令牌文件。这些读写都在 Molis Work 的 Home 之外，不受 `MOLIS_WORK_HOME` 约束，也不联网，所以删除 Home 不会带走它们。仓库检出里 `keytar` 不构建（`pnpm-workspace.yaml` 的 `allowBuilds`），该包加载它失败后自己接住，不碰钥匙串；从仓库复制出去的 Home release 与桌面安装包带的是同一份未构建的依赖。

另有一处不是这条路径独有、也不属于用户这次决定的那两件事：`lark-mcp` 包一加载就会建自己的日志目录（macOS 是 `~/Library/Logs/lark-mcp-nodejs/`，其他系统在各自的用户日志目录下），把告警和错误追加进 `lark-mcp-<日期>.log`，包自己只留最近 7 天的文件（按该包 0.5.1 的代码）。仓库检出、Home release、桌面安装包和 npm 归档都一样，与 `keytar` 有没有构建无关，连接器起的子进程环境里有 `HOME`，写的就是你真实的用户目录。这个目录同样在 Home 之外，不受 `MOLIS_WORK_HOME` 约束，删除 Home 或卸载都不会带走它。Home 之外的状态清单见 [HOME-DATA.md](system/HOME-DATA.md) 第 8 节。

## 更新已有安装

### 备份与恢复边界

运行 `molis-work home snapshot --to <新目录>` 复制整个 Home（Host 运行时经 Host 在线完成，否则在 Home 写锁下离线完成），或用 `molis-work home restore --from <备份目录>` 恢复；两者均可指定 `--home <原Home> [--json]`。恢复只离线、要求写锁，Host 在运行时拒绝。备份不复制 Home 的密钥与安全目录、拥有者/锁库和设备绑定状态，这些在恢复时留在原处；被换下的原内容留在 `<Home>/restore-originals-<op>`，可用 `molis-work home originals [--remove <名字>]` 查看或清理。用法与失败处理见[CLI 与开发](cli-and-development.md#home-backup-and-restore)。

恢复前退出 App，并停止 Molis Work 服务及其他写入进程；仅退出窗口不保证后台停止。外部工作区文件需单独备份。Keychain 或环境变量提供的原 key 不随 Home 文件复制，不能用新 key 替换丢失的旧 key。

恢复只适用于原 Home 绝对路径和同一空间（清单的 `home_directory` 与 `space_id` 必须一致；换机器或路径是导入，不是恢复）。[`tests/security-invariants-home-backup.test.ts`](../tests/security-invariants-home-backup.test.ts)（HB-01..HB-16）覆盖路径、链接、哈希、写锁、换回快照的往返与运行记录未落停检测。开发前阶段不保留旧开发 Home，不兼容时按[发布检查单](releases/CHECKLIST.md)直接清空并干净重建。

已经从仓库安装过时，先拉取新内容，再走同一个安装入口。即使版本号没有变化，安装器也会比较实际内容并刷新程序和 Skill；用户项目、Runtime 配置和 demo 都不会被自动改写：

```bash
git pull --ff-only
pnpm install --frozen-lockfile
pnpm install:local

# 正在使用常驻 Web 时先检查：旧配置只能用 install 原子修复
"$HOME/.molis-work/bin/molis-work" service status --home "$HOME/.molis-work" --json
"$HOME/.molis-work/bin/molis-work" service install --home "$HOME/.molis-work" --confirm

# 仅当配置无需修复、只需加载新内容时才 restart
"$HOME/.molis-work/bin/molis-work" service restart --home "$HOME/.molis-work"
```

`status=needs_repair` 时直接执行 `service install`，不要先尝试 `restart`。`install` 会重写 Molis Work 自己拥有的 plist 和 receipt、受控重启并在失败时回滚；未知 LaunchAgent 或外部端口监听者仍不会被接管。

本体升级不会静默改写 Runtime 配置。只要这次 Release 改过 MCP，还必须打开 Molis Work 的“设置 → AI 与执行工具”：已由 Molis Work 管理但仍指向旧 Release 的 Runtime 会显示“需要修复”，先预览，再由用户确认修复。只有该页回到“已接入”，才可以对依赖 Runtime 协议的修复报告“已安装”。Core、App 和 Web service 版本一致不能代替这一步；未知同名配置仍保持冲突，不得覆盖。第 44 批删除了原 `goal-advance` Skill 分发，Runtime 接入现在只管理 MCP 配置条目（接入收据固定干净 v1）。

更新 MCP 后还要新开 Runtime Session，因为已经运行的 Session 不会重新加载工具。

### 发布后的最终产物验收

发布前的完整检查清单（版本规则、各库版本表与开发期 Home 处置）见 [releases/CHECKLIST.md](releases/CHECKLIST.md)。发布者只有逐层完成下面的核对，才能把消费者可见修复标成“已安装”：

1. Git tag、Release 资产和校验和来自同一提交；App 内嵌 Runtime 与 `~/.molis-work` 安装清单版本一致。
2. 常驻服务按 `status` 返回的动作恢复为 `running`，并确认 LaunchAgent、监听端口和 `/health` 属于同一实例。
3. 对每个已经接入且由 Molis Work 管理的 Runtime 检查“设置 → AI 与执行工具”；`needs_repair` 必须经当前用户预览并确认后收敛为 `connected`。这一步更新 MCP 配置，失败会回滚。
4. 关闭并新建一个 Runtime Session，确认它加载了当前 Release 的工具声明；旧 Session 不能作为新版本验收证据。
5. 最后使用真实项目和代表性数据检查用户可见结果。源码、自动化测试、包内字符串、版本号和页面 HTML 只能分别证明对应层，不能代替最终 App 的计算后样式与完整旅程。

如果旧 Session 随后报告 catalog schema 高于当前 reader 支持范围，这表示运行中的 MCP 已过期，不表示数据库损坏。不要回滚 `catalog.db`，也不要用 SQLite、CLI 或 Web 绕过写入。把 Molis Work 升级到能读它的版本；已经升级过的，重启常驻服务并新开一个 Session。之后先确认消息确实落在新任务，再只读解析当前 Molis Work 项目；解析成功后才继续写入。宿主显示“已导航”不等于下一条消息一定进入了新任务。

## 演示与开发启动

CLI 的 `demo` 子命令已退役。常规使用请在 Web 工作台中新建或打开项目；仓库日常开发可使用根目录 `./Start.sh --env dev` 启动隔离的 dev Home。

## 启动 Web：常驻或临时

Molis Work 不往 Runtime 里装推进 Goal 的 Skill（第 44 批删除了 `goal-advance`）；Runtime 经 MCP 使用已经打开的 Molis Work。启动 Web 用下面的命令；macOS 上也可以运行 Desktop 安装包。

### 手动启动

```bash
# Web 只从 Molis Work 自己的项目目录列出可浏览项目
"$HOME/.molis-work/bin/molis-work-web" --home "$HOME/.molis-work"
```

打开 `http://127.0.0.1:4173` 后，可以在设置中创建、改名和打开项目，也可以先配置 Runtime 接入。选择一个项目只改变网页浏览位置，不会自动绑定或切换当前 Runtime Session。macOS 上也可运行 Desktop 安装包，或从仓库执行 `pnpm desktop`；二者都是同一套页面与本地数据的窗口壳。

直接运行 `molis-work-web` 适合前台调试，关闭终端也会关闭页面。macOS 上可以安装用户级 LaunchAgent 常驻服务。`service start`、`stop` 和 `restart` 直接执行。安装和移除默认先预览，加 `--confirm` 执行。

```bash
# 只预览，不写任何系统配置
"$HOME/.molis-work/bin/molis-work" service install --home "$HOME/.molis-work"

# 明确确认后安装并启动；登录自动启动，异常退出自动恢复
"$HOME/.molis-work/bin/molis-work" service install --home "$HOME/.molis-work" --confirm

"$HOME/.molis-work/bin/molis-work" service status --home "$HOME/.molis-work"
```

`stop` 只停止当前服务并保留登录启动；`remove` 才会停止并移除 Molis Work 自己创建且未被改写的 LaunchAgent。日志位于 `~/.molis-work/logs/web-service.log` 和 `web-service.error.log`。非 macOS 会明确显示暂不支持，不会用普通后台 shell 假装安装成功。也可以在 Web 的“设置 → 诊断”中完成同样的预览和确认。

## 安全卸载

普通卸载先生成计划，不带 `--confirm` 不会修改任何文件。确认后只撤销仍由 Molis Work ownership receipt 证明属于自己的 Runtime 接入、LaunchAgent、启动器和 release；用户项目、catalog、备份和日志都会保留，重新安装后可继续使用：

```bash
"$HOME/.molis-work/bin/molis-work" uninstall
"$HOME/.molis-work/bin/molis-work" uninstall --confirm
```

永久清除用户数据是另一项独立操作，不能复用普通卸载的一次确认。预览会给出精确 home 和用户项目数量；执行时必须把两者原样再提供一次：

```bash
"$HOME/.molis-work/bin/molis-work" uninstall --purge-user-data
"$HOME/.molis-work/bin/molis-work" uninstall --purge-user-data --confirm \
  --confirm-home "$HOME/.molis-work" --confirm-project-count N
```

如果 Runtime 配置、LaunchAgent 或启动器已被用户改写，卸载会报告冲突并停止，不会扩大删除范围。执行中失败会在 `~/.molis-work/config/uninstall.json` 留下完成步骤、保留项目和错误，可在修复冲突后重新预览并继续。

## 安装后的下一步

`molis-work install` 只完成 Molis Work 本体安装，默认输出安装位置、CLI/MCP/Web 启动器和安全边界；自动化可以使用 `molis-work install --json`。安装不会顺带创建项目、关联 Session、启动服务或修改 Runtime 配置。

安装后的 Runtime 接入由同一领域服务完成。当前 adapter 会只读探测 Codex、Claude Code、OpenCode、Pi Agent 和 Grok Build，并先生成包含配置路径、Molis Work MCP entry、备份位置和重启说明的预览；只有用户对当前 Runtime 和当前 plan 明确确认后才会写入。写入作为一个事务验证，失败会恢复原配置字节。移除时只撤销 Molis Work ownership receipt 记录且仍未被用户改写的内容。未知同名配置会显示冲突，不会被覆盖。

确认接入后，**新开 Codex 或 Claude Code 会话**以读取更新后的 MCP 清单。可在新会话发送「继续用 Molis Work」。首次解析优先使用已有会话绑定或有效的目录默认项目。没有这两项且未主动解绑时，当前目录及其祖先目录只关联一个项目会自动接续，关联多个则请你选择。若没有关联，可能只给历史建议或项目列表。要让它读取和操作内容，还要在「能力 › 对外接入」打开允许它使用的空间。详见 [MCP 工作入口绑定](mcp.md#runtime-工作入口绑定推荐)。

项目创建和当前 Session 关联是独立操作：Runtime 经 MCP 的 `molis_work_v1_context_list_projects`、`molis_work_v1_context_bind` 或 `molis_work_v1_context_create_and_bind` 操作，并且只在用户明确选择后写入 Molis Work 自己的数据目录。Web 可创建、改名和打开项目，也可管理已经确认过的 Session 与 workspace 关联；网页中的项目选择本身不会改变 Runtime 连接。

Web 只监听 loopback 地址。控制令牌保存在 Molis Work home 的 `config/web-control-token`，仅供本机 CLI／服务调用，**永不写入页面**；浏览器页面改用 HttpOnly 会话 Cookie 与 `x-molis-work-page-session` 请求头（见 [S-web-sessions](system/security-invariants/S-web-sessions.md)）。所有 Web API 写请求还必须通过同源 Origin、会话校验（或本机调用的控制令牌）和一次性操作键校验。非本机 Host、第三方页面盲发、缺少凭据或重复请求都会在进入项目 catalog、Runtime 配置服务或各插件动作前被拒绝。这个浏览器门禁不替代各领域流程原有的用户确认和幂等规则。
