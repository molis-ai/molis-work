# 设置页全系规范（全局 6 组 + 空间配置 + 插件设置）

Both plugin install reviews show a verified predecessor’s name and UUID beside an unchecked choice to copy its lasting permissions in this space. Keep the person’s choice through the same review and clear it when a fresh preview arrives.

> **决定 70 口径（随 `113-3`/`113-5`/`113-6` 落地并在 `113-6` 全文重写）**：① 设置收口为 `Device` / `Home` / `Project` 三层作用域，同页顶部切换「全局默认 / 当前空间覆盖」；`/capabilities` 双根已废除（第 113 批 U 线），每个平台页都在 `/settings/<id>`；② 全栈权限收敛至唯一「**权限与放行**」页，彻底删除发布者签名信任设置区与 `PLUGIN_TRUST_SETTINGS_STYLES`；③ **跨空间极简化与个人空间特例**：普通项目空间默认不跨空间，**个人空间（`personal`）的「空间配置」**下直接展示一目了然的「允许跨空间使用」开关 ＋ 允许使用的空间多选清单（统一落入 `UnifiedPermissionService`，取代原深藏助理设置页的逐项目 × 逐字段 `overview_grants` 矩阵）；④ **Skill 与 Character（角色）去版本改「谁能修改」**：技能与角色设置页彻底取消版本切换、发布新版本、历史版本与回退控件（永远只用最新版、保存即生效），改为提供直白的「谁能修改」权限配置项（归入 `UnifiedPermissionService`）。

全局设置（6 组：本机［界面与语言 · 运行与更新 · 诊断（含调用记录）］ / 个人［同步 · 记忆 · 工作记录］ / AI［模型 · 助理 · 角色 · 能力包（含提示词、全部能力、判断规则）］ / 工具与接入［服务连接（含网页搜索） · 外部 AI 工具（「在 Molis Work 里用它们」「让它们用 Molis Work」两段）］ / 权限［权限与放行（含本机目录）］ / 插件）与空间/项目设置（常规 / 文件夹［每目录只读或可读写开关］ / 项目说明 / 记忆 / 资料 / 插件 / 能力包 / 角色 / 权限与放行；个人空间额外提供「跨空间使用」开关与允许空间清单），在 **工作台设置覆盖层** 与 **独立 `/settings/*` 路由** 中保持 **100% 同构**。

---

## 1. 统一骨架（严禁再写旧版 30px / 960px / 50px 导航方言）

| 区域 | 唯一规范 | 禁用反例 |
| --- | --- | --- |
| **左列导航轨** | 固定 `228px`（独立设置页与项目设置页统一，不再 `248px` / `220px` 割裂）、`--nav-bg` 底、`1px solid var(--line)` 右分割线；全局设置顶部自带 **`[data-settings-nav-filter]` 侧栏实时过滤框**（自动隐藏空分组、`Escape` 清空，窄屏 `≤760px` 收起不干扰横向滚动条） | 50px 巨高旧行、`5px` 野生圆角、`inset 2px` 左侧竖条、无搜索让用户手动翻 20+ 页 |
| **导航项** | 标准高 `32px`、`var(--r-control, 8px)` 圆角、`13px`、固定 `16px` 图标位 + `10px` 间距；当前页用 `--accent-soft` + `500` 字重 + `--accent-strong` 图标着色；分组头 `11px / 500 / --muted` | 覆盖层与独立页两套不同选中样式 |
| **右列文档区** | 左缘固定 `max-width: 760px`（`--measure-form`）纵向流；如有来路先摆 `mw-return-bar` 往返条；页头为 **`24px / 600` 标题 + 最多一句直白引言（无重底线）**；卡片在深色模式下带 `1px` `--edge-highlight` 顶部高光；行内展开主体左齐 `var(--text-start, 44px)`，数值列一律 `tabular-nums` | `30px` 标题加粗横线、`960px` 居中导致跨页左右跳轴 |
| **桌面安全区** | 独立设置页（同时匹配 `html[data-native-desktop="true"]` 与 `body[data-native-desktop="true"]`）左侧安全区一律读 `var(--desktop-window-safe-inline-start, 88px)`（全屏态自动归 `0`） | `project-settings-page.ts` 硬编码 `padding-left: 84px` |

---

## 2. 唯一内容版式：P5 卡片行族（「节标题在外、下面一张卡、一行一件事」）

全部设置页（包括宿主与插件贡献的 `workbench.settings` 页面）必须使用 `@molis-ai/molis-work-plugin-sdk/ui` 的 P5 五件套：

1. **`renderSettingsSection`（`.mw-settings-section`）**：`15px / 600` 节标题放卡片外，紧跟一张 `--paper` 圆角卡片（`var(--r-card, 12px)` + `1px solid var(--line)` + 轻贴面投影），行间单根 `1px solid var(--line)` 分割。
2. **`renderSettingRow`（`.mw-setting-row`）**：最小高 `58px`，左文（`13px / 500` 名称 + `12px / --muted` 一句白话说明）右控（标准 `32px` `mw-switch` / `mw-select` / `mw-input` / `mw-btn` / `mw-toggle-group`）。
3. **`renderObjectRow`（`.mw-object-row`）**：管理模型、连接、角色、规则、目录、授权等列表对象；状态标遵守「常态退隐、仅待你/异常着色」。
4. **`mw-setting-fold`（就地折叠展开行）**：需要多字段编辑或展开 20+ 子项（如助理「N 处不提醒」）时，在原行下方自然展开，**不为了改两个字段弹全屏大窗**。
5. **`renderListToolbar` / `renderQuestionList`**：工具栏放搜索、筛选与唯一新建按钮，不嵌套第二层白卡。

### 严禁私改共享控件
- **禁止**把设置页输入框拉高成 `36px` 或叠加 `--lift-1` 阴影（统一 `var(--control-h, 32px)`，紧凑 `28px`）。
- **禁止**自造 `input.settings-switch` 或用 `var(--ink)` 当开关轨道底色（一律用共享 `.mw-switch`）。
- **禁止**在设置页（含账号/项目删除/判断规则）使用 `window.confirm` 或原生 `type="date|time"`（如工作记录日期筛选、助理安静时段）。
- **禁止**覆盖层与独立页漏打样式：工作台 CSS 必含 `INTERACTION_OPTION_STYLES`，独立 Settings CSS 必含 `KNOWLEDGE_PICKER_STYLES`（注：发布者签名信任设置区及 `PLUGIN_TRUST_SETTINGS_STYLES` 于 `113-5`/`113-6` 随运行期签名体系一并退役删除）。

---

## 3. 切页、保存反馈与插件接入契约

- **切页防闪与方向感**：设置左侧切页使用 **`250ms` 延迟显现的 `.mw-loading`**（本地读库快于 `250ms` 绝不闪动，按钮保存操作走 `molisBusy`）并轻触 `molisCraft.turn` 交代页面切换方向。
- **即时保存与失败回滚**：开关与选择型设置采用 `optimisticToggle`，保存失败当场弹回原值、恢复可点并在区块内原地标红报错（`role="alert"`），绝不静默吞错。
- **配置往返**：从缺模型/缺连接的工作面跳来设置页时，顶部展示 `mw-return-bar`；保存成功后派发 `molis-work:model-ready`（或对应 `dom-events.ts` 事件）并带用户原路返回、保留草稿。
- **插件设置页声明**：挂 `slot: "settings"` + `workbench.settings`，读自身数据用 `settings_data`、读路由参数用 `settings_address`、需运行时清单写 `settings_runtimes: true`（合同细则见 `skills/molis-plugin-dev/ui.md`）；数据源账号与业务列表留插件舞台，不塞进全局设置。

The personal space selects readable projects under Space permissions. The Host reads `space:cross` and `space:use:<id>` from the current Home again before sharing summaries or reusing history. Folder writes require an explicit project grant. Selecting the output in trusted local settings grants write access. Command trust does not change folder access. The current Node executor has no process filesystem sandbox and keeps command review.
