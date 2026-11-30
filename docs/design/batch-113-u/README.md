# 第 113 批 · U 线（工作台与桌面）波 0 定样

> **交接说明（2026-11-30，换机器检查点）**：这份目录是 U 线波 0 定样的交接副本，只放在分支 `claude/batch-113-u-design-08a568` 上，**不进 main、不开 PR**。原件在本机已忽略的 `.impeccable/qa/review/batch-113-u/`。
> - 原型在 `proto/`，打开方式：仓库根运行 `python3 -m http.server 4463 --bind 127.0.0.1`，访问 `http://127.0.0.1:4463/docs/design/batch-113-u/proto/`（组件板引用改成了 `../../kit/`）。
> - 截图（`shots/` 60 张、`now/` 现状、`rehearsal/` 预演）按仓库规矩不入库，文中提到的路径都在原机器上。定样截图可从原型重截：无头 Chrome `--headless=new --window-size=W,H --screenshot=…`，地址加 `?v=<块>&s=<状态>&theme=light|dark&lang=zh|en|ja&w=W&h=H&bare&still`。
> - `contract-requests.md` 是给 C 线的 4 条合同请求（原在统筹共享笔记里）。


> 状态：2026-11-29 用户已回答五个产品问题（见下「已定」），定样按回答更新；整体待用户最后过目。评审通过前不动 `apps/workbench/`、`packages/design-system/`、`apps/desktop/` 的产品代码。
> 依据：`specs/slimming-and-unified-permissions/spec.md` §2.1 §2.3 §2.4 §3.2 §3.4；`specs/post-anticorruption-roadmap/reference/batches/113.md`「UI 要求」与 `113-6` 行。

## 已定（用户 2026-11-29 回答）

1. 跨空间总开关关掉再打开，原来勾的空间**自动恢复勾选**。
2. 新加的项目文件夹**默认「可读写」**，只想给 AI 看的再单独改「只读」。
3. 助理回复里**带**「允许个人空间使用它」按钮，点了等于在空间配置里勾上。
4. AI 连着要做几件需要点头的事：**一件一张卡、逐件按**，不做「全部允许」。
5. 设置**按 6 组分**，合并方式照本稿。

## 统筹 11-29 定样结论：通过，并按四处修改改完（不再送审）

用户把评审交给统筹（原话「你替我定」）。三块样稿通过，作为波 3 实现的基准。下面四处已改：

1. **「以后新建的项目也自动勾上」**：开关保留，**默认关**。个人空间默认不自动进入别的项目。
2. **权限页每行都能原处一步收回**：「个人空间可以使用『客户 A 改版』」那行改为「撤销」，空间配置里的勾选跟着取消。说明文字后留一个不起眼的「去空间配置」链接。
3. **连着几件审批**：第一件点了「允许（长期有效）」之后，后面同类的（又一次推送到同一仓库）不再出卡，直接做，只留一行灰色回执；不同类的（开拉取请求）才接着出下一张卡。点「仅允许本次」时只放行这一件；点「不允许」时，后面同类的按不允许处理、不出卡。截图：`shots/2-approve-after-{light,dark,en,ja}.png`。
4. **能力包 / 能力库 / 对外接入**：后两项正是 `/capabilities` 第二根的残留，都已合并：
   - 「能力库」是全部动作的清单，并进「能力包」，页内多一个「全部能力」视图，判断规则的入口也跟过去。
   - 「对外接入」是让 Claude Code 等外部工具连进来调用 Molis Work，并进「外部 AI 工具」，页内分两段：「在 Molis Work 里用它们」「让它们用 Molis Work」。每个客户端的放行进「权限与放行」。
   - 「工具与接入」组只剩「服务连接」「外部 AI 工具」两页；全局目录共 13 页。

深色、英文、日文、1024 和 390 宽已按这版全部重截，并核过和中文浅色一致。390 宽下修了三处折行：「原对象已不在」标签、「全局 / 本空间」切换、「已勾选 3 / 5」。

## 统筹 11-29 转来的用户追加裁决（已并入定样）

1. **提示词：不面向用户的不列出。** 现在标「受保护」的那些提示词根本不出现在设置里；其余全部开放改写，去掉格式检查。定样新增「能力包 › 提示词」页：`shots/3-prompts-edit-{light,ja}.png`、`shots/3-prompts-list-dark.png`、`shots/3-prompts-saved-en.png`。界面上不再有「受保护 / 只读」状态。注意（统筹 11-29 纠正）：这类提示词只是不展示，保护本身不取消。它们不出现在设置列表、搜索和导出里；保存、重置、导入、同步覆盖对它们的拒绝全部保留（`prompt-overrides.ts`、`agent-definitions-http.ts` 与 `tests/security-invariants-protected-prompts.test.ts`），合同里的 `override_policy: "protected"` 不动。能删的只有普通提示词的格式检查、版本徽标和「高级：完整编辑」。这一整片（前端加 `apps/local-host/src/agent-definitions/` 的列表过滤与格式检查）改归 U 线，兑现资产 ③。
2. **验收证据不分档。** 本批三块定样都不涉及验收界面，没有画「自己说的 / 别人复核 / 机器核验」这类档位。实施时凡碰到逐项认可的界面，只如实显示是谁报的、跑了什么命令、结果如何，不出现档位术语。
3. **资产只存引用。** 原对象被删后，引用照常显示，名字旁温和标一句「原对象已不在」，不报错、不消失。定样在「权限与放行 › 插件」组画了一行：卸载了的「旧版周报」，授权仍在，重装后照旧生效（`shots/2-perm-all-*.png`）。成果库、待你处理等页面不在本批定样范围，波 3/4 实施时按同一口径处理空态。

**线表调整**
- `packages/ui-host/`（含 `PLUGIN_OFFERS`）归 U 线，第 2、7 项里原来标「无人认领」的这部分由 U 线自己做。
- `apps/workbench/src/browser/installed-plugin/entry.ts`（已装插件包的声明式 JSON 渲染）随创作台改造退役，由 U 线在 K 线对应 PR 时一起删。

## 怎么打开

```bash
python3 -m http.server 4463 --bind 127.0.0.1
```

在仓库根运行，然后打开 `http://127.0.0.1:4463/.impeccable/qa/review/batch-113-u/proto/`。顶栏的控件只用于原型，不属于产品界面，可切换：哪一块、看哪一屏、哪个状态、宽度（1440 / 1024 / 390）、浅色或深色、中 / 英 / 日。每屏下方附流程说明。

- 原型：`proto/index.html`、`proto/app.js`（界面与三语文案）、`proto/notes.js`（流程说明）、`proto/proto.css`（只写布局，颜色全用语义变量）。控件取自 `docs/design/kit/` 组件板，写法与 SDK `settings-rows` / `button` / `field` / `feedback` 一致。
- 定样截图：`shots/`，共 60 张。
- 现状截图：`now/`，取自隔离的测试夹具工作台（开发者模式，已登录），没碰真实 Home。

---

## 第 1 块 · 个人空间「空间配置 › 跨空间使用」

截图：
- 开启：`shots/1-cross-on-{light,dark,en,ja,390}.png`
- 关闭：`shots/1-cross-off-light.png`
- 刚收回：`shots/1-cross-revoked-light.png`
- 没有别的空间：`shots/1-cross-empty-light.png`
- 助理顺路问：`shots/1-ask-light.png` → `shots/1-ask-granted-dark.png`

现状：`now/07b-assistant-跨项目总览.png`、`now/07c-assistant-overview-matrix-open.png`。

**流程**

| | |
| --- | --- |
| 从哪进来 | 个人空间 › 空间配置 › 跨空间使用。只有个人空间有这一项。另一个入口：在个人空间问到某个项目时，助理回复里带一个「允许个人空间使用它」按钮。 |
| 看到什么 | 第一行是总开关，旁边一句话说明「打开后，个人空间的助理和插件可以读取下面勾选的空间」。下面列出「打开后能看到的」三样：摘要、正文、成果与文件，以及「看不到的」：密钥、未勾选的空间。再往下是空间清单，每行一个复选框，显示空间名和最近活动；顶部有「全选 / 全不选」。 |
| 做什么 | 打开开关，勾选空间。勾上立即生效，没有保存按钮。 |
| 之后 | 取消勾选或关掉开关会立即收回，并弹提示「已收回『客户 A 改版』，个人空间不再读取它」，带「恢复」。所有勾选也会出现在「权限与放行」里，来源写「你亲手设置」。 |

**相对现在删掉的**
- 助理设置页第 4 节「跨项目总览」整块删除：逐项目 × 22 个字段的选择块和「保存」按钮都去掉。
- 「只给摘要、不给正文」这一档删除，勾选即长期可读摘要与正文。
- 每次跨项目读取的询问删除，已勾选的空间不再问。
- 「单向」这层说明删除，个人空间与已勾选空间之间是双向的。

---

## 第 2 块 · 唯一的「权限与放行」页 + 四个配套时刻

### 2a 权限与放行页

截图：`shots/2-perm-all-{light,dark,en,ja,1024,390-dark}.png`、`shots/2-perm-device-dark.png`、`shots/2-perm-revoked-light.png`、收回插件的一项 `shots/2-perm-pluginRevoked-{light,dark,en,ja,390}.png`。

现状：`now/15-settings-authorizations-light.png`（授权管理，3 个标签）、`now/02-settings-directories-light.png`（本机目录）、`now/2x-project-settings-grants.png`（项目授权与放行）、`now/41-capabilities-access.png`（对外接入）。

| | |
| --- | --- |
| 从哪进来 | 设置 › 权限 › 权限与放行（全局），或空间配置 › 权限与放行（自动筛到当前空间）。各处的「之后可以在『设置 › 权限与放行』收回」也链到这里。 |
| 看到什么 | 顶部一句话：「这里列出已经长期允许的事。来源一栏说明它是怎么来的，随时可以收回。」<br>范围切换分四档，对应三层：全部 / 这台电脑 / 所有空间 / 当前项目。<br>汇总一行写「长期允许 N 项 · 仅本次 M 项 · 不允许 K 项」。<br>下面按对象分六组：文件夹、项目里的 AI、插件、外部服务与应用、定时任务与其他空间、不允许的。每行显示对象、一句说明、来源（你亲手设置 / 安装时同意 / 点了「允许」 / 点了「不允许」）和一个「收回」按钮。文件夹行就地给「只读 / 可读写」切换。 |
| 做什么 | 点「收回」立即生效：该行划掉，弹「已收回 · 恢复」的提示。也可以搜索，或按来源筛选。 |
| 之后 | 收回即撤权（C-09），零后续写入。卸载插件不清理它的授权，所以重装后照旧，页面上也不再写「卸载会收回」。 |
| 插件「安装时同意」的两行 | 统筹 11-30 按总规范 §3.4 第 2 条定（不弹窗）：读写本机文件、自行联网两行各自能「撤销」，即时生效、零后续写入；插件保持启用，其余功能照常，运行方式和没声明本机访问的插件一样。撤销后行留在原处，写「已收回 · 插件照常开着……」，行尾换成「重新允许」（本人一点即生效，不再确认）。行内另有一个不起眼的「停用插件」，是另一个动作，不替代撤销。撤销不叠确认、不要求填原因。插件那边被拒时的说法走 `common.error.*` 转译，三语都要有；插件怎么查到自己有没有这两项授权、错误码、撤销后扩展进程怎样切换，由统筹转合同线。 |

**相对现在删掉的**
- 三处权限页合成一页：授权管理（3 个标签）、本机目录、项目 › 授权与放行。
- 有效期、倒计时、「这次会话内」档位删除，只剩长期和仅本次两种。
- 本机目录那四行说明删除，包括「卸载时收回」。

### 2b 审批卡（工作台对话里）

截图：`shots/2-approve-single-{light,dark,en,ja}.png`、`shots/2-approve-390.png`、`shots/2-approve-batch-{light,dark,en}.png`（连着三件、逐件处理）、`shots/2-approve-done-light.png`。

现状：`now/52-catalog-approval-card.png`。

| | |
| --- | --- |
| 从哪进来 | AI 在项目里要做一件还没被允许、又不能自动放行的事，例如往外发邮件。只有 C-08 外发或删除，以及第一次用的外部能力才会出卡。 |
| 看到什么 | 一张琥珀色边框的卡，标明「轮到你」。卡上写它要做什么、给谁、动哪些内容，按钮依次是主按钮「允许（长期有效）」、次按钮「仅允许本次」、文字按钮「不允许」。连着有几件时，一件一张卡逐件按：眼前只有当前这件是完整的卡，后面几件排成一列写「等上一件」，按完这件下一件才展开。 |
| 做什么 | 按一下即可，不用填原因，没有二次确认。 |
| 之后 | 卡收成一行回执，例如「已长期允许 · 可在『设置 › 权限与放行』收回」。下次同类事直接放行。 |

**相对现在删掉的**
- 默认按钮从「批准这一次」改为「允许（长期有效）」。
- 「工作权限」弹窗（模式 × 时效）删除。
- 「本次会话记住」勾选删除。
- 侧栏浏览、桌面操控各自的确认条删除，并到同一张卡里。

### 2c 项目文件夹「只读 / 可读写」

截图：`shots/2-folders-{light,dark}.png`、`shots/2-folders-added-{light,ja}.png`（新加一个，默认可读写）、`shots/2-folders-switched-light.png`。

现状：`now/2x-project-settings-workspaces.png`。

| | |
| --- | --- |
| 从哪进来 | 空间配置 › 文件夹。原名「输入与输出」。 |
| 看到什么 | 关联的文件夹列成清单，每行显示路径，右侧是「只读 / 可读写」切换。若有其他项目也关联了这个文件夹，写一句「另外 2 个项目也在用」。底部是「添加文件夹」按钮，走系统选择器；新加的默认「可读写」。 |
| 做什么 | 切换即生效，弹提示「『设计稿』改为可读写」并带「撤销」。 |
| 之后 | 切换结果同步出现在「权限与放行」的文件夹组。 |

**相对现在删掉的**
- 「唯一输出目录 + 若干输入」的分法删除。
- 4 槽上限删除。
- 「输出目录不能和别的项目共用」的拦截删除。

### 2d 外部插件安装：问一次本机文件与网络 / 身份撞车替换

截图：
- 要用文件和网络：`shots/2-install-local-{light,dark}.png`
- 撞上已装插件：`shots/2-install-replace-{light,en,ja}.png`
- 装好：`shots/2-install-done-dark.png`

现状：`now/50-catalog-install-sheet.png`。

| | |
| --- | --- |
| 从哪进来 | 安装外来插件包，或从目录点「安装」。 |
| 看到什么 | 插件没声明 `local_access` 时不弹安装单，直接装好，原处出一行「装好了」。声明了就弹一张安装单，列出它要用的本机文件、网络及作者写的一句原因，底部一句「点『安装』就是同意。之后可以在『设置 › 权限与放行』单独收回其中一项，也可以随时停用或卸载这个插件」（替换 109 的「不想用时可以随时停用或卸载」）；声明了受限 Git 服务的，同一张单上多一行「使用 Git」。若 UUID 撞上已装插件且内容不同，安装单顶部加一句提醒：「这会替换已有的『会议签到』，并沿用它的数据和授权。」此时按钮变成「替换」。 |
| 做什么 | 按「安装」或「替换」，或者「取消」。 |
| 之后 | 授权落为「安装时同意」，长期有效。重装同一份包不问。 |

**相对现在删掉的**
- 安装单上的版本号删除。
- 发布者与信任等级删除。
- 「用别的插件的能力」可选开关删除，同域默认放行。
- 不碰本机的插件不再弹安装单。

---

## 第 3 块 · 设置重组（约 19 类 → 6 组）

截图：`shots/3-reorg-assistant-{light,dark,en,ja}.png`（全局设置，以「助理」页为例）、`shots/3-reorg-space-light.png`（空间配置）。

现状：`now/01`…`18`、`now/20`、`now/2x-*`、`now/40`/`41-*`。

**全局设置六组**（与 `skills/molis-design-ui/settings-pages.md` 的分组一致，并把「插件」组的位置让给「权限」）：

| 组 | 页 |
| --- | --- |
| 本机 | 界面与语言 · 运行与更新 · 诊断 |
| 个人 | 同步 · 记忆 · 工作记录 |
| AI | 模型 · 助理 · 角色 · 能力包（含原「能力库」） |
| 工具与接入 | 服务连接 · 外部 AI 工具（含原「对外接入」） |
| 权限 | 权限与放行 |
| 插件 | 各插件自己的设置页（Coding、Shelf…，由插件 Manifest 声明） |

**提示词**（挂在能力包下，`shots/3-prompts-*.png`）：
- 只列可以改的；分「系统」「插件」两组。
- 筛选只有「全部 / 我改过的」，另有一个搜索框。
- 点「编辑」原地展开，「保存」即生效，改过的行有「恢复默认」。
- 删掉的：「受保护」徽标和只读查看、锁定格式检查和「高级：完整编辑」、「默认已更新到版本 N」、修改记录、发布者身份和签名。「开发者诊断」挪到「诊断」。

**空间配置**：常规 · 跨空间使用（仅个人空间）· 文件夹 · 项目说明 · 记忆 · 项目资料 · 插件 · 能力包 · 角色 · 权限与放行。

**旧入口去向**

| 旧入口 | 去向 |
| --- | --- |
| 设置 › 本机目录 | 设置 › 权限与放行 › 文件夹组 |
| 设置 › 授权管理（3 个标签） | 设置 › 权限与放行 |
| 设置 › 网页搜索 | 设置 › 服务连接（作为一项服务） |
| 设置 › 调用记录 / `/capabilities/history` | 设置 › 诊断 |
| 设置 › 运行 + 设置 › 更新 | 设置 › 运行与更新（`settings-running` 空页合并） |
| `/capabilities/library` | 设置 › 能力包 › 全部能力 |
| `/capabilities/connections` | 设置 › 服务连接 |
| `/capabilities/access` | 设置 › 外部 AI 工具 ›「让它们用 Molis Work」（每个客户端的放行进权限与放行） |
| `/capabilities/rules` | 设置 › 能力包 › 判断规则 |
| `/capabilities/` 第二根 | 删除 |
| 助理 › 跨项目总览 | 个人空间 › 空间配置 › 跨空间使用 |
| 助理 › 能力 / 工作权限 | 默认放行；个别收回去「权限与放行」 |
| 提示词（隐藏页） | 留在能力包 › 提示词；受保护的条目不再列出 |
| 项目 › 输入与输出 | 空间配置 › 文件夹 |
| 项目 › 授权与放行 + 批准规则 | 空间配置 › 权限与放行 |
| 项目 › 插件 › 你信任的发布者 | 删除 |
| 能力包 / 角色 / 判断规则的版本号、草稿、发布、历史版、回退 | 删除；保存即生效，防乱改看「谁能修改」 |
| 桌面二进制更新全屏确认页（`/onboarding?mode=update`） | 保留（D-40 B） |
| 首启多步向导 | 保留 |
| `arrival/upgrade-opening.ts`（内容升级开场） | 删除 |

**删掉的步骤与弹窗**
- 助理页的「保存」按钮。
- 工作权限弹窗。
- 发布者信任区。
- 版本的发布与回退确认。
- 安装单的版本号和信任等级。
- 跨项目每次询问。

---

## 我自己挑的毛病

1. 390 宽时，「权限与放行」顶部四档切换会把「当前项目」挤到第二行（`shots/2-perm-all-390-dark.png`）。实施时要么缩成下拉，要么让切换横向滚动。
2. 逐件审批时，如果你在第 1 件点了「不允许」，后面排队的几件是否还继续问，本稿按「继续逐件问」画，没单独出图。
3. 写操作之后的「检查结果」折叠区没画，它沿用现有回执，没有新的样式。
4. 安装单画在占位工作台上，没放进真实的插件目录页，位置可能不准。
5. （已解决）「来源」一栏所需的合同：C 线已收进 113-3A 设计稿（PR #2376 第 2.2 节）：`GrantSource`、`source?`、`subjectLabel?`、`listGrants`；不加 `batchable`；身份撞车归 X 线波 3。
6. 助理页上的「项目自动化建议」开关在重组后去哪，还没定，暂时留在助理页。
7. 组件板快照 `docs/design/kit/` 可能落后于 `packages/design-system` 现行样式，实施时以 `/__ui/catalog` 为准。
8. （已解决）「对外接入」与「外部 AI 工具」名字接近：已合成一页。

---


## 波 3 / 波 4 文件清单与依赖（只读核对，HEAD `e0ed96b954`；11-30 对照 109 合入后的 `75892d881c` 重对，见文末）

现状：表里列的新合同名（`HostSurfaceDescriptor`、`PluginRefreshPolicy`、`UnifiedPermissionService`、`local_access`、`plugin_uuid`、`allowedLifespans`、`InvalidateTarget`、`edit_authority`）在仓里一个都还没有。

### 波 3（113-6 ① 界面部分）

| # | 项 | U 线要改或删的文件 | 先要谁给什么 |
| --- | --- | --- | --- |
| 1 | `?desktop=1` 改为 Tauri `initialization_script` | **desktop**：`src/shell.ts`（删 query 兜底和 `withDesktopQuery`），`adapters/tauri/src/main.rs`（`build_main_window` L1019 加 init script，删 `molis_work_reload_url` L463 和 `/?desktop=1` 各处），`runtime.rs:225`，`context_directories.rs:601`。**workbench**：约 28 个文件在传 `withDesktopQuery`（`renderer.ts`、`settings-navigation.ts`、`settings-directory.ts`、`project-settings-*.ts`、`onboarding-renderer.ts`、`capabilities.ts`、`arrival/*`），还有十几处内联的 `desktop=1`（`browser/account*.ts`、`scripts/project-settings.ts`、`scripts/client/{global-search,placement,attention,assistant-conversation,plugin-membership}.ts`） | **local-host 路由（无人认领）** 同批改为读请求头：`web-catalog-routes.ts`、`web-routing.ts`、`personal-http.ts`、`web-settings-arrival.ts`、`web-project-pages.ts`、`connector-oauth-return.ts`、`upgrade-maintenance.ts`、`web-composition.ts` |
| 2 | 9 份登记合成 1 份 `HostSurfaceDescriptor`；侧栏 4 种通道减为 2 种 | `host-surfaces.ts`、`platform-surfaces.ts`、`declared-stages.ts`、`plugin-catalog.ts`、`plugin-directory.ts`、`runtime-plugin-directory.ts`、`plugin-settings-catalog.ts`、`ui-composition.ts`、`document-shell.ts`（`WORKBENCH_UI_SLOTS`）、`page-plugin-visibility.ts`、`home-plugin-navigation.ts`；侧栏：`side-panel.ts`（618 行），删 `side-view-document.ts`（225 行）和讨论区 iframe 通道 | **C**：`HostSurfaceDescriptor` 类型，同时去掉 `personalTaskCaptureRoute`。**X**：srcdoc 单通道，并删 `project-plugin-stages.ts` 的 `dualStageOwner`。`packages/ui-host` **无人认领** |
| 3 | 两套首页引擎合为一套声明式首页（S01 刷新） | `project-home.ts`、`browser/project-home*.ts`、`home-page-merge.ts`、`project-home-rows.ts`、`project-start-entries.ts`、`plugin-frame/home-page-document.ts`（删 4800px 夹紧）、`surface-slot-{parent,child}.ts`、`home-plugin-page.ts`；design-system `surface-home-display.ts`。约 2,600 行重写，预计可删约 1,300 行 | **C**：`PluginRefreshPolicy`、`refresh` 动作、`InvalidateTarget`、首页布局 schema。**X**：刷新 SSE 和 `onRefresh`。**S**：删 `home-pages.db`。**B**：todo 删 `personalTaskCaptureRoute`。`horizontal/home`、`horizontal/surfaces` **无人认领** |
| 4a | 设置 19 类合成 6 组，删 `/capabilities` | `platform-settings-registry.ts`、删 `capabilities.ts`、`settings-sections.ts`、`settings-directory.ts`、`scripts/client/settings-directory.ts`、`settings-navigation.ts`、`settings-renderer.ts`，以及 20 多处 `/capabilities/` 引用 | **local-host（无人认领）**：`web-routing.ts`、`web-settings-arrival.ts`（302）、`web-catalog-settings.ts`、`web-catalog-routes.ts` |
| 4b | 删 `settings-running` | `settings-running.ts`、`browser/settings-running.ts`、`scripts/settings-running.ts`、`page-assets.ts:125`、`tooling/build-client.mjs` 的入口；desktop `runtime.rs:225` | 自己定「开机启动 / 保持运行」放到「运行与更新」里（定样已画在那） |
| 4c | 本机目录、授权管理、任务授权合成「权限与放行」 | `settings-local-directories.ts`、`settings-authorizations.ts`、`settings-task-grants.ts`、`styles/settings-task-grants.ts`、`browser/task-grants-page.ts`、`plugin-frame/task-grants-area.ts`、项目 `grants` 页。约 780 行改写成一页 | **C + P**：UPS 的列表与收回接口；每行带范围、对象、`lifespan`、**来源细节**（见「挑的毛病」第 5 条）。**P**：目录两层模型 |
| 4d | 删 `overview_grants` 矩阵，新建跨空间使用 | `settings-assistant.ts` L495-539、`settings-assistant-preference-forms.ts`；在个人空间的空间配置新增一页 | **C + P**：跨空间开关与已勾选空间的接口（存进 UPS，触发 `onRevoked`） |
| 4e | 删发布者信任 | `settings-plugins.ts`（信任区、`TRUST`、收回流程、签名和 generation 字段）、删 `styles/settings-plugins.ts`、`page-assets.ts:28`、`settings-skills.ts`、`settings-prompts.ts` | **X**：删 `/api/settings/plugin-publishers/*` 和列表接口里的信任字段 |
| 4f | 项目文件夹改为只读 / 可读写 | `browser/project-directory-chooser.ts`、`project-directories-section.ts`、`browser/project-directories{,-rows,-entry}.ts`（约 485 行）；`terminal/client-guard.ts` 仍被 `terminal/client.ts:5` 引用，要一起拆 | **P**：每个项目各自的只读 / 可读写接口，以及工作终端只读的语义 |
| 4g | 审批卡默认长期 | `agent-review-surface.ts` `renderFooter`、`assistant-permissions.ts`、`scripts/client/assistant-permissions.ts`（删「工作权限」弹窗）、`plugin-frame/review-permission.ts`、`review-slots.ts`、`side-panel-browser.ts`、`side-panel-computer.ts` | **C**：`PermissionDecision.allowedLifespans`，HTTP 带 `lifespan`。**P**：审批接口收 `lifespan` |
| 4h | 安装单 | `package-install-card.ts`、`plugin-frame/package-install.ts`、`package-install-specimens.ts`、`settings-plugins.ts:331`（109 前 `:399`） | **C**：Manifest `local_access` 字段和预览结果类型。**X**：预览接口返回 `local_access` 和身份撞车标记 |
| 5 | 5 条对话管线合为 1 套输入框、1 条 SSE、1 套附件，Markdown 改到服务端渲染 | `scripts/client/assistant-*.ts`（31 个文件）、删 `assistant-follow.ts`（20 秒长轮询）、`browser/board/assistant-frame.ts`、`subtask-conversation.ts`、`plugin-frame/composer-*.ts`、`assistant-text-{html,parts}.ts`；design-system `browser/composer*.ts`、`stream-text.ts` | **X/S**：外壳统一 SSE。**C**：服务端 `renderRichText` 合同。**A/LH**：follow 接口。`packages/im-ui` **无人认领** |
| 6 | BLIND-10/16/20/21/22/23 | 20：`assistant-attachments.ts`。21：`global-search.ts` 和 `plugin-frame/child.ts`。22：`plugin-frame/parent.ts` 冷却 5s 改为 500ms。23：`parent.ts` `observeFrameRevision`、`view.ts`。16：`onboarding-model-slide.ts`、`settings-models.ts`、`context-onboarding.ts`。10：`personal-account.ts`、`account-transition.ts`、`document-shell.ts` 的整页 `inert` | 21 要 **N**（全空间搜索）+ **X**（`locate-text`）。22 要 **X**（可信交互令牌）。23 要 **X/S**（SSE）。10 要 `horizontal/account` 的 session-manager（**无人认领**） |

### 波 4

| # | 项 | U 线要改的文件 | 先要谁给什么 |
| --- | --- | --- | --- |
| 7 | 动态目录（不再在构建时写死插件表） | `scripts/client/tab-workspace*.ts`（写死的 `PLUGIN_TAB_ICON` / `PLUGIN_MANIFEST_IDS` / `RECORD_ROWS`、`KEPT_PANE_FRAMES=4`、`invalidateView` 广播）、`global-search.ts`、`placement.ts`、`plugin-directory.ts`（`MAX_ENTRIES` 等上限、`PLUGIN_OFFERS`）、`framed-area.ts`（`FRAMED_AREA_LIMIT=4`）、`plugin-frame/parent.ts`（RF-14 写死的 `system.shelf`，RF-13）、`presentation.ts`（100K 截断）、`plugin-catalog.ts` 里的静态函数；三语 `resources/locales/*.json` 里的插件名词条要逐键核对 | **C**：Manifest 目录字段、`InvalidateTarget`，并删 `action-field-presentation` 的 24 字截断。**X**：运行期目录接口和精准失效 SSE。**A**：shelf（RF-14） |
| 8 | 删版本界面 | 能力包：`browser/kit/workshop.ts`、`skill-actions.ts`、`drafts.ts`、`draft-*.ts`、`common.ts`。角色：`characters/ui.ts`、`browser/characters/drawer.ts`、`drafts.ts`。判断规则：`judgment-rules/client-*.ts`、`ui.ts`。删 `arrival/upgrade-opening.ts`、`browser/upgrade-opening.ts`、`scripts/upgrade-opening.ts`。**保留** `onboarding-renderer.ts` 的 `mode:"update"` 和首启向导。新增「谁能修改」入口 | **X/A**（113-5）：只留最新版的接口。**C + P**：`edit_authority`。local-host `workbench-renderer.ts:41`、`upgrade-maintenance.ts`（**无人认领**） |
| 9 | 桌面与托盘 BLIND-01..08、D-40 B、C10、D6-06 | `web_service.rs`（日志）、`runtime_env.rs`（代理和证书）、`tauri.conf.json` + `runtime.rs`（窗口大小记忆）、`Cargo.toml`（单实例）、`external_links.rs`、`main.rs`（Reopen / CloseRequested / ⌘Q / 托盘）、`context_directories.rs`、`host_port.rs`、`native_language.rs`；删 Upgrading 状态（约 150 行）；3 套手写 TcpStream（`personal_session.rs`、`shelf_http.rs`、`web_identity.rs`）合成一个模块；`drop_wheel*.rs` 写死的 recipe id；`src/shell.ts` 的第二条个人账号通道和 shelf 偏好转发 | **S/LH**：服务端去掉 Home 升级等待态。**A**：shelf recipe 改由 Manifest 提供。**LH**：CLI 去掉 `--confirm`（BLIND-15） |
| 10 | 12 类自有资产一步保存加撤销提示 | 11 处 `confirm()`：其中本机目录、项目设置、判断规则 3 处是自有资产；另有 7 处是账号、租户、席位，影响别的成员，需确认算不算自有资产。约 10 处整页或大面积 `inert` | **A**：各资产的保存和撤销接口 |

### 波 3 不等别人、可先做的（只动 U 线文件）
- 第 1 项的 U 侧：同批要有一个很小的 local-host 改动，让路由读请求头。
- 4b。
- BLIND-16、BLIND-20 前端校验、BLIND-22 冷却。
- 第 9 项的 BLIND-01..07，全在 `apps/desktop`。
- 4e / 4h 的前端删除，X 删字段后即可做。
- 第 10 项中 3 处自有资产的 `confirm()`。

### 要协调人分配归属的
- local-host 的 `web-*` 路由、`surface-*` / `home-pages-*`、`personal-http.ts`、`upgrade-maintenance.ts`。
- `horizontal/home`、`horizontal/surfaces`、`packages/im-ui`（`packages/ui-host` 已在 11-29 划给 U 线）。
- `horizontal/account` 的 session-manager。

## U 线 PR 切法草案（波 3 / 波 4，开闸后照此开工）

每个 PR 两天内能入队，合入后 main 是绿的，并且不留新旧两套。

| 波 | PR | 内容 | 等谁 |
| --- | --- | --- | --- |
| 3 | U3-1 | 桌面改用初始化脚本，删掉 `?desktop=1` 各处传参 | 同批一个 local-host 路由小改 |
| 3 | U3-2 | 设置收成 6 组；能力库并进能力包，对外接入并进外部 AI 工具；删 `/capabilities` 和 `settings-running`；提示词页瘦身 | local-host 路由；提示词接口不再返回受保护条目 |
| 3 | U3-3 | 「权限与放行」页（合并本机目录、授权管理、任务授权） | P 线权限核心；C 线 `listGrants` 和 `source` |
| 3 | U3-4 | 个人空间「跨空间使用」；删助理页总览矩阵 | P 线 `space:*` 授权 |
| 3 | U3-5 | 文件夹改为只读 / 可读写（新加的默认可读写）；删目录选择器 | P 线目录两层 |
| 3 | U3-6 | 审批卡：长期优先、逐件处理；删「工作权限」弹窗 | C 线 `allowedLifespans`；P 线审批接口 |
| 3 | U3-7 | 安装单只问一次本机文件和网络、身份撞车问替换；删发布者信任 | X 线安装预览，删信任接口 |
| 3 | U3-8 | 登记合成 `HostSurfaceDescriptor`；侧栏两种通道；`packages/ui-host` | C、X |
| 3 | U3-9 | 单一首页引擎 | C 刷新合同；X 的 SSE；S 删 `home-pages.db` |
| 3 | U3-10 | 对话管线合一、BLIND 前端各项 | X/S 的 SSE；N 全空间搜索 |
| 4 | U4-1 | 动态目录（不再在构建时写死插件表） | C 目录字段；X 运行期目录 |
| 4 | U4-2 | 删版本界面，加「谁能修改」 | X/A 只留最新版的接口；P `edit_authority` |
| 4 | U4-3 | 桌面 BLIND-01..08、托盘、⌘Q | — |
| 4 | U4-4 | 桌面三套手写 HTTP 合一；`drop_wheel` 去掉写死的 id | A 的 shelf Manifest |
| 4 | U4-5 | 自有资产去确认弹窗和整页遮罩 | A 的保存和撤销接口 |
| 4 | U4-6 | 删 `installed-plugin/entry.ts` | 跟 K 线对应 PR 同批 |

## 本地预演（分支 `claude/113-u-rehearsal`，未推送）与正式 PR 还差什么

预演提交：`af839280b8`（设置六组）、`6c3a721981`（提示词页）、`a94b8bcd9a`…`6a3c3929fd`（桌面 BLIND-01..07）。109 合入后同步 main，重跑测试，再排正式 PR。

### A. 设置六组重排
| 还差 | 依赖 |
| --- | --- |
| 「权限与放行」换成统一权限行：范围四档、来源列、原处撤销、「原对象已不在」；去掉旧三个页签 | C：113-3A（`listGrants`、`GrantSource`、`subjectLabel`）；P：权限核心实现 |
| 本机目录并进「权限与放行 › 文件夹」组 | P：目录两层 |
| 各外部客户端的放行从「外部 AI 工具 › 让它们用 Molis Work」挪进「权限与放行」 | P：`mcp_client:` 授权落 UPS |
| 「全部能力」做成能力包页内的视图，不再是单独一页；页头「帮助」折行要修 | 无 |
| 顶栏「能力」入口改指能力包，或者删掉 | 无 |
| `packages/contracts/src/platform/dom-events.ts` 里还写着 `/capabilities/connections` 的说明，改掉后跑 `pnpm api:update` | C：合同文件会审 |
| `web-catalog-settings.ts` 和 109-2 交叠的 9 行，以 109 为底重解 | 109 合入 |
| 页面资源：更新页脚本随每个设置页加载（约 +1.3KB），要跑 `page-assets:check` 确认在预算内 | 无 |
| 空间目录加「跨空间使用」那一行（只在个人空间显示） | P：`space:*` 授权 |

### B. 提示词页（资产 ③）
| 还差 | 依赖 |
| --- | --- |
| 删合同里不再使用的 `AgentPromptRevision` | 随本 PR，C 线会审 |
| 设置页的提示条支持「恢复默认」按钮 | 无（设置页提示条控件补一个动作按钮） |
| 「能力包 › 提示词」面包屑 | 无（设置外壳补一个上级面包屑） |
| 系统提示词那行写「用在哪」：`used_by` 现在只存中文 | 改成存词条键（`TextRef`），由提示词登记方给 |
| 核对：受保护提示词读详情返回 404，和不存在的 key 同一个错误码、同一句话；写入仍是 403「受保护，不能改写」，安全测试断言的就是这个，key 本身在源码里公开，不算泄露 | 无 |

### C. 桌面 BLIND-01..07
| 还差 | 依赖 |
| --- | --- |
| CI 跑 rustfmt 和 clippy（本机没装，代码是手工排版） | G：`native-checks` |
| BLIND-07 放宽 `context-directories.json`（`/onboarding*` → 主窗口宿主 `/*`），同一个 PR 里必须做三件事：① 改 `SECURITY-INVARIANTS.md` 的 S-14 那行；② 拒绝测试断言插件 `srcdoc` 框、非主窗口、非回环来源都被拒；③ PR 正文单列一段写清放宽了什么、没放宽什么 | 无 |
| 原生文件选择器（NSOpenPanel，新 IPC 权限加工作台 `file-picker.ts` 调用方），连同工作台显示「所在文件夹」和多个自定义文件夹，一起做 | 无新依赖包 |
| S-14 说明里「菜单栏只剩托盘菜单」已经过时，要改 | 无 |
| 真机 macOS 走一遍：缩放菜单、双屏恢复窗口、全屏关窗、第二次启动聚焦已开的窗口、日志落盘、从 Finder 启动时继承代理 | 无 |

### D. 文件夹页（未预演）
整块要等 P 线目录两层（每个目录各自只读或可读写的存储和接口，`setDirectoryAccess`）。

## 11-30 对照 109 合入后的 main 重对
- **文件清单**：波 3／波 4 表里列的文件，109 一个都没增删，路径都还在。`page-assets.ts`、`settings-assistant.ts`、`side-panel.ts`、`apps/desktop/*`、local-host 的 `web-routing` / `web-settings-arrival` / `web-catalog-routes` / `upgrade-maintenance` / `workbench-renderer` 都没动，行号照旧。
- **行号变了的一处**：4h 的 `settings-plugins.ts:399`（随应用自带插件的安装入口）现在是 `:331`。
- **范围变小的两项**：
  - 4h：109 已删安装单上的可选权限开关和项目同意。安装单现在列出全部权限，并写「不想用时可以随时停用或卸载」。U 线剩下的是：只在声明 `local_access` 时出单、删版本号、处理身份撞车。另按 §5.9，受限 Git 服务也并入这一次询问。
  - 4e：插件设置页从 420 行减到 354 行，逐项权限开关已删；剩下要删的是发布者信任区。
- **要跟着改的定样细节（不需要问用户）**：
  - 审批卡：109 起 Git 操作的卡片由 Git 插件自己写字，卡头带「来自 Git」。定样的推送卡补上这一标签。
  - 文件夹页：项目默认输出文件夹有了「还没建」状态（SSC-24，第一次写入时才建）。如果 P 线的目录两层模型保留默认文件夹，这一行显示「还没建，第一次写入时自动建好」。
- **本地预演分支试合并**（只读 `merge-tree`，没动分支）：
  - `web-catalog-settings.ts` 能自动合上。
  - 两个测试有冲突，解法都清楚：`blueprint-assistant-preferences.e2e` 用 main 去掉 Home 探针后的开头，加上预演改的标题；`security-invariants-plugin-pages.e2e` 那条独立 Home 设置页用例 main 已删，跟着删。
- **和 109 落地有冲突的一处（统筹 11-30 已定：照定样，逐项可撤，依据总规范 §3.4 第 2 条与 AGENTS.md「长期有效、可撤销」；定样已加「收回插件的一项」状态，安装单底部改为也说明可在「权限与放行」单独收回）**：「安装时同意」的那几行能不能单独撤销。定样里每行都能原处撤销；109 按用户 11-28「装了就是同意」，不提供逐项撤销，要停就停用或卸载整个插件。

## 波 3 留位：结果不明的写（随 R 线换包 PR 做，统筹 11-30 预告）

上游改成：有结果不明的写时，照常开新一轮，只是这棵会话树里的写先停着，读和回答照常。Work 随之删掉助理里「上一轮有结果未确认的操作，需要先核对」那道拦新消息的提示。细节以合同线设计稿 §2.2（PR #2376 `contract-identity-design.md`）为准。本稿只留位、不画新页。和现有定样不冲突：定样里没有画「需要核对」这一态。

| # | 界面上要有的 | 写法（文案走五条标尺，三语齐；下面是初稿） | U 线要改的文件（`origin/main`） |
| --- | --- | --- | --- |
| ① | 核对卡挂在**根会话**下（未知写可能出在子代理里）；打开根会话时也按 `effects.readRecovery()` 查一次，不只靠事件 | 标题「这一步的结果不确定」，正文用上游 `summary` 说清是哪一步；两个按钮「已经发生」「没有发生」，点一下就是决定，不另勾确认、不要求填原因。收口后一行回执：「已记为已经发生，不会重做」／「已记为没有发生；要做的话再让它做一次」。样式沿用审批卡：一件一张卡，琥珀色边只给「轮到你」 | `agent-review-surface.ts`（`renderFooter` 的恢复区）、`agent-review-recovery.ts`（删 `must-confirm` 勾选与 `confirmed: true`）、`scripts/client/agent-review.ts`、`browser/plugin-frame/reviews.ts`、`review-slots.ts`；三语删 `workbench.agent-review.must-confirm` |
| ② | 停写期间跑完的一轮（含定时任务、后台任务、排队消息）结尾写明没落改动 | 「这一轮没有落任何改动，先核对上一步。」 / "Nothing was changed in this round. Check the previous step first." / 「このラウンドでは何も変更していません。先に前のステップを確認してください。」 报错转译 `EFFECT_PAUSED_FOR_RECONCILE`：「这一步在等你确认上一步的结果」 | `scripts/client/assistant-conversation.ts`、`assistant-island.ts`、`assistant-side-path.ts`、`assistant-browser-handback.ts`；拦新消息的那道提示在 `apps/local-host/src/assistant/assistant-{dispatch,delivery,present}.ts`（R 线换包 PR 里删） |
| ③ | 后台任务列表与侧栏原来的「需要核对」，改看这棵会话树有没有开着的未知写，并让人看得出「跑完了但写没做」 | 状态写「跑完了 · 改动没做」，旁边一句「等你核对上一步」，点了跳到根会话的核对卡；核对完自动消失 | `browser/assistant-work-subtask.ts`、`styles/background-tasks.ts`；三语 `workbench.subtask-conversation.phase.reconcile-required` 改写 |

不动的：Git 索引操作「按原执行记录核对」照旧；Work 自己的 Git、MCP、动作网关抛的 `EFFECT_RECONCILE_REQUIRED` 照旧走原路；`settings-agent-diagnostics.ts` 只给开发者看，不在这次范围。
