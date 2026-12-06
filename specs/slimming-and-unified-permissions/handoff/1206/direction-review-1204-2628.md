# 方向审阅 · #2628（P3，`p/113-p3-service-capability` @ `6ee4dff526`，只看相对 #2613 `480f989b1e` 的增量）· 12-04

**结论：方向对，但有必须改的（4 条）。** 把平台服务收成 `service:<许可名>`、经 `UnifiedPermissionService.check` 一处判，是权限唯一链上的正确形状；`HOST_SERVICE_EFFECTS` 是「平台服务 → 效果」表，不是动作名单，可以接受。问题有四个：「已持有」实现成了从插件安装记录（安装授予加同意账本）读，不是权限服务自己的授权记录；`plugin: false` 只清了 Feed 一处；Home 级的过渡门被改写成了终态说法；「没声明就不发服务」这层微权墙一处没删。

## 必须改的

1. **「已持有」的事实不在权限服务里，长出了第二本账**
   - 现在：`horizontal/permissions/src/permission-evaluate.ts:157-158` 对 `exec`/`external_send` 的 `service:*` 调 `host.holdsPermission`。宿主的实现（`apps/local-host/src/permission-host.ts` 里 `hostPermissionAnswers` 的 `holdsPermission`）读的是 supervisor 内存里安装记录的 `grants`，它们来自 `SqlitePluginConsentLedger`（`home-plugins.ts:226`）。另外新增了 `via: "install_grant"`（`packages/contracts/src/platform/permissions.ts` 的 `PermissionDecision`）。`servicePermission` 先查一遍 `record.grants.includes`（`permission-host.ts:164`），`actionPermission` 再查一遍 `caller.permissions.includes`（:212），同一个事实在三处判。
   - 为什么偏：总规范 §2.4「核心工程不变量 ⓪ 授权事实只存 `UnifiedPermissionService` 一处」；§2.2 Layer 2C「删除全部签名与同意账本」；§3.4 第 2 条的同类做法是把安装同意落成 `recordGrant(... origin: "action_as_grant")`。P 线自己的方案原件第二节第 3 条写的也是「安装时用户对 Manifest 声明的同意落为这条长期允许（`origin: "action_as_grant"`）」，实现偏离了已认可的方案。后果有两个：这类授权在「权限与放行」页里看不到、也撤不了（只能用显式 deny 盖住）；新逻辑压在了本批要删的同意账本上。
   - 长期形状：安装时（自带插件随应用安装也算），把 Manifest 声明的 `exec`/`external_send` 类服务许可写成权限服务里的长期授权（`subjectKey: plugin:<uuid>`，`capability: service:<许可>`，`origin: action_as_grant`），判定走第 2 步「已存允许」。不另开 `install_grant` 这条 via，`service:*` 也不再需要 `holdsPermission`。如果本 PR 做不到，正文必须写明这是过渡，并写清在 113 批内由哪一步收掉（例如 X 线「安装号去签名」或删同意账本那一刀）。复用同一端口的 `manage_permission`（决定 103）也要标明终态。

2. **`plugin: false` 只清了 Feed，#2613 新加的四组还在，main 上原有的也没有收口计划**
   - 现在：P3 分支的非测试代码里 `plugin: false` 共 26 处（main 上 21 处）。#2613 新加、P3 没动的有：`apps/local-host/src/assistant/assistant-rule-actions.ts:24`、`horizontal/plugin-studio/src/actions.ts:42`、`modules/judgment-rules/src/actions.ts:24,31`、`plugins/native/images/src/actions.ts:24`。
   - 为什么偏：总规范 §2.4 矩阵（「插件 A → 同分区插件 B」一行）和 §3.1「跨插件与跨能力默认互通」都点名要清 `plugin: false`；统筹口径（交接 §5、closing-fixlist 第三节）写明「`plugin: false` 不能留到 113 出口，P3 必须换成按真实作用域与效果得出的拒绝」。
   - 长期形状：每一处都由动作主人在定义上写清真实作用域和效果，拒绝从权限服务的求值里得出，而不是靠一个「插件不许碰」的布尔开关。例如：assistant rules 属于本人层面、不分项目，作用域是个人空间，按 C-11「未勾选不可见」由权限服务拒；images 改连接地址按第 108 条要求 `isDirectHuman`；judgment-rules 的修改走 `asset:edit:judgment-rule:*`。本 PR 至少收掉 #2613 带进来的这四组。main 原有的 21 处要列一张表，写明各归哪条线、在 113 内哪一步收（`packages/contracts/src/services/memory.ts:552-555` 的注释自己写着「等有宿主确认的插件身份后去掉」，现在身份已经有了）。

3. **Home 级的过渡门被改写成终态说法，但仍是 `caller.permissions` 门**
   - 现在：`permission-host.ts:206` 仍是 `definition.action.permissions.every(p => caller.permissions.includes(p))`，注释却从「Transitional until P3」改成了永久理由（「The person's Home is not a partition's to share by default」）。`permissions: []` 的 Home 动作对空数组恒真，这个洞（closing-fixlist 第一节第 4 条）也还在。
   - 为什么偏：方案原件第二节第 6 条「Home 级过渡门到 P3 与本方案一起收：Home 级动作同样按效果分两类问权限服务，`caller.permissions` 不再参与」；铁律 5「严禁在外部私建平行判定」。
   - 长期形状：Home 级动作同样问权限服务（作用域 `home`，主体 `plugin:<uuid>`，按动作的效果），「本人层面的东西插件够不到」由作用域和跨空间规则得出。删掉这一行和它的注释。

4. **「没声明就不发服务」的微权墙一处没删，读和本机写实际没有放开**
   - 现在：`plugin-projects-service.ts:16`、`plugin-scheduler-service.ts:13,20`、`plugin-notification-service.ts:20,32-33`、`plugin-model-service.ts:26`、`plugin-agent-service.ts:20,27` 等处，仍按 Manifest 有没有声明来决定发不发 `services.X`（S-96 的新文案也照旧写「没声明拿不到这个服务」）。因此 `read`/`local_write` 类走 `scope_default`，只对「声明了但没授予」的插件起作用；对没声明的同空间插件，结果和以前一样。方案里列为「由拒变放」的第 3–10、13、14、25 行，实际都没有发生。
   - 为什么偏：§2.4 矩阵「插件 A → 平台服务（模型/材料/定时/后台/Agent/通知/目录）read/local_write ALLOW (scope_default)，清 `agent:run`/`directory:read`/… 微权墙」；方案原件第二节第 5 条「同批删 27 处 `caller.permissions.includes` 门与『没声明就不发服务』的分支」。
   - 长期形状：`read`/`local_write` 类服务对同空间已启用的插件一律发出，每次调用只问权限服务；Manifest `permissions[]` 只对 `exec`/`external_send` 类有意义，作为安装那一步要同意的内容。动作上的「声明了 `model:invoke`」这类，是动作主人如实描述自己的真实效果（网关据此给人看费用），可以留，但正文要写明它是效果申报，不是权限门。做完后，正文的「由拒变放」表按实际结果重写。

## 建议改的

- `packages/plugin-runtime/src/activation-context.ts:18`、`packages/plugin-runtime/src/index.ts:109`：`servicePermits` 缺省时退回 `grants.includes`，注释说是「给测试的裸 Runtime」用的。这等于在生产代码里给测试留了第二条判定路；而且 `ProjectPluginPorts`、`InstalledPluginHostOptions`、`HomePluginHost` 一路都是可选字段，哪条装配路径漏传，就会悄悄退回旧语义。建议改成必填，测试夹具显式传一个判定函数。
- `apps/local-host/src/project-plugins.ts:140-150` 新增了 `serving` WeakMap 和 `servingProjectPluginPlatforms`，与已有的 `currentProjectPluginPlatforms`（:153）记的是同一件事（这个分区有哪些平台在跑），只是时间窗不同；`supervisor.ts:132` 又加了 `#startingGrants`。这是为「插件启动时就要问服务」另开了一份登记。建议把「启动中」并进现有登记（或并进 supervisor 的 `enabledPluginIds` 语义），只留一份。
- `HOST_SERVICE_EFFECTS`（`plugin-service-permissions.ts:23`）：作为过渡可以。长期形状应是每个平台服务在定义自己的地方声明效果（和动作在定义上写 `effect` 同一种写法），宿主表只做汇总，不另存一份事实。如果保留这张表，至少让 `MATERIAL_PERMISSIONS`、`MODEL_PERMISSIONS` 等现有常量从这张表派生，别让两套名单并存。
- `materials:fetch_local`、`local-tools:read` 放在 `exec`：统筹的裁定是「按 `local:` 一类，只认已存允许」。现在的效果相当，但它们读的是这台电脑本身，作用域应是 `home`（同 `local:files`），而不是调用者所在的分区。随第 1 条一起落进权限服务时，按 `local:` 一类处理。

## 看不清、需要写手说明的

- `actionPermission` 要求：动作声明了 held 许可时，跨插件调用的插件得自己持有这些许可（Feed 来源管理的四个动作声明了全部 `sources:*`，见 `plugins/native/feed/src/runtime-actions.ts` 的 `PULLS`）。这对应统筹给的两条路里的「改来源配置本身要已存允许」，方向对。但 `feed.sources.wake`、`add_account`、`delete` 的终态，以及连接类（第 22、24 行）的终态，正文都还没写，**待核实**做到了哪一步。
- 「计费三行放开」只删了调用者检查，动作声明检查保留了。第 4 条没做之前，没声明 `model:invoke` 的插件拿不到 `services.model`，所以放开的只是「插件调别家会调模型的动作」，「插件自己调模型」并没有放开。正文要如实写清是哪一种，统筹告诉用户时也别说多了。
- 写手问「Git 路由的动作声明门仍拒绝收窄后的 `storage:private`」要不要一起改：`storage:private` 在表里是 `local_write`，按方案应走同空间默认。这道 Git 路由门还该不该存在，请写手给出文件:行再定。
