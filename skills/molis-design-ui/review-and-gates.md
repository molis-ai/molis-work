# 自审五律、实看验收与防回归门禁手册

不要把视觉问题留到最后等用户挑刺。任何 UI 改动在提评审前，必须同时通过 **人工目视自审** 与 **轻量化自动化检查**。

> **防线前移与轻量验证原则（决定 70）**：① 色彩、暖色克制、对比度与组件秩序是**开发与构建期的工艺标准**，严禁做成运行期阻断用户保存草稿或应用自定义皮肤的硬门槛，也绝不在运行期启动无头 Chrome 考核用户主题（用户自定义只给纯数学非阻断可读性提示＋一键恢复默认）；② 样式、未定义 CSS 变量与 `window.confirm`/`alert`/`prompt` 优先靠**毫秒级静态 CSS/AST 检查**守住，浏览器 E2E 仅覆盖少数核心用户主路径（复用单个 Chrome 实例、零 `> 500ms` 硬编码 sleep），不再铺开重型多表面全站视觉 E2E。

---

## 1. 视觉秩序五律（每次改动逐条对照）

1. **一屏一主动作**：排除独立模态弹窗外，同一平面至多 1 个 `mw-btn--primary`；危险操作用 `mw-btn--danger`，次操作用纸面细边 `mw-btn--secondary`。
2. **平面与边界清晰**：桌面（`--page`）、连续纸面（`--paper`）、轻软面（`--surface-soft`）、浮层（`--popover` + 阴影）层次分明；不出现纸中套白卡、卡套卡、或输入框/次按钮退化成无边灰块。
3. **语义色克制不乱涂**：琥珀只属于「轮到你」；常态就绪保持中性退隐；状态芯片全为 `6px`（无 `999px` 胶囊）；静态状态不带旋转环。
4. **中 / 英 / 日同样舒展且零泄漏**：中文不挤压（`letter-spacing: 0`、`text-autospace: normal`、真 `400/500/600` 字重、行高 `1.58`），日语经 `:lang(ja)` 走系统日文字体栈无简中汉字混排；3 语种切换条（`简体中文 / English / 日本語`）在 `1440 / 1024 / 390` 不折行不溢出；数字对齐不抖动；无截断无提示的文字、无未翻译词键、无硬编码默认文案或二元 `zh`/`en` 分支、无异语言报错透传。
5. **键盘、触控与分屏全成立**：悬停操作有 `:focus-within` 与 `@media (hover: none)` 等价可达；触控与窄屏目标 ≥ `44px`；`600px` 二分屏窗格零横向溢出、正文有效列宽 ≥ `280px`、无非法双滚动条。

---

Memory history shows who performed each change. When a change was undone, show its original author and the undoing actor from the receipt, using the current locale and the plugin UUID where present.

## 2. 自动化门禁速查命令（决定 85 T0 / T1 纪律：编码期 T0 单包构建 + 单测，定稿前跑 1 次 T1）

> 提醒：仓库锁定 `Node 24.15.x` 与 `pnpm 11.9.0`；编码循环走 **T0**（单包 `pnpm --filter <包> run build` + 单文件 `node --test`，免全局槽）；PR 定稿前执行 1 次 **T1**（`pnpm build` + 受影响测试 + `pnpm health:check` + `pnpm boundary:check` + `pnpm secrets:check` + `pnpm dev:efficiency --hours 24`）；**本机不跑全量，且日常 UI PR 不挂 `full-suite`**（T2 `full-suite.yml` 仅夜间 `main`、阶段关口 `57`/`76`/`90` 与核心引擎换包在 CI 运行，见 `docs/system/PARALLEL-DEVELOPMENT.md` §5–§7）。另注：插件样式预算已在 `113-2` 随插件身份换成 UUID 前退役；`pnpm page-assets:check` 与首屏字节在 `113-2` GB（原 G2）降为想查时跑的按需工具；旧 `studio:replay` 已随 `113-5` 波 2 删旧 DSL（K 线）退役，改由 Isolated Test Sandbox 冒烟测试接替（决定 70／决定 74）；动作快照与中央版本表已在 `113-2` GA（`#2392`）退役；只许变小的数字门禁、公开 API 快照与合并驱动随 `113-2` 退役，`pnpm health:check` 只剩守安全底线与真实损毁的护栏（`tooling/gates/README.md`），DOM 事件登记、`.impeccable/` 不新增入库图等规矩改由本手册与评审把关。

### A. 护栏、设计系统与样式回归（必跑）
```bash
pnpm health:check
pnpm boundary:check
node scripts/run-tests.mjs \
  tests/soft-workbench-refinement.test.ts \
  tests/ui-baseline.test.ts \
  tests/ui-resources.test.ts \
  tests/ui-baseline-release.test.ts \
  tests/coss-control-language.test.ts \
  tests/scrollbars-hidden.test.ts \
  --jobs 1
```

### B. 文案、体积与视觉回归（按改动面必跑）
```bash
# 文案与三语（含 locales/scene/ 与全声明语种零缺键）
node scripts/gates/translations.mjs --missing
node scripts/audit-ui-copy.mjs --strict

# 静态资源体积与首屏字节（按需工具，想查时跑；对照 tooling/gates/page-asset-budgets.json 的参考值，113-2 G2 起不卡 CI；调高上限或把资源移出路由在 PR 里写明原因、评审时看）
pnpm page-assets:check
node scripts/gates/first-screen.mjs --base origin/main

# 共享样式 / 壳层 / 皮肤变化时的视觉对比
pnpm visual:compare
```

### C. 交互、组件板与插件创作台回归（按改动面挑选）
```bash
# 挑受影响测试
node scripts/affected-tests.mjs

# 触控、防闪与失败回滚
node scripts/run-tests.mjs \
  tests/touch-targets.e2e.test.ts \
  tests/busy-feedback.e2e.test.ts \
  tests/save-failure.e2e.test.ts \
  --jobs 1

# 旧 380 条回放门禁（studio:replay）已随 113-5 波 2 删旧 DSL 退役，改由 Isolated Test Sandbox 冒烟测试接替（决定 70 / 决定 74）
```

---

## 3. 五层机械防回归底线（与本 Skill 双保险）

1. **静态精细度与全插件 CSS 覆盖**（`tests/soft-workbench-refinement.test.ts`）：扫描全量内置插件样式（含 JS 内嵌样式块与独立导出 HTML）及 `IM_STYLES`，按规范化 CSS 规则拦截越阶圆角、违禁上浮、非标曲线/字阶、滚动条样式与插件视口布局 `@media`。
2. **零未定义 CSS 变量守卫**：核对所有产出 CSS 束中 `var(--*)` 均有真实定义，杜绝拼写错与幽灵变量。
3. **独立壳完整度守卫**：校验所有独立 HTML 壳（Workbench、Settings、IM、Plugin Document、Side View、Home Plugin、Catalog 子 iframe）均带 `appearanceHead()` 与必需共享脚本。
4. **原生阻塞弹窗零新增守卫**：静态检查拦住新增 `window.confirm`/`alert`/`prompt` 与硬编码中文过滤；`.mw-select` 与统一日期控件选型由本 Skill 开发规范与人工自审把关，不靠机械棘轮门禁卡死业务交付。
5. **精简核心主路径浏览器回归**（`visual-order.e2e` / `busy-feedback.e2e` / `save-failure.e2e`）：仅守核心用户主旅程，同夹具复用单 Chrome 实例，就绪后确定性测量 `600px` 分屏零横向溢出、`250ms` 零瞬闪与断网失败自动回滚（绝不用 `> 500ms` 硬编码 sleep，也不在运行期起无头浏览器考核自定义皮肤）。

---

## 4. 隔离环境实看清单（绝不碰真实 `~/.molis-work`）

用独立 `MOLIS_WORK_HOME` 或 `pnpm dev` 启动预览，对照以下矩阵逐格看一眼：
- **主题**：4 套皮肤（重点默认 `A 净透云光`、及 `B`/`C`/`Folio`）× **浅色 + 深色**
- **语言**：**简体中文**（核对 Sans + 思源黑体三字重与 `text-autospace`）+ **English**（核对美式 Sentence case、自然缩略、无硬编码中文）+ **日本語**（核对 `:lang(ja)` 系统日文字形、温和 `です・ます`、三项语言切换条在 `1440 / 1024 / 390` 无折行溢出、原地切换 `zh → en → ja → zh` 无旧语言残留）
- **视口**：`1440px` 全宽 + `680px` 二分屏/开侧栏 + `390px` 手机窄屏
- **状态**：空态 / 加载（快于 `250ms` 不闪、慢于 `250ms` 有反馈） / 成功 / 失败保草稿 / 取消 / 键盘 Tab & `Escape` 焦点回归
