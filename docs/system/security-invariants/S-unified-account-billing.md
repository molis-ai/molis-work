# S-unified-account-billing

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-unified-account-billing | Work 不代理已退役的订阅、席位与权益接口。账号中心只使用已验证的 Auth 来源，不传登录材料。 | `horizontal/account/src/management-actions.ts`、`apps/workbench/src/browser/account-tenants.ts` | `tests/security-invariants-account-host.test.ts`「S-unified-account-billing WUA-25」、`tests/security-invariants-account-billing.test.ts`「S-unified-account-billing WUA-26」 | `scripts/account-tenants.test.mjs` |
