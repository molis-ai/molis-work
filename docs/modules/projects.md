# Projects

**定位：** Project 身份、Catalog、workspace membership、项目指导（`guidance_entries` / `guidance_revisions`，第 44 批迁入）、生命周期与存储定位的唯一 owner。`project_id` 是唯一身份：目录条目与项目数据库都用它（Goals 是可选项目插件，拥有自己的分区独立库 `databases.partition`）。

**当前已拥有：** Project metadata、workspace membership、项目指导（`guidance_entries` / `guidance_revisions` 及同步副本）、数据库定位、创建/重命名/删除记录与 Project Event。未来 Personal/Team owner reference、archive/access mode 仍需独立功能 Spec，AP1 没有伪造当前不存在的能力。

**公开面：** `ProjectsModule.query` 提供列表、读取、选择、workspace 目录、项目的文件夹与默认工作目录（`projectDirectories`、`defaultDirectory`）和删除记录；`ProjectsModule.commands` 提供重命名、关联文件夹（`addWorkspaceProject`，默认可读写）和项目目录的改动（`changeDirectories`，即 `projects.directories.*` 的改目录动作）；`openProjectGuidance` 提供项目指导的读取、新增与更新（`projects.guidance.{read,add,update}`）；本地 composition root 通过受控 `lifecycle` 端口完成文件落盘前后的注册、回滚、事件和删除收据。

**不负责：** 不拥有 Session、Desktop panel、Goal 或 Artifact 的业务状态；workspace membership 只表达“这个 Project 与哪个本地目录关联，该目录对它是只读还是可读写、是不是它的默认工作目录”（开关本身存在统一权限服务），不把目录路径当成 Session ID。Runtime 工作入口与项目的绑定语义（原独立包 `modules/private-work-context`）现归本模块 `src/runtime-bindings/` 子域，见 [Private Work Context](private-work-context.md)。

**当前来源与 Goal：** AP1 已把 `projects`、`project_events`、`workspaces`、`workspace_project_memberships`（用 `is_default` 一列标出默认工作目录）、`workspace_source_links`（另一台设备的目录对应到本机的哪个文件夹）、`project_deletions` 的 schema、Repository（按表族分三个类：项目记录、工作区、删除回执，`repository.ts` 只是把它们装在一起）和规则迁入本模块。旧 `src/projects/catalog.ts` 已删除；文件生命周期由 Local Host 装配，Runtime binding 现随 B-4 并入本模块 `src/runtime-bindings/`，Desktop panel 归 Desktop。

## 当前项目设置读取

目录关系分本人建的和工具带进来的（工具带入的默认只读，本人确认连入后默认可读写）：`ProjectWorkspaceDirectoryRecord.person_project_ids` 只列本人建的，`bound_by` 等于本人的 id 才算，别的值都不算；工具绑定（含本人打开的终端带的目录）写 `binding:<actor>`，覆盖不了本人的值，也解除不了本人建的关系。这项判断只在本模块，别的包不比 actor。

目录关联仍由本模块唯一管理。插件通过 `projects.directories.get`（`projectDirectoryActions.get`）读取当前项目的文件夹，每项带 `access`（`read` 只读 / `read_write` 可读写）与 `default`，Host 不返回其他项目关联；改目录是本人的动作 `projects.directories.{add,remove,set_access,set_default,repair,map_source,unmap_source,set_instructions}`，带 `expected_revision`。目录两层模型（第 113 批 D-10）：操作系统已授权的文件夹默认可读，项目里每个文件夹一个只读 / 可读写开关（存在统一权限服务的 `dir:write:<workspace_id>`，本模块经 Host 注入的 `directory_access` 读取），没有数量上限，同一个文件夹可同时关联到多个项目。每个项目恰好有一个默认工作目录，总是可读写、不能移除：起初是 Home `outputs/<项目>` 下的默认位置，建项目时写下那一行，文件夹第一次用到才建；改选别的默认工作目录后之前那个仍留在项目里。项目不记「浏览目录」，页面看哪个目录是页面自己的状态。「最近用过」和材料来处不在本模块：表 `material_recent_uses`（项目库）与读写在材料服务（`horizontal/materials/src/material-origins.ts`），`materials.recent`、`materials.recent.record`、`materials.origins` 三个动作由宿主在 `apps/local-host/src/project-workspace-actions.ts` 登记。设置 UI、权限与归属细则见 [当前项目设置](../platform/PROJECT-SETTINGS.md)。
