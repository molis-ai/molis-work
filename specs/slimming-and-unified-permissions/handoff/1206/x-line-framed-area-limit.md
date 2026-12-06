# X 线待办：框区去上限、只挂可见的（用户 12-05 裁决）

用户原话：框区上限「去掉上限，只挂可见的（推荐）」。

决定：单开一个小 PR，不放进 #2627。#2627 只管 X-3 权限，已经全量绿了；框区改动只在工作台浏览器端，和权限无关，放进去会让 #2627 要重新评审。时间：#2627 合入后，从最新的 origin/main 开新分支。

内容：
- `apps/workbench/src/browser/plugin-frame/framed-area.ts:13`：删 `FRAMED_AREA_LIMIT = 4`；删 :209 的 `if (areas.size >= FRAMED_AREA_LIMIT) return null;`，`open()` 不再返回 `null`。顶部注释里“four areas a page in all”和 `open` 注释里“when the page has its four already”一起改掉。
- 只挂可见的：只有插件页面上留出的位置在视口内（或在可滚动范围内与可见区相交）时，框区才建 DOM、跟随位置；离开可见区就卸下，回来再挂上。复用现有 `layout(box)` 的 `null` / 宽度判断（页面窄到放不下时已经会隐藏框区）。
- 调用方：`connection-need.ts`、`task-grants-area.ts`、`package-install.ts`、`surface-slot-parent.ts`、`parent.ts`、`board/platform-area-section.ts`。凡是处理 `open()` 返回 `null` 的分支（“页面框区已满”）连根删，死词条也删（三语 `common.framed-area.*` 里讲上限的那条，如果有的话）。
- 规格：`specs/slimming-and-unified-permissions/spec.md:918` 把它写成 91B 的资源参数，这条已被 12-05 裁决推翻，同 PR 改；`specs/proactive-assistant/task-grants-platform-area.md` §3 和 `specs/assistant-service-connections` §13.5 里讲“每页四个”的句子一起改。
- 测试：删只锁“第五个打不开”的断言；加一条“多个框区里只有可见的挂载、滚回来又挂上”的行为测试，并到框区现有的浏览器测试文件里，不另开文件。
- PR 正文单列「由拒变放」：页面里第五个及以后的框区以前打不开，现在可以打开，依据是用户 12-05 的裁决。
