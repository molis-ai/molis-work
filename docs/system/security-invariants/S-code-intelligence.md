# S-code-intelligence

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-code-intelligence | 宿主侧代码理解（官方编码包 `coding.find-symbol` 的 `coding.symbol-index` 执行器）只读**本轮目录里的真实文件**：请求路径与根都先过 `realpath` 再比较，指到根外的符号链接、绝对路径与 `..` 一律拒绝；没有登记服务器、或没有 `path` 的调用也拒绝，不猜、不扫描根外。为它启动的语言服务器是“别人家的进程”：平台自己的 `MOLIS_WORK_*` 环境（含 Home 的加密密钥）在 spawn 之前剥掉，服务器拿不到。语言服务器只能从人配置的 `language-servers.json` 来：**下载默认关**（`downloads` 不是 `"allow"` 就拒绝；设为 `"allow"` 时必须同时写 `registry`），只有人允许且服务器带 `install` 时才按该 registry `npm install --ignore-scripts` 到 `<Home>/tools/language-servers`（项目、全局前缀和个人环境都不写）；非法 `install`（非精确版本、非包名）在读到配置时就拒绝；临时目录、没写 `installed.json` 的目录都不算可用。AI 运行时不因此获得新的文件权限——执行器只读，写仍走工作区与审查。 | `horizontal/agent-host/src/code-intelligence/index.ts`、`horizontal/agent-host/src/code-intelligence/lsp-client.ts`、`horizontal/agent-host/src/code-intelligence/tool-fetcher.ts`；`apps/local-host/src/agent-host-composition.ts` | `tests/security-invariants-code-intelligence.test.ts`「S-code-intelligence」「S-code-intelligence cancelling an installing round reaps npm and keeps no installation」；`tests/code-intelligence-download.test.ts`「Q5 CLS-02」「Q5: the configuration says where a missing server comes from, and defaults to no downloads」「Q5: scoped packages」「Q5: the real installer」 | — |


Coding 首轮前的 `@` 选择器持 `workspace:read`。宿主按当前项目的工作区与路径授权读取文件，向已安装的服务只传该文档的文本。选择器只查本机或已完成的工具安装，忽略轮次的下载授权。单次 LSP 进程在只读、无外部网络、无额外可执行程序授权的 OS 沙箱内运行，请求结束即关闭。隔离或服务启动失败会返回不可用。实现见 `workspace-languages.ts`、`workspace-language-server.ts`，CI 回归见 `tests/security-invariants-code-intelligence.test.ts` 的 F4 用例。
