# S-person-settings-private

| ID | 不变量（拒绝什么） | 代码位置 | 测试（CI 里跑） | 测试（只在本机跑） |
| --- | --- | --- | --- | --- |
| S-person-settings-private | 插件申报的随本人设置（统一工作分区 §4.1、§11，UPP-15）只给本机本人和这个安装自己的后台读写：项目 Agent、个人助理、MCP、工作流、别的插件、委托调用和以本人名义运行的运行时一律以 `actions.forbidden` 拒，不论被授予了什么；只有 `preference` 能标 `portable`，SDK 在安装时拒绝把密钥引用、连接引用、本机路径标成 `portable`，表上的约束也拒存；可同步的值写入前按同步规则检查，像本机路径的值在本机就以 `actions.input_invalid` 拒；同步只发出本机安装声明为 `portable` 的键（按插件 id 记，另一台设备的安装 id 不同），收到的键不是本机已装插件申报的 `portable` 偏好就以 `actions.forbidden` 拒；本机单人写入直接落盘并递增修订号，不以单人 CAS 阻断保存。第 106 批只加服务与同步通道，插件侧的 `services.personSettings` 绑定随第 108 批，在那之前没有可同步的键 | `apps/local-host/src/person-settings/index.ts`（`assertPersonSettingsCaller`、`PersonSettingsStore.set`、`personSettingsConfigReplica`）；`packages/plugin-sdk/src/partition-declarations.ts`（`partitionDeclarationProblems`）；`apps/local-host/src/personal-config-sync.ts`；`apps/local-host/src/platform-sync-catalog.ts` | `tests/security-invariants-person-settings.test.ts`「UPP-15 S-person-settings-private only the person on this machine and the plugin's own background reach its person settings」「UPP-15 S-person-settings-private the SDK refuses a secret, a connection or a path marked portable; the table refuses it too」「UPP-15 person settings are kept per installation and key, incrementing revision without single-user CAS refusal」「UPP-15 S-person-settings-private sync carries only the portable preferences of a plugin installed here, never a path, a secret or another plugin's key」「UPP-15 SLIM-08 SLIM-20-L1-resource S-person-settings-private large preferences round-trip; paths and credentials are refused without writes and unknown fields are ignored」 | — |

Images 的服务名称、协议、地址和模型作为可携带偏好写入。安装与记录槽的实际账户绑定由连接服务保存在本机，进行中的绑定变更分开记为设备侧记录。多键更新在一次事务里完成，另一分区在生图结果落盘前复核所用配置。

插件只能在自身后台登记设置变更通知，通知只到同一 Home 和安装的活跃实例。其他分区的 Agent 可以启动已配置的工作，读取设置仍按原调用身份裁定。回归见 [Images 跨分区设置和调用](../../../tests/plugin-image-generation.test.ts)。

Portable preferences may exceed 16 KiB. Local saves and incoming sync still check the installation, declaration, paths and credentials across the entire value. The boundary regression exercises a 1 MiB portable value and a credential alongside a long string.
