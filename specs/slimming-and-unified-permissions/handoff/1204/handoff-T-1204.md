# T 线交接 12-04
## 分支与头
- 进行中：PR #2621，分支 `t-line/113-t-seg-1204`，头 cef8d83f0a，整轮 47465249479 在跑。这条分支不要再推。
- 已入合并队列：#2497（darwin 用例进 CI），头 03e09bbdd4。
- 本机没有未推送的分支或未提交改动。下一段还没开分支，所以不需要草稿 PR。
- 工作树：
  - `t-clock-click`：#2621 的工作树。
  - `great-goldwasser-6b9015`：BLIND-10 旧分支，已随 #2499 合入。
  - `t-prof-base`：detached HEAD，比 origin/main 多 15 个提交，但都已推送，应当是 squash 前的旧提交。删之前先逐个对一遍内容在不在 main。
## 做完
- test-kit 点击加固（b33a028a59、09352d75e5）：点击前后核对落点，元素挪走就重测，至多 5 次，仍不对就报出那里实际是什么元素。
- BLIND-10：1024 触屏下「重新登录」是主按钮、≥44px（094d7e435c，`tests/fixtures/touch-targets.ts`）。
- #2475 M2 C-08（cef8d83f0a，`tests/feed-source-menu-refresh.e2e.test.ts`）：Feed 来源页上，
  - 连同本地历史删除：先弹确认，取消就不发 DELETE；
  - 保留历史：不弹确认，直接删并给提示（库里记 `retain_history`）；
  - 确认删除：按 `delete_local_history` 删。
  
  本机 4/4 绿。
- #2536 的后续已在 main，不用再加。
- `pnpm health:check` 过（merge-base c22473db），secrets 干净，没有 S- 用例改动。
## 没做完 / 下一段清单
1. BLIND-10 账号宿主那半边（账号页会话过期后的「重新登录」路径）。不改 `horizontal/account/src/upstream/`。
2. 金样 E2E T-02、T-03。
3. B47-K2 的就绪核对。
4. issue-home-locale：切换语言后侧框要原地重挂。
5. 删 `t-prof-base` 工作树：先确认它没有独有内容。
- 写法：各刀叠在一条新分支上，从合入 #2621 后的 main 开出；一段做完开一个 PR。
## QEA-107 本机超时的结论
- 本机 4 例 QEA-107、QEA-104/119 的个别用例卡在 120s 后被取消，同一份代码在 CI 的 Mac 片上是绿的。
- 结论：这是本机机器槽被别的会话的浏览器批占满、负载过高造成的，不是逻辑问题。
- 处理：不改断言、不放进隔离清单；以 CI Mac 片结果为准。
## Mac 片注意
- #2497 把只在 Mac 上跑的用例接进了 CI 的 Mac 两片。03e09bbdd4 只挪了用例的拦截位置，断言没动。
- 那五条 Mac 红的定位写在 `t-line-2497-p1-10-mac-1204.md`。
- 带 S- 编号的用例一旦在 Mac 片上变红，推送前先在 PR 正文单列并报统筹。
- 本机跑浏览器用例：
  - 取槽带 `MOLIS_WORK_SLOT_DIR=/tmp/molis-work-slots-2`；
  - 先 `nvm use 24.15`；
  - 每批至多 5 个文件，RSS 超 4 GB 就按 pid 杀。
