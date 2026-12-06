# 113 P1 合并分支修红（p1fx，负责人 Codex）

三处已改，构建和 health 通过。S-47 的首次收尾原本就成功，第 384 行红在重复关闭。首页预览和页面授权共 7 个进程内用例通过。三个测试文件的完整 HTTP、浏览器结果仍待统筹本机复跑。额外跑的测试类型门禁发现 rules-sdk 已合入用例的 6 条错误，详见末节。

工作树 `113-p1-all`，分支 `p1/113-p1-all-1205`，HEAD `a3d29e588f`。只有下述三个仓库文件有未提交修改。

## 根因与改动

| 项目 | 根因 | 改动位置与行为 |
| --- | --- | --- |
| S-47 关闭收尾 | 统筹日志停在 `tests/security-invariants-plugin-pages.test.ts:384`。第 379 行的首次关闭、取消普通请求、写入一次均已通过。首次关闭后页面记录已经回收，`6fc5d7c5e7` 引入的分支却把所有带 `closing` 的无记录请求都判为 403。 | `apps/local-host/src/plugin-page-authority.ts:209`。找不到页面时，带收尾的请求仍须通过当前传输认证，然后只确认「已关闭」，不会执行请求里的动作。活页从第 218 行核对签发者，第 231 行起核对原插件自己的动作、现有权限和作用域，并在写入前复核。 |
| 分屏切语言 | 合并提交 `04beb61d6e` 在单独的锁定用例里适配了确认框。失败的是更早就有的分屏用例，日志停在第一次点击布局按钮，尚未请求切语言。该用例没有设窗口宽度；工作台在宽度 ≤760px 且标签栏显示时隐藏此按钮（`apps/workbench/src/styles/top-strip.ts:185`、第 219 行）。P1 没改这条样式或浏览器尺寸夹具。原日志没有记录实际窗口宽度。 | `tests/language-switch-reload.e2e.test.ts:295`。进入深链前用现有夹具设为 1440 × 960。随后仍实际点击布局按钮和「向右分屏」，保留只问一次、取消保留输入、日语重载后恢复地址、分屏和草稿的检查。此项待真实浏览器验证。 |
| health 包内导入 | 首页预览测试直接导入宿主私有的 `dist/home-pages-actions.js`，导致该文件的包内导入由 0 增至 1。 | `tests/home-pages-service.test.ts:11`、第 172 行和第 200 行。改走公开的 `MolisWorkLocalHost.actionClient`，实际调用宿主登记的预览动作，草稿由公开的 `HomePagesStore` 准备。夹具把临时 Home 解析为真实路径，让 macOS 临时目录别名和宿主指向同一份页面登记。该文件的包内导入回到 0，宿主公开出口数量未增加。 |

## 验证

Node `v24.15.0`，pnpm `11.9.0`。现有 S- 断言、测试等待和隔离名单均无改动。

| 实际执行 | 结果 |
| --- | --- |
| `pnpm build` | 退出 0。PTY 打包输出 4 条 xterm 默认导出告警。 |
| `pnpm health:check --base origin/main`、`git diff --check` | 均通过。health 实际比较的合并基点为 `a06098e7`。 |
| 按文件串行用 `node scripts/run-tests.mjs` 运行下列三个整文件 | 均在 `scripts/ci-linux-probe/run.mjs:26` 为测试环境申请回环端口时返回 `listen EPERM 127.0.0.1`，尚未进入测试正文或启动浏览器。 |
| 页面授权文件中的 ASR-07、B12、RAC-2442、F-hc2-08；首页服务文件中的会话登出/到期、本人预览取消、采用时选择变更 | 通过机器槽，在独立测试 Home 用 `node --import tsx --test --test-concurrency=1 --test-name-pattern=…` 每次运行一个文件。分别为 4/4 和 3/3，均无跳过。 |
| 进程内直接调用生产的 `WebSessions`、`PluginPageAuthority.finish` 与写入前检查 | 浏览器会话和受信本机调用各自首次收尾、重复关闭，共记录两次首次写入。普通在途工作被取消，活页的跨会话关闭、外插件动作、缺少写权限和已登出会话被拒。安装授权被收回后的旧页重试只返回确认，写入数不增加。此验证未经过 HTTP。 |

统筹本机可按下面的顺序逐个复跑。

```sh
node scripts/run-tests.mjs tests/security-invariants-plugin-pages.test.ts
node scripts/run-tests.mjs tests/language-switch-reload.e2e.test.ts
node scripts/run-tests.mjs tests/home-pages-service.test.ts
```

## 另外发现的分支红项

`pnpm typecheck:tests:check --base origin/main` 退出 1，门禁只报 `tests/plugin-authoring.test.ts` 的诊断由 0 增至 6。该用例来自已合入的 rules-sdk 改动。`tests/plugin-authoring.test.ts:44` 对空数组的断言使 TypeScript 将后续的 `checked` 收窄为 `never[]`。第 46 行报 TS2345，第 49、52、53、63、65 行报 TS2339。本轮按指定三项修复，该用例留给统筹处理。
