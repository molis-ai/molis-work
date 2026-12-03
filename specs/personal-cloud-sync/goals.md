# Personal Goal replication

> 2026-11-13 从 `specs/personal-goals-sync/spec.md` 并入本目录；正文保留，只改相对链接。

状态：本机实现并验证。Goal 项目一致性集合复用现有个人空间本机增量传输；公网部署和真实 Home 验收仍未完成。

## Scope and design

逐 Goal 独立恢复会暂时拆开关系图、用户决定和约定；原样复制数据库会复制运行状态、凭据及本机游标。本期采用项目内 Goals 事实的一致性聚合：Goals、Governance、Goal 相关 ContextLedger 与它们的 Journal/幂等回执，由各 owner 明确声明可移植字段，Host 只组合公开端口。

第 44 批之后，项目指导、可信决定记录、要求—证据—认可分别归平台项目服务、平台决定服务、平台要求—认可能力，Goals 只声明 Goal 事实的集合；这些平台主人各自声明同步集合，跨主人引用用「缺依赖等待并重试」（PCSYNC-14），宿主不再按 Goals 名字找集合（`personal-sync.ts` 的 hasGoal、goal-context 分段、work-assets 的 goals 字段由 44-5 改掉）。下面的 GSYNC-01 里指导、规划、约定、要求、可信决定出处几项，随之移到对应平台主人的验收下（2026-11-13 按插件同等地位收口改，[决定 42](../post-anticorruption-roadmap/reference/decisions.md#decision-42)）。

项目聚合作为冲突单元，不自动合并两端编辑。变更日志仍增量上传项目聚合，不全量扫描上传整个 Home。单项保留当前 512 KiB 限制，超限报错且保留源数据。运行中的 Session、Agent、Scheduler 不复制、不执行；缺失的跨插件对象保留精确引用，物化仍向真实 owner 查询。

## Acceptance

- GSYNC-01：两份隔离个人 Home 经真实 Host 注册同步，恢复 Goal 本体、目录定位、关系、规则、指导、规划、约定、要求、工作历史、状态、归档/回收站、结构提案及可信决定出处。
- GSYNC-02：序号只在本机有效；传输以稳定事件 ID 表示顺序边界，在目标事务内重建顺序和所有声明过的序号引用。已有无关插件历史不被复制/删除。
- GSYNC-03：Goal 输入/交付物的 ContextLedger 保留精确来源、版本、移除历史；不复制正文、不生成新权限，也不启动任务。
- GSYNC-04：修改/删除/重启/重复回执不丢失；应用内容、依赖、Journal 与同步回执原子提交，远端恢复不产生同步回声。
- GSYNC-05：并发编辑保留双方并显式选择；缺字段、错误项目/空间、跨项目 ID、无效 JSON/关系/决定关联以及撤权都拒绝并回滚；不认识的字段忽略、不存（D-03）。
- GSYNC-06：集合显式勾选，默认不上传；同步关闭、本地空间和停用项目保持原行为。

## Verification

2026-10-14 在隔离 Home 上验证：全量 `pnpm build`；Goal 与现有同步及领域回归 136 项通过，Web Home 隔离 7 项通过，同步设置浏览器回归 3 项通过；Rust WASM + 隔离 D1 的真实双端传输 1 项通过。`pnpm boundary:check` 与相对集成基线的 `health:check` 通过。Rust 集成测试使用已有的 Miniflare 5.20261006.1-alpha 工具安装；云端发布、真实多设备和生产数据尚未验收。
