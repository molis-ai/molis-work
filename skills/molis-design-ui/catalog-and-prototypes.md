# 组件板 `/__ui/catalog` 与 `docs/design/` 原型规范

生产组件的唯一活文档是 **`/__ui/catalog`**；设计探路原型的唯一共享底盘是 **`docs/design/kit/`**。严禁再造第二套组件板或私自复制静态 CSS。

---

## 1. 维护生产组件板 `/__ui/catalog`（总览 + 11 章，一章一页 + 子路由）

1. **新增控件先上板，再进业务**：任何新 `mw-*` 原语、状态变体、反馈原语（如 `#platform-feedback`）或复杂交互件，必须先在 `packages/design-system/src/board/catalog*.ts`（或工作台经 `hostSections: [{ chapter, html }]` 按章归位的标本文件 `apps/workbench/src/board/*-specimens.ts`）补齐全状态标本（默认 / 悬停 / 聚焦 / 忙碌 / 禁用 / 错误 / 空态），严禁用 `.replace(...)` 正则字符串拼接强插 HTML。
2. **目录与章节纪律**：
   - 一章一页：`/__ui/catalog` 是总览，`?chapter=<id>` 打开一章，`?section=<id>` 打开标本所在的那一章。十一章的中文名与顺序保持稳定：设计语言、组装、图标与状态、控件、反馈与浮层、列表与条目、动效与机制、展示逻辑、模式、平台场景、外壳（受 `tests/design-language.test.ts` 保护）；`look-card` 标本保持紧邻 `typeface`（受 `tests/appearance-parts.test.ts` 保护）。
   - 标题不写死批次号，不留过期的「待共审」临时标签；所有标本文字走 `t()`，不得裸露未翻译 i18n 键或损坏快捷键。
   - 图标按钮用 `renderButton({ iconOnly: true, icon, label })`。`label` 是必填的动作名，用 `t.text()` 取当前语言的文字，由 SDK 写成可访问名。
   - 左侧目录、各章条数与总览卡片都从渲染结果读出，不手工维护链接和数字；目录顶部是 `[data-catalog-find]` 搜索框。
   - 每节标题下的用法条：类名从标本里读出，「何时用 / 别这样」登记在 `packages/design-system/src/board/catalog-usage.ts`，文字键是 `workbench.catalog-board.use.<节 id>-when` 与 `-avoid`。
   - 标本文件里读文字写完整键名（`say("workbench.catalog-board.<组>.<键>")`）；别起名叫 `t` 的短键助手，翻译门禁会逐条报错。
   - 组件板只在开发态存在（`BLIND-27`）：两包各自的 `src/board/` 编进 `dist-board/`，包的 `files` 不含它，安装包、桌面载荷与 npm 包都不带；宿主只在开发者模式下按需加载 `@molis-ai/molis-work-design-system/board` 与 `@molis-ai/molis-work-app-workbench/board`。标本要用产品部件时，设计系统的从包根取，工作台的从 `@molis-ai/molis-work-app-workbench/board-parts` 取（缺的在 `apps/workbench/src/board-parts.ts` 补一行）；产品代码不 import 任何 `board` 入口，部件和样式也不放进 `src/board/`。
3. **子板 iframe 必须穿透外观**：`/bar`、`/navigation`、`/conditions`、`/assistant` 等所有子板文档必须挂齐 `appearanceHead(appearance)`，确保在组件板切换 4 套皮肤、F1 字体、明暗或紧凑密度时全部子框同步刷新。
4. **改组件板必跑关联测试**：组件板约有 70+ 个耦合单测与 E2E（`tests/*board*.test.ts`、`tests/primitives.test.ts`、`tests/design-language.test.ts`、`tests/appearance-parts.test.ts`、`tests/work-line-specimens.test.ts`），改结构后用 `node scripts/affected-tests.mjs` 挑出并全部跑绿。

---

## 2. 在 `docs/design/` 画新原型与归档旧原型

### 目录结构（干净的 9 个现役目录 + `archive/`）
- **现役目录**只留 3 类：`kit/`（唯一构建工具与产物）、现行整屏基准（`screen-polish/`、`folio-baseline/`）、尚未落地的待实施原型。
- **已落地或被取代的原型**一律 `git mv` 移入 `docs/design/archive/<name>/`，不堆积在 `docs/design/` 根目录。

### 画新原型的 4 条硬规则
1. **唯一依赖 `../kit/`**：
   - 构建命令：`pnpm build && node docs/design/kit/build.mjs`（同时生成 `kit.css`、`kit.js`、`settings.css` 与 `dist/{arrival.css,workbench.css,settings.css,theme.js,sprite.js,foundation.js}`）。
   - 禁止新建第二套 `_catalog`、`component-board` 或跨原型互相引用兄弟目录样式；原型的额外微调样式只放在本目录内且只用语义 CSS 变量。
2. **只写参考，不冒充规范**：每个新原型目录放一份简短 `README.md`（标明对应批次、备选方案与用户已选方向），并在 `docs/design/README.md` 登记链接（约定，无门禁；漏登记会让原型找不到）。
3. **严禁新增 `.impeccable/` 入库文件**：评审截图放被忽略的 `.impeccable/qa/review/`；不新增评审组、不把旧目录内的 `design.json` 侧车文件挪成新组（归档前须经用户确认删除历史 sidecar 或保留原地）。原数量门禁 `impeccable-files.mjs` 已随 `113-2` 退役，规矩照旧、评审时看。
4. **归档必清全仓 Markdown 断链**：移动目录后立即批量更新所有非 `archive/` Markdown 对该目录的相对链接，并用 `git grep -n '<旧目录名>' -- '*.md' ':!**/archive/**'` 确认没有遗留引用（断链检查 `doc-links.mjs` 已随 `113-2` 删除）。
