# B2：INT-c 里与 #2626 相关的红项（1205）

#2626 新 head 00c1bb90f6 = 93987f5780 + merge origin/main 3b0f0a9688 + 假 DOM 修正。本机 Node 24.15、系统 Chrome，一次一个文件。

| 文件 | INT-c | #2626+main 本机 | 结论 |
|---|---|---|---|
| dialog-submit-rules.e2e | 红（actions.plugin_permission，页面起不来） | 6/6 | 不是 #2626，P 线权限 |
| git-edit-drafts.e2e | 红（Missing frame: coding） | 4/4 | 不是 #2626 |
| work-line-event-tab.e2e（MLN-06） | 红（Missing click target: [data-top-corner-toggle]） | 8/8 | 不是 #2626 |
| appearance-side-windows.e2e | 红（Missing frame: pages） | 3/3 | 不是 #2626 |
| lingguang-blank-discard | 红 | 修前 7 过 19 红，修后 26/26 | **是 #2626**：灵光 showSave 调 Element.toggleAttribute，用例假节点缺这个方法；补假节点，断言不动 |

另：language-switch-reload.e2e 本机 1 条红（Hidden click target: [data-layout-open]），在不带 #2626 的 main+#2625（62de45342b）上同样红，不是 #2626；不在 INT-c 名单里。
