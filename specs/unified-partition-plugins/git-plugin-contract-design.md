# 第 109 批第 2 项：Workspace Git 迁入 Git 插件与开放审查种类，合同设计稿

状态：设计评审三轮已过（2026-11-28），已实施，随第 109 批 PR [#2371](https://github.com/molis-ai/molis-work/pull/2371) 合入；`gh` 已随第 115 批 115-9 ③ 整条删掉（决定 116 ④），下面写到它的地方只作历史。用户拍板记在第 4 节与[批次文件](../post-anticorruption-roadmap/reference/batches/109.md)「109-2」。

只读调研，代码基于 `batch/109-2`（main `eab28ef02d`）。行号是此刻的，实施前再核。第三版按第二轮设计评审修订。

## 1. 现状盘点

宿主 Git 代码：`apps/local-host/src/workspace-git*.ts`，共 7 个文件、1,559 行。

- 直接起进程的有两处：`workspace-git.ts:16` 的 `runWorkspaceGit`，和 `workspace-git-operations.ts:33` 的 `operationRun`。后者还会跑 `gh`（`:99`、`:101`、`:244`）。
- 合同不在宿主，在 `packages/contracts/src/modules/` 下的 `workspace-artifacts.ts` 和 `workspace-writers.ts`。

| 消费方 | 用了什么 |
| --- | --- |
| `apps/local-host` | <ul><li>`agent-host-composition.ts:34-36,173-176`：注册动作。</li><li>`hostWorktrees`（`:258-263`；调用点 `:255,489,497,525`）：轮次可跑目录与命令目录保持。</li><li>`project-capabilities.ts:8-9,117`：注册 `projects.workspace.git.inspect`。</li><li>`web-project-platform-routes.ts:32,271`：调 `inspectGitIndex`。</li><li>`index.ts:309-310`、`:349`（导出 `repositoryName`）。</li><li>`assistant/assistant-surroundings.ts:76-90`：Git 摘要。</li><li>`plugin-callers.ts:66`。</li><li>`review-settlement-events.ts:25,34`。</li><li>`home-stores.ts:133`。</li></ul> |
| `apps/workbench` | <ul><li>`agent-review-surface.ts:134-136,202-209,295,305-317`：按 Git 种类渲染。</li><li>`agent-review-recovery.ts`：暂存核对视图。</li><li>`scripts/client/assistant-side-context.ts:107-117`：助理侧栏的 Git 卡片。</li></ul> |
| `horizontal/agent-host` | <ul><li>`reviews.ts:23,62,68-71`、`review-decisions.ts:72`。</li><li>`recovery-actions.ts:126-127`：整合审查的特例分支。</li><li>`recovery-actions.ts:129`：**`install_id` 隔离断言**。批次文件写的是 `:119`，实际在 `:129`。</li><li>`adapters/prologue-git.ts:11-20,43,51,59-63,81,193,207-210`、`prologue-git-recovery.ts:25`、`prologue-node.ts:229`、`prologue-node-port.ts:118`。</li></ul> |
| `packages/contracts` | <ul><li>`workspace-artifacts.ts:23-140,548-660,760-764`、`workspace-writers.ts`、`workspace-action-schemas.ts`。</li><li>`services/agent-host-reviews.ts:7,15-18,112-124`、`services/agent-host.ts:178`。</li><li>`services/assistant.ts:447,457`。</li></ul> |
| `packages/plugin-sdk` | `git-porcelain.ts`、`index.ts:52`、`manifest.ts:6,107-109` |
| `plugins/native/coding` | `manifest.ts:91-92,122-125`、`start-round.ts:137,148,250`、`environment-prep.ts:51,147`、`routes-writers.ts:27-65`、`changeset.ts:59-69` |
| `plugins/native/git` | `manifest.ts:59-65`、`actions.ts:42-152`、`action-definitions.ts:42` |
| `plugins/native/diff` | 只经端口 `git-changeset`（`manifest.ts:20`）收数据 |
| `tooling` | `gates/actions/host-actions.tsv:475-483`、`versions.json:894-906,1283`、`gates/error-owners.json:195,437-445`、`gates/plugin-name-exceptions.json`（`batch-109` 类共 15 条） |
| `tests` | 按严格匹配约 53 个文件，含 4 个夹具；加上 `assistant-side-groups.e2e.test.ts` 共 54 个 |

要删除的 9 个宿主动作：

- `projects.workspace.git.{inspect, prepare-index, operation.prepare, operations, results}`
- `projects.workspace.writers.{list, prepare, integration.read, integration.prepare}`

**用户已定：删除助理周边信息里的 Git 摘要。** 改动清单：

- 合同：删 `assistant.ts:447` 的 `git` 字段和 `:457` 的 `AssistantWorkGit`。
- 宿主：删 `assistant-surroundings.ts:76-90` 的 `gitOf` 与 `repositoryName`，以及 `index.ts:349` 的导出。
- 界面：`assistant-side-context.ts:107-117` 只留目录卡片。三语里删 7 个键：`workbench.assistant-side-context.{detached-head, n-ahead, n-behind, n-uncommitted, nothing-uncommitted, n-conflict, not-git-repository}`，都只在这个文件里用。
- 示例数据：`apps/workbench/src/assistant-board-samples.ts:123`。
- 测试：`tests/assistant-surroundings.test.ts:7,101-106`、`tests/assistant-side-groups.e2e.test.ts:204-245`。
- 助理需要 Git 信息时，改调 `git.inspect`。

## 2. 合同改动

### (a) 受限 VCS 执行服务 `services.vcs`

#### 谁能拿到

- Manifest 写 `vcs: { programs: ["git","gh"] }`，权限 `vcs:run`。
- 只给宿主自己运行、安装信任为宿主构建的插件，按信任级别区分（E5）。
- 实现放在 `apps/local-host/src/plugin-vcs-service.ts`，与 `plugin-terminal-service.ts` 并列，接进 `plugin-host-services.ts`。
- `PluginHostServices` 加 `vcs?`。
- 沙箱侧：`SANDBOX_SERVICE_FATE` 在 `plugin-sandbox/src/services.ts:115`（第二轮评审说约 `:117`，复核两次，当前是 `:115`），记为 `vcs: 'refused'`；`SANDBOX_NOT_GIVEN` 照 `terminal` 加一行。
- 签名但非宿主信任的包：安装预演时拒，错误码 `plugin.declaration_invalid`。

#### 调用绑定（B6）

- 插件不传 `signal`，也不传 `beforeEffect`。
- `read` 绑定当前这次动作调用；`write`、`allocate`、`publishIndex`、`writeReviewedFiles` 只绑定审查服务的当次执行。
- 照 S-103 ②，每次起进程或写入前都核：安装在跑、持有 `vcs:run`、原调用没取消没撤权、`beforeEffect` 通过、目录仍合规。
- 读最长 10 秒，写最长 120 秒；输出上限 8 MiB。
- 超时先 SIGTERM，再 SIGKILL。写的结果记 `vcs.uncertain`。

#### 目录与父仓库（B2、B3；S-directory-output-only 不变）

`directory` 有三种形式：

- `{workspace_id}`：平台从目录库现查，要求 `realpath_verified`，且 `state: ok`。
- `{workspace_id, derived}`：已分配的派生目录。
- `{source_run: {session_id, run_id, subagent_id?}}`：只用于 `read`，供 `git.writers.integration.read@1` 使用。平台解析冻结的执行位置，检查与 (b) 的 `prepare` 相同。

其他规则：

- `write` 只能在此刻的输出目录，或它的派生目录里跑。
- 平台设 `GIT_CEILING_DIRECTORIES` 为这个目录的父目录。每次起进程前，核实真实顶层就是这个目录或已分配的派生目录。
- `.git` 指针指向别处的，拒绝。唯一例外：已分配的派生工作树，它的 `.git` 文件指向输出目录的 `.git/worktrees/<name>`。平台按 S-sessions-git-files-only 的方法双向核对 `gitdir` 回指，只读这几个文本文件，不起进程。
- 现有拒绝保留：`workspace-git-operations.ts:61-66`、`workspace-git.ts:102-105`。

#### 参数（B1，按第二轮评审细化）

**统一规则**

- 只收 argv，不经过 shell，不许有 NUL；条数和长度都有上限。
- 子命令前不许带任何全局选项。平台固定前缀为 `--no-optional-locks --literal-pathspecs -c core.fsmonitor=false -c core.untrackedCache=false`。
- 每个允许的选项都标明元数和形式：0 表示开关；`=` 表示只认 `--opt=value` 连写；`空格` 表示值作为下一个参数。
- 不在表里、以 `-` 开头的参数一律拒绝，缩写也拒。
- 任何值、ref、分支名都不能以 `-` 开头。分支名和 ref 由平台按 `git check-ref-format` 的规则在本进程里校验，不起 git。
- 插件给的 ref 前面要有 `--end-of-options`，pathspec 前面要有 `--`。
- 另设 `GIT_TEST_DISALLOW_ABBREVIATED_OPTIONS=1`，作为第二道防线。
- 启动时检测 `git --version`：版本太低、不支持 `--end-of-options` 的，服务不可用，按「非仓库」平静降级；最低版本实施时核实。

**允许名单**（取自宿主现有用法）

| 程序 · 子命令 | 模式 | 选项（元数 / 形式）与位置参数 |
| --- | --- | --- |
| git `rev-parse` | 读 | `--verify` `-q` `--show-toplevel` `--abbrev-ref` `--show-object-format`（0）；`--git-path`（1，空格，值只认 `index`）；ref |
| git `cat-file` | 读 | `-e`/`-s`（0）或类型 `blob`；对象名 |
| git `ls-files` | 读 | `--cached` `--others` `--exclude-standard` `--stage` `-z`（0）；`--` 路径 |
| git `ls-tree` | 读 | `-z`（0）；树名；`--` 路径 |
| git `status` | 读 | `-z` `--branch`（0）；`--porcelain` `--untracked-files` `--ignored` `--ignore-submodules`（1，`=`，值限 `v1`、`all\|no`、`matching`、`dirty`） |
| git `diff` | 读 | `--cached` `--raw` `--no-abbrev` `-z` `--name-status` `--no-renames`（0）；`--ignore-submodules`（1，`=`，`dirty`）；平台强制加 `--no-ext-diff --no-textconv` |
| git `log` | 读 | `-1`（0）；`--format`（1，`=`，含 `%G` 的拒）；平台强制加 `--no-show-signature` |
| git `for-each-ref` | 读 | `--format`（1，`=`，含 `%(signature` 原子或 `%G` 的拒）；`refs/heads` |
| git `config` | 读 | `--get` `--get-all` `--bool` `--null` `--name-only`（0）加键名单：`core.filemode`、`core.autocrlf`、`remote.<n>.(url\|pushurl\|fetch)`、`branch.<b>.(remote\|merge\|molisWorkOrigin)`；`--get-regexp` 只认平台固定的两条锚定式：`^filter\..*\.(clean\|process\|required)$`、`^filter\..*\.(clean\|smudge\|process)$` |
| git `config --local` | 写 | 键与值都校验：`branch.<b>.remote` = 已配置的远端名；`branch.<b>.merge` = `refs/heads/<合法 refname>`；`branch.<b>.molisWorkOrigin` = `{version:1, owner:<输出目录真实路径>, base:<hex>}` |
| git `check-attr` | 读 | `-z` `--cached`（0；`--cached` 实施时补上，只从索引读属性，搬家后的内容过滤检查要用）加属性名 `filter` `text` `eol` `working-tree-encoding`；`--` 路径；`--stdin`、`--source` 拒 |
| git `symbolic-ref` | 读 | `-q`（0）加 `HEAD` |
| git `name-rev` | 读 | `--name-only` `--no-undefined`（0）；`--end-of-options` ref |
| git `check-ref-format` | 读 | `--branch`（0）加名字 |
| git `remote` | 读 | 不带参数；或 `get-url` 加 `--push` `--all`（0），再 `--` 远端名 |
| git `worktree` | 读 / 写 | 读：`list` 加 `--porcelain` `-z`；写：`add` 加 `-b`（1，空格，合法分支名）、派生路径、commit；`remove -- <派生路径>` |
| git `hash-object` | 读 / 写 | 读：`--stdin`（0）加 `--path`（1，`=`，相对路径）；写：`-w --stdin`，只在带 `scratch_index` 时允许 |
| git `read-tree` | 写 | `--empty`，只在带 `scratch_index` 时允许 |
| git `update-index` | 写 | 只在带 `scratch_index` 时允许。`-q --unmerged --ignore-missing --ignore-submodules --refresh`（0），或 `-z --index-info`，规则见下方 |
| git `merge-file` | 读 | `-p`（0，必须带）、`--diff3`（0）、`-L`（1，空格，值不以 `-` 开头），可出现三次；文件只认 `scratch()` 里的路径 |
| git `commit` | 写 | `-F`（1，空格，只认 `-`，即从 stdin 读提交说明）；可加 `--cleanup=verbatim`（只认这一个模式，`=` 形式），提交说明照本人原文保存（决定 91） |
| git `switch` | 写 | `--create=<合法分支名>`（只用 `=` 形式，名字按 refname 规则校验、不许以 `-` 开头）；或 `--end-of-options <合法分支名>`（切到已有分支）。不许 `-c`/`-C` 短写 |
| git `branch` | 写 | 不开放（`-c` 在 `branch` 里是复制分支；本批搬家后没有调用方需要） |
| git `merge` | 写 | `--no-edit`（0）加 `--end-of-options <ref>`；或 `--abort`。`-s`、`-X`、`--strategy*` 拒 |
| git `pull` | 写 | `--no-rebase --no-edit`（0），不带位置参数 |
| git `push` | 写 | `--no-force --no-follow-tags`（0）；`--recurse-submodules`（1，`=`，`no`）；远端只认已配置的远端名或 `pinned-push-remote` 返回的别名，绝不能是 URL；refspec 形如 `<hex>:refs/heads/<合法分支名>`，不许带 `+` |
| gh `--version` | 读 | 不带参数 |
| gh `auth status` | 读 | `--hostname`（1，`=`）；`-t`、`--show-token` 拒 |
| gh `pr create` | 写 | `--base` `--head` `--title` `--body`（1，`=`，值不以 `-` 开头）、`--draft`（0）；`-R`、`--repo`、`--body-file`、`-F`、`--template`、`-T`、`--recover`、`--web` 拒 |

**全部子命令统一拒绝**

- `--output`、`-o`、`diff --no-index`、`--upload-pack`、`--receive-pack`、`--exec`、`--ext-diff`、`--textconv`、`--show-signature`。
- 从 stdin 读路径的选项。
- `apply` 整个拒绝：整合改用 `writeReviewedFiles`。
- 派生区和 `scratch()` 之外的绝对路径，以及带 `..` 的路径。

**`--index-info` 的规则**

- 只认 `-z`。
- 每条记录按 git 的三种格式之一解析：`mode SP oid TAB path`、`mode SP blob SP oid TAB path`、`mode SP oid SP stage TAB path`。
- mode 只认 `0`、`100644`、`100755`；`120000`、`160000` 拒。
- oid 是仓库对象格式长度的十六进制，`0` 模式下可以全零。
- stage 只认 0～3。
- 路径按 S-11 规则加 `.git` 规则（见下方 `writeReviewedFiles`）校验，且必须出现在审查文档里。
- 每个审查路径至多 4 条记录，总数至多 2,048 条。

#### 环境与预设

- 环境变量全部由平台组：清掉继承的 `GIT_*`，只留用户自己的 `GIT_SSH_COMMAND`、`GIT_ASKPASS`；清掉 `GH_REPO`、`GH_HOST`。
- 固定加上：`LC_ALL=C`、`GIT_TERMINAL_PROMPT=0`、`GCM_INTERACTIVE=Never`、`GH_PROMPT_DISABLED=1`、`GIT_EDITOR=true`、`GIT_PAGER=cat`、`GH_PAGER=cat`、`GIT_OPTIONAL_LOCKS=0`（让 `gh` 自己调的 git 也等同 `--no-optional-locks`）、`GIT_CEILING_DIRECTORIES`、`GIT_TEST_DISALLOW_ABBREVIATED_OPTIONS=1`。
- `GIT_INDEX_FILE` 只能指向 `scratch_index`。
- 插件不能自带配置，只能选平台给的预设，一律经 `GIT_CONFIG_*` 传，所以 `gh` 内部的 git 也带着：
  - `no-hooks`
  - `no-content-filters`
  - `pinned-push-remote{remote}`：别名由平台按仓库自己的远端配置生成，取代 `workspace-git-operations.ts:317-345` 的做法。
- `read` 模式强制带 `no-hooks`、`no-content-filters`，并把 `gpg.program`、`gpg.ssh.program`、`gpg.x509.program` 设为 `false`（S-53）。

#### 读写原语（只经平台，取代宿主直接用 `node:fs` 的写法）

**`scratch()`**

- 本安装、本次调用独占的临时目录。
- 提供 `write(name, text)`、`read(name)`，`name` 不含路径。
- `scratch_index: { from: "live" | "empty" }`：初始内容由平台从活索引复制，或建空索引。
- 用完由平台删除。

**`readFile({directory, path})`**

- 读派生目录或 `source_run` 目录里的文本，返回 `{text, fingerprint, mode}`。
- 项目目录照旧走 `projects.workspace.files.read`，它已经返回 `fingerprint`（`workspace-artifacts.ts:23`）。

**`isCredentialFile({directory, path})`**

- 这个文件是否在凭据名单（`C-03`）上。按关联目录的真实路径加 `path` 判断；派生目录与 `source_run` 按它来自的目录算。
- 经 `run` 读正文之前先问；`readFile` 自己会拒绝。不拦 `git` 参数（决定 107 `#6`）。

**`indexState({directory})`**

- 读模式。返回活索引的校验和，供审查时记下。

**`publishIndex({directory, scratch_index, expected})`**

- `expected` 是审查时记下的活索引校验和。
- 新旧两份索引逐项比较：只许审查文档里的路径不同，取值只能是 `100644`、`100755` 或删除。
- 用 `O_EXCL` 取 `index.lock`，已存在就拒绝；然后再比一次 `expected`，写入、fsync、rename。
- rename 之后才失败的，记 `vcs.uncertain`。
- 取代 `workspace-git-index.ts:145-157` 和 `workspace-git-operations.ts:452-490` 的直接写法。

**`writeReviewedFiles({directory, files: [{path, before_fingerprint, after_text | null, after_mode}]})`**

- 只认此刻的输出目录。
- 写入的路径必须出现在已批准的审查文档里；`after_text` 的指纹必须等于审查时的 `after_text`；`after_text: null` 表示删除。
- 路径的每一段都做 lstat，链路上任何一处是符号链接都拒，不只是最后一段 `O_NOFOLLOW`。
- 按 git 的 `verify_path` 拒绝 `.git` 段：大小写不敏感，并考虑 HFS 可忽略字符和 NTFS 短名 `git~1`。
- 真实路径必须留在输出目录内。
- 先逐个核对全部 `before_fingerprint`（删除时也核），再依次写入。删除只删普通文件，不删目录。
- `after_mode` 只认 `100644` / `100755`，且必须等于审查文档里这个路径的模式。
- 写到中途失败的，记 `vcs.uncertain`。
- 用于冲突解决（取代 `workspace-git-operations.ts:443-490`）和子任务整合（取代 `workspace-git-integration.ts:164-176` 的 `apply -`）。

**`allocate(name)`**

- 只在审查执行里可用（下方「派生目录」一段）。

#### 派生目录（平台内部机制）

- 不出公开合同。分配登记由 Agent Host 经宿主端口读，替换 `hostWorktrees`。
- 每个安装一个命名空间：`<输出父目录>/.molis-work-writers/<hash(root)>/<install-key>/<name>`。
- `vcs.allocate(name)` 只在审查执行里可用，沿用 `workspace-git-worktrees.ts:96-98` 的 lstat 与真实路径检查。
- 不建表，登记就是这个目录树本身。
- 移除插件时：
  - 依据：UPP-03（`unified-partition-plugins/spec.md:427`）规定移除后数据保留、加回恢复；S-82（`S-82.md:5`）规定停用、卸载但保留数据时安装记录仍占着。
  - 目录和安装记录都保留。这期间 Agent Host 不把它们算作可跑目录，`vcs` 也不能在里面跑。
  - 加回同一个安装后恢复原样。
  - 清除数据后重新安装：旧目录不认领，在 Git 的列表里显示为「来源不再可用」，由人自己清理。平台不删用户的目录。

### (b) Manifest 申报审查种类与通用审查服务

**申报**

- Manifest 写 `reviews.kinds: [{ kind, document: "file-changes"|"operation", title_text, writes_workspace, reconcile_action? }]`。
- SDK（`manifest.ts:107`）校验 `review:<kind>` 权限与申报的种类一一对应。删掉 `PLUGIN_REVIEW_KINDS`。

**文档形状与渲染**

- 平台只保留两种形状：`file-changes`（带 `action_text`、`boundary_text`、`before_label_text`、`after_label_text`、`fields`、`files`）和 `operation`。
- `review-decisions.ts:72` 只认这两种形状；`reviews.ts:68-71` 改为核对种类属于发起者自己的 Manifest。
- 外壳按形状渲染，发起插件按 S-review-decision-provenance 显示（`agent-review-surface.ts:247`）。

**服务接口**

- `services.reviews.prepare({ kind, operation_id, workspace_id, document, proposal_fingerprint, quiet_directories?, source_run? }, { check, execute })`。

**`check` 也是执行的一部分（109 批复核补记）**

- 接口为 `check(execution)`、`execute(execution)`，两者拿同一种 `PluginReviewExecution`。
- 人批准时与执行前没有插件的动作调用在跑，`check` 里读 `services.vcs` 会以 `vcs.call_unbound` 被拒（暂存审查因此批不下来）。按「读绑定调用、写绑定审查的当次执行」：批准后的核对属于这次执行，审查服务先建这次执行的写执行器再调 `check`；执行前建的那一个接着交给 `execute`，`execute` 结束后关闭；批准时单独核对用的那一个核对完即关。
- 发起审查时插件自己的命令还在跑，`check` 拿到的 `execution.vcs` 为空，读经 `services.vcs` 绑定那次调用；批准之前不给写执行器。

**整合来源（B3）**

- 平台从**当前调用上下文**自己读 `calling_plugin_uuid` 和 `calling_install_id`，绝不读 Git 传来的任何东西。`calling_install_id` 是新加的上下文字段，`actions.ts:201` 目前只有 `calling_plugin_uuid`。
- 核对内容照现在的宿主实现：会话主人是这个调用方；这一轮和会话的最新一轮都已结束；没有仍在跑的子任务；不在待核对状态（`workspace-git-writers.ts:112,139,143,184-189`）。
- 核对时机照 S-50：发起时、人批准时、执行前各做一遍。
- Coding 永远不传 `worktree_id`。

**其余**

- 结果不明时的核对，改由 `reconcile_action` 承担，取代 `prologue-git-recovery.ts:25` 与 `web-project-platform-routes.ts:271`。`agent-review-recovery.ts` 改为通用的核对视图。
- `review-settlement-events.ts:25,34`：改看 `writes_workspace`，目录取平台记下的那次实际写入。派生目录不广播。
- `prologue-git.ts` 泛化为 `prologue-plugin-operations.ts`，按决定 69 原地改 v1。
- `services.reviews` 在沙箱去向表里记 `refused`。

**「正在这个文件夹改动」（B4）**

- 来源：执行中、`writes_workspace` 的插件审查，加上 `quiet_directories`。
- 提示位置（原有的对象工作终端一处已按决定 77 随终端删除）：助理操作电脑（`apps/local-host/src/computer/`）、Characters（`character-native-execution.ts`）开始写入时。
- 文案是平台句子，`{plugin}` 用主人插件的 `name_text`，存成 `TextRef`。

### (c) 动作去向

| 现有 id | 去向 |
| --- | --- |
| `projects.workspace.git.inspect` | 改为 Git 插件的 `git.inspect@1`，受众 user/agent/workflow/mcp/plugin |
| `…git.prepare-index`、`…git.operation.prepare` | 删除；Git 的 `git.prepare-index`、`git.prepare-operation` 直接调平台服务 |
| `…git.operations`、`…git.results` | 删除；记录改存 Git 的私有存储，`home-stores.ts:133` 那份文件移出 Home |
| `…writers.*` 四个 | 改为 `git.writers.{list, prepare, integration.read, integration.prepare}@1`，受众只有 plugin。`integration.read` 用 `{source_run}` 目录形式 |
| 新增 `git.writers.integration.results@1` | 取代 `recovery-actions.ts:126-127`。`:129` 不动 |

其他随迁：

- Git 类型、`workspace-writers.ts`、`git-porcelain.ts` 都搬进 Git 插件。
- 错误码 `workspace_git.*` 改为 `git.*`。
- `error-owners.json` 新增 `vcs.*`，归 `plugin-vcs-service.ts`。
- `ChangeSet.git` 改名为 `ChangeSet.file_meta`，留在合同里。
- `format.workspace.git-worktree`（`versions.json:1283`）改名为 `format.git.writer-worktree`，归 Git，版本仍是 1。

### (d) Coding、Diff 与 V10

- Coding 申报 `dependencies: [{ plugin_id: "io.molis.work.git", enable_with: true, optional: true, reason, reason_text }]`；Diff 只写 `optional`。
- Coding 删除 `review:git-*` 权限。没有 Git 或不是仓库时，降级为单工作区串行写。
- 移除时已经会点名依赖方（`immersive-shell.ts:144,171`、`navigation-presentation.ts:207`）。合同加 `dependencies[].reason_text`；109-1 留下的第 ③ 项（Feed 依赖 Inbox 的三语说明）收进本批。

### (e) 平台能力检查（第 4.1 节）

1. 审查是所有插件共有的协作问题；VCS 执行目前只有 Git 用，但它是插件跑 git 的唯一合法通道。
2. 审查沿用 Agent Host 现有的审查队列；执行服务照搬 S-103、S-79 的门控写法。
3. Coding 与 Git 之间走动作目录加 `dependencies`；整合来源由平台判定。
4. 第三方插件可以申报审查种类，本批沙箱仍拒；执行服务按信任级别开放。
5. `git.inspect` 的受众含 agent。

结论：审查服务和执行服务现在收进平台；派生目录只作平台内部机制。

### (f) 随附

**观测**：`coverage-plan.ts` 加两行。

- `service:vcs` 的 `vcs.run`：记程序、子命令、模式、退出码、拒绝码，不记参数内容和输出。
- `service:agent` 的 `agent.review.plugin_operation`。

**合同变更登记**：在 `CONTRACT-CHANGES.md` §8 加一条，涵盖 `reviews.kinds`、`vcs`、`vcs:run`、`services.vcs`、`services.reviews`、`calling_install_id`、`dependencies[].reason_text`、文档形状改名，以及删除的 9 个动作。

**三语界面键**

- 新增：`git.permission.vcs-run.reason`、4 个审查种类标题、依赖说明、「文件夹忙」句子。
- `agent-review-surface.ts:295-317` 里 Git 专用的正文键共 17 个：
  - 移到 Git locale（三语，经 `file-changes` 的文本引用传入）的 13 个：`integrate-workspace`、`source-directory`、`source-base`、`destination-directory`、`integrate-boundary`、`workspace-before`、`integrated-content`、`stage-fixed`、`unstage-to-head`、`index-boundary`、`index-before`、`index-after`、`unstage-keep-disk`。
  - 标题键也移到 Git：`stage`、`unstage`、`integrate`、`worktree`（`zh.json:1042,1094,1107,1117`）。
  - 改为平台通用形状键：`file-mode`、`delete-file`；`check-index` 改名为通用的核对按钮。
  - `missing`、`before-no-file`、`empty-file`、`not-staged` 还有别处在用，保留。
- 删除：Coding 的 `coding.permission.review-git-{worktree,integration}.reason`（`plugins/native/coding/locales/zh.json:2125-2126` 及 en、ja），以及助理侧栏的 7 个键。

**页面预算**：工作台去掉 Git 分支和助理 Git 卡片，加上通用渲染和「文件夹忙」提示，预计净值不增；以 `page-assets:check` 和首屏量法为准，不调高预算。

## 3. 安全不变量

**要改的**

- S-50：种类改为插件申报；`source_run` 的三次核对写进这一条。
- S-53：加执行服务预设、gpg 置为 `false`、格式占位符禁令。
- S-directory-output-only：保留，只改执行点。
- S-54：广播看 `writes_workspace`。
- S-11：加 `--index-info` 路径校验与 `writeReviewedFiles` 的路径规则。
- S-review-decision-provenance：措辞随之调整。

**不改的**

- `recovery-actions.ts:129` 不动，另加一条断言：Coding 读不到 Git 的审查。

**新增 `S-git-plugin-command-scope`**（每条都配拒绝测试，用假 spawn 计数或磁盘状态断言没有发生）

1. 沙箱包、非宿主信任的包、没持有 `vcs:run` 的调用，都拒。
2. 不在名单的程序、子命令、选项，都拒；缩写选项拒（`--outp`、`--no-v`）；以 `-` 开头的值或分支名、不合法的 refname，拒。
3. `--output`、`-o`、`--show-token`、`-t`、`--body-file`、`-F`、`-R`、`--template`、`--recover`，拒。
4. 目录越界拒：未授权的目录、只作输入的目录跑 `write`、派生区外的路径、`..`、符号链接逃逸。
5. 父仓库拒：会往上找到父仓库的、`.git` 指针指向别处的都拒；已分配派生工作树的回指合法，作为对照用例。
6. 从 stdin 读路径拒：`check-attr --stdin`、`--pathspec-from-file`、`apply -`；`--index-info` 不带 `-z`、模式为 `120000` 或 `160000`、对象名长度不对、路径不在审查文档里、条数超限，都拒。
7. 推送目标是 URL 或未配置的远端，拒；`config --local` 的值不合规（`branch.x.remote=https://…`），拒。
8. `--format` 含 `%G` 或 `%(signature`，拒；插件自带的 `-c`、`alias.*`、`core.hooksPath`，拒。
9. 写入拒绝：
   - `writeReviewedFiles`：路径不在审查里、指纹不符、链路中有符号链接、`.git`、`.GIT`、`git~1`、HFS 可忽略字符变体，都拒，磁盘不变。
   - `publishIndex`：`expected` 不符、动了审查之外的路径、模式为 `120000`、`index.lock` 已存在，都拒，活索引不变。
10. 调用时机：审查执行之外调 `write`、`allocate` 或写入原语，拒；`beforeEffect` 失败、调用已取消、安装已停用，不起进程；`source_run` 在批准后又有子任务开始跑，执行前拒。

## 4. 拍板记录

**门禁范围（只有这一项）**

用户已经批准禁止 `plugins/native/{git,coding,diff}` 引入 `node:child_process`，现在为 0。这已写进决定部分，在 `pnpm boundary:check` 里实现。

是否再加一道，有两个选项：

- **(a) `plugins/native/git` 同时禁 `node:fs`。** 我核对过搬家后 Git 还要不要 `node:fs`：
  - 宿主 Git 代码在 6 个文件里用了 `node:fs`：Home 里的记录文件（`workspace-git-actions.ts:78-86`）、临时目录与临时索引、工作树建目录、冲突文件读写与 `index.lock`、读子任务工作树里的文件。
  - 改用以下手段后都不再需要 `node:fs`：私有存储、`scratch()`、`allocate`、`projects.workspace.files.read`、`vcs.readFile`、`publishIndex`、`writeReviewedFiles`。
  - 唯一例外：Git 现在已经用 `readFileSync` 读自己包里打好的页面脚本（`plugins/native/git/src/client.ts:1,9`）。Diff 的 `client.ts:1` 也是一样。所以 (a) 要么允许「只读自己包内文件」，要么把这段改成构建时内联。
- **(b) 不加门禁**，靠评审和第 3 节的拒绝测试。

**用户 2026-11-28 定：选 (a)。** `plugins/native/git` 不许引入 `node:fs`，用户允许的例外是只读自己包内文件。按第三轮设计评审，例外只靠 import 抽取查不住（`client.ts` 一旦能 import `node:fs`，写文件也能过），所以不留例外：构建时把页面脚本打成导出字符串的 JS 模块（`git-client-bundle.js`），`client.ts` 改为 import 它，Git 插件里一处 `node:fs` 都没有。门禁按 import 抽取禁 `node:fs`、`fs`、`node:fs/promises`、`fs/promises`、`node:module`，以及对它们的动态 `import()`/`require`，没有例外名单。两道门禁（`child_process` 三个插件、`node:fs` 只 Git）都在 `pnpm boundary:check`。

## 5. 名字例外与顺序

**109-2 清零的例外**

- 删除：`workspace-git*.ts` 四条（18 处）。
- 搬走：`workspace-artifacts.ts`（10 处）、`git-porcelain.ts`（6 处）。
- `demo-plugin-seed.ts`：去掉 `git`、`diff`；`work-brief` 改记为 `deferred`。
- `horizontal/sessions/src/git-files.ts`（2 处）：改记为 `same-word`。

**交给 109-3 的例外**

- 涉及 SDK 的 `browser.ts`（7 处）、SDK 的 `diff-view.ts`（6 处）、`unified-diff.ts`（2 处）、`ui/coding-basics.ts`（1 处）、design-system 的 `diff-view.ts`（4 处）和 `coding-basics.ts`（1 处）、`coding-companions.ts`（1 处）。
- 这些都是 Diff 或 Coding 的命名，改动会碰共用样式，需要跑 `visual:compare`。
- 这几条必须在本批 PR 里**写进 `batches/109.md` 的 109-3 行**（`:30`），否则就没有归属；109-3 放不下的，改记为 `deferred`。

**风险**

- 推送别名、`--index-info`、两个写入原语，是主要的越权入口，都已配了拒绝测试。
- `check-attr --stdin` 要改成在 `--` 之后分批传路径。
- 整合从 `git apply` 改为逐文件写入，失去了 apply 的整体原子性，中途失败只能记 `vcs.uncertain`。
- 测试里直接 import 宿主源码的 3 个文件要改走插件，保持 `testImportSplits` 为零。

**顺序**（同一个 PR 内按提交排序）

1. 合同、SDK 校验、沙箱去向表、S 表行与拒绝测试（先让测试失败）。
2. 平台：执行服务与各个原语、派生目录、`prologue-plugin-operations`、「文件夹忙」、外壳通用渲染、删除助理 Git 摘要。
3. 搬家，删掉 9 个宿主动作。
4. Coding、Diff、Feed 跟着改。
5. 门禁（`child_process` 三个插件；`node:fs` 等只 Git，无例外）、名字例外、观测、`CONTRACT-CHANGES`、刷新快照、定向测试、PSD-01。
