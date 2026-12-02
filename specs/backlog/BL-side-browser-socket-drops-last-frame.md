# BL-side-browser-socket-drops-last-frame

分组：3. 助理、记忆与动态交互

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-side-browser-socket-drops-last-frame | 侧栏浏览器的帧通道（`apps/local-host/src/browser/browser-socket.ts`）在已有两帧未写出（`inFlight > 1`）时直接丢掉新帧，不留着等通道空出再发。宿主收到 Chrome 的每一帧就先回 `Page.screencastFrameAck`（`browser-page.ts` 的 `Page.screencastFrame` 处理，回 ack 在交给各监听之前），所以被丢的帧对 Chrome 来说已经送达；而 Chrome 的 screencast 只在画面变化时出帧，静止页不会再出。被丢的若恰好是画面静止前的最后一帧（例如视图尺寸刚变、页面刚加载完），前端就一直停在上一帧，直到页面再动。只在连接慢、写缓冲积压时出现，本机未复现。修法：丢帧时只留最新一帧，写完的回调里通道空出就补发它（不排队，只留一帧）；带一条用例：通道积压时最后一帧仍会送到。 | 第 113 批 B 线排查侧栏浏览器画面停在旧尺寸时顺带核查（统筹 2026-12-02 要求答复 T 线的首要嫌疑） | 已知缺口 | 不是这次画面停在旧尺寸的原因（那次全程没有丢帧，见 BL-side-browser-stale-frame-after-resize 的墓碑行）；修它要一条能稳定造出写缓冲积压的用例，单独做 | 无 | 低 | B 线／侧栏浏览器（local-host） |
