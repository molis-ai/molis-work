
## 12-05 B1 Coding 刷新协议四问（统筹裁定，非用户原话）
- a 嵌入客户端：沿用 `ui.embedded_plugins`，`host.clients` 按 UUID 取；不新开 `ui.assets`，被嵌插件不加新字段（缺声明由 X 带理由提）。
- b Git 的 watchRevision/invalidate 归 B1，不单开 Git 插件线。
- c 设置视图进 srcdoc 帧与嵌入客户端加载器不在 X1，归 C2+X2，与删 settingsClient/clientUses/withUsedClients 同 PR（含置物架）。B1 分两段：X1 后做 onRefresh/refresh/invalidates；X2 同批做设置进帧、clientUses 改 UUID、mcp.ts 原地更新。
- d mcp.ts 3 秒定时器改为设置视图声明 interval_ms 3000 + revalidate_on_visible。
- Feed 重新选规则 UI：占位词统一「选一条判断规则」，「改用这条」用主按钮。
