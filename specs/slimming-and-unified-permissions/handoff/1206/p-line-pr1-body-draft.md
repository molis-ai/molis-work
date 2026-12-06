## 做了什么

第 113 批 P 线第一个 PR：项目目录改成两层模型（D-10）。

- 操作系统已授权的本机目录默认可读；项目里关联的每个文件夹只有一个开关：**只读 / 可读写**。开关存在统一权限服务（UPS）的空间授权 `dir:write:<workspace_id>`，经 `apps/local-host/src/directory-access.ts` 读写（UPS 未绑定时临时打开 home.db 上的权限服务读这一次，不缓存）。
- 取消唯一输出目录（4 槽上限在桌面引导里，随下一个 PR 解开）；同一个文件夹可以同时关联到几个项目（含别的项目的默认位置）。
- 保留一个「默认工作目录」（统筹裁定，非用户原话）：没点名文件夹的任务、终端、写入都去这里，总是可读写；`set_output` 改名 `set_default`；默认工作目录不能移除、不能设只读。换默认时，本人的文件夹留在项目里；项目自己的默认位置（没人选过它）离开项目、文件不动，「设回默认位置」按原 id 加回。
- 新加的文件夹默认可读写（统筹裁定，非用户原话）；工具带入、本人还没确认的文件夹默认只读（守 SUP-03）。「是不是本人」仍只认本人 id 的白名单（SRB-14），别的执行者关联的文件夹默认只读。
- 关联目录不再要 `user_confirmed`（统筹转 A 线交接，非用户原话）：删 `AddWorkspaceProjectInput.user_confirmed` 与「只有用户明确确认后才能关联工作目录」的拒绝；设置页加完文件夹后，状态行给「撤销」按钮，一键移除（文件不动）。
- 本人把一个没设过开关的文件夹（含工具带入的）设为默认工作目录，选中即可读写；只有本人明确设成只读的文件夹会被拒，先切回可读写。
- 保留会话/终端自动带入与 `bound_by`、外部会话归属（统筹裁定，非用户原话）。
- 删掉 `SourceKind`、`directory_input_only`（换成 `projects.directory_read_only`）、`project-directory-chooser.ts` 与它的样式、三语死词条。
- 动作：`projects.directories.{get, add(access?), remove, set_access, set_default, repair, map_source, unmap_source, set_instructions}`；`ProjectDirectory` 由 `roles` 改为 `access` + `default`。插件经 `projects.directories.get@1` 读。
- 设置页「项目设置 › 文件夹」：一张「关联的文件夹」列表（每行一个可读写开关、设为默认、确认连入、重新找到位置、移除）＋「默认工作目录」一节（设回默认位置、读取说明文件）。桌面端用系统选文件夹面板（`/api/workspaces/pick`），浏览器粘贴路径（统筹裁定，非用户原话）。
- Git 的拒绝旁按钮改为「改成可读写」（页面 API `workspaces.setReadWrite`，外层可信对话框确认）。
- 仓库说明文件（AGENTS.md 等）只在默认工作目录或它的工作树里的一轮生效，别的可读写文件夹不带。
- 同批更新 HOME-DATA、模块手册、PROJECT-SETTINGS、GLOSSARY、CONTRACT-CHANGES、插件开发 Skill、Git/Coding README。

## 拒绝改放行（每条依据 D-10）

1. **写入与起进程**：原来只在唯一输出目录；现在任何可读写文件夹都行（Git 暂存/提交/分支/推送/PR、终端、原生 Character、Agent 会话与轮次、MCP 本机进程）。依据 D-10。
2. **Agent 的授权目录**：`authorizedDirectories` 原来只有输出目录；现在是所有已核实的可读写文件夹。依据 D-10。
3. **VCS 派生目录（工作树）**：原来只能建在输出目录下；现在可读写文件夹下都可以。依据 D-10。
4. **同一文件夹关联多个项目**：原来别的项目的默认位置（`outputs/<另一个项目>`）不能关联到本项目；现在可以。依据 D-10。
5. **关联目录的二次确认**：原来 `addWorkspaceProject` 不带 `user_confirmed: true` 就拒绝（`catalog.context.user_confirmation_required`）；现在本人选目录就是同意，不再二次确认，加完一键撤销。依据 D-10、D-16。
6. **把工具带入的文件夹设为默认工作目录**：本人选中即可读写，不再因为它默认只读而拒绝（本人明确设成只读的仍拒）。依据 D-10、D-16。

## S-directory-read-only（原 S-directory-output-only）

统筹裁定，非用户原话：拒绝照留，条件从「不是此刻的输出目录」改为「此刻是只读」。

- 记录改名并重写：`docs/system/security-invariants/S-directory-read-only.md`。
- 测试文件 `tests/security-invariants-directory-output-only.test.ts` 改名为 `tests/security-invariants-directory-read-only.test.ts`，7 条断言改名改接线；`tests/security-invariants-plugin-terminal-launch.test.ts` 的 1 条同样改。共 8 条，拒绝语义不变（同样不留审阅、不写暂存区、不起进程、不记执行、Runtime 不被叫到），错误码从 `projects.directory_input_only` 换成 `projects.directory_read_only`。
- 新增断言：`tests/security-invariants-project-instructions.test.ts` 里信任了的项目，在默认工作目录以外的可读写文件夹里开的一轮不带任何说明文件。
- `S-project-instructions-trust` 记录同步改写。

## 已知缺口

- UPS 的 `check`（权限求值第 4 步）对没存过开关的文件夹、非本人主体仍按只读算；目录库自己的默认（本人关联的文件夹可读写）由目录库回答，两处口径待第二块（权限收口）统一。
- 只读终端（能在只读文件夹里起、但不写）没做，记作待办；终端照旧拒绝只读文件夹（统筹裁定，非用户原话）。
- 桌面 BLIND-07 后半（引导锁与单个自定义槽在调用方一起解开）在下一个 PR。
- 「默认读 AGENTS.md」另起小 PR。

## 删掉的测试断言（非 S- / C-）

- `tests/projects-module.test.ts`：R4A2-01 / I4-01「缺确认时关联工作目录被拒」一段。
- `tests/workspace-directory.test.ts`：`user_confirmed: false` 被拒一段。
两处都只锁已裁撤的二次确认，按零死代码一起删。

## 对调用方的影响（公开 API）

- `@molis-ai/molis-work-contracts/modules/projects`：`ProjectDirectory.roles` → `access`、`default`；`ProjectWorkspaceMembership.default`；动作集合如上；`directoryInputOnly` → `directoryReadOnly`。
- `AgentStartAuthority.directories` 改为 `{ revision, default, folders[{access}], instructions_trusted }`；冻结的 `RunDirectories` 改为 `{ directories_revision, default, read_write[], read[], execution: folder|worktree }`。
- 插件页 API `workspaces.setOutput` → `workspaces.setReadWrite`。
- VCS 目录端口的回答 `output` → `writable`。
- `AddWorkspaceProjectInput` 去掉 `user_confirmed`。
- 开发前阶段：不加版本号、不写迁移、不留旧格式读取。

## 验证

TESTS_PLACEHOLDER

🤖 Generated with [Claude Code](https://claude.com/claude-code)
