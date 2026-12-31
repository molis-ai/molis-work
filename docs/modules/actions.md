# Actions

系统级动作服务让插件、系统判断、工作流和 MCP 使用同一套能力定义与执行入口。查询、判断和操作都可以注册；业务实现、数据和已有后台任务仍由原插件或服务持有。

当前实现：

- [平台合同](../../packages/contracts/src/platform/actions.ts)：稳定能力引用、输入输出、调用者上下文、消费场景和绑定。
- [Kernel](../../packages/kernel/src/action-service.ts)：注册、合同校验、发现、依赖检查、执行及场景消费。
- [Local Host](../../apps/local-host/src/local-host.ts)：项目隔离、生命周期、队列和实时可用性。注册表里只有动作（R8 删掉了原 typed capability）。
- [SDK](../../packages/plugin-sdk/README.md#subpath-exports-packagejson)：插件贡献定义和实际处理器；声明不会自动产生授权。
- [MCP 适配](../../apps/mcp/src/action-tools.ts)：从共同目录生成工具，传输层绑定可信身份，业务参数不携带授权。

生产 MCP 的动作入口每次都问统一权限服务：外部客户端只在本人为它打开所在空间的开关时可用，逐项授权随提供方的稳定身份和能力 ID 保存，版本和权限集合变化时继续有效；目录和执行读取此刻的回答，排队后的实际分发也重新检查。MCP 只有连接工具、受信管理入口与已授权的动作工具；没有按工具名称的旧开关（#269）。

本机管理接口 `GET/POST /api/settings/mcp/actions` 由 Web 的原有同源和控制令牌规则保护；权限从当前注册定义取得，不能由请求自填。接口可查看一个客户端在一个空间能用什么、打开或关掉它在这个空间的开关（`client_switch`），以及逐项允许或关掉一个动作；这些都存进统一权限服务，按稳定提供方 ID 和动作 ID 记，同名动作独立授权和撤销（第 113 批 BLIND-14）。开关打开后读与一般修改按空间默认放行，向外发送与删除要逐项允许；允许一个声明了 `required_actions` 的动作时，它依赖的、此刻还不放行的动作一并允许。只读检查不授予执行权限，也不放进插件 ActionClient。

受保护的用户操作可以要求独立权限和 Host 注入的 `ActionCallContext.user_action` 出处。会话/消息引用本身不授予权限，不接受业务参数或 MCP 请求自填；Host 在排队时保留调用者与出处快照。例如 `goals.decisions.record` 只允许 user audience 和 `goals:decide`，普通模型仍只能请求或引用决定。Goals 的管理、网页和模型调用走同一份动作合同，由真实调用上下文与独立权限区分谁能做用户决定；旧 Goals 管理 typed 桥和插件开发 typed 入口已经删除。插件开发通过隔离 Host 的 `developInPrivateHost` 函数运行，插件的 consumes 声明或伪造描述符不能恢复旧入口。Plugin SDK 的依赖检查与调用始终保留真实插件身份。

持续任务继续复用 Images 等业务 owner 的原记录。平台不另造任务表来复制其状态，也不将每次轻量调用升级为 Goal。合同包里曾有一个只含描述符的 `modules/actions` 占位子路径，W2-01 已删；它从来没有对应实现，不要据此再创建第二套动作执行服务。

统一动作服务已在页面、助理、Agent、工作流、外部 MCP 及全部内置 Plugin Runtime 插件（20 个原生插件与官方集成 `catalog`）中正式投产（R8 已删除 typed capability 通道，MCP 逐客户端授权与调用记录均已落地；动作合同快照门禁已随第 113-2 批退役）。完整动作合同与架构规格见 [架构规格](../../specs/action-architecture/spec.md)；早期迁移记录留档于 [历史迁移清单](../../specs/action-architecture/migration.md)。
