# Contracts and Operations

## Contracts

`packages/contracts` 是唯一公共协议承载包，通过 `modules/*`、`services/*`、`platform/*` subpath 暴露类型和 Schema。一个分发包不代表一个万能协议；每个 owner 保留独立 API/event/schema version。

- 禁止根 barrel 聚合全部类型。
- 开发前阶段零存量、零迁移、零读时兼容：合同与存储读写只认现行 v1 取值，改动直接原地更新 v1 基线与全部仓内消费者，不保留旧版本解析。未来 1.0 对外发布后的读取兼容流程见 [合同变更流程](../system/CONTRACT-CHANGES.md)。
- Contract 不依赖业务实现、数据库、网络、App 或 Plugin。

## Observability

`packages/observability` 尚未创建（`absent`）。宿主的日志只有一份写法：`hostLog`（`apps/local-host/src/host-log.ts`，W5-13），每条一行 JSON 写到 stderr，带所在调用的编号；错误只留名字和码，字段只留数字、布尔、null 和像键的字符串，其余写成 `"[omitted]"`。像键只是形状检查，不是密钥识别，所以调用方只放自己选定的 id、枚举和计数。没有 trace：一次调用的调用记录和日志行靠同一个调用编号对上。业务 owner 定义“成功/失败”的含义，Secret 与私人 Session 内容默认禁止进入日志。

## Test Kit

[Test Kit](../../packages/test-kit/README.md) 根入口导出 `createIsolatedPluginHarness`。按决定 85，单插件或模块单测默认只装显式传入的 `plugins`，用 `stubs` 声明所需替身。跨插件真实协作另用下述宿主夹具。包内其他入口包括包边界规则（`boundaries.ts`，根入口）、无头 Chrome 的启动与 DevTools 驱动（子路径 `/browser`：找 Chrome、启动与关闭、命令、页内等待、点击、填写）和访问本机 Host HTTP 管理接口的客户端（子路径 `/local-host-http`：带闸门要的请求头，授权、撤权、建项目、装插件走设置页用的接口，按声明的依赖排授权的顺序）；deterministic clock、fake capability 等测试工具仍在各测试里，尚未迁入。宿主、授权与项目的装配要 import 宿主，包边界规则不允许 Test Kit 这样做，所以留在 `tests/fixtures/`（`test-home.ts` 的 `serveTestHost`、`openTestHome`）；用例通过它们像人在设置页那样授权，不直接写授权文件。业务 fixture 和业务结论留在对应 Module/Plugin，防止 Test Kit 变成共享业务实现。

## 门禁

F3 已建立 public entrypoint、deep import、跨 Store、Plugin implementation、App DB、循环依赖和 Contract 清单一致性检查。每个垂直 Goal 另外负责真实行为、错误、持久化、恢复和端到端证据。
