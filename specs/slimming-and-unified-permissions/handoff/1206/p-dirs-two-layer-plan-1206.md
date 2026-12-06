# P 线「目录两层模型」（113-3 ④，D-10）开工方案与待定点（12-06）

工作树：`.claude/worktrees/113-p-directories`，分支 `claude/113-p-directories`，起点 origin/main ea48f96147。

## 现状（读代码得出）

- 项目目录库（`modules/projects/src/workspace.ts`、`workspace-repository.ts`）：每个关联目录带 `roles: ("input"|"output")[]`，每个项目恰有一个 `output`；写入、起进程只在 output（`prepareWorkspaceDirectory(…,"write")` 拒 `projects.directory_input_only`）。
- 默认位置 `outputs/<project_id>`（行里存 `project-output:<id>`，首次写时才建）。
- `link()` 拒：别的项目的默认输出目录、`outputs/` 里别的位置（`projects.directory_duplicate`）。
- `bound_by`：人连的写人的 id，工具（会话、终端绑定）连的写 `binding:<actor>`；`person_project_ids` 由它算。外部会话归属（`horizontal/sessions`）只认人连的。
- `SourceKind`：设置页给「另一台设备的目录」起名用（`former_default_output` 等），页面专用。
- 消费 output / input_only 的：Coding（`project-folders.ts`、executor、routes-sessions、onboarding-take）、Git（`reviewed-actions.ts` 的 `writableOutput`、writers、页面「设为输出」）、终端（`plugin-terminal-service`）、Character 原生执行、Agent 会话与轮次（`agent-host-composition.ts` 的 `startAuthority`、`run-start.ts` 的 `RunDirectories`）、MCP 本机进程、schedule、plugin-vcs-service、plugin-page-workspaces、onboarding adopt。
- 「4 槽」「单个自定义槽」「onboarding 锁」：桌面 `context_directories.rs` 的 `IDS = [downloads, documents, desktop, custom]` 与 `/onboarding` 来源锁（BLIND-07 后半），调用方在 `apps/local-host/src/context-onboarding-*`。

## 新模型（建议）

- `ProjectDirectory.roles` → `access: "read" | "read_write"`，每个目录一个开关。写入、起进程、Agent 写只看这个目录此刻是不是「可读写」。
- 去掉「恰一个 output」：可以有任意多个可读写目录。
- 同一目录可被多个项目同时关联（含别的项目的默认位置）；删 `link()` 里那两条 `directory_duplicate` 拒绝。`repair` 里「新位置已经是另一个目录、不合并」保留（数据完整，不是限制）。
- 错误码 `projects.directory_input_only` → `projects.directory_read_only`（本人设了只读，就照本人的设定拒写；不是新的拒绝，是同一条拒绝换了判据）。
- 动作：`add_input`→`add`（带 access）、`remove_input`→`remove`、新 `set_access`、`set_output`→见待定 1；`repair`、`map_source`、`unmap_source`、`set_instructions` 保留。开发前阶段原地改，不留兼容。
- 删 `SourceKind`（另一台设备的目录只按对应到的文件夹名显示）、`bound_by`（见待定 2）、`project-directory-chooser.ts`（见待定 4）、`terminal/client-guard.ts`（如仍在）与 `styles/settings-task-grants.ts`。
- 授权落进 UnifiedPermissionService：目录的「只读 / 可读写」是本人对一个对象的显式设定，按 D-10 行为即授权；见待定 5。
- 底线只守 C-03（路径穿越、`~/.ssh`、真 `.env`），不变。

## 待定（统筹裁定或转用户）

1. **默认工作目录**：去掉「唯一输出」后，没点名目录的一轮 / 终端 / Git 写在哪？建议保留一个指针「默认工作目录」（每个项目一个，必须是可读写；起初是默认位置 `outputs/<id>`；`set_output` 改名 `set_default`）。它只决定「没点名时去哪」，不决定能不能写。不留的话，每次开 Coding / 终端都得点名目录。
2. **工具连的目录**：会话、终端绑定一个文件夹时，现在会往项目目录里静默加一行（`binding:` 前缀）。建议以后不加：项目目录只有本人加的，`bound_by` 与 `person_project_ids` 一并删，外部会话归属直接认项目目录。
3. **新加目录的默认档**：建议默认「可读写」（默认宽松），本人可随时改只读。
4. **选文件夹**：删 `project-directory-chooser`（宿主列文件夹的弹层）后，加目录改用系统的选文件夹面板（桌面端 NSOpenPanel 目录模式；浏览器里粘路径）。需要桌面端加一个选目录的命令（BLIND-07 已有选文件的 `platform_choose_file`）。
5. **只读终端**：D-10 写「只读目录开只读终端」。真只读要沙箱（Seatbelt 只读挂载），本 PR 不做：只读目录里终端照旧不起，另记待办。
6. **安全不变量**：`S-directory-output-only` 总规范写为「伪安全不变量」要删。建议不删拒绝本身，改写成 `S-directory-read-only`：本人设为只读的目录，Git 暂存/提交、终端、Character、Agent 会话与轮次、MCP 本机进程照旧拒（同一批测试换判据）；判据从「不是唯一输出」改为「此刻是只读」。要删的断言：无；要改写的：该文件 7 条 + 终端 1 条（换名与判据）。

## 分 PR（第一块）

- **PR 1（本 PR）**：合同 + 目录库 + 宿主 + 全部调用方（Coding、Git、终端、Character、Agent、MCP、schedule、vcs、onboarding adopt）+ 设置页目录区 + 文档（HOME-DATA、`docs/modules/projects.md`、PROJECT-SETTINGS、SECURITY-INVARIANTS、插件开发 Skill）。预计 60～80 个文件。
- **PR 2**：桌面 BLIND-07 后半：`context_directories.rs` 解 `/onboarding` 锁与单 `custom` 槽，宿主 onboarding 调用方一起改；加系统选文件夹命令（若待定 4 同意）。
- **PR 3（小）**：D-10 ①「默认读 AGENTS.md」：去掉 `instructions.trusted/why_not` 与 `set_instructions` 的确认（目前不在统筹列的范围里，问要不要并进 PR 1）。

第二块（个人空间跨空间开关、D-13、约 30 个 *-authority/grants/policy、Skill/角色谁能改）另 3～4 个 PR。
