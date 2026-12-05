# `service:*` 能力种类方案（P 线，12-04，只写方案、未改代码）

接统筹第 5 条：`HOST_SERVICE_PERMISSIONS` 不进 #2613；先把「宿主服务改问权限服务」要的能力种类写清，含每项有没有由拒变放。行号沿用 [p-line-host-service-permissions-table-1204.md](p-line-host-service-permissions-table-1204.md) 的 1–27。

## 一、现在怎样

宿主把 `services.X` 交给插件前、以及每次调用时，看 `caller.permissions.includes("<权限串>")`（Manifest 声明 + 安装持有）。这是权限服务之外的第二条判定路（决定 70 的五大主链要求只留一条），也是统筹列的「25+ 微权」。

## 二、方案

1. **能力串**：`capability.service(permission)` → `service:<原权限串>`，例：`service:materials:fetch`、`service:terminal:run`。**不新造权限名**，只把现有串挂到新前缀下；`packages/contracts/src/platform/permissions.ts:260` 的 `capability` 加一项。
2. **效果由宿主服务表定，不由插件定**：每个服务入口在宿主一处登记 `{ permission, effect }`（取代现在散在 27 处的 `includes`）。判定一律 `permissions.check({ scope: 调用者空间, subject: plugin:<uuid>, capability: service:<串>, effect })`。
3. **两类，靠现有求值顺序自然分开，不加名单**（`horizontal/permissions/src/permission-evaluate.ts:98-160`）：
   - `read` / `local_write` 的服务：第 3 步 `scope_default` 放行（同空间已启用即可）。
   - `exec` / `external_send` / `destructive` 的服务：不走 `scope_default`，只认第 2 步的**已存长期允许**，否则 `prompt`（C-08）。安装时用户对 Manifest 声明的同意落为这条长期允许（`origin: "action_as_grant"`，行为即授权、卸载不清）。所以「声明 + 安装同意」照旧是这类的唯一入口，与统筹对 `agent.mcp.*` 定的「持有它声明的那项才能调」同一口径。
   - `local:files` / `local:network` 已是 `local:` 前缀「只认已存允许」（`permission-evaluate.ts:139`），不并入 `service:*`。
4. **保留的不是限制**：`pluginInvocationReadOnly`、`scheduling: "concurrent"` + `beforeEffect()`、撤权后零写入（C-09）照留；效果前复核在目录遍历之外每次现问。
5. **零死代码**：同批删 27 处 `caller.permissions.includes` 门与「没声明就不发服务」的分支；Manifest `permissions[]` 里这些串保留为安装确认单的声明（`exec`/`external_send` 类必须声明才会有长期允许）。
6. **Home 级过渡门**（#2613 整改一）到 P3 与本方案一起收：Home 级动作同样按效果分两类问权限服务，`caller.permissions` 不再参与。

## 三、逐项：效果归类与由拒变放

「由拒变放」= 没声明这项的同空间已启用插件，以前拿不到 / 被拒，改后能用。

| # | 权限串 | 建议效果 | 由拒变放？ | 说明 |
|---|---|---|---|---|
| 1 | `artifact:read` | read | 否 | 还要输入端口声明才走到这里（形状校验，不动） |
| 2 | `artifact:write` | local_write | 否 | 同上，输出端口声明仍在 |
| 3 | `projects:exist` | read | **是** | 只答「项目在不在」，无内容 |
| 4 | `plugins:read` | read | **是** | 同分区已装插件的公开元数据 |
| 5 | `directory:read` | read | **是** | 只读目录清单元数据；读文件仍走 `dir:*` |
| 6 | `schedule:read` | read | **是** | 只看自己名下的闹钟 |
| 7 | `schedule:write` | local_write | **是** | 自己名下闹钟，本机可逆；到点执行另问权限服务 |
| 8 | `notifications:write` | local_write | **是** | 站内通知，不外发 |
| 9 | `attention:*`、`context-ledger:*` | read / local_write | 读**是**；写否 | 写另要场景 / 并行动作声明 |
| 10 | `storage:private` | local_write | **是** | 自己的分区库；牵 owner-files / 数据库 / 同步四处，一处判定函数改 |
| 11 | `actions:delegate` | — | — | **不并入**：以人的身份调用，是求交收窄（C-11、S-43），不是插件自己的能力；另议 |
| 12 | `actions:invoke` | — | — | 0a 已改走 `actionPermission`；剩依赖声明的形状校验，确认后删串 |
| 13 | `model:read` / `model:invoke` | read / local_write | **是（计费）** | 与 #2613 整改二「计费动作翻转」同口径；要不要沿用请定 |
| 14 | `agent:run` | local_write | **是（计费、影响面大）** | 同 13；起 Agent 后它的工具各自再问权限服务 |
| 15 | `materials:read` | read | 否 | 材料动作须声明 + concurrent，仍在 |
| 16 | `materials:original` | read | 否 | 同 15 |
| 17 | `materials:fetch` | external_send | 否 | 只认已存允许；SSRF 拦截（C-04）照留 |
| 18 | `materials:fetch_local` | exec 类（读本机路径） | 否 | 只认已存允许；C-03 地板照留。建议按 `local:files` 处理而非 `service:*` |
| 19 | `terminal:run` | exec | 否 | 只认已存允许（C-06） |
| 20 | `vcs:run` | exec | 否 | 同 19 |
| 21 | `local-tools:read` | read | **是** | 只找本机工具路径、不运行；和 C-03 相邻，请定 |
| 22 | `connections:use` | external_send | 否 | 只认已存允许（C-02、C-11） |
| 23 | `evidence:collect` | local_write | 否 | 动作须声明仍在；证据归属另由 acceptance 定 |
| 24 | `sources:read_repository` 等 | external_send | 否 | 只认已存允许（C-02、C-04、C-11） |
| 25 | 图片 `read/write/generate_permission`（插件自命名） | read / local_write / local_write | 读写**是**；生成**是（计费）** | 串由插件自定：能力串用 `service:<插件自命名串>`，归属仍是该插件自己的图片槽 |
| 26 | 数据库 / 同步的 `read/write_permission` | read / local_write | **是** | 与 10 一起改 |
| 27 | `routes[].permission` | read | **是** | 插件自己的页面路由闸；`local:*` 见二.3 |

**由拒变放合计**：非计费 12 行（3–8、9 读、10、21、25 读写、26、27）；计费 3 行（13、14、25 生成）。需要用户定的只有计费三行（是否沿用整改二已告知用户的口径）和 21（`local-tools:read` 倾向放）；11 不并入。

## 四、落地顺序建议

P3 一个 PR：合同加 `capability.service`、宿主服务表一处登记、27 处门换成一次 `check`、安装把声明的 `exec`/`external_send` 类写成长期允许、删死分支；补用例：没声明的 `exec`/`external_send` 类被拒且零写入，声明并安装的照常可用，撤销后即拒（C-09）。
