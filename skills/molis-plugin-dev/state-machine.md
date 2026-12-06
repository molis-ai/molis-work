# 插件对象的状态与转换

先找持久状态的主人。在插件自己的库里用一列或一个字段记录状态，页面与其他消费者读主人给出的值。平台能力的公开取值查[平台词表](../../docs/platform/STATE-VOCABULARY.md)，平台内部的流程留在拥有它的包里。

**按需自愿申报（决定 70）：** 插件的 `state_machines` 不是所有插件的必填项。简单的记录表、笔记、配置或普通 CRUD 插件可以直接省略 `state_machines`；只有当对象存在多步业务流转、多方协作或需要防止越权跳转时，才按需在 Manifest 申报状态机（Goals 也走这条路）。

## 在清单列出状态

需要状态机时，在 Manifest 的 `state_machines` 里给每台机器写 `machine_id`、`states`、`initial` 和 `terminal`（不再强制递增无意义的机器版本号）。机器 ID 以插件唯一 UUID 加一段小写本地名命名，`platform.` 留给平台。状态 ID 使用小写字母开头，可以有数字、下划线和连字符。每个状态映射到[现有状态环家族](../../docs/platform/STATE-VOCABULARY.md#状态环家族)。初始态、终态都引用同一台机器的状态。

`molis-work plugin validate` 在开发/构建期读取清单、文件和声明，核对并列出已申报的机器，及早发现越界 ID、重复机器、未知家族或无效的初始态与终态。只在 Manifest 放静态元数据。状态文案用本插件的静态语言键，业务对象的内容及授权照各自的合同走。

## 在拥有状态的代码里定义转换

手写插件用 SDK 的 `/state-machine`，让清单引用同一份定义生成的 `describe()`。盘点、预览等消费方读静态清单即可。下面以允许关闭的收集状态为例。

`definition` 保留校验后的转换与可选触发动作引用，供运行期读取。打包 Manifest 使用 `describe()` 的静态元数据。

```ts
import { defineStateMachine } from "@molis-ai/molis-work-plugin-sdk/state-machine";

const collection = defineStateMachine({
  machine_id: "320281a5-951e-4d88-8059-982a0578e75e.collection", // <自己的 plugin_uuid>.<本地名>
  version: 1,
  initial: "draft",
  terminal: ["closed"],
  states: { draft: "unsaved", open: "running", closed: "done" },
  transitions: { publish: { from: ["draft"], to: "open" }, close: { from: ["open"], to: "closed" } },
});

const state_machines = [collection.describe()];
```

转换只引用已声明状态。终态没有出边，其他状态各有出边。用 `next` 或 `assert` 拒绝非法转换，用 `family` 取状态家族。例如 `collection.next("draft", "close")` 会报 `state_machines.transition_invalid`。

写动作在库里用 CAS 按原状态提交。可传入动作的 `beforeEffect` 与主人自己的 `compareAndSet` 调用 `apply`，由它在计算目标后先检查授权再尝试写。CAS 应检查仍是同一个对象，并在同一次写里比较原状态或修订号。路由、定时任务和页面写动作都走同一个处理器。转换的 `trigger` 是可选的动作引用元数据，动作是否可调用由目录与 grant 判断。

## 改已保存的状态

All plugins (built-in, Studio-made and installed alike; decision 70 removed plugin versions, the signed-package special case and plugin library `upgrades` steps) evolve their state machines and partition libraries in place on the current structure; during development an old local dev Home is wiped and rebuilt, with no migration (`docs/system/CONTRACT-CHANGES.md` section 3). A plugin whose library structure changes in a breaking way is published as a new plugin with a new UUID and a new partition library (the old plugin and its library stay untouched); a way for the new plugin to take over the old data comes later. Publishing and cross-project placement read the original object's state and revision, and the log lives in the same owner's partition library.

## 启动核对与查询

申报了状态机的插件，在 `start` 的返回值里交出代码运行的状态机：`state_machines: [machine.describe()]`。开发与构建期通过 `molis-work plugin validate` 核对代码与 Manifest 一致；**运行期只硬拦越权或非法的实际状态转移**，清单上的次要展示微差降级为诊断告警，绝不因此阻塞或炸瘫插件启动。转换上的触发动作引用只作登记，不阻断启动。

已申报的状态机可用 `state_machines.list@1`、`state_machines.get@1`（提供方 `system.state-machines`）查询，插件停用或没启动也读得到；只返回申报的结构，不含业务数据。创作台生成的插件没有自己写的状态机代码：只有记录确有流转状态时，才在设计里的 `states` 写明状态字段、状态家族、起始与终止取值；无状态模型可直接省略（宿主自动补空列表，不打回设计）。宿主按声明写出 Manifest 的 `state_machines`：机器以字段命名，状态 ID 取家族名，同一家族的第二个取值加序号（`running`、`running-2`）。
