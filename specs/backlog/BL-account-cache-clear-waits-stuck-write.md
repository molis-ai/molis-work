# BL-account-cache-clear-waits-stuck-write

分组：7. 平台与架构 / 工作台外壳

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-account-cache-clear-waits-stuck-write | 账号离开时清本页账号缓存不再无限期等卡住的写入（12-04 已改）：`invalidate` 最多等顶层截止（10 秒）；离开前先同步写墓碑记录（`molis-account-retired-scopes`，只列离开的这个分区），下一页先删墓碑上分区的 Storage、再删其 Caches，删完才去掉记录；同分区复用时新页的草稿缓存等删完才打开。剩下的缺口只有一处：被删名字的 Cache 在磁盘上的字节何时回收要靠浏览器。Chromium（Chrome 158，Windows 的 WebView2 同内核）实测：删名字后再往持有的 Cache 写 2 MB，`SIGKILL` 结束浏览器，磁盘上仍留 4 MB、名字已不可见；同一 profile 重启后该 origin 第一次用 CacheStorage 就回收、只剩未删的缓存。macOS 桌面版是 Tauri 的 WKWebView（WebKit），同样的崩溃后回收**依赖浏览器回收，未证实** | [#2598](https://github.com/molis-ai/molis-work/pull/2598) 复核 `hasDrafts` 时发现（12-04）；U 线第二批改为截止＋墓碑 | 已知缺口 | WebKit 的 CacheStorage 删除后崩溃回收没有可在 CI 上跑的实测办法（要在 WKWebView 里强杀再看磁盘），名字已不可达、内容读不到，只剩磁盘占用 | 无 | 低 | U 线 |
