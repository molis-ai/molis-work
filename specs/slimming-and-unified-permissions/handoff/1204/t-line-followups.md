
## 12-03 统筹交代（BLIND-10 触屏 44px）
- 过期态「重新登录」按钮在触屏下 44px 目前只是按 CSS 优先级推断，没有用例实测。不为它再推 #2511。
- 下一个碰账号菜单或 touch-targets 的 T 线 PR 里，给 tests/fixtures/touch-targets.ts 加一段过期态实测：复用同一个 Chrome 实例，不新开文件。
- 第 8 组 integration/113-fs-batch-8b（run 47070936592）绿了，按 #2499 → #2511 入队；在这之前两个分支都不再推。

## 12-03 coding-batch33-reconcile 在 #2497 Product subset (4/6) 两次全红（与 #2497 无关）
- head ea72371bef，run 47071086951 job 144156657025：`expected frozen_model fixture-model when model_selection omitted, got ["drifted-default-model","fixture-model"]`（tests/coding-batch33-reconcile.test.ts:285）。
- #2497 只改 run-tests 的 --with-macos-cases、test-kit 报错措辞与文档，不碰 coding/agent-host；本机同文件连跑两次全绿；同一时段别的 PR 的 4/6 都绿。
- 嫌疑：重试窗口里多出的第一条请求用了提供方默认模型——可能是父运行收尾的后台请求（命名/记忆等）在负载下落进 `providerRequests.slice(reqBefore)`，也可能是子任务重试首轮没用冻结模型（那就是产品缺陷）。待查，未动。
- 处理：只重跑了失败作业（未改代码、未进隔离名单）。
- **结论（12-03，PR #2541）：不是产品缺陷。** 子任务重试走 `parentAttempt.frozen_model` + `history: "session"`（prologue-node-port.ts ~489-498），首轮就用冻结模型。多出来的那条是 Home 知识整理（knowledge-actions.ts `knowledgeModelWriter`，KICK_DELAY_MS 2000）给运行工作记录写卡片，按设计用 Home 默认模型，慢机上落进了测量窗口；卡片会引用子任务原文，所以只按任务文本区分不够。#2541 只改测试的归属判断：任务文本 + 子代理角色（system 含 coding-reader），断言不变。本机临时加 3s 等待复现后通过；only_files run 47110786590 5/5 绿。不转 A 线。

## #2486 shard 15 flake: issue-home-locale focus handoff (assigned 12-03, after VUX-05)
- Headless Chrome on CI sometimes loses the focus handoff in issue-home-locale. The failure output already carries topFocus, visibility, activation and frames. Root cause not found yet.
- Occurrence: 1 red in 38 failed full-suite runs looked at — run 47035002618 (#2486 head f20ec76127), red on attempt and retry, both at test line 27 (second `composerFocused`, after `v.go(/projects/<id>/?desktop=1)` + glyph click). Later heads of #2486 passed 3×. Main commits between red and green don't touch focus.
- Dump at failure: top `activeElement` = the side iframe (`/projects/personal/side/issues/capture`, `data-loaded`); owner (side frame doc) `hasFocus()=false`, activeElement = body (it never focused the plugin frame); child `hasFocus()=false`, activeElement = body. The last poll once saw "Missing frame: issues"; one `actions.cancelled` request failure in the same window.
- Reading: top did move focus to the side frame, but the owner doc reports no focus while the top's active element is that frame — consistent with the top window having lost system focus (then `pageNavigation.focus` returns early on `!document.hasFocus()` and nothing re-tries), or with the frame being swapped after the handoff. The old dump can't tell these apart; #2486's added `topFocus`/visibility/activation fields can.
- This test does not use the shared Chrome (each test starts its own), so another test stealing focus is ruled out. Precedent if (a) is confirmed: todo-composer-source and touch-targets set `Emulation.setFocusEmulationEnabled` ("the page acts as the focused window").
- Local: after rebuilding (the worktree dist was older than its last main merge, which made all 3 tests fail with `actions.unavailable`), 3/3 runs green; with `MOLIS_WORK_TEST_CPU_THROTTLE=4` another 3/3 green. Not reproduced.
- Next (coordinator 12-03): wait for #2486's diagnostics to land with #2537 and read the next occurrence. If `topFocus=false` → window lost focus (fixture readiness; candidate fix = focus emulation in `issueView`, per the precedent above). If the plugin frame is swapped after the handoff → product behavior, hand to U line and tell the coordinator.

- **Ruling (coordinator 12-03, after the #2486 diagnostics):** product defect, owned by workbench, handed to the U line.
  - Mechanism: focus is handed into the child frame, then the child frame reloads. The second handoff is blocked by the `document.hasFocus()` gate in `pageNavigation.focus`.
  - U-line fix: change the gate to "this side-panel frame is still the top window's focus target", and find out why the child frame reloads after opening. No retries, no waits.
  - Diagnosis fields to read on a recurrence: `topFocus`, visibility, activation, frames (per frame: URL, `data-loaded`, `hasFocus()`, `activeElement`). Repro: `node scripts/run-tests.mjs tests/issue-home-locale.e2e.test.ts` after a fresh build; it did not reproduce locally (3/3 plain, 3/3 at `MOLIS_WORK_TEST_CPU_THROTTLE=4`), so rely on the CI dump.
  - T-line carry: add a per-frame mount/ready count to that diagnosis (it shows a reload directly). It goes in the page.click hardening PR (after #2497 and #2552).

## VUX-05 QEA-171 1280 truncation-tip flake — root cause (12-03)

Failing check: `1280 组件板: span.settings-state "需重新授权…" shows no tooltip` (3 of ~40 failed full-suite runs, always this item).

- Local probe (CPU throttle 4×, catalog only, per item: pointer move → `.craft-tip[data-shown]` latency):
  - Every item: 40–530ms.
  - `span.settings-state` (GitHub reauth row): **877–974ms** in 5 of 5 runs. The fixture looks at 800ms.
- Not the cause: the state rings (same result with reduced motion), the tip code path (one pointerover, no hide in between), or the timer (it fires on time to ~+90ms).
- Long Animation Frame entries in that window are 100–230ms each, back to back.
  - Their scripts are `/__ui/catalog/conditions?…` (plus the nested `?part=rows` frame) and `/__ui/catalog/assistant?…` booting: `Response.text.then`, the `molis-work-composer.js` onload, ResizeObserver.
  - Both are `loading="lazy"` same-origin specimen iframes next to the connections section. Scrolling the reauth row into view starts their load, so they boot on the shared main thread during the hover window. The tip timer and its rAF land after 800ms.
- A real user still gets the tip, just later while those frames boot. So this is a fixture readiness gap (the surface is not steady yet), not a product defect.
- Fix (`tests/fixtures/truncation-tip.ts`): after `readyState === 'complete'`, load every lazy frame (nested ones too) and wait until every frame has committed its URL and is `complete`. Then comes the existing 1500ms settle.
  - No new pause, and the assertion and the 800ms are unchanged.
  - Probe with the fix: the catalog's 7 frames load in about 3s under 4× throttle, and the reauth row shows in 122ms.
- All 3 red runs (47044662298, 47058627334, 47072635550) failed on shard `Full suite (53/60)` on the same item, which fits a deterministic slow-load window rather than random noise.
- **Candidate, not done (coordinator 12-03):** nothing measures tip latency on user pages while plugin `srcdoc` frames or side frames are booting. If wanted, add it to the touch-targets/plugin-frame browser file that already opens a plugin: rest on a cut name right after opening a plugin, and check the tip is up within the same 800ms. Only worth it if a real page shows the delay; the catalog fix does not cover it.

## RAC-105-A-07 「idle Host owns its Home」 snapshot race (assigned 12-03, before issue-home-locale)

- Cause (N's finding, confirmed by reading the code): Host construction registers system.placement, which calls `search.markRegistration`. That schedules an 800ms unref'd timer (`SearchService.scheduleRefresh`). When it fires, `refreshKnown` calls `index.sources()`, a WAL read that touches search.db-shm bytes and mtime. On a slow CI machine this lands between the `original` snapshot and the comparison. The refused steps write nothing.
- Public wait point: none. Neither `SearchService` nor `SearchHost` nor `MolisWorkLocalHost` exposes "pending refresh settled". `SearchHost.service` is public, but its refresh timer and promise are private.
- **Evaluation of N's product option** ("with no known sources in the index, refreshKnown should not open search.db"):
  - The index is already opened eagerly in `createSearchHost`, so the option would really mean "skip the `sources()` read".
  - To know the index is empty without reading it, SearchService would have to keep an in-memory count of the index, a second copy of a fact the index owns.
  - The gain is one cheap read per registration burst, and only on an empty Home.
  - It does not fix the test class: any Home that has indexed sources still refreshes for real.
  - **Recommendation: not worth doing.** The read is not a business write. The right fix is for the test to settle the Host's deferred work before taking the snapshot.
  - If eagerness matters later, the cleaner product question is whether `openTextSearchIndex` should be lazy. That is search's decision, not part of this race.
- **Other windows (③):**
  - Same file: the late-Home test (host has no Home, so there is no search host and no live Host on that Home); the "early lease" test (no Host survives construction, and it uses `homeBusinessTree`); RAC-105-A-08/A-14 (no snapshots); the `offline` snapshot in test 1 (taken after `first.close()`, which clears the timer and waits for inflight work). None has the window.
  - `security-invariants-home-storage-owner.test.ts`: only owner-lock primitives and peer processes, and the lock bytes are excluded from the tree. No background writer, so no window.
- **Fix (12-03): PR #2543, test only.**
  - Approach: mock `setTimeout` during construction; the probe found only the 800ms search timer is armed. Then `runAll()`, `reset()`, and one `setImmediate` drain before the snapshot.
  - Reproduced with an injected 1s gap: red before, green after.
  - CI: PR checks green; only_files run 47123600696 green. Reported to the coordinator.
  - Reviewer Low (not acted on): if Host startup ever arms more `setTimeout`s, `runAll()` fires them early. Revisit the test then.

## AUT-06 AUT-08 (automation-recommendations-assistant.e2e) — cause (12-03)
- Runs: 47129639764 shard 60/60 (first + retry red), plus two earlier full-suite runs; same shape all three times: assistant dialog never opens, `[data-automation-progress]`/`[data-automation-error]` empty, suggestion never appears.
- Cause: **the click never reaches the button.** `page.click` (test-kit page.ts:51-74) scrolls the element into view, measures its centre in one evaluate, then sends separate CDP mousePressed/Released. Probe (only_files 47139631488 attempt 1, reproduced) recorded the `[data-assistant-automation]` button at y=716 → 602 (after scrollIntoView) → 653 (final): something above it in `.info-details-body` grew ~51px after the measurement. The press landed at y=616 on `[data-assistant-work-title]`. So the loader's document click handler never ran: `molisWorkOpenAutomation` undefined, no aria-busy, no load error, dialog closed. The suggestions API was **never called** — not "returned empty", not "page did not repaint".
- Empty progress/error does not mean the dialog was open: the dump shows `dialogOpen:false`.
- Not leftover state: in 60/60 it ran last, after im-follow-copy.e2e, with nothing else running; each file has its own Home. Load stretches the details pane's late repaint into the window between measurement and press. Locally (3/3 + 2 more) everything is painted by the time details opens, and the only movement is the scrollIntoView itself.
- Not #2526: two of the three reds predate it; the chain has no workflow audience and no irreversible effect.
- Late part (probes 47150309384 / 47150321288 / 47151718350 / 47151729439): the start list (160.5px), title, meta and permission summary are already painted when details open. The shift comes when the work's `[data-assistant-work-state]` changes from running to completed (button y 716 → 767). The earlier guess that the start list arrives late was wrong.
- Fix: PR #2552 (531a13865f) waits for `state === 'completed'` and the entry to be visible before clicking. Passed locally 2/2. Waiting for the coordinator's only_files ×3.
- Product oddity for the owner (unchanged): a current work's details still show the stale start list, and its 「继续最近的工作」 row labels the completed work 「进行中」 (`assistant-head.ts` `paintEmpty`).
- Generic hardening of `page.click` (check `elementFromPoint` is the target or a descendant, re-measure, capped retries, error names the actual element; never `element.click()`): approved by the coordinator 12-03 as its own PR after #2497 and #2552.
- Probe branches t-line/probe-aut06-1..5 and the t-aut06 worktree are deleted.

## #2497 Mac 2/2: signed-surface-slots IUI-07 fails on CI (12-03, head 3da08cfcef)
- Failed 3 of 4 CI attempts at 3da08cfcef. That counts the run-tests retry and one rerun of the failed jobs. It passed once at 6b5c171ada (115.6s). The test code is the same.
- Always the same spot: line 135, `press(pick("更多操作"))`, where `Input.dispatchMouseEvent` hits the CDP 15s timeout. In that window the test process's event loop was busy 15.3s, 18.3s and 24.7s respectively, idle only 5–65ms, with 13–20s of Node CPU. On the retry, IUI-02 then failed because of the leftover state (missing title, or ECONNRESET).
- Local: passes, with IUI-07 in 24s. But a `--cpu-prof` run shows the test process (which runs the in-process Host) is about 100% busy for the whole run: 24476 busy samples out of 27127. CI Macs are roughly 3x slower, so the event loop gets blocked for long stretches.
- Where the CPU goes, by inclusive samples. Discovery or authority re-checks run again on every request or read:
  - `ActionService.availability`/`discover`/`inspect` → `discoveredActionViews` → `capability-registry.availability` → `inDirectoryPass` (≈5k)
  - `local-host-availability.resolve`/`directory`/`all` (≈3k)
  - `assert_authority_current` (≈2.2k), whose main callers are surface-slot reads: `surface-slot-controls.current`, `surface-read-sample`, `surface-home-directory.sample/assertCurrent`, `surface-project-read.assertCurrent`, and `plugin-action-delegation` via `action-settlement.assertAuthority`
  - `plainRow`/`get`/`all` in sqlite-connection (≈2.8k self), `lstat`/`realpathSync` (≈2.3k self, via `partition-plugin-host.canonical` → `existingPartitionPluginHost`)
- Changes on this path between 770484893d (green) and HEAD: #2513 (W1-e, every call carries principal), #2537 (kernel fixes), #2501.
- Profile: /private/tmp/claude-501/-Users-yijunwang-code-goalboard--claude-worktrees-great-goldwasser-6b9015/69e22005-6228-4671-b76b-3ee6f642a5eb/scratchpad/prof/CPU.20261203.102310.55341.0.001.cpuprofile (scratch, may be cleaned up)

## B47-K2 (plugin-uninstall-retained.e2e) intermittent failure, queued next (coordinator 12-03)
- Seen twice: on #2497 the first attempt failed and the retry passed. The failure is `notes.list is offered` (tests/fixtures/home-sandbox.ts:38, via install-sheet.ts:40 → plugin-uninstall-retained.e2e.test.ts:250).
- Next step: check the ready condition. Find out whether, when the test reads notes.list, the installed signed package's actions have already entered the directory.

## #2497 IUI-07 CPU 画像结论（12-03）

本机 signed-surface-slots 单文件、隔离 Home、取槽、只 CPU 画像（--cpu-prof），基线 770484893d（最后绿）与头 3da08cfcef 交替各两次：

| 次 | 墙钟 | 忙 | inspectActions | capability-registry availability | local-host-availability.resolve | assert_authority_current | partition canonical | IUI-07 用时 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 基线-1 | 41.1s | 38.6s | 6.26 | 9.44 | 6.16 | 3.38 | 3.49 | 29.9s |
| 基线-2 | 34.0s | 31.6s | 4.65 | 7.33 | 4.76 | 2.71 | 2.96 | 24.3s |
| 头-1 | 34.2s | 32.1s | 4.56 | 7.12 | 4.56 | 3.39 | 3.05 | — |
| 头-2 | 37.6s | 35.1s | 5.18 | 7.91 | 5.40 | 3.28 | 2.94 | 26.5s |

结论：**不是回归**。基线均值忙 35.1s、头 33.6s，热点结构一致——「每次请求、每次读表面槽都重算动作可用性」（inspectActions → capability-registry availability → local-host-availability.resolve，约占忙时 20–25%）在 770484893d 就已存在，#2501/#2537/#2513 都没带来它，不必二分。IUI-07 在 CI macOS 上红是这一既有热点加慢机：Host 与测试同进程，事件循环被占满时 CDP Input.dispatchMouseEvent 等不到 15s。建议当作既有性能债派给可用性/动作目录的主人：按（项目、调用方权限、目录版本）缓存可用性结果，失效走现有 invalidate，而不是每次读表面槽全量重算。画像文件在会话 scratchpad（prof-base-1/2、prof-head-1/2）。

## Two flakes assigned 12-03 (after the #2553 mapping PR)
- `tests/agent-budget-prologue.test.ts` duration case: run 47217721069 (#2550 Product subset 1/6), red twice in the job, `requests 0≠1`, 438 ms. It is real-clock dependent. Fix: a fake clock, or align the budget start to a fixed point. Keep both assertions (first request goes out; an exhausted budget sends no more). Do not raise the 100 ms.
- `tests/pages-assistant-surfaces.e2e.test.ts` PAS-01/02/06/07 retract (test ~L336–339): run 47218200460, shard 33/60, red twice. The retract handler never ran:
  - `set(false); expand.focus()` would leave focus on expand.
  - The failures show focus on retract (left there by the earlier expand handler) or on body.
  - The click came right after the viewport change from phone width back to 1440, so the coordinates were stale.
  - Fix: the page.click hardening PR (`elementFromPoint` check plus re-measure). Add PAS to that PR's verification list. Not a product defect; the coordinator was told on 12-03.

## 12-03 点击加固（分支 t-line/113-click-hardening，未推，等 #2497 合入后开 PR）
- issue-home-locale 的侧栏 iframe 计数（一次通过的运行里）：plugin:issues/capture 挂载 3 / load 3 / 就绪 1；plugin:shelf/side 挂载 6 / load 2 / 就绪 0。侧栏视图被反复重挂，是 composerFocused 偶发失败的嫌疑点，待查谁触发重挂。
