# BL-batch27-acceptance

分组：1. 待你验收

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-batch27-acceptance | 第 27 批的实物：① 项目选择页「搜索个人内容」带字入口与 ⌘K 照旧筛项目（原 BL-041，[定样](../visual-ui-experience/work-items/batch27-chooser-personal-search/spec.md)）；② 约 740px 窗口里侧栏浏览器的审批卡不再被助理浮层盖住（原 BL-102，[需求](../visual-ui-experience/work-items/batch27-browser-approval-narrow/spec.md)）；③ 全局搜索结果不在指针下跳动、换词不回填旧结果（原 BL-112），设置页 390 宽导航单行有边界（原 BL-958，[需求](../visual-ui-experience/work-items/batch27-platform-ui/spec.md)）；④ 共享问卷窄卡的状态签让到标题下（原 BL-138，[需求](../visual-ui-experience/work-items/batch27-question-narrow/spec.md)）；⑤ ~~设置页选签名终端声明包时看得到沙箱拒绝的原因~~（原 BL-910；2026-12-04 第 113 批 X-3 放开：装的包声明 `terminal:run` 与自带插件同一条，确认单单列“会在你电脑上运行程序”一行，没有拒绝可验，S-103）；⑥ 损包卸载与留下项的就地说明（BL-915 设置页选 A，[需求](../visual-ui-experience/work-items/batch27-sandbox-recovery/spec.md)）；⑦ 11-10 前接回的文案、表单、编辑器名称、Feed／Inbox 反馈、QA 恢复各片（[文案清点](../visual-ui-experience/copy-help-inventory.md)）。每项看中英文、深浅色、1440／1024／390 | [第 27 批](../post-anticorruption-roadmap/reference/batches/27.md#接续进展2026-11-11)、PR #2010 | 待你验收 | 工程与隔离实操证据随第 27 批 PR；本人看实物要等合入。⑥ 的 B27-UN-05 工程侧已补（2026-11-13，14／27 收口：1440 截图、只用键盘卸载与「知道了」、项目插件失败重试一路，`tests/plugin-uninstall-retained.e2e.test.ts`；键盘一路查出「知道了」后焦点掉到页面，已修为落到原位置的那一行） | 第 27 批 PR 合入 | 中 | 用户 |

2026-12-28 [第九轮复验](../../docs/qa/2026-12-28/ninth-pass.md)。共享问卷、审批与损包卸载已有实测。两款插件共享同一条规则时，卸载其中一个并选择删除数据，仍持有规则的插件可用，12 组界面均能看到保留原因。第 27 批其余界面见记录。

2026-12-29 [第十轮进度](../../docs/qa/2026-12-29/tenth-pass.md)（第 2 项）。复查项目搜索、插件重装和表单。中英文、深浅色、三档宽度逐组核对数据表、演示稿、时间轴、订阅、收件箱和提醒规则。文档查找栏不遮住标签，替换后重开能读到新正文。 检查器在 15 组窗口中按最后一次提交保存，非法程序名会被拒绝。待办两窗同时改动的 12 组均保留了冲突行和另一标题。一窗删除待办、另一窗继续编辑时，未捕获预期的 404。需确认删除与保存的先后顺序，检查未保存草稿和相邻待办。
