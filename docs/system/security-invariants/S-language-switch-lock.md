# S-language-switch-lock

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-language-switch-lock | 切语言（第 93 条，整页在原处重新加载）先让每个打开的视图（页面、分屏、插件框架）保存草稿，再核对还有没有没保存的输入，有就问一次（总规范 §5.9 口径（十四））。这一段页面锁住：上锁那一刻 `body` 下已有的每一块（账号浮层、账号提示与切换通知除外）都设 `inert`，不接收点击、焦点与输入（账号入口页 `data-account-entry` 不上锁；上锁之后才加进 `body` 的节点不在锁内）。锁住期间，节点的所有者中途清掉自己根节点的 `inert`，平台立即重新锁住，并记下所有者最后设的值。只有作出决定（不用问时直接继续）才解锁，每个节点交还所有者最后设的值、不是上锁那一刻的值；放弃就停在原语言；继续时先解锁，再保存偏好并在原处重新加载，这一小段里打的字不存草稿。页面在这期间作废时一直锁着，不解锁。 | `apps/workbench/src/browser/account-transition.ts`、`apps/workbench/src/browser/language-entry.ts` | `tests/security-invariants-language-switch-lock.e2e.test.ts`「S-language-switch-lock while a language switch saves drafts the page refuses clicks and typing」 | |
