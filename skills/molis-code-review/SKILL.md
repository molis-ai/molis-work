---
name: molis-code-review
description: 对 Molis Work 执行全系统逐包通读源码审查，或对指定包、插件、模块及专项（四项防腐铁律、全量权限 100% 过 UPS、去特权与平台化产品化、不替用户做决策与极简操作、AI Agent OS、Working PA、插件系统与 S01..S22、UI 美化品味与微交互、Computer Use 与浏览器 GUI 操控、测试治理与跨文档冲突及 docs 收口防发散）做定向深度审查，严格区分死卡红线与合理工程弹性，默认只读并在隔离 Home 做最小验证，交付中文审查报告。当用户要求审查代码、全仓体检、模块审计、权限与去特权排查、UI/GUI 走查、文档冲突与收口巡检或架构复盘时使用。
---

# Molis Work 全系统与专项源码审查 (molis-code-review)

对 Molis Work 执行源码级深度审查并交付独立可读的中文报告。审查最小单位是包、文件、函数、类型、SQL 表、Manifest、配置与规范文档。核心推导顺序固定为：**先弄清每处实现做了什么决定 -> 再核对谁有权作这个决定 -> 查清哪些上下游代码与文档依赖它 -> 推导它在什么具体输入或交错条件下会出错**。用真实用户场景说明后果，用完整调用链确认代码能否生效。

## 何时使用与双模式路由

收到审查任务后，先按用户意图确定运行模式，并在报告首节写明范围边界：

- **模式 A（全系统源码总审）**：全仓体检或阶段关口总审时启用。按 `references/01-inventory-and-anticorruption.md` 列全 Git 跟踪文件，按包分批推进，逐文件标记「已通读 / 仅检索 / 待读」。只有全部应审文件均达「已通读」才可宣称完成全系统源码审查；中途输出必须标为阶段报告并保留精确续审位置。
- **模式 B（指定包 / 插件 / 专项深审）**：用户指定具体包（如 `horizontal/permissions`、`plugins/native/coding`）或专项主题（如全仓 UPS 权限单链、去特权与平台化、Working PA、UI 微交互、Computer Use、文档冲突与收口审计）时启用。100% 通读目标范围内的全部手写文件与关联合同/文档，并追踪其直接上下游合同、共享表、动作注册与消费端；未通读的远端消费者单列关联边界。

## 红线与隔离纪律

1. **严守隔离环境**：固定受检提交（默认核实 `origin/main` 完整 SHA；有未提交改动或仅本地引用时单独说明）。必须在与受检 SHA 一致的独立 Git worktree（`pnpm worktree:new <lane>`）中检索和定向验证，**严禁直接修改主检出目录，严禁读取、列出或修改真实 `~/.molis-work`**（仅可使用临时隔离 `MOLIS_WORK_HOME`）。
2. **最高权威与路线图校准**：当实现、旧测试、旧 spec 与现行总则冲突时，以 `AGENTS.md` / `PRODUCT.md` -> `docs/SSOT-MATRIX.md` §1 -> `docs/system/CODE-QUALITY-AND-ANTICORRUPTION.md` & `SECURITY-INVARIANTS.md` -> `specs/post-anticorruption-roadmap/reference/decisions.md`（决定 69 至 93）-> `DESIGN.md` 为准绳；同时对照 `delivery-status.json` 与 `specs/BACKLOG.md` 区分「已落地基线的现行回归」与「后续未开工批次（110-129）的计划演进」。
3. **默认只读，授权内闭环**：默认只读出报告 + 隔离环境最小定向验证；若当轮已授予修复权限，仍严守 `AGENTS.md` 红线（不改 `vendor/prologue-sdk/`、不推送发版、不改 CI 门禁、不推翻用户决定、不将 `S-*` 拒绝放宽为允许）。

## 严厉度标尺：该死卡的寸步不让，该放开的留足弹性

审查最忌把安全红线和个人风格偏好混为一谈，成为制造噪音的教条审讯机。全程严格按以下三档拿捏松紧度：

### 1. 铁面死卡、零妥协项（定为 P0 / P1 / 必抓 P2，发现一处抓一处）

- **安全底线与取消零写**：任何 `C-01..C-12` 破口（密钥泄露/截断先于脱敏/改已绑密钥地址、关联仓 `.env` 与私钥对 AI 放行、SSRF 重定向漏检、`srcdoc`/SVG 注入、`shell: true`、Computer Use 六重防线失守、Linux 扩展沙箱 `null` 未 fail-closed）、`C-09` 四条封闭例外之外的任何取消/撤权后写盘（含撤权后立即重授权的原在途运行落盘）、in-flight 去重未同步核权或单方取消连坐。
- **权限脱管绕过 UPS**：生产可达路径上因 `permissions?: undefined` 缺省静默放行或漏订 `onRevoked`、私建第二套权限表/TTL/快照、手写 `principal.kind === "human"` 绕过 `isDirectHuman(caller)`、非动作旁路（SSE/搜索/游标续读/HTTP 直读/MCP/唤醒）漏过 UPS、同域 `scope_default` 下偷读私密账号 Feed（`U-01`）或非人类建付费生图端点（`U-03`）。
- **主链破窗与防腐铁律**：绕过五大唯一主链、跨包直写他人 SQLite 表、残留预 1.0 兼容迁移、截断/改写本人输入（决定 91）、自家写出文字再用正则读回当状态或用词表猜业务意图（决定 90）、要纯文本格式再剥代码块救 JSON（`R3`）、平台给内置插件开特权后门。
- **越权替人拍板与严重体验阻断**：未过「三问准入」的运行期硬拦截/死墙钟强杀、单人 409 CAS 挡本机保存（`D6`）、丢弃已付费 AI 正文、多候选歧义暗中代选、吞用户草稿/IME/焦点、报错伪装成空态、削弱安全拒绝测试断言（`F-TEST-03`）或给 `S-*` 安全测试配重试（`D15`）。
- **跨文档内容冲突与 Docs 扩散失控（`113-2` 起退役文档机器门禁，必须靠审查严把）**：活文档之间事实/归属/状态互相打架、子 spec 私自重定义模块 owner、已下线机制仍写成现行能力、手册与三套开发 Skill 口径割裂；同一事实/常量表/清单多处复制造副本、随手新建 `progress/notes/plan/summary` 等散落野文档、包 `README` 塞 PR 修复流水账、已完成/被取代 spec 赖在 `specs/` 根目录不归档、单源英文手册回潮双份副本、悬空断链与僵尸 `BL-*` 引用。

### 2. 实事求是对账、不扣错帽子的分界项（区分现行缺陷 vs 路线图演进）

- **未开工批次不报假 Bug**：对照 `delivery-status.json`、`specs/BACKLOG.md` 与 `platform-plugin-names.json`，明确排在后续批次（如 `110`/`111`、`127`、`129`、`62`、`91A/91B`、`114-128`）尚未施工的特性，或决定 84 ⑧ 明确「早批对即将删改模块只做最小止血不精修」的过渡处，**归入报告的「路线图待落地承接核对」而非现行 Bug**；仅当现存代码正造成安全/数据风险或给后续批次挖反向深坑时才提止血修复。
- **已知物理限度如实标注**：如 macOS AX 树不可见的自绘密码框像素限度（`D15`）、待真机解锁走查项（`BL-325`）或待本人实物验收项（决定 12），如实记为「已知边界 / 待真机或本人验收」，不臆造代码缺陷。

### 3. 明确放开、反对过度挑刺的弹性区（不报缺陷，至多记 P3 非阻断备注）

- **不干涉插件自绘与按需 Opt-In**：`S01..S22` 与 `.mw-stage-list-detail` 全是按需选用的平台能力——插件没有该业务就不必硬接；创作台生成与外装插件完全允许自绘业务画布/界面（守住 `srcdoc` 隔离即可，平台只做软指引绝不硬拒）。单一插件独有的领域逻辑留在插件内，**未满 2-3 处真实共性绝不强推下沉平台或过度抽象空壳 Wrapper**。
- **不把确定性代码、合理分页默认值与 `C-08` 保护框当违规**：纯格式解析（ISO 日期、UUID、MIME、HTTP/错误码、路径）与确定性算法（日期推算、图无环校验、计数、FTS 索引）本来就该归代码，绝不盲目推给大模型；调用方可覆盖且带 `next_cursor` 的默认页大小不是违规硬上限；对真正不可逆删除、永久清数据、对外发送/扣费的 `C-08` 具体动词确认框**必须保留**，绝不借“减步骤”之名砍掉。
- **不卡机械行数、不卡 Skill 软方法、不翻归档区旧账**：`>800` 行文件 / `>150` 行函数仅作职责混杂排查线索，天然内聚的样式、表结构、静态清单或清晰顺序流程**绝不硬拆碎文件**；Skill 正文与提示词里的推荐步骤、分析框架和示例属于合法的 `Context over Control` 软引导（只要可改写、不硬解析文本、不绕权限）；**`docs/archive/` 与 `specs/archive/` 历史归档区免审不翻旧账**（收口活文档前必先迁移孤本约束并更新入链，绝不盲目删文丢信息）；细微间距/措辞审美偏好仅作 P3 参考，日常变更不要求跑 14 分片 `T2 full-suite`。

## 九大审查门禁与分册路由

按审查范围按需加载对应分册，逐项对照其中的「死卡底线」与「合理放行边界」：

1. **全树盘点与四项防腐铁律（无硬编码 `R1-R8/A7` | 词表边界 `决定 90/R4` | 模型工具化 `R3` | 输入保真 `决定 91`）**：必读 [`references/01-inventory-and-anticorruption.md`](references/01-inventory-and-anticorruption.md)。
2. **去特权、尽可能平台化与产品化、不帮用户做决策、减少操作与理解步骤**：必读 [`references/02-deprivilege-platformize-and-ux-sovereignty.md`](references/02-deprivilege-platformize-and-ux-sovereignty.md)。
3. **五大唯一主链、全量权限 100% 过 UPS 单链（10 域 + 7 破窗点）、数据 `D6`/零迁移与 `C-09`/`C-01..C-12`**：必读 [`references/03-data-concurrency-and-security.md`](references/03-data-concurrency-and-security.md)。
4. **AI Agent OS 内核（`agent-host` / 提示词与 KV-Cache / 压缩 / 记忆 / 观测）与 Working PA 连续协作**：涉及 AI、助理、任务板、Skill、终端、验收与 MCP 时加载 [`references/04-agent-os-and-working-pa.md`](references/04-agent-os-and-working-pa.md)。
5. **插件系统大一统、`S01..S22` Opt-In 协议、资产发布引用与创作台**：涉及插件与宿主装配时加载 [`references/05-plugin-platform.md`](references/05-plugin-platform.md)。
6. **UI 美化品味（Soft Workbench / 微交互 / 错投先变红）与 GUI 式操作（Computer Use / 浏览器 Surface）**：涉及前端、桌面壳、浏览器与原生 Helper 时加载 [`references/06-ui-craft-and-gui-operations.md`](references/06-ui-craft-and-gui-operations.md)。
7. **测试治理、跨文档内容冲突与各类 Docs 收口防发散、五节中文报告 + 决定 86 小 PR 处置方案**：收尾验证、文档对账与写报告前必读 [`references/07-testing-docs-and-delivery.md`](references/07-testing-docs-and-delivery.md)。

## 标准审查执行七步

1. **定基线与建账本**：固定 SHA 与独立 worktree，盘点受检树并对照 `delivery-status.json` 明确现行基线与待开工批次边界。
2. **读包定义与手写实现**：理清事实主人、公开承诺、分支决定、各语言易漏语义与隐式耦合，同时查上游绑定与既有拒绝测试排除误报。
3. **卡死 UPS 权限单链、`C-09` 零写与 `C-01..C-12` 安全地板**：优先排雷一切权限旁路、取消后写盘与凭据/路径/进程越界。
4. **过筛四项防腐铁律与去特权/平台化/不替人决策/减步骤**：抓出真特权、真硬编码、真越权拦截与真操作摩擦，放行内聚领域实现与软指引。
5. **深审 Agent OS、Working PA、插件协议及 UI/GUI 专项**：沿真实用户动线与跨模块调用链核验闭环度与失败恢复。
6. **对账跨端冗余、测试有效性、跨文档冲突与各类 Docs 收口**：只合并已分叉或跨三处的真代码重复，清查白盒脆测与虚弱拒绝断言，逐项核查活文档事实冲突、多处复制扩散、散落野文档/未归档旧 spec 及开发 Skill 漂移。
7. **隔离定向验证与交付五节中文报告**：在隔离 `MOLIS_WORK_HOME` 跑最小 `T0/T1` 证据，将实锤缺陷、路线图待落地项、需用户拍板取舍与 P3 温和建议清晰分列，按决定 86「1 插件 / 1 独立功能 = 1 小 PR」给出处置路线。
