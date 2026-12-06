# A 线：D-16 12 类自有资产核对（2026-12-06）

- 基点：`origin/main` ea48f96147，工作树 `.claude/worktrees/113-a-assets-audit`，只读核对。
- 依据：总规范 §5.3（D-16）。
- 判据六条：
  - (a) 一步直存并写进统一权限服务；
  - (b) 保存即生效；
  - (c) 无版本号；
  - (d) 无草稿/发布双轨；
  - (e) 无冗余确认；
  - (f) 能一键撤销。
- C-01..C-12 底线内的确认（如 C-08 真删除）算合规保留，不列为差距。
- 在途 PR 按改动文件与 PR 正文核对：#2627、#2656、#2663、#2665、#2669、#2677、#2679。

## 跨类缺口（先看）

- **(a) 的「行为即授权落账」全仓没接**。
  - `recordActionGrant` 只有定义：`horizontal/permissions/src/permission-service.ts:257`，合同在 `packages/contracts/src/platform/permissions.ts:226`。产品代码零调用。
  - `asset:edit:<kind>:<id>` 的写前核权只在三类里用：判断规则、记忆、角色（`permission-evaluate.ts:121-124`，`action_as_grant`）。
  - 其余九类只走动作级权限，或自报 `user_confirmed`。
- **需要你裁定**：(a) 是否要求每类都「保存即落一条授权」。还是本人直接操作只需经 `asset:edit` 核权放行，就算达标？
  - 选前者，就要先定一个通用落账步骤，最好由一个 PR 统一接，不要每类各接一遍。
  - 选后者，提示词、项目指导、模型与连接器、首页、外观、插件就只差「接 `asset:edit` 核权」，或判定为「动作级权限即可」。

## 总表

| 资产类 | 现状 | 差距 | 证据（文件:行） | 在途 PR 覆盖 |
| --- | --- | --- | --- | --- |
| ① 判断规则 | #2600 后已是保存即生效、只留最新版。自动保存；删除可撤销；`client-keep.ts` 已删；编辑权走 `asset:edit:judgment-rule` | (f) 只有删除能撤销：改动保存与删试跑样本都没有撤销。<br>残留：组件板样张仍是旧「保留编辑/最新版本」文案；路由名 `functions.published` | `apps/workbench/src/judgment-rules/client-records.ts:197-215`<br>`client-events.ts:249-256`<br>`packages/design-system/src/primitives/catalog-keep-edits.ts:1-70`（`catalog.ts:16` 注册）<br>`apps/local-host/src/judgment-rules-http/route-handlers.ts:16` | 无。#2627、#2656 只碰到规则的安装/身份文件，不涉以上 |
| ② 技能 | main 上仍是起草 → LLM 回放 → 采用 → 打包签名 → `preview_id` 安装确认；采用后新技能默认关着 | 六条全不达标：<br>(a) 未接 `asset:edit:skill`<br>(b) 采用后才生效，新技能默认关<br>(c) 版本 +1、版本列表与恢复<br>(d) 草稿/采用双轨<br>(e) 签名后 `preview_id` 确认、回放硬前置、工坊 CAS（`expected_revision`/`expected_version`）、导入预览 30 分钟过期、不收任意文件夹<br>(f) 「恢复」= 新建草稿再采用<br>解析不宽容：连字符键、多行 YAML、软链目录都拒 | `apps/local-host/src/skill-authoring.ts:92,117-130,151,168,181-208`<br>`skill-import.ts:27,75,109,131,149-153,191`<br>`agent-definitions/skill-settings.ts:8`<br>`draft-turns.ts:97-105`<br>`packages/plugin-sdk/src/skill-frontmatter.ts:85-87,107` | **大部分在途**：<br>#2665 删草稿/采用、版本列表、回放前置，改为 `skills.authored.save@1` 保存即生效，新建即在用<br>#2656 删签包、`home_local` 身份、`SkillPackTrust`，导入并入统一安装链<br>**仍缺**：① 宽容解析（`skill-frontmatter.ts`，两 PR 都未碰）；② 任意文件夹/软链导入；③ 导入的预览两步是否保留，看 #2656 合后形状；④ 接 `asset:edit:skill` |
| ③ 提示词 | 一步保存、下一轮生效；`prompt-sections.ts` 已删；受保护提示词不列、404、导出排除、四路写拒（§5.9 第 3 条） | (e) 导回改写仍是预览 → 确认两步（`preview_id`），基于的默认版本对不上就跳过<br>(f) 保存、恢复默认后无撤销按钮；`prompt_history` 有记录但无恢复入口<br>(c) `revision`/`base_version` 按 §5.9 第 3 条留给 127-1，不算本线<br>(a) 未接 `asset:edit`（提示词不在 `EDITABLE_ASSET_KINDS`），待你裁定 | `apps/local-host/src/agent-definitions/prompt-overrides.ts:27-41,77-129`<br>`apps/workbench/src/settings-prompts.ts:89-91,114-116`<br>`browser/kit/prompt-editor.ts:61-88`<br>`agent-definitions/agent-definitions-http.ts:9,36-44` | 无（#2679 只改 `settings-prompts.ts` 的角色显示词） |
| ④ 角色 Character | 原件与成员一次写入；无版本、无发布/回退、无 CAS；编辑权走 `asset:edit:character`；抽屉保存后可撤销 | **缺一个工具就整轮不能用**：所选角色 `host_tools` 有一个不在当前执行方式里就报错（§5.3 点名要改）<br>(a) 改默认角色 `defaults` 不经 `mayEdit`<br>(e) 停用要内联二次确认<br>(f) 新建的撤销只是停用；停用、启用、加/移成员、改默认都不能撤销 | `horizontal/agent-host/src/run-start.ts:269`（`341-342` 能力引用同理，来源未确认）<br>`modules/characters/src/action-handlers.ts:161`<br>`apps/workbench/src/browser/characters/client.ts:169-171,193-213`<br>`view.ts:133-135`<br>`drawer.ts:405` | 无。#2679 只删插件 Agent 角色声明的 version；#2656 只碰角色的身份/来源 |
| ⑤ 项目指导 | `reason` 已改可选 | (e) 写入仍要求 `user_confirmed === true`，网页写死 true，agent 受众靠自报放行；停用/恢复也要先开编辑器预览再提交<br>(c) 有 `revision` 与 `guidance_revisions` 表，页面显示修订历史<br>(f) 保存后整页刷新，无撤销<br>(a) 只按动作级写权限，不走 `asset:edit` | `modules/projects/src/project-guidance.ts:20,36-53,150,235`<br>`packages/contracts/src/modules/project-guidance.ts:141-142,158,167`<br>`apps/workbench/src/scripts/settings.ts:205-224,251-253,293-298`<br>`project-guidance-settings.ts:42-54` | 无 |
| ⑥ 记忆 | 界面上已无「预览 → 应用」两步（批量在一次调用内完成）；每条走 `asset:edit:memory`；D-18 替换须本人认可，合规保留 | **7 个下拉的矩阵仍在**（§5.3 点名）<br>(e) 单删、批量遗忘、清空都弹确认；撤销「已记住」还要再确认<br>(f) 删除不能撤销，批量里只有停用能撤<br>(c) 编辑/批量/候选带 `expected_version`，A2-M1 锁定 SDK 是否允许，待裁定<br>续期 `undoable:false` 是 A2-M1 允许的例外 | `apps/workbench/src/settings-memory-classes.ts:12-20`<br>`settings-memory.ts:127,340,476,492,552-554,575,637,782`<br>`horizontal/memory/src/batch.ts:34-40`<br>`service.ts:228` | 部分不相关：#2669 只做决定 61（不按「像密码」拒存、抹除卡片本人点），不碰矩阵与确认框 |
| ⑦ 项目与目录 | 设置页新建项目已一步直存；无裸 `window.confirm` | (e) 助理/MCP 建项、绑定、拒候选、解绑、关联目录都必填 `user_confirmed`（§5.3 点名）<br>示例项目新建/重建/删除要 `user_confirmed`，页面再弹一次<br>回收项目要 `confirmed:true`，但可恢复，多余<br>(f) 新建、改名、关联目录无撤销<br>永久删除的 `delete_confirmed` 属 C-08，保留 | `apps/mcp/src/context-tools.ts:79,88`<br>`modules/private-work-context/src/project-setup.ts:29`<br>`project-binding-commands.ts:39,86,111`<br>`modules/projects/src/workspace.ts:115`<br>`recycle.ts:86`<br>`apps/local-host/src/web-project-settings.ts:95`<br>`apps/workbench/src/scripts/project-settings.ts:239` | 无 |
| ⑧ 模型与连接器 | 模型主按钮默认先探活再写（另有「先保存不检查」）；引导页强制探活；连接器新建/换钥一律先联网检查 | (e) **保存前强制探活**（§5.3 点名，也是 BLIND-16 一部分）<br>(e) **8 位密钥门槛**（通用连接凭据、MCP 令牌；模型密钥是否经过这条未确认）<br>(e) **密钥绑 `base_url.origin`**（§5.3 点名去掉；是否触 C-02 需裁定）<br>(e) 删供应商、删连接器旧连接是两步<br>(f) 无撤销 | `apps/workbench/src/scripts/onboarding-model-slide.ts:131`<br>`settings-models.ts:149-162`<br>`apps/local-host/src/web-model-settings.ts:89-90`<br>`model-provider-setup.ts:72,86-95,191-192`<br>`configured-models.ts:95-100`<br>`horizontal/connector-host/src/connection-store.ts:64`<br>`connector-mcp.ts:613`<br>`web-connector-connections.ts:94,118`<br>`connector-candidate-check.ts:42,50`<br>`connectors-settings.ts:447-456` | 无（#2656 只改 `connection-store.ts` 的发布者键，不涉 8 位门槛） |
| ⑨ AI 首页 | 完整的草稿版本 → 检查 → 对比/合并 → 采用审批，另有独立基础首页；`home-page-merge.ts` 仍在（90 行）；未见「单一声明式布局首页引擎」 | (a)(b)(c)(d)(e) 全不达标：<br>保存只生成草稿版本，采用或恢复才生效<br>版本表带 `version`/`based_on`，有版本弹层与对比<br>采用/恢复要逐项勾选审批，批准存首页自己的 `home_page_approvals` 表（不进统一权限服务）<br>检查不过就不能预览或采用<br>(f) 能切回基础首页，但恢复要重走审批 | `horizontal/home/src/service.ts:69,205-243,256-260,270-301,332`<br>`store.ts:50-60,71`<br>`apps/workbench/src/browser/project-home-pages.ts:13,238,294-321,417-456,608`<br>`home-page-merge.ts` | 无（#2627 只碰同名的 home-page 词条/样张，需开工时再核）。**这是 113-6「两套首页二合一」的一部分，牵涉 S01 与首页引擎，量大且有产品形态问题，建议你先定是否归 A 线** |
| ⑩ 皮肤与外观 | #2617 已删 `appearance-sync.ts`；点一下即生效，提示条带撤销，恢复默认一键 | 基本达标<br>(a) 只走动作级 `APPEARANCE_WRITE_PERMISSION`，未落账（跨类问题）<br>主题、密度、终端配色有没有撤销未确认 | `apps/workbench/src/browser/appearance-entry.ts:84-86,108,164`<br>`apps/local-host/src/web-appearance.ts:84-89`<br>`packages/contracts/src/platform/ui-selection.ts:73,81` | #2656 碰外观文件（随去签名），不影响以上 |
| ⑪ 知识库/会话/工作记录 | 知识卡片一步保存，「不让助手读」即时；会话读取范围、项目 AI 许可、归属保存带乐观锁；工作记录清理是预览 + 一次确认（真删，C-08 保留） | (b)(e) **保留期选少于 120 天存不上**：只有会丢数据时才出警告和「仍然使用」，否则无保存按钮（BM-720）<br>(c) 三处会话保存与工作记录偏好带 `expected_revision`，冲突让刷新（单机 CAS，§5.3 要「直存直删」）<br>(f) 知识卡片、排除开关、会话归属、读取范围都无撤销<br>知识卡片没找到删除入口（未确认是否该有） | `apps/workbench/src/browser/work-records/page.ts:95,137-138,287-291`<br>`views.ts:109,146-154`<br>`horizontal/sessions/src/scope-commands.ts:298-299`<br>`store-decisions.ts:196-197`<br>`apps/workbench/src/browser/sessions/client.ts:259`<br>`scope-sheet.ts:124,158-166`<br>`browser/knowledge/detail.ts:124-138` | 无 |
| ⑫ 插件管理 | main 上发布者分级已删（X-1a）；签名、发布者键绑定、版本还在 | (a) 安装两步：预览 → `preview_id`，15 分钟过期<br>(c) 预览显示版本，升级 `assertUpgradeOf` 比版本，启用带 `expected_installation`，不一致报「安装已变化」（连点 409 即此）<br>发布者键绑定：换键不能装<br>(e) 停用弹确认；「卸载保留数据」（可逆）弹确认；同意默认数据来源、撤回同意各弹一次；红色危险样式、警告框约 5 处（§5.3 说 8+，可能漏数）<br>(f) 停用、启用、卸载无撤销<br>「卸载并删数据」确认属 C-08 保留；安装时一次同意合规 | `apps/local-host/src/plugin-install-service.ts:46,180-193,243`<br>`project-plugin-ports.ts:249-252`<br>`apps/workbench/src/settings-plugins.ts:86,112,125,139,161,168,173,274`<br>`package-install-card.ts:19-21,153` | **大部分在途**：<br>#2656 删签名、发布者键、版本身份，改按 UUID + 摘要，同包重装不问<br>#2627 安装同意落长期授权、安装单与信任文案<br>#2665 卸载后同意可撤回<br>**仍缺**（三个合入后再核）：停用/卸载保留数据/默认来源的多余确认、停用/启用撤销提示、`expected_installation` 连点冲突、预览 15 分钟过期 |

## 建议的开 PR 分组（第二步，待你确认）

1. **⑤ 项目指导 + ⑦ 项目与目录**：去 `user_confirmed` 必填（含 MCP 工具 schema）、去修订表与回收确认、补撤销提示。这一项同属 `modules/projects`，会改 MCP 工具合同。
2. **⑧ 模型与连接器**：保存不探活（保留显式「测试」）、去 8 位门槛。`base_url.origin` 绑定先请你按 C-02 裁定，再决定拆不拆。
3. **⑥ 记忆 + ④ 角色**：去 7 下拉矩阵、确认框改撤销、删除可撤销；角色缺一个工具不整轮失败（改为本轮去掉这件工具）、`defaults` 走 `mayEdit`、停用等补撤销。
4. **③ 提示词 + ① 判断规则 + ⑪ 知识库/会话/工作记录**：导回去两步、补撤销；规则改动撤销与样张残留；工作记录保留期直存、会话保存去单机 CAS、补撤销。
5. **② 技能剩余与 ⑫ 插件剩余**：等 #2656、#2665、#2627 合入后再核再开。
6. **⑨ AI 首页**：请你先定归属与形状，牵涉首页引擎二合一。

## 需要你裁定的点

1. (a) 的口径：每类保存都要落授权（接 `recordActionGrant`），还是本人直接操作经 `asset:edit` 核权即可？
2. ⑧ 密钥绑 `base_url.origin`：算 C-02 密钥隔离底线（保留），还是按 §5.3 删除？
3. ⑥ 记忆的 `expected_version`、⑪ 会话与工作记录的 `expected_revision`：A2-M1 锁定 SDK 要求的保留，还是按「无单人 CAS」删除？
4. ⑨ AI 首页是否归 A 线。
