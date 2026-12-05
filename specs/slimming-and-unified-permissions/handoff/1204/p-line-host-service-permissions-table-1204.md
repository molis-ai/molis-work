# 宿主服务权限门清单（P 线 0b 备料，12-04）

只读盘点，没改任何文件。路径都在 `apps/local-host/src/`（简写 LH）或 `packages/plugin-runtime/src/`（简写 RT）。

## 先说结论

- 表共 27 行（有的行含多个权限字符串，约 38 个）。按行计：**可直接叠进 0b：9 行**（第 1–9 行）；**拿不准，留统筹：11 行**（10–16、21、23、25、26）加第 27 行里的路由权限；**必须保持声明+授予、仍拒绝：6 行**（17–20、22、24）加第 27 行里的 `local:files`/`local:network`。
- 「可直接叠进 0b」的行：`artifact:read`、`artifact:write`、`projects:exist`、`plugins:read`、`directory:read`、`schedule:read`、`schedule:write`、`notifications:write`、`attention:*`+`context-ledger:*`。
- 共同做法：这些门现在都是「Manifest 声明 + 安装持有 grants」才发服务；改成问统一权限服务（主体 `plugin:<uuid>`，范围 = 调用者所在空间/分区，能力 = 服务能力串），同空间默认放行，显式拒绝优先。因为安装即授予，绝大多数「声明了就有」的情况不变；真正的变化只有「没声明但同空间」这一类，下表「由拒变放」一列单独标。
- 注意：`feed:*`、`goals:*`、`issues:*`、`memory:*`、`review:git-*` 等是**动作权限**（挂在动作定义上），已经由 0a 走 `actionPermission`，不在本表；`surface:browser` 只用于展示站点，不是闸，也不在本表。

## 表

「发服务」= 没有这项就不把 `services.X` 交给插件；「逐次」= 每次调用/每个 await 后再 `requireGrant`。

| # | 权限字符串 | 谁读、闸什么（file:line） | 改问统一权限服务会怎样 | 由拒变放？ | 判定 |
|---|---|---|---|---|---|
| 1 | `artifact:read` | 逐次：`RT/services.ts:58,65,75`（输入端口 status/read/reference） | 能力 `service:artifact.read`，同空间默认放行；端口声明仍是形状校验，不动 | 否（端口已声明才走到这里） | 可直接叠进 0b |
| 2 | `artifact:write` | 声明检查 + 逐次：`RT/services.ts:126,128`（输出端口 select）；home 成果客户端 `LH/plugin-home-artifacts.ts:34` | 同上，能力 `service:artifact.write`；写成果库只改插件自己的输出端口，同空间 | 否 | 可直接叠进 0b |
| 3 | `projects:exist` | 发服务 `LH/plugin-projects-service.ts:16`；逐次 `RT/projects.ts:31` | 只回答「项目是否存在」，同空间读，无敏感内容 | 否 | 可直接叠进 0b |
| 4 | `plugins:read` | 发服务 `LH/plugin-installation-directory.ts:73`；逐次 `:75` | 读已装插件目录（含 UUID/显示名），属同分区的公开元数据 | 否 | 可直接叠进 0b |
| 5 | `directory:read` | 发服务 `LH/plugin-host-services.ts:152,155`；`LH/home-plugin-executor.ts:147,149` | 读项目关联目录清单（只读元数据，不是读文件）；真正读文件还要走目录自己的只读/可读写开关 | 否 | 可直接叠进 0b |
| 6 | `schedule:read` | 发服务 `LH/plugin-scheduler-service.ts:13`；逐次 `:20,38-40` | 只看自己名下的闹钟，同空间默认放行 | 否 | 可直接叠进 0b |
| 7 | `schedule:write` | 同上 `:20,25,42`（只读调用仍被 `pluginInvocationReadOnly` 拦，这是取消/只读语义，保留） | 建/改自己名下闹钟，本机可逆、一键撤销；定时到点执行另走统一权限 | 否 | 可直接叠进 0b |
| 8 | `notifications:write` | 发服务 `LH/plugin-notification-service.ts:20`；逐次 `:23,25`；动作必须是 concurrent `:32-33`（C-09 取消不写，保留） | 站内通知，不外发；同空间放行 | 否 | 可直接叠进 0b |
| 9 | `attention:read/write`、`context-ledger:read/write` | 发服务 `LH/plugin-attention-service.ts:95,169`；逐次 `:47,49`（write 另要场景/并行动作声明 `:71-74`） | 同空间读写自己声明的注意力对象/上下文账本；写仍要 `beforeEffect`（C-09） | 否 | 可直接叠进 0b |
| 10 | `storage:private` | 发服务 `LH/plugin-host-services.ts:424,436`、`LH/plugin-executor.ts:274`、`LH/home-plugin-executor.ts:152`；逐次 `RT/private-storage.ts:42`；同步 `LH/sync-activation.ts:13,41`；owner-files `RT/owner-files-service.ts:25` | 插件自己的独立分区库，天然同空间；但它同时是私有存储与 owner-files、数据库、同步的前置，改动面大 | 否，但牵一片 | 拿不准，留统筹（牵 sync/database/owner-files 四处，建议 0b 里只改同一处判定函数） |
| 11 | `actions:delegate` | 声明 + 持有：`LH/plugin-actions-client.ts:241`、`LH/plugin-page-actions.ts:68`、`LH/plugin-action-delegation.ts:17` | 插件「以人的身份」再调动作：被拒的是被人的权限收窄，不是插件自己的。若改成默认放行，等于扩权 | 会（无此项则只能用插件自己权限） | 拿不准，留统筹（涉及 C-11 与「求交只收窄」，用户 2026-11-14 有专门决定 S-43） |
| 12 | `actions:invoke` | `LH/plugin-action-dependencies.ts:15`（动作依赖声明） | 与 0a 已改的「插件调别家动作」同一链；0a 已放，剩依赖声明的形状校验 | 否 | 拿不准，留统筹（确认 0a 是否已覆盖，避免重复改） |
| 13 | `model:read` / `model:invoke` | 发服务 `LH/plugin-model-service.ts:26`；逐次 `RT/model-service.ts:79,81,89,120,146`（调用前后各问一次；动作须 concurrent） | 调模型花钱且经 `agent-host`；同空间默认放行会让未声明的插件也能调付费模型 | 会（声明的门没了） | 拿不准，留统筹（费用/付费 AI 成果，建议保留声明，只把「是否持有」问权限服务） |
| 14 | `agent:run` | 发服务 `LH/plugin-agent-service.ts:20`；逐次 `:39,41`；动作 concurrent `:27` | 起一个 Agent 循环，会再调模型、工具、可能写文件，影响面最大 | 会 | 拿不准，留统筹（子代理继承父级能力集，决定 70 说默认继承；但这里是插件主动起，需用户裁定） |
| 15 | `materials:read` | 发服务 `LH/plugin-materials-service.ts:22`；逐次 `RT/materials-service.ts:96,114`（动作须声明+concurrent `:85-90`） | 解析文件/文档文本，不联网，不外发 | 否（声明门不变，只换持有判断） | 拿不准，留统筹（读用户上传材料，和 `materials:original` 同组，建议一起定） |
| 16 | `materials:original` | 同上 `RT/materials-service.ts:96` | 读原件字节，范围比 read 大 | 会 | 拿不准，留统筹（同 15） |
| 17 | `materials:fetch` | 同上；联网取材料，带 `allowedDomains` | 联网抓取 | — | **必须保持声明+授予、仍拒绝（C-04 SSRF）** |
| 18 | `materials:fetch_local` | 同上；读本机文件作为材料 | 读本机路径 | — | **必须保持声明+授予、仍拒绝（C-03 路径穿越/凭据文件）** |
| 19 | `terminal:run` | 发服务 `LH/plugin-terminal-service.ts:50`；逐次 `:60,63` | 在用户机器上起终端/运行程序 | — | **必须保持声明+授予、仍拒绝（C-06 命令执行）** |
| 20 | `vcs:run` | 声明与 grant 同要 `LH/plugin-vcs-service.ts:1108-1114`；包校验 `LH/plugin-package.ts:24` | 运行 git 程序 | — | **必须保持声明+授予、仍拒绝（C-06）** |
| 21 | `local-tools:read` | 发服务 `LH/plugin-local-tools-service.ts:23`；逐次 `RT/local-tools.ts:37` | 只找本机命令行工具的位置，不运行（见 manifest 说明） | 否 | 拿不准，留统筹（只暴露本机路径信息，和 C-03 相邻；倾向放，但需拍板） |
| 22 | `connections:use` | 发服务 `LH/plugin-connections-service.ts:15`；逐次 `RT/connections-service.ts:108`；`LH/plugin-connection-need-http.ts:76` | 用账号级服务连接（凭据由宿主持有，插件只拿引用） | — | **必须保持声明+授予、仍拒绝（C-02 密钥、C-11 跨账号）** |
| 23 | `evidence:collect` | 发服务 `LH/plugin-evidence-service.ts:31`；逐次 `:45,62,76`；动作须声明 `:49` | 把取数结果当验收证据回流，写进别人的事实 | 会 | 拿不准，留统筹（涉及 acceptance 的证据归属，要主人确认） |
| 24 | `sources:read_repository`（及取数连接器声明的权限） | `RT/source-pull-service.ts:80,86`；账号来源 `RT/source-pull-connector.ts:56` | 从外部仓库/账号来源取数，要联网、带账号凭据 | — | **必须保持声明+授予、仍拒绝（C-02、C-04、C-11）** |
| 25 | 图片服务 `read_permission`/`write_permission`/`generate_permission`（插件自己在 Manifest 命名） | `RT/image-generation.ts:33-35`；`LH/home-plugin-executor.ts:139` | 读/写图片槽、调用图片模型生成 | 会（生成花钱） | 拿不准，留统筹（权限串由插件自定，不是固定词表；生成部分同 13） |
| 26 | 数据库声明的 `read_permission`/`write_permission`、同步声明的 `read/write_permission` | `LH/plugin-database-entries.ts:45`；`LH/plugin-database-client.ts:110`；`LH/sync-activation.ts:23,24`；后台作业 `RT/activation-jobs.ts:95` | 自己的分区库/同步，同空间；读写拆分是插件自己的声明 | 否 | 拿不准，留统筹（和 `storage:private` 绑在一起，跟 10 一起处理） |
| 27 | Manifest `routes[].permission`（页面路由权限）、`local:files` / `local:network` | 路由 `RT/offered-contributions.ts:71`；`local_access` 声明在 `packages/contracts/src/platform/plugin-manifest.ts:292`，**代码里暂无执行点** | 路由权限是插件自己的页面闸；`local:*` 是授予记录，还没人读 | — | `local:files`/`local:network`：**必须保持声明+授予、仍拒绝（C-03、C-04）**；路由权限：拿不准，留统筹（权限串自定，无固定词表） |

## 建议给统筹的话

1. 0b 先把 1–9 叠进去：这些都是同分区内、自己名下的元数据或本机可逆写，没有费用、没有外发、没有 C 底线，改成问统一权限服务后基本不改变现有结果。
2. 17–20、22、24 以及 `local:*` 永远保持声明+授予，且这些「声明」里的拒绝要留下断言它的测试（对应 `docs/system/SECURITY-INVARIANTS.md`）。
3. 13/14/25（花钱、起 Agent）与 11（人的身份）是产品语义题，需要用户拍板，不建议顺手叠进 0b。
4. 取消/只读/撤权那几处（如 `pluginInvocationReadOnly`、concurrent+`beforeEffect`）属于 C-09，换成统一权限服务时必须保留，不算「限制」。
5. 发现一处空档：`local:files` / `local:network` 在合同里已有声明，但本盘点没找到运行期读它的代码，建议 0b 前确认是否还是 TODO。
