# S-sync-outbound-no-secrets

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-sync-outbound-no-secrets | 门禁 G5（决定 88 ⑬）是带金丝雀的回归测试，不是运行时扫描：一轮同步里待办、分区目录、分区启用清单与外观这份 Home 级个人配置都真实上传，测试查发往云端的内容（地址与正文）里没有本机的登录令牌、Home 路径与分区库路径；令牌只在请求头里。人写的内容照原样同步（决定 91），所以只拿系统自己持有的值做探针，不用词表扫用户文字；可同步的个人设置另由 `S-person-settings-private` 在 SDK 与表上拒绝把密钥、连接与本机路径标成 `portable` | `modules/sync-replication/src`（上传正文）；`apps/local-host/src/personal-sync.ts`；`packages/plugin-sdk/src/partition-declarations.ts`（`partitionDeclarationProblems`） | `tests/security-invariants-sync-outbound-scan.test.ts`「G5 S-sync-outbound-no-secrets a sync round never puts the access token or a path of this machine into what it sends」；`tests/security-invariants-person-settings.test.ts`「UPP-15 S-person-settings-private the SDK refuses a secret, a connection or a path marked portable; the table refuses it too」 | 真实云端与真实令牌的往返不在本机验证 |
