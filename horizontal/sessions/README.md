# `@molis-ai/molis-work-service-sessions`

Home 级外部 AI 开发工具会话横向服务：管理允许读取的工具与目录范围、经 `UnifiedPermissionService` 单开关（`sessions:read`）收口的授权与逐项目 AI 读取许可、渐进式发现与索引、九级项目归属与 AI 建议、对话原文按需流式与 `@session` 脱敏正文读取，以及系统搜索摘要索引。

## `@session` 按需读取与授权模型

- **统一权限单开关收口**：外部会话读取授权统一收口于 `UnifiedPermissionService` 的单开关（`sessions:read`，默认长期有效，手动关闭即时触发 `onRevoked` 阻断后续读取与写入，`C-09`）；`SessionsService` 构造期强制要求注入 `permissions` 端口（缺失即拒 `actions.unavailable`，零私建内存回退）。
- **`@session` 按需带入实时脱敏正文**：在助理或对话中通过 `@session` 引用某条外部会话时，服务在校验读取范围与当前项目 AI 读取许可后，直接从源文件按需流式读取实时正文并经脱敏边界（`C-02`）带入上下文；检索支持按需扫描源文件或本机脱敏临时索引，仍严格受范围、项目 AI 许可与脱敏边界约束，原文绝不落盘持久化至 `home/home.db` 或系统全文索引。

## 开发要求

- 负责：外部会话的读取范围与逐项目 AI 读取许可（经 `UnifiedPermissionService` `permission_grants` 持久化）、索引与来源进度（`external_sessions` / `session_sources`）、九级归属规则与单条人工决定（`session_directories` / `session_attributions`）、目录组 AI 归属建议缓存（`session_suggestions`）、`@session` 按需实时脱敏正文读取，以及各外部工具只读适配（`src/adapters/`）。
- 不负责：原生工具记录写入或恢复/发送控制、账号凭据存储（归 `apps/local-host/src/connectors` 与 `UnifiedPermissionService`）、项目目录事实（归 `modules/projects`）、模型直接调用（由宿主经 `horizontal/agent-host` 注入 `SessionAttributionSuggester`）。
- 公开入口：`@molis-ai/molis-work-service-sessions`（`SessionsService`、`EXTERNAL_SESSIONS_HOME_TABLES`、`sessionsProjectData`、`identifySessionDirectory` 与端口类型；`SessionsStore` 不对外导出）。
- 依赖：`@molis-ai/molis-work-contracts`、`@molis-ai/molis-work-plugin-sdk`、`@molis-ai/molis-work-storage`。
- 不变量：
  - 统一权限单开关与脱敏边界（`C-02` / `C-09`）：外部会话读取走 `UnifiedPermissionService` 的 `sessions:read` 单开关；`@session` 引用按需读取实时源文件并严格脱敏，原文绝不持久化写入 `home/home.db` 或系统全文索引（系统搜索仅索引标题、工具名与目录，或按需使用本机脱敏临时索引，`S-sessions-untrusted-text`）。
  - 读取范围与只读命令约束（`C-03` / `C-06`）：所有本地文件读取经宿主根目录端口并限制在获准数据根内，所有子进程只跑 `EXTERNAL_TOOLS` 声明的只读命令，识别仓库仅读 `.git` / `commondir` / `gitdir` 三个文件（`S-sessions-read-roots`、`S-sessions-read-only-commands`、`S-sessions-git-files-only`）；列表 `query` 在权限筛选后、keyset 分页前匹配标题/目录/工具名，归属建议 `opening` 取最早三条用户消息，文件流绑定原生 `AbortSignal` 及时释放监听。
  - 交付前同步复核与本人决定边界（`C-05` / `C-11`）：外部异步读取、工具内搜索、后台发现与 AI 建议在落库或返回前须在同步项目快照内复核当前范围、单开关与项目许可（`S-sessions-recheck-before-return`）；读取范围、项目 AI 许可与单条归属决定只允许 `user` 本人修改，非本人调用须通过项目 AI 许可且仅见归属当前项目的 `confirmed` / `automatic` 会话（`S-sessions-person-decides`）。
- 改动后必跑：`node scripts/run-tests.mjs --jobs 1 tests/action-sessions-contract.test.ts tests/sessions-service.test.ts tests/sessions-adapters.test.ts tests/sessions-file-lifecycle.test.ts tests/security-invariants-external-sessions.test.ts`
- 工作台及搜索消费者另跑：`node scripts/run-tests.mjs --jobs 1 tests/sessions-workbench.test.ts tests/sessions-workbench.e2e.test.ts tests/sessions-search-assistant.test.ts`
- 相关手册：[docs/horizontal/sessions.md](../../docs/horizontal/sessions.md)、[docs/system/SECURITY-INVARIANTS.md](../../docs/system/SECURITY-INVARIANTS.md)、[specs/sessions-rebuild/spec.md](../../specs/sessions-rebuild/spec.md)、[specs/sessions-rebuild/contract-design.md](../../specs/sessions-rebuild/contract-design.md)；通用要求见 [docs/system/DEVELOPMENT-REQUIREMENTS.md](../../docs/system/DEVELOPMENT-REQUIREMENTS.md)。
