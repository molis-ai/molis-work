import type { McpToolDefinition } from "./protocol.js";
import { V1_STRING } from "./tool-schemas.js";

export const CONTEXT_TOOLS: McpToolDefinition[] = [
  {
    name: "molis_work_v1_context_resolve",
    description:
      "显式解析当前 Runtime 宿主提供的稳定工作入口；本工具只读，候选、目录和历史本身都不授权绑定。若用户当前消息已经明确要求用 Molis Work 连接或推进一个已命名项目，且返回的现有项目中只有一个与该指代无歧义匹配，应直接调用 context_bind，不要让用户重复确认；否则，suggested 时展示候选并询问，unbound 时展示项目列表并询问选择或新建。仅提到项目、含糊表达或宿主线索都不能当成选择。",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "molis_work_v1_context_list_projects",
    description:
      "列出 Molis Work 自己管理的项目、当前 Runtime 工作入口状态及宿主建议；不暴露数据库路径，也不创建或修改绑定。给用户展示时只显示项目名，不要展示 project_id 或数据库路径。",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "molis_work_v1_context_reject_suggestion",
    description:
      "用户在当前 Runtime 对话明确拒绝一个宿主建议项目后，停止在当前 Session 重复建议它；不绑定、不删除项目，也不影响其他 Session。只在用户明确说出拒绝（例如「不是这个」）时调用；沉默、超时或含糊回答不算。",
    inputSchema: {
      type: "object",
      properties: {
        project_id: V1_STRING,
      },
      required: ["project_id"],
    },
  },
  {
    name: "molis_work_v1_context_bind",
    description:
      "用户在当前 Runtime 对话明确选择项目后建立关联。binding_scope=workspace_default 会把当前工作目录的默认项目记为所选项目（以后在该目录的新 Session 自动命中，单次 session 绑定仍可覆盖）；session 只绑定当前原生 Session；省略时有 Session ID 绑定当前 Session，工作目录关系作为候选。",
    inputSchema: {
      type: "object",
      properties: {
        project_id: V1_STRING,
        binding_scope: {
          type: "string",
          enum: ["session", "workspace_default"],
          description: "session 只影响当前原生 Session；workspace_default 设为当前工作目录的默认项目；省略时工作目录关系仅作为候选",
        },
      },
      required: ["project_id"],
    },
  },
  {
    name: "molis_work_v1_context_unbind",
    description:
      "用户明确要求后解除关联。默认只移除当前 Session 覆盖；binding_scope=workspace 时移除工具带进来的当前目录与指定项目的长期关联；用户本人建的目录关系不解除，返回 changed=false 和 kept，这时转告用户到项目设置里解除，不要说成已解除。不会删除项目或数据库。",
    inputSchema: {
      type: "object",
      properties: {
        binding_scope: { type: "string", enum: ["session", "workspace"] },
        project_id: { type: "string", description: "解除 workspace 关联时必填" },
      },
      required: [],
    },
  },
  {
    name: "molis_work_v1_context_create_and_bind",
    description:
      "用户在当前 Runtime 对话明确要求新建项目时，在 Molis Work 自己的数据目录创建项目并绑定当前工作入口；不修改项目文件或 Runtime 配置。",
    inputSchema: {
      type: "object",
      properties: {
        display_name: V1_STRING,
        binding_scope: {
          type: "string",
          enum: ["session", "workspace_default"],
          description: "session 只在当前原生 Session 使用；workspace_default 同时设为当前工作目录的默认项目；省略时工作目录关系仅作为候选",
        },
        idempotency_key: V1_STRING,
      },
      required: ["display_name", "idempotency_key"],
    },
  },
  {
    name: "molis_work_v1_project_delete",
    description:
      "在当前对话获得独立删除确认后，删除一个 Molis Work 托管项目：移除它的 Session 绑定、工作目录关联和项目目录（含数据库），以及各插件为它保存的数据（文稿、问卷与回答、待办、记忆、助理工作等），并留下删除回执；项目默认输出目录里的文件留在原处，这个入口不删它们，有文件留下时结果的 kept_output_directory 写明位置；同一请求键重试返回原回执；个人空间不能删除。项目里还有正在运行的终端时拒绝（code=catalog.project_terminal_live），先请用户关闭终端再删。Molis Work 正在运行时，删除由它执行并释放项目的运行环境。回执逐项记录各数据所有者的清理：某一步（例如记忆：这个入口不运行 Agent 执行服务）未完成会保持 pending，由有该服务的进程（运行中的 Molis Work）接着做。",
    inputSchema: {
      type: "object",
      properties: {
        project_id: V1_STRING,
        delete_confirmed: { type: "boolean", description: "用户已在当前对话单独明确确认删除此项目及其数据库" },
        idempotency_key: V1_STRING,
      },
      required: ["project_id", "delete_confirmed", "idempotency_key"],
    },
  },
];
