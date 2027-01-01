# A 就地预览：资料引用与消费者接入

状态：已随第 06 批 [#2009](https://github.com/molis-ai/molis-work/pull/2009) 合入 main `a720834a09`（2026-11-13）；界面定样 A、Coding 文件面与固定快照对比端口已实现。本人验收与真实 Home 另约。

本稿细化[共享工具与迁移需求书](spec.md#3-files-退役的系统产生者合同)，不代替[同步切换与旧设备恢复合同](sync-cutover.md)。只读设计基线 `9e8583022`。沿用用户选定的 A、WMD §8、SSC-28 及 BSH-05–08、13、14。侧栏原位预览，Coding 执行主区保留，选择器宽屏并排、窄屏分步。「展开到主区」「回到执行」按 A 原型。高保真中的 186 KB 日志是布局样本，大文件验收须实际超过现行 256 KiB 分段阈值。

## 1. 共用引用读取和 Goal 输入

- 在计划中的平台资料动作 owner 下提供一个精确的 `materials.read` 入口，输入 `MaterialRef`，支持只核身份的 `head` 和有界的 `text`。结果含 owner 规范化的引用、显示信息、读取版本或明确的不可比较状态；正文只随 text 返回。所有分支从 ActionExecutionContext 取项目、操作者、调用插件安装和同意。源内权限由现有 owner 检查，交付前再查调用与来源的实时授权。来源错项目、错个人、已撤权、错版本均拒绝。
- `pin.current` 走现有知识对象或工作区 owner，提供真实 `read_revision`。`pin.fixed` 走成果库指定 id+版本读取，保留现有固定成果语义。`pin.snapshot` 经 Runtime 项目版本 owner 按 id+版本读取过程项，核系统 producer 登记及声明的 snapshot/selection 类型和 schema、个人 owner、源 subject、range、正文摘要。迁移的版本也须通过同一检查。选区过程项已存选出的正文，按保存的原范围验证后直接读正文。已捕获版本依自己的当前授权读取，源目录后来消失时仍可准确解释其出处。当前资料的活动授权单独检查，固定读取遇不到目标时返回明确错误。来源解释走 `material-origins.ts`，将 snapshot 分支提前到活动目录筛选前，只交付获准的出处，不暴露已失权路径。
- Goal 活引用维持 `goals.inputs.bind@1` 的 subject/title 分支，按 SSC-28 补可选 `read_revision`。SHA 存成 `snapshot_digest='sha256:<hex>'`，size 或旧缺值保留 null，显示「内容没有核对」。活动内容改变显示 changed 并仍可读。对象经 Placement 放进 Goal 的现有 `goal_in/used_in` 链继续适用。
- 同一绑定动作增加互斥的 `{goal_id, ref: MaterialRef<snapshot>, title?}` 分支。Goal 先通过真实 owner 验精确过程项及摘要，异步读取在 SQLite 写窗外；`beforeEffect` 后同步窗重新确认 Goal 可操作及此次 exact source 的实时许可，复用已登记的 Goal 自管窗方式。复用 `input_bindings` 的 `source_type/source_ref/snapshot_digest`，固定过程项以新的明确 discriminator 保存 `pin.snapshot.version` 的规范化精确定位（仅不透明的过程项 id 与版本）及 owner 验证的摘要；完整 subject 和原选区从该不可变过程项按当前授权恢复，不把路径或完整 MaterialRef JSON 放进旧页面可复制的 source_ref。同一固定版本幂等，不同固定版本可并存。list/撤下、Goal 输入 UI、复制/同步保留该形状；活动目标对象列表仍按活动 subject 运作。现有 `artifact_inputs` 继续保存真正的成果库指定版本。新 discriminator 不改表形、旧行原样。现行 `project_goals@1` 旧 owner 会原样收存和重新导出这些列，旧 bind/list 会忽略、撤下会拒绝；因此沿现行 action/collection 版本，不承诺旧页面拥有新交互。Goal 行先到时保留精确引用并显示待同步；目标集合独立未授权或已撤权时只显示不可读，零正文与路径，不自动勾选集合或补同意。获准目标到达后按同一定位解析。BSH-14 只封过程项，不能据此声称旧 Goals writer 被封；若实证需要改 Goals wire 或另做旧端共存/封旧，另列决定。
- 取定版本或选区由统一 capture owner 读源、提交并返回精确 ref。若入口同时明确发布 before/after/selection，按 BSH-05 同事务提交过程项、端口和事件，提交后评估消费者。只选引用时不额外改端口。两项动作都需重查撤权和取消，失效后零业务写与交付。

现况定位：`plugins/native/goals/src/input-actions.ts:41,65,120`、`plugin.ts:24,85`、`project-database-goals.ts:175`、`module/replication.ts:36`、`http/deliverables.ts:38`；`horizontal/placement/src/index.ts:130`；`apps/local-host/src/material-origins.ts:103`；`packages/contracts/src/platform/project-materials.ts`；`specs/shared-sources-and-surfaces/spec.md:278,699`。

## 2. Coding 草稿、轮次和临时 worktree

- Coding 选料从 kind/id/title 改为完整 `{ref,title}`，按精确引用去重。草稿仍用 Runtime 的 `materials:<sessionId>`，独立选料复用该 key 的旧整值 `compareAndSet`，不新增 per-key revision；文本 autosave 使用已有 CAS。请求、待运行队列、委派、执行入口逐跳保留 pin/range；排队时将有效选择意图带入当前队列记录，真正启动时经资料 owner 读取，当前引用可重读且记录这次实际版本，固定/选区读确切版本。现有条数和模型文本预算继续生效，显示实际纳入、裁剪和省略的材料。来源找不到、授权撤回时保留用户原草稿并标具体项，用户可移除或重选。成功启动后显示该轮读取结果，继续新轮才会重新解析活引用。
- `materials:`、`queued:` 位于 Runtime 的项目 `plugin_private_values`，与 Coding 自己的 v1 数据库分开。按用户本次同版本决定，在现有项目库 v2 的 Coding/Runtime owner 下仅转换精确官方 Coding 安装下两个键的已有行，包含非 Files 资料。原 `kind:artifact` 中可解析的精确成果 id/version 保持固定；确实没有版本的活项才记为「历史活动待核对」，保留旧 subject/title 与原用途。新格式的一种有效业务状态是来源从前未记录完整，展示并允许按原活动路径重新选择或首次实际读时建立 ref，旧项不造版本、指纹、固定状态或选择范围。旧队列保留原 workId、意图与待执行状态，材料缺省或 null 时仍按原语义从草稿取，显式 [] 仍不带材料；不把旧队列统一冻结成空或当前草稿。新队列才在入队时固定选择意图。处理前后的合法队列仍可执行。这两个私有键不进入 Coding `sessions@1` 的同步表，不另升 Coding 自身库或同步版本。用户已明确保留这项功能和代码范围，含非 Files 项；不再以升版为采用触发。具体 owner 的同版本读取/整值 CAS 处理随 Files 同版本采用合同收口，普通读不偷偷改库结构，不清空旧值。
- 真正接收的轮次由 Agent Host 自己持久化。建议将 `material_ref` 与实际 `read_revision` 加到 `AgentTextMaterial`/冻结元数据；保留只有真正成果才填的 `source_artifact_id/source_version`。同次解析得到的实际文本仍交 Prologue 现有资源暂存及 SDK 接收，引用元数据与之绑定，保持现有持久接收、放弃未接收 intent 和重试行为。历史轮次重新打开、恢复或重试 SDK 已接收的轮次均沿原资源，活引用改变也不重新读取替换冻结正文。主动新开一轮重新解析活动引用。老轮次显示原题名和已有成果信息，缺完整 ref 显示「当时未记录来源版本」，不能从现文件猜 ref。新轮次摘要复制嵌套引用，报告/任务板只识别原有真实成果字段。独立的 SDK Saved History 回放仍用其原事件及资源，这一改动的持久事实是本地可重开的 Agent 轮次，须证明已有历史同步未丢正文。
- 现有接收链是 Coding `start-round.ts:195,225–265` → Agent `prologue-run-start.ts:72` 把实际文字交运行时 → `prologue-frozen.ts:43` 冻结材料题名/成果版本 → `prologue-run.ts:319–337` 在 SDK 接收前持久化 intent，未接收才撤 intent；`:601` 把实际正文暂存为 exact original resource，`:569` 的 resume 调现有 SDK control。Coding 的 last-start 写在 start 成功之后，无权用另一份存储补接收事实。重开由 `prologue-recovery.ts:112–122`/Agent readRun → Coding `routes-timeline.ts:125–171`/`session-window.ts:25–38` → `browser/main/run-facts.ts:27`。保存历史从 `prologue-saved-history.ts:29` 检查 SessionIndex 原归属后由 SDK replay/export。
- **用户已定：Agent 轮次索引保持 v1。** `format.prologue.session-index`、实际应用 `io.molis.work` 的加密索引 kind 与原密钥不变。由 Agent owner 在当前冻结元数据中增加可选 `material_ref`/实际 `read_revision`；已有记录不为补字段整体重写，旧记录缺来源就明确未记录，原正文、SDK 资源及历史保持。现行索引读写仍只认当前 schema，不新增 1→2 升版或 U1 加密迁移链。先前查得的 `openNodeRecoveryMaintenance` 能力不构成新增维护步骤的理由；仅其他已授权同版本数据处理确实需要时另核其 owner 与采用条件。验证新轮精确来源、旧轮重开与原资源恢复、缺密钥拒绝及未经许可不写入。
- 临时 worktree 沿 `workspace-git-worktrees.ts:17,121` 的 Host 拥有者解析和 `workspace-git-writers.ts:56` 的授权列表。按真实项目、原 workspace root、Host 的 worktree 身份及 Git 注册的 checkout 标识给已有 `workspace_file` 形状派生一个有保留前缀的有界 root id。当前浏览解析所选项目/会话的已授权 worktree，执行中的根取该轮 frozen directory/worktree。每次重新匹配 Host 登记、路径封闭和工作区许可；同名输出根、其他项目根、重建后身份已变的路径都拒绝。重开可重新解析身份未变的原 checkout；已删除的活动引用明确 unavailable，过程项捕获保持精确。此 root id 不是新目录映射，不向 `projects.directories` 写入，不把相同目录名当身份证明。

现况定位：`plugins/native/coding/src/{materials.ts:13,routes-sessions.ts:194,wake-loop.ts:149,delegation-dispatch.ts}`、`browser/main/mount-forms.ts:94`；`packages/plugin-runtime/src/private-storage.ts:55`；`horizontal/agent-host/src/run-start.ts:143`；`apps/local-host/src/agent-host-composition.ts:237`；`docs/system/HOME-DATA.md:204,214`。

## 3. 通用 picker 与插件页面

- 复用 workbench 公用 picker，输入是来源与可选择模式，结果 `confirmed(items: {ref,title,hint?}[])` / `cancelled` / `unavailable`，确认空数组与取消不同。Goal、Coding、Assistant 和插件 frame 都用这份请求与响应；更新既有 picker 的 DOM 事件登记，frame 走已有 MessagePort up/down typed 通道、可信用户手势和 scope 管理，返回确认后的引用及题名。Parent 信任当前页的 project/install context，预览由人的现行授权裁定，给 frame 前用真实页面调用者执行同一资料 head 权限检查，核其安装、声明和 scope，frame 只收到它获准的引用。以后任何读取仍经动作授权，picker 本身不发 grant。
- 一个页面 scope 下请求 ID 隔离，取消、换页、卸载、撤权、项目/账号变化终止当前请求，忽略迟到结果，保留原选中项。普通打开、预览和未确认选择只读；显式固定由确认手势发起，采用 BSH-05 的最终检查。若固定已提交后目标消费者写入失败，显示已固定的同一 ref 可重试，用户取消后不再发额外写请求。
- 入口是 `apps/workbench/src/browser/knowledge/{picker,entry}.ts`、`plugin-frame/{types,child,parent,file-picker}.ts`、`packages/contracts/src/platform/{composer,dom-events}.ts` 及 Host 的 `plugin-page-http.ts`/`plugin-page-authority.ts:158`。保留现有独立附件 picker；第二个实际插件与 Coding 共享通用资料请求。

## 4. 续读、选择与文件变更

- 保留现行读全文 API 的含义，给 owner 的工作区文件读和现有 `file_source.content` 增加显式 text-window 形态。首次及后续每段最多现行 256 KiB，返回 UTF-8 完整字符的文字、原文绝对 UTF-16 偏移和到末尾前的 next_cursor。游标为 owner 签发的有界不透明值，绑定可信项目、actor、精确 root/路径、文件观察身份及下一位置。文件打开仍做根封闭、禁 symlink 和 fd 前后检查；每段重查权限及 dev/ino/size/mtime/ctime。文件变化返回 changed，UI 丢弃混合段和旧选区，用户从当前版重读。服务重开失效的游标可刷新首段。逐段读取到 EOF，保留 A 的「继续读取」及绝对范围选择。
- 当前阅读 revision 沿 SSC-28，现行指纹预算内才产生真 SHA，超预算标 size/不可精确比对；游标的文件观察身份独立于这份可比较指纹。固定选区由 owner 重新核同一观察和真实范围，抓取原文 UTF-16 半开区间，可选已加载的范围。现有 `MaterialRange` 只有 anchor/line/length/page；绝对 UTF-16 偏移保存在不可变过程项的原范围，由该 owner 证明，不悄悄塞入公共 ref。给人的 file_source.content 游标只用于该阅读调用，不转给 Agent 或借此扩大 audience。固定全文沿已有 1 MiB 序列化约束，超限明确告知「可固定选区」，仍可分段读到末尾。固定和续读都不返回静默截断的全文，二进制继续走原信任与预览规则。
- 文件边界是 `apps/local-host/src/{workspace-files,project-capabilities}.ts`、`horizontal/knowledge/src/workspace.ts`、`packages/contracts/src/{platform/file-sources,modules/workspace-artifacts}.ts`。验证真实多字节字符跨分段、同大小改写、替换 inode、权限撤销、游标跨项目，以及捕获前发生变更。

实施记录（2026-11-11，S4 阅读器）：侧栏与主区共用一份阅读器（`apps/workbench/src/materials-reader-client.ts`，页面上只建一次，与设计系统的文件预览一起交给两处）。项目文件夹里的文件在侧栏原位打开：拖选的文字按所在分段的 UTF-16 绝对位置固定成选区；没有拖选时「引用选区」列出段落，方向键与回车选择；整份文件可「固定快照」，长文件只能固定选区，「继续读取」逐段读到末尾；文件在展示后变了，固定被拒并在工具栏下一行说明，不留任何持有项。「加入任务」经 `molis:assistant-open` 以 `{ title, ref }` 交给助理输入框；发送时宿主经 `materials.read` 以本人身份重读（快照/选区读固定版本，当前引用核对 read_revision，变了就在任何模型调用前拒绝）。「在主区打开」是本人的显式打开：先调 `materials.open`（保存阅读位置、交出端口），再打开主区的「资料」标签（`apps/workbench/src/materials-stage.ts`）；标签显示和重载后恢复只读（`GET /api/materials/content`）。验收见 `tests/side-materials-reader.e2e.test.ts`（BSH-08）、`tests/shell-file-preview.e2e.test.ts`（RAC-84，目标由 Files 页改为主区阅读器）与 `tests/assistant-mentions.test.ts`。

实施记录（2026-11-11，S5 Goal 输入）：Goal「加输入」对项目文件夹的文件，跟着原文时先经 `materials.read` 只核身份（head），把读到的 `read_revision` 经 `placement.goal.bind@1`（同版本加可选 `read_revision`）交给 `goals.inputs.bind`，摘要存成 `sha256:<hex>`，长文件存 null；Goal 页面再次打开时按存下的摘要核对，变了写「原文已改动」，没有摘要写「内容没有核对」。Placement 读这种对象靠平台新登记的 `materials.subject.read@1`（共用的对象读取协议，按调用人的文件夹授权分页读正文）；Knowledge 与助理对 `workspace_file` 本来就各走自己的分支，不受影响。固定这一版时由平台资料服务固定快照，Goal 只记过程项的 id 与版本（`material_snapshot`），页面上没有路径；读不读得到经 `materials.pinned@1` 问，读不到写「现在读不到这一版」，可在同一列表移除。验收见 `tests/goal-inputs-one-entry.e2e.test.ts`（BSH-08、SSC-28）与 `tests/system-materials-actions.test.ts`。Goal 加输入的选单暂按来源平分 80 行，选择器升级时换成按来源分组分页。

实施记录（2026-11-11，S5 选择器与 Coding）：工作台的资料选择器（`apps/workbench/src/browser/knowledge/picker.ts`）对每次请求只答一次：`confirmed` 带人确认的整份选择（精确 `MaterialRef` 加题名，引用或快照另带 `hint`；空的确认只用来清掉提问方原有的选择），`cancelled`（关掉、被新请求替换，或提问方用 `signal` 结束），`unavailable`（这里没有项目）。成果按固定版本、其他资料按所属插件索引时的版本、项目文件夹里的文件在勾选时按 `materials.read`（head）读到的 `read_revision` 给出。文件可在列表旁预览（宽屏并排；760px 以下分步，「返回列表」把焦点还给原来那一行），用的是侧栏同一份阅读器，「引用选区」「固定快照」经平台资料服务固定后「加入选择」；打开、预览和未确认的选择都只读。插件 frame 用同一对 DOM 事件：frame 里发出的请求经已有的 MessagePort 交给页面（`plugin-frame/materials-picker.ts`），页面只在视图可见、当前且人刚按过时打开选择器，用自己的请求号替 frame 问，视图离开就结束请求、关掉选择器、不再交付；确认后的每份引用先以这个插件页面的身份读一次（文件、快照与成果走 `materials.read` head，其他资料走 `knowledge.read` 一行），frame 只收到它读得到的，读不到的提示一句，选择器本身不发授权。Coding 的材料（输入框、排队与委派）改存 `{ ref, title }`，发送时文件与快照经 `materials.read`、其他经 `knowledge.read` 以项目身份重读；冻结的 `text_materials` 增加可选的 `material_ref` 与 `read_revision`（Agent 会话索引仍是第 1 版），轮次详情显示「读的是 {版本}」，旧轮次显示「当时未记录来源版本」。旧形状的 Coding 草稿与排队项只在当前版本采用步骤里转换（`current-version-adoption.md`），普通读取只认新形状。同版本形状变化：`agent.run.read/start/wait`、`agent.session.read` 的冻结材料多两个可选字段，`molis-work:knowledge-pick`/`knowledge-picked` 的载荷改为精确引用（动作与 DOM 事件快照已刷新）。验收见 `tests/knowledge-picker.e2e.test.ts`（WMD-05、BSH-08：只答一次、替换即取消、宽窄两种预览、引用进选择、空确认、助理接收、Coding frame 的真实按下、伪造请求不可用、取消保留原选择、视图离开不交付）与 `tests/coding-materials-http.test.ts`、`tests/coding-material-consumption.test.ts`、`tests/coding-cooperation-http.test.ts`。

实施记录（2026-11-11，S5 对比端口与 Coding 文件面）：侧栏与主区阅读器的「固定快照」改为一个小菜单（用户 2026-11-11 弹窗选定）：「只固定这一版」「作为对比前（Diff）」「作为对比后（Diff）」。后两项把端口随固定一并交给 `/api/materials/capture`（`port: before/after`），一次提交，持有项写「固定快照 · 对比前／对比后」；菜单是 `popover`，方向键移动、Escape 关闭并把焦点还给按钮，关掉不固定任何东西。选择器里的预览不带端口（只为加入选择）。Diff 与 Text Stats 的默认来源自 S1 起是平台资料的 before/after，所以 Files 页自己的捕获不再进 Diff；Files 页里的 Diff 摘要显示的就是这一对。Coding 不再内嵌 Files：目录栏的文件面是 Coding 自己的「Coding 在哪里做」（`plugins/native/coding/src/browser/main/files-face.ts`）——文件夹菜单、「工作目录／只读参考」标记与一句说明、按层经 `projects.workspace.files.read`（`kind: directory`）以本人身份读的树；文件行先调 `materials.open`，再发 `molis:side-open` 在侧栏阅读器打开，引用、固定和交给 Diff 都在那里做。看别的文件夹只是临时查看（「回到工作目录」），会话仍在原工作目录。Coding 的 `clientUses` 只剩 Git，`ui.embedded_plugins` 只剩 Git 与 Diff（Git 的改动经 Diff 显示），消费的动作去掉 `files.*` 与 `text-stats.state`、加 `materials.open`；Files 不再声明进 Coding 两个插槽的页面（它的内嵌客户端代码随 S6 删 Files 一起去掉）。验收见 `tests/coding-workbench.e2e.test.ts`（WMD-05：Coding 文件面打开侧栏阅读器，菜单固定对比前后，Diff 读到两版；懒展开子文件夹；会话建立前文件面可见）、`tests/side-materials-reader.e2e.test.ts`（BSH-08：菜单三项、方向键、Escape 不固定、对比前持有项）、`tests/coding-companion-stages.test.ts` 与 `tests/builtin-plugin-composition.test.ts`。启用 Coding 不再连带打开 Files 与 Text Stats（只带 Git 与 Diff）；`tests/files-product-http.test.ts` 在 S6 删除后由 `tests/system-materials-actions.test.ts` 接替，它和 `tests/coding-companion-http.test.ts` 的默认 Diff／Text Stats 输入改经 `/api/materials/capture` 带端口固定，读另一个文件夹收回端口改经 `/api/materials/open` 验，断言不变。同批补齐此前漏改的两处测试：`tests/coding-runtime-regressions.test.ts` 的材料换成 `{ ref, title }`，`tests/coding-session-follow.test.ts` 在替身 Agent 里以测试自己的身份读会话（`outsidePluginAction`，N44/BL-943 起每次读都核调用方）。

## 5. 原阅读命令与端口

- A 原型 `docs/design/archive/batch-06-materials/app.js:909–913` 的 `read/place=coding` 是原 Coding 内嵌 Files 阅读面的文件行打开手势。将此手势接平台 `materials.open` 显式命令，成功仍在 A 的侧区就地显示。原 `files.open` 成功读文本后保存阅读位置并在可列目录时发布当前根的 files collection，移交该语义给系统资料 owner。保留 collection 的 workspace/handle/display_name/entry_count/truncated/selection.path 合同和用户已有合法绑定。没有内置 collection 默认消费者的证据；保留手绑/外装消费，实测已知 Diff before/after、Text Stats before。
- Side 行、Goal/picker 预览、续读、程序恢复阅读位置只走只读查询。上次阅读位置与 Recent 分开。旧值仅有 `{workspace_id,path}`，按已知项目与官方安装的偏好随 Files 同版本采用搬运，不能推断历史 actor；当前入口仍按实际调用上下文和根权限读写，不能把旧项目偏好当作某个人的授权或事实。读到位置也先验当前权限。根切换、失权或卸载通过现有范围事件失效旧端口；以当前 open 操作票据丢弃先发后回的旧响应。异步读和列目录完成后才进最终授权与同步事务，合法 open 更新位置，根可列时同时提交集合过程项、端口及事件；读成功但目录不可列维持原只保存位置的行为。固定 before/after/selection 继续独立的用户意图，沿原端口消费授权。拒绝场景保证零位置、过程项、端口和事件写入。
- 现况 `plugins/native/files/src/{actions.ts:69,153,185,position.ts}`，退出时在 PR 清点原固定动作引用及绑定消费者。兼容数据与旧同意按 BSH-06/07/14 正式方案，恢复入口显式授权。

## 6. N52 首屏与来源故障

- 在 `side-files-http.ts:59–77` 现有 `GET /api/side/files/sources` 内做一次 localWebActionContext 与一次 discover，拿可见来源和每个来源第一页/next_cursor/状态。保留本地目录分角色、导入、项目对象和最近最多五份。来源未配置时展示可配置状态，零条目动作调用；未授权来源隐藏。某一源超时/失败以该来源状态返回，其他来源和已有内容可继续使用。工作区树用真实根及分层分页，读取子目录时保持 owner 的路径与权限检查。独立后续分页按源及父路径请求，游标按该 owner 的版本/排序契约。普通详情按需。
- 避免源动作内部重复发现。已知目录/文件动作经登记的 exact ref 和原 caller 调用；来源解释复用同一请求、同一 audience 的发现视图，Recent 为空跳过解释。每次实际调用、最后等待后和最终交付保留实时权限，发现结果只指明入口。若来源 authority 在发现之后撤销，只对该源返回拒绝，零正文交付。
- Side 和 Goal 加输入使用同一 loader，移除 `side-panel-files.ts:200–230` 首屏 states 2000/30 秒缓存与逐来源 entries，`scripts/client/placement.ts:381` 的独立加载也收敛。已展示项需要的精确状态经知识 owner 按 key 取，保留按需 search，不扫全项目。相关 Host 入口 `material-origins.ts:48`、`horizontal/knowledge/src/workspace.ts:85`、`knowledge-http.ts:41`。无新聚合动作或持久状态。

## 写手顺序与验证

1. **共用 owner 与合同**。先实现精确读/capture/open、工作区分段/worktree、现有项目版本内的阅读位置采用，落 BSH-05/06/07。与 N12 和 BSH-14 串行改 Host 项目库、启动接线和升级入口；同一写手收口 contracts/SDK、API/action 快照及合同记录，新增声明沿当前版本，新恢复件格式首次登记为 1。
2. **S4 工作台**。共用 loader、N52、frame/picker 和原位阅读器接合同，沿 A 和 D 核样。涉及 side/Goal loader、DOM 事件和 frame protocol 在同片串行对齐。
3. **S5 消费者**。Goal 固定过程项绑定和 Coding 草稿/待运行意图依共用 owner，保留 Diff/Text Stats 与其他实际插件的主路径。Agent 冻结元数据按现行 session-index v1 接入，Coding 私有键保持本节精确旧语义，不新增升版。S6 的 Files 全删除仍以全部正式采用门槛为前提。

| 验收沿用 | 写手的针对性证明 |
| --- | --- |
| SSC-28 / WMD-04 / BSH-05、08 | 真实活文件原摘要持久化，变更仍可读；Goal 固定/选区经过程项 owner，重开精确回读；库成果/活动对象仍各走原链，拒异项目/个人/伪造 ref；取消撤权后零写。 |
| WMD-04、09、11 / BSH-07、08 | 草稿、排队、委派、接收轮次重开后保精确引用；同一已接收轮次从原资源恢复，真实文件变更不替换正文；旧轮次、旧草稿明示缺来源版本；同名输出目录、他项目、已移除/替换的 worktree 无 fallback。 |
| WMD-05、06 / BSH-05、06、08 | 第二个真实插件与 Coding 共用 picker，验证未授权、换页/卸载、取消、迟到与空确认。跨 UTF-8 边界读完整大文件，超 1 MiB 的全文固定明确拒，真实选区和保存内容一致。 |
| BSH-07、08 / WMD-10 | 原 Coding 文件行打开后位置和合法 files 端口消费者可见，Side/picker/继续读零写，位置能重启恢复，scope 切换失效；C、D 走既有独立验收。 |
| BSH-13 | `tests/call-budget.test.ts` 加真实多来源 Side/Goal 首屏，计每次一次 HTTP/上下文/发现，零逐源 entries、未配置零条目，包含源失败和发现后撤权。沿产品动线实读分页及内容，检验游标变更。 |

在途文件按主台核对：#1999 与 frame 的 `child.ts`、`files.ts`、合同 `platform/ui.ts` 及 Knowledge 入口共享文件，写手先核其 patch 并保留 readiness/失败重试。#2000 的 Coding settings/MCP 与资料事实独立。两者都占 `tooling/versions.json`，最后按条目合并。

已核代码及原型入口，尚未实现本稿或运行相关产品验证。独立复核提出的字段、权限与旧队列语义修正保留；用户随后否决新增升版，以上是现行同版本方案。公共 C/D 仍各自审查。

## 用户版本决定（2026-11-09）

用户要求“功能和代码照旧”，并在核清现有编号后明确选择“已有 v2/v6 保持，只取消新增升版”。因此：

| 范围 | 现行实施边界 |
| --- | --- |
| Agent 轮次索引保持 1 | 当前冻结记录新增可选的精确来源与读取版本；旧轮次原记录、正文、资源、历史与密钥保持，不做 1→2 升版重写，不新增加密 U1 编排。 |
| 官方 Coding 的 `materials:` 与 `queued:`，含非 Files 资料 | 按当前项目 v2 与现有整值 CAS 处理，保已有固定成果、活引用及旧队列缺省/null/[]的不同含义。不改其他安装的私有值，不另升 Coding 自身库或同步集合。 |
| Files 与过程项同步 | 项目库 2、D1 6、过程项同步 1 均保留；此前依赖升版的切换方案由[同版本采用合同](current-version-adoption.md)替换，历史保全、封旧、授权及中断恢复验收不减少。 |

本次决定覆盖[06 第六节](../../post-anticorruption-roadmap/reference/batches/06.md)对本批先前升版方案的要求；无需再次申请同一功能范围。真实 Home、部署、云端数据操作和其他集合封旧不在本次授权内。数据采用仍须在实施前记录准确 owner、路径及拒绝/恢复条件，最终经公共 C 合审与本批统一验收。
