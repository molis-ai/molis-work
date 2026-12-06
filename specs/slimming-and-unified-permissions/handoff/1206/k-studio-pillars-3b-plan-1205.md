# K 线 3b（沙箱预览 + 一键安装）待做方案（12-05，K 线写）

本 PR 交了刀 1（Advanced Settings）、刀 2（创作助理起跑）、刀 3a（沙箱 test/invoke/reset）。3b 没做，原因与接法：

## 一键安装
- 现有安装链只收**签名包**：页面把 `UiPackageInstallTarget { bundle }` 交给外壳安装单（`plugin-page-install-http.ts`，`plugins.install.preview/confirm@1`），本人在单上按确认才装。
- 签名这一层正在 X 线去签名收尾中拆（`studioPublisherIdentity`、`signPluginPackage`）。现在按签名包接，合入后马上要改。
- 接法：X 线去签名合入后，加 `plugin_builder.package@1`（把最近一次成功构建按 `PLUGIN_PACKAGE_FILES` 打成安装包，形状与外装包相同），创作台页面把结果交给 `host.packageInstall`。提醒只展示，不拦。同一份草稿反复试装时，用同一个 `plugin_uuid` 原地覆盖（决定 71）。

## sandbox_preview
- 需要一个只给沙箱用的页面地址：用同一套 `srcdoc` 帧运行时加载 `.studio-sandbox/<build>/client.mjs`。帧里的动作调用要路由到沙箱实例，不能进真实 ActionService。
- 守 C-01：沿用 `codeClientRequest`（`Origin: null` + `sec-fetch-dest: script`）和 HMAC 地址键。C-10：只用 `srcdoc`。
- 前瞻 ③：无头浏览器能打开的地址，按 `build_uuid` 分开；同一草稿的调用已在沙箱内按草稿串行（`#queued`）。
- 依赖：C 线合同与 X 线宿主路由（K2-c 页面一起做）。

## 其余未做
- 沙箱里跑草稿自带的 `tests/*.test.ts`：要在 ExtensionHost 的 worker 里装测试运行器。现在 `sandbox.test` 只验证加载、启动和注册。
- 写文件逐次审查：现在与 Coding 一致。要做到「行为即授权」免审，需等 P 线把运行目录接到统一权限服务（`setDirectoryAccess` 已有，agent-host 尚未读取）。
- 沙箱里的 `ownerFiles`、`storage`、模型：先不给，后续按需补，走同一份服务实现、指向临时分区。
