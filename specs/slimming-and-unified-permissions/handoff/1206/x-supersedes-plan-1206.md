# supersedes 可选迁移工具（S14）方案 · X 线 12-06

依据：AGENTS.md「升级视作安装新插件，确有迁移需求时由新插件声明前代插件 UUID 并调用平台轻量可选迁移工具」；总规范 S14、§310；`skills/molis-plugin-dev/elements.md` 第 27 行。

## 用户看到什么

1. 作者发了新版插件（新 UUID），Manifest 写 `supersedes: "<旧插件 UUID>"`。
2. 安装预览多一行：「这个插件要读取〈旧插件名〉在本空间留下的数据，用来接着用。」装上就是同意（行为即授权，落成一条长期授权，可在插件设置里撤回）。
3. 安装预览另有一个可选勾选：「沿用〈旧插件名〉已有的授权」（默认不勾）。勾了才复制，只复制新插件 Manifest 也声明了的那部分。
4. 数据什么时候搬、怎么搬，由新插件自己决定（比如首次打开时问一句，或自己放一个「导入旧数据」按钮）。旧插件和旧库原样不动，留作备份；用户想删，照常卸载旧插件。

## 平台给什么（只读、只在本空间）

- **Manifest**：`supersedes?: string`（一个插件 UUID）。不加 `migration_action`：平台不替插件决定何时迁移，也不另画按钮。规范里写过的 `migration_action` 一并去掉。
- **插件服务** `services.predecessor`，只在声明了 `supersedes` 且用户同意过时出现：
  - `database(): PluginDatabaseReader | null`：旧插件在**同一个分区**的库（`<分区>/libraries/<旧 UUID>.db`；Home 级插件对应 `<Home>/libraries/<旧 UUID>.db`）。宿主用 `readOnly: true` 打开，只给现成的 `get`/`all`，没有 `run`/`exec`。没有这个库就返回 `null`。
  - `files: PluginOwnerFilesReader | null`：旧插件在同一分区的 `plugin-files/<旧 UUID>/`，只给列出和读取，没有写入和删除。
- **权限**：直接用现成的 `UnifiedPermissionService.copyGrantsFrom`，但改成和新插件 Manifest **求交**：只复制新插件声明了的能力，deny 照样复制，已有的 deny 不会被 allow 盖掉（现在已是这样）。

## 守哪几条底线，怎么守

| 底线 | 风险 | 怎么守 |
| --- | --- | --- |
| C-10 分区库边界 | 随便写个 `supersedes` 就能读别人的库 | 读旧数据要用户在安装预览里同意，落成一条具名长期授权（`plugin:read-predecessor:<旧 UUID>`）。没同意、撤回了、或新插件停用了，`services.predecessor` 就是 `null`，已经拿到的读句柄也随撤权失效（C-09，`revocationSignal`）。 |
| C-10 跨分区 | 在 A 空间读 B 空间的旧库 | 只开当前实例所在分区下的旧库，路径由宿主按 UUID 拼，不收插件传入的路径。 |
| C-11 只收窄不扩权 | 继承来的权限比新插件声明的多 | `copyGrantsFrom` 求交新 Manifest 声明；勾选默认关；只本人可点（`requirePerson` 已有）。 |
| C-03 路径 | 旧文件目录被换成链接，读到外面 | 复用主人文件现成的 realpath 与链接拒绝。 |
| C-12 写锁与并发 | 旧插件还在跑、在写 | 只读连接加 WAL，不抢写锁；旧插件照常运行。 |

不新增：确认弹窗、冷却时间、条数或字节上限、版本比对、平台搬运逻辑。

## 改哪里（预计一个 PR，约 15～20 个文件）

- contracts：Manifest `supersedes`；`plugin-host-services` 加 `predecessor`；权限能力名。
- plugin-sdk：Manifest 读取器认 `supersedes`；作者文档。
- local-host：安装预览加读取说明与继承勾选；确认时落授权、按需 `copyGrantsFrom`；分区装配处只读打开旧库和旧文件。
- permissions：`copyGrantsFrom` 加「只复制目标声明了的」参数。
- 测试：未同意时读不到；撤回后句柄失效、零读取；只能读同分区；继承后不超过新 Manifest；路径换成链接被拒。补安全不变量记录 `S-predecessor-read`。
- 文档与 Skill：`elements.md`、`PLUGIN-DEVELOPMENT.md` §升级、`PLUGIN-PLATFORM.md`、`docs/system/SECURITY-INVARIANTS.md`。

## 需要统筹定的

1. 读旧数据要不要装时同意（推荐要，这是 C-10 唯一的守门）。不要的话，任何包写一行 `supersedes` 就能读别的插件的库。
2. 去掉规范里的 `migration_action`，迁移时机交给插件（推荐）。
3. 排在第 1 个 PR（删插件版本字段）之后做，因为都改 Manifest 合同和安装预览。

## 统筹 12-06 裁定（非用户原话，可改）

方案通过，三点按推荐办：
1. 读旧数据装时同意，落长期授权，可撤回；不另加弹窗。拒绝用例必须有：未同意读不到；撤权后句柄立即失效；跨分区读不到；声明了不存在的 UUID 或别的空间的 UUID 什么也读不到。
2. 去掉 `migration_action`，同 PR 改总规范对应句，注明「统筹 12-06 口径」。
3. 排在删插件版本字段的 PR 之后。
继承旧权限与新 Manifest 求交、只收窄、默认不勾；PR 正文写明对应 C-10、C-11。
