# 技能与能力包

给 Agent 一份做事的做法（技能，Skill），或者想知道你的插件在「设置 › 能力包」里怎样出现，读这一章。命令原文、包格式和上限的细则在 `docs/platform/PLUGIN-DEVELOPMENT.md` 的「给 Agent 用的技能」「插件包格式与安装」两节；合同在 `specs/skill-packs/contract-design.md`（技能）与 `specs/capability-pack/contract-design.md`（能力包）。

## 技能是什么

一份按需读取的文字做法：名称、什么时候用、正文，可附带参考文件。它**不授予任何权限**：声明的 `tools` 只是说明，一轮里能用什么仍由角色的工具名单和动作授权决定。技能只有一种声明（`PluginMethodDeclaration`，`packages/contracts/src/platform/plugin-agent.ts`），写在 Manifest 的 `methods` 里；内置插件、代码包和只有声明的插件写的是同一种，过同一套检查（SDK 的 `parsePluginManifest` 里那一份）。

## 只做技能：只有声明的插件

For personal Skills, use **Settings › Capability packs › Import from this computer**. The Host reads the selected folders, shows a preview and packages the selected Skills on confirmation. The Host installs it through the same UUID and content preview used for other packages.

Distribute a Skill-only pack as a content plugin (`kind: "content"`). The packer creates the manifest from the Skill declarations and files.

1. **目录**：每个技能一个文件夹，文件夹名就是 `skill_id`（小写字母、数字、连字符，至多 64 字）。正文是 `SKILL.md`；附带文件放在 `references/`、`scripts/`、`assets/` 下。一个包至多 128 个技能（`SKILL_LIMITS`）。

   ```text
   my-skills/
     weekly-review/
       SKILL.md
       references/checklist.md
   ```

2. **`SKILL.md` 的开头**：frontmatter 支持常见单行与多行 YAML 值（如多行 `description`、`true`／`false`、整数或列表），同时兼容主流社区常用的连字符键与下划线键（例如 `user-invocable` 自动归一为 `user_invocable`，不再因写法习惯拒收）。

   ```markdown
   ---
   name: weekly-review
   description: 每周五回顾本周完成的事与下周计划时用
   applies_to: both
   when_not_to_use: 只想看一条任务的进度时
   ---

   # 每周回顾

   1. 读本周关闭的任务。
   2. 按项目分组，写三句总结。
   3. 列下周最重要的三件事，问本人是否同意。
   ```

   - 必填：`description`（什么时候用，1–1024 字）和 `applies_to`（谁能用它：`assistant`、某个插件在 Manifest `memory_scene` 申报的场景名如 Coding 的 `coding`，或 `both`＝助理和每个插件场景）。
   - 可选：`summary`（不写取 `description` 的开头）、`when_to_use`、`when_not_to_use`、`user_invocable`（`false` 时本人不能点名）、`argument_hint`（点名时名字后面写什么，至多 80 字）、`tools`、`connector_categories`（正文里 `~~project tracker` 一类占位指的连接器类别）、`native_only_reason`（只能由本地 Agent 用时写原因）。
   - 正文：严格 UTF-8、非空白，至多 500 行、20,000 个 UTF-16 单元。正文写步骤和边界，不写死对象标识；要改数据的步骤照常经 `change-capability`，由本人确认。
   - The current compiler defaults the Skill declaration version to 1. A round uses the installed Skill reference when it reads the body. Decision 70 calls for the latest saved Skill to be the only version.

3. **Package the folder.** Put the Skill folders under `skills/` and write a `pack-content.json` beside it with the plugin UUID, a name and an author label; `"scope": "home"` makes a personal Skill pack, `"project"` (the default) a project pack. A pack has no version (a content package refuses `version` and `upgrade_compatibility` keys), and a changed pack under the same UUID is a replacement the person confirms.

   ```bash
   cat > my-pack/pack-content.json <<JSON
   { "plugin_uuid": "$PLUGIN_UUID", "name": "Weekly review", "publisher_id": "$PUBLISHER_ID", "scope": "home" }
   JSON
   molis-work plugin pack my-pack weekly.bundle.json
   ```

   The packer records the size and SHA-256 of each declared resource. The installer checks those resources before writing the package. See the [Skill pack spec](../../specs/skill-packs/spec.md).

4. **Install the pack.** Select the file in Settings › Plugins or run `molis-work plugin install weekly.bundle.json [<project-id>]` to install it in one step (`install my-pack` packs the folder in memory first). Settings shows the preview with the requested permissions before you confirm. A local folder import uses the same installation service.

**`scripts/` 里的脚本今天不会执行**：宿主只把它们标成「会运行」，不跑（等操作系统沙盒，见 `specs/backlog/BL-skill-scripts-sandbox.md`）。正文不要写成「先跑某个脚本才能继续」。

## 插件顺带提供技能

你的插件本来就有代码，也可以把本领域的做法给助理和 Coding 用（例如 Pages 的「会议纪要整理」）：

- 所有插件（内置、创作台与外部安装完全一致）：Manifest 的 `methods` 写声明（含 `skill_id`、`name`、`summary`、`tools` 和现行声明的 `version`），正文放在 `PluginDefinition.methods` 或包内 `skills/<skill_id>/SKILL.md`；插件启动时登记，停用、卸载时收回运行时注册（但不清理 `UnifiedPermissionService` 中已授予的长期权限与技能偏好）。
- `tools` 只能写 `SKILL_TOOLS` 里的名字（能力网关和不碰目录的业务工具）。它永远不扩大角色的工具：一轮开始时宿主只取「技能写的 ∩ 角色有的」。
- 与 `agent.skills` 的区别：`agent.skills` 是你自己的 Agent 用的；`methods` 给别的 Agent 用。

## 装上以后谁在用

- **Catalog.** A Skill is identified by plugin UUID and skill ID. The catalog’s `SkillSelection` adds only the installation ID to its `SkillRef`: it names this Skill of this installation as it is now (a Skill keeps only its latest version, decision 70). The local editor, workshop and writing context recognize personal work from the scoped authored-pack UUID and its locally authored installation. Importing a package with that UUID does not grant editing access. Resolve reads and changes through the existing skills actions.
- **默认开启与整包开关**：技能包安装或本机导入后默认**开启**（省去逐条手工点开），本人在「设置 › 能力包」支持整包一键开关，也可对单条技能微调三档：自动（助理或 Coding 按适用条件自己选用，只把名称和说明放进每轮，合适时才读正文）、仅手动（只有本人点名的那一轮才用：助理里打 `/`、Coding 里「选择方法」）、关。停用、卸载再重装同一插件均保留本人的档位选择与长期授权。
- **一轮怎样用**：每轮自己选读的自动技能按篇幅预算放行：当前模型上下文窗口的一部分（`skillAutoChars`），不设个数，按模型实际收到的正文计；按相关度顺序第一个放不下就停，它和之后新选的都拒绝为 `over_limit`，读取回答的 `cut` 写明几个没读；没有预算的轮次（窗口未知）不读自选的自动技能（取代旧 3 个硬顶，用户决定 D-15）；Coding 同时支持本人点名外部手动技能与共享通用规划技能。开轮时宿主核对 `SkillSelection` 并冻结正文；停用或卸载之后旧引用提示重选。助理交活给 Coding 时，这一轮点名的技能随交接带过去。
- **用量**：一轮真正接受了正文之后才记一次使用，记下当时的引用和名字；卸载后历史照样能读。

## 能力包：你的插件怎样出现在里面

The install service supplies each pack’s UUID, title, package-supplied author label and export availability. A retained content package can be exported as a file. The kit displays references for code packages and host-built skills. Skill settings can be locked while a plugin is disabled or its resources are missing.

能力包是设置里把「做一类事要用的东西」放在一起看的地方：技能、MCP、工具，以及搭配的角色和角色的提示词。

能力包的「在哪用」按读者语言显示指令的 `used_by`。每个位置写本插件的词条和参数，或用 `{ literal }` 保留原文。提供方显示名来自清单的 `name_text`，缺译时使用清单原名。

- **插件就是包**：每个插件（以唯一 UUID 标识）是一个包，Manifest 不加任何键。包里有什么由各自的主人替你上报：你的角色（`agent.roles`）、提示词（`agent.prompts` 和你登记的模型指令）、技能（`methods`、`agent.skills`）、你的角色 `host_tools` 里的工具、你提供连接驱动的连接所带的 MCP。另有两个包不属于任何插件：「Molis Work 自带」和「你的角色」。
- **一般不用写上报动作**：上面这些由各自的主人替你报（宿主的 Agent 定义登记、技能目录、Agent Host、连接器和插件安装服务）。只有你的插件自己保存了别的提示词、角色或 MCP 服务器（不经 Agent 定义登记、不在 Agent Host 的 MCP 库）时，才写一个上报动作：`defineKitReportAction`（`@molis-ai/molis-work-contracts/platform/kit-report`），只读、不连服务器，只能报 `prompt`、`role`、`mcp` 三类；来源和所属的包由汇总处按你的插件 UUID 盖，回答里自称的丢掉；技能、工具和包头报了也不认。写法见能力包设计稿第 4.6 节。
- **提示词属于哪个角色**：`agent.prompts` 按角色的 `prompts` 点名归属（不写就归这个插件的全部角色）。直接调模型的指令（`defineInstructionPrompt`）可选写 `role_id`，说这段指令为哪个角色做事；必须是你自己在 `agent.roles` 里声明的角色，否则登记被拒（`agent_definitions.instruction_role_unknown`）。不写就归个人助理，因为默认都由个人助理执行。
- The SDK reads the recognized fields on `agent`, its role and prompt entries, `agent.subagents`, and its role entries. The validation and packing functions pass each unknown field’s path to their warning callback. Studio shows the same paths in its build warnings. The runtime ignores those fields when loading permissions and prompt bodies. The separate `databases` and `owner_files` declarations reject unknown fields.
- **包的状态**：从条目读出，不另存。条目缺能力、缺连接、只能本地 Agent 用时，包标「有要处理的」，并写清是哪一条、为什么。所以 `requires`、`connector_categories`、`native_only_reason` 写实，本人才看得懂。
- **导出导回**：本人可以把一个包导出成文件（`format: "molis.kit-pack"`）：导出宿主留存的内容包，加上本人的提示词改写，以及角色、工具、MCP 的引用（不带配置、地址和凭据）。导回时各部分走各自的路：内容包走插件安装；提示词改写由用户确认后套用；引用只核对这里有没有。
- **为什么内容包不带提示词改写**：装一个包不能静默改掉用户的任何提示词。提示词改写是本人自己的数据，单独存放、只给本人、由本人决定；所以作者不要把「改过的提示词」塞进内容包里。

## 自检

- [ ] 从本机目录导入后能在设置中找到所选技能。用 CLI 分发的内容包经预览和确认后可以导出。
- [ ] 在助理里用 `/` 点名一次、在 Coding 的「选择方法」里选一次（`applies_to` 写了 `both` 才两边都有）。
- [ ] `tools` 没写超出 `SKILL_TOOLS` 的名字；没指望 `scripts/` 被执行。
- [ ] 插件的提示词：要归某个角色的写了 `role_id` 或角色的 `prompts`，其余的默认归个人助理是你想要的。
