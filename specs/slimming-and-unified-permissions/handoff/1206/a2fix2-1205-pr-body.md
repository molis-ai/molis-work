### S- 断言变化

- **S-irreversible-callers**　决定 70 规定角色保存即生效。测试从创建结果 `{character}` 取稳定 ID，读回角色目录和正文，先核对引用、标题、`active` 状态及正文。工作流在目录和调用时仍须给出 `actions.unavailable` 与原删除原因，未获授权的 MCP 调用仍须返回 `mcp.action_revoked`。两次拒绝后分别重读，完整目录和正文都须与拒绝前严格相等。
- **S-15 / RAC-338**　角色已退出成果发布，正向对照改用平台资料路由。测试以路由的实际权限（含 `workspace:read`）核对 `system.materials` 提供的 `materials.capture@1` 确实要求 `artifact:write`，其完整引用列在 `allowed_actions` 中且通过授权复查。另一提供方仍不在允许清单中，授权复查和实际调用各返回一次 `actions.forbidden`，处理器调用 0 次。Todo 撤权后的 HTTP 403、旧调用上下文失效、可读不可写及待办数量不变等原断言全部保留。
