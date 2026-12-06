# A 线交接（2026-12-06）→ B2 线

A 线到此收尾，剩下的活并入 B2。按统筹 12-06 的安排，B2 直接在公共分支 `batch/113-final` 上做：
- 推之前先 fetch，再 merge `origin/batch/113-final`；只用 merge，不 rebase、不强推；
- 不开新 PR；
- 本机只跑相关测试和 `pnpm health:check`、`pnpm secrets:check`；
- 完整测试与安全评审由统筹最后统一做；
- 每推一段，回统筹一句。

同目录相关笔记：
- `a-d16-assets-audit-1206.md`：12 类资产的总表，含证据行号；
- `a-ai-home-shape-proposal-1206.md`：首页第二版方案；第 9 节记了已批准的事项和 R 线定下的同步口径。

## 1. 已完成

- **⑦ 项目与目录（第一组）**：外部工具关联项目去掉自报确认（`user_confirmed`、`rebind_confirmed`）。错误码 `work.context.user_confirmation_required` 改名为 `actor_required`。项目回收改成一键，去掉确认与单机指纹比对，页面上的反向按钮就是撤销。
  - 分支 `claude/113-a1-projects-guidance`，工作树 `.claude/worktrees/113-a-assets-audit`。
- **⑤ 项目长期说明**：按用户 12-06 选的「AI 只能提议，你点一下才写入」做。
  - 助理、Agent、工作流只能用 `projects.guidance.propose@1` 提议，撤回用 `withdraw@1`；本人在项目说明页采用或忽略（`decide@1`，只有本人受众）。
  - MCP 只读。
  - 本人的保存、停用、恢复都一步生效，带撤销；`user_confirmed` 全删。
  - `revision` 留作同步冲突出口。
  - S-project-guidance 收紧，补了拒绝测试；受众不对的拒绝码是 `actions.forbidden`。
  - 分支 `claude/113-a1b-guidance`，工作树 `.claude/worktrees/113-a1b-guidance`。
- 两组的 PR 正文草稿在 A 线会话 scratchpad，写明了「由拒变放」「由放变拒」两张表和依据。并入公共分支后，用作 CONTRACT-CHANGES 的条目说明：
  - `/private/tmp/claude-501/s/385202889678/scratchpad/a1-pr-body.md`
  - `/private/tmp/claude-501/s/385202889678/scratchpad/a1b-pr-body.md`
- 是否已经推上 `batch/113-final`，见文末「推送状态」。

## 2. 首页三刀（用户已批，可直接开工）

方案页：https://claude.ai/artifact/4hrcWnVrkyVKiFLNJyQs13 。文字版见 `a-ai-home-shape-proposal-1206.md`。

**用户批准的四条（12-06 弹窗）**：
1. 保留自定义网页（做成一种块：「自定义页块」）；
2. 首页布局每人一份；
3. 改了直接生效，给撤销；
4. 撤销只退上一次，另有「恢复默认」。

**加两条（12-06 第二次弹窗），并同意开工**：
5. 把自己的排法分享给别人一键套用：先不做（以后要做，就做成「复制一份给我」）；
6. 自定义页块数量：不限（每块懒加载，在视口里才挂载）。

**形状**：只有一套引擎，首页就是每人一份块布局。块分四种：插件块、平台块、文字块、自定义页块。
- 自定义页块跑在 `srcdoc` iframe 里，在统一扩展进程中运行。宿主给它的桥只有三件事：读允许读的数据、调公开动作、订阅 refresh。高度锁去掉。
- 删整个 `horizontal/home` 包：版本、检查、对比、批准、采用这些都删，`home-pages.db` 的 6 张表也删。

**拆成 3 刀**（统筹已同意；每刀删旧和换新在同一次提交里，不留死代码）：
- **① 布局引擎与存储**
  - 项目库新表 `home_layouts`，列为 `actor_id`（主键）、`layout_json`、`previous_json`、`updated_at`；
  - 插件块、平台块、文字块；「调整」直接生效、撤销、恢复默认；
  - 首页那一处 `surface_corrections` 并进布局；
  - 6/4/3 截断改成每块的「显示几条」，并写明「还有 N 条」；
  - `OBSERVATION_COVERAGE_PLAN` 换成三条新登记：首页布局已更新（本人/助理）、已撤销、已恢复默认；
  - 同一刀里改设计 Skill、界面手册、插件开发 Skill。
- **② 自定义页块**
  - `home-pages-security` 测试改测这个块（C-10）；
  - 删 `horizontal/home` 及 `design-check.ts`、`contrast.ts`、`project-home-pages*.ts`、`home-page-merge.ts`、版本弹层、逐项批准对话框；
  - 删 `project-home.ts:487` 的 `homePages.sync()` 分支；
  - 蓝图采纳改成存一份布局。
- **③ 助理「帮我排一下 / 帮我做个看板」，加上随手记改用 S05 `capture.quick_entries`**
  - 12-06 查过 main 还没有 `quick_entries`，只有 spec 提到。它合入之前，③ 先等着。

**同步口径（R 线 12-06 核过，照 `surface_corrections` 的写法做）**：
- 走个人配置通道：`apps/local-host/src/personal-config-sync.ts` 的 `personalConfigRegistrations` → `projectPlatformSyncRegistration`，只在同一账号的设备之间走。
- `project-database-schema.ts` 加一条 `personalConfigJournal` 跟踪，键是 `json_array(project,'home_layouts',project)`；`PLATFORM_SYNC_COLLECTIONS` 加一行。
- owner 的 read 和 apply 只碰 `actor_id = 本人` 的那行，apply 整行覆盖；冲突走 `personalConfigReplica` 现成的出口（C-12）。
- 团队空间目前开不出来（`TEAM_SPACE_NOT_AVAILABLE`）。团队项目里「每人一行只到本人设备」要改通道，归 R 线；这边只声明范围。
- 测试补一条：同一个库里有两人的行时，只读出、只改动本人那行。

**评审截图**：统筹要在真实页面给用户过目。用 `MOLIS_WORK_SAVE_SCREENSHOTS=1` 生成几张，随推送一起报。

## 3. 12 类资产剩下的分组

⑤、⑦ 已完成；⑨ 首页见第 2 节。剩下的按原审计建议分组（详情和证据见 `a-d16-assets-audit-1206.md` 总表）：

1. **⑧ 模型与连接器**（统筹已同意开工，待做）
   - 保存时不再强制探活，保留显式的「测试」按钮；
   - 去掉 8 位密钥门槛；
   - 删供应商、删旧连接从两步改一步，加撤销；
   - 开工前先核 #2615 在 main 上改了什么，避免重复；
   - 密钥跟地址走，见第 4 节。
2. **⑥ 记忆 + ④ 角色 Character**
   - 记忆：去掉 7 个下拉的矩阵；单删、批量遗忘、清空的确认框改成撤销；删除可撤销；D-18 替换须本人认可，保留。
   - 角色：所选角色少一件工具时不再整轮失败，改为这一轮去掉这件工具（`horizontal/agent-host/src/run-start.ts:269`）；改默认角色 `defaults` 也要经过 `mayEdit`；停用不再内联二次确认；停用、启用、加/移成员、改默认补撤销。
3. **③ 提示词 + ① 判断规则 + ⑪ 知识库/会话/工作记录**
   - 提示词：导回去掉预览 → 确认两步（`preview_id`）；保存、恢复默认补撤销（`prompt_history` 已有记录）。
   - 判断规则：改动保存、删试跑样本补撤销；组件板样张「保留编辑/最新版本」旧文案和路由名 `functions.published` 是残留。
   - ⑪：工作记录保留期选少于 120 天时直接保存（BM-720）；三处会话保存与工作记录偏好去掉 `expected_revision`（见第 4 节）；补撤销。
4. **② 技能剩余 + ⑫ 插件剩余**：#2656、#2665、#2627 都合入之后再核再做。
   - 技能还缺：宽容解析（`packages/plugin-sdk/src/skill-frontmatter.ts`）、任意文件夹和软链导入、接 `asset:edit:skill`；导入预览两步留不留，看 #2656 合入后的形状。
   - 插件还缺：停用、卸载保留数据、默认数据来源的多余确认；停用/启用的撤销提示；`expected_installation` 连点冲突；预览 15 分钟过期。
5. **项目建/改名的撤销和改名 CAS**：
   - 改名的 `expected_display_name` 比对在 `packages/contracts/src/modules/projects.ts` 和 `apps/local-host/src/project-catalog.ts`；
   - 两个撤销都要一个能撑过整页重载的提示（参考长期说明页用 sessionStorage 带回执的写法）；
   - 原本等 P 线合入，并到公共分支后可以直接做。
   - 文件夹关联的 `user_confirmed`（`addWorkspaceProject`）和目录关联撤销归 P 线的两层目录模型。
   - 示例项目的确认随删 `regenerable_demo`（S19）那条线走。

## 4. 已定口径（统筹 12-06 裁定）

- **授权口径**：只有长期能力才写授权记录（`recordActionGrant`），例如 OS 授目录、安装或启用插件、加 MCP、开开关。纯内容保存（提示词、说明、规则、记忆、首页布局等）只按 `asset:edit` 核权放行，不落授权记录。
- **密钥跟地址走**：密钥绑定 `base_url.origin`，两个方向都守：
  - 换地址不能带走旧密钥；
  - 一把密钥不能发给别的地址。

  这条属于 C-02，保留，不按 §5.3 删除。⑧ 只去掉保存时强制探活和 8 位门槛，不动这个绑定。
- **单机 CAS**：本人在一台机器上的保存不比对版本或修订号（不做单机 CAS），只保留 C-12 的多端同步冲突出口。
  - 所以 ⑥ 的 `expected_version`、⑪ 的 `expected_revision`、改名的 `expected_display_name` 这类比对都删。
  - 同步合并用的 `revision` 和修订表留着，长期说明的 `revision` 就是这么处理的。
- **长期说明与 AI**：AI 写入长期指导性内容，一律变成提议，由本人点一下才写入（用户 12-06 原话「AI 只能提议，你点一下才写入（推荐）」）。这和 D-18「替换记忆须本人认可」是同一条线。
- **确认框**：除了 C-08 的永久删除（`delete_confirmed`）和卸载并删数据，其余确认都改成一步加撤销（D-16）。
- **AI 首页**：先提方案，已批，见第 2 节。

## 5. 环境提醒

- shell 默认的 node 是 24.14，要在 PATH 前加 `~/.nvm/versions/node/v24.15.0/bin`。
- `apps/sync-worker/projects.test.mjs` 本机缺 miniflare，跑不了，交给 CI。
- `goals-page-golden` 的 FSS-36 需要 `MOLIS_WORK_TEST_CHROME`，非 e2e 文件跑的时候 runner 不设这个变量，本机会失败，与改动无关。
- 首页金样记录用 `MOLIS_WORK_GOLDEN_RECORD=1`，并在测试文件头的历史注释里写清动了哪几条、各差多少字符。

## 推送状态

按统筹 12-06 的要求，只推到各自的分支，**没有**并进 `batch/113-final`，由核心线来并。

| 分支 | 最新提交 | 基于 | 内容 |
| --- | --- | --- | --- |
| `claude/113-a1-projects-guidance` | `11f86b21c06be4386a39fb4999383bb65eded2a8` | 较早的 main | ⑦ 绑定去自报确认、回收一键（两次提交） |
| `claude/113-a1b-guidance` | `330339cf28e013c7475170b8f9e3d1424754ffb9` | main `ea48f96147` | ⑤ 长期说明只能由 AI 提议（一次提交） |

两支都基于旧 main、各自独立，没有互相合过。共同改过的文件有：CONTRACT-CHANGES（两条新条目各插一处）、`modules/projects/README.md`、`docs/mcp*.md`，以及几份测试夹具（`mcp-context-actions`、`goals-absent-project`、`assistant-business-gateway`、`onboarding-goals-actions`）。并的时候大概率要解冲突。

**构建**：两支各自 `pnpm build` 通过，⑤ 在最后几处测试修改之前已经重建过；这几处只动了测试，所以不用再 build。并入公共分支后要重新 build。

**测试情况（本机逐个跑）**：

- **⑦（`113-a-assets-audit`）**
  - 已过 39 个：`a1-tests.txt` 中到 `security-invariants-project-storage` 为止的那些。
  - `mcp-resident-autostart` 失败过：夹具里还带着 `user_confirmed`，已修；`mcp.test.ts:458` 也顺手修了。这两个修完还**没重跑**。
  - **没跑**：`session-project-binding-router`、`sessions-workbench.e2e`、`sessions-workbench`、`system-search-authority`、`system-search-lifecycle`、`web`、`runtime-binding-error-codes`。
  - `apps/sync-worker/projects.test.mjs` 本机缺 miniflare，交给 CI。
- **⑤（`113-a1b-guidance`）**
  - 已过 23 个，见 `a1b-results.txt`；`project-guidance-actions` 修好拒绝码之后也过了。
  - 失败后已修、**没重跑**：
    - `project-guidance-characters`：`confirmed()` 改成 `writeNotes()`；
    - `memory-owner-routing`：变量重名；
    - `goals-actions`：MCP 只授 MCP 受众的说明动作，propose 断言 `actions.forbidden`；
    - `assistant-process-info.e2e`：提议结果的字段是 `proposal_id`；
    - `settings-viewport.e2e`：停用/恢复改成一键，检查撤销按钮；
    - `goals-page-golden`：四条说明页记录已重录，zh +75、en +77，测试文件里写了历史注释。它的 FSS-36 是环境问题。
  - 还没跑：`affected-tests.mjs` 列出的其他工作台浏览器 e2e（列表很长，因为 `scripts/settings.ts` 改了），以及 `pnpm health:check`、`pnpm secrets:check`。

上面这些文件都在 `/private/tmp/claude-501/s/385202889678/scratchpad/`：`a1-tests.txt`、`a1-results.txt`、`a1b-tests.txt`、`a1b-results.txt`，以及各测试的 `a1-log-*.txt`、`a1b-log-*.txt`。
