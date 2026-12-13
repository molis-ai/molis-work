import { CODING_PLUGIN_ID } from "./contract.js";
import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { objectSchema as closed, createActionDefinition, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { SUBJECT_REFERENCE_TYPE, SUBJECT_STATE_TYPE, SUBJECT_STATE_INPUT_SCHEMA, SUBJECT_STATE_OUTPUT_SCHEMA, defineSearchEntriesAction, defineSubjectContextAction, type ActionAudience, type ActionDefinition, type ActionSchema, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_SESSION_BINDING_INPUT_TYPE, MEMORY_SESSION_BINDING_OUTPUT_TYPE } from "@molis-ai/molis-work-contracts/services/memory";
import { ONBOARDING_CODE_ROOT_TAKE_INPUT_SCHEMA, ONBOARDING_TAKE_RESULT_SCHEMA, type OnboardingTakeResult } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import type { PluginRouteMethod, PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codingRunControlInput, controlInput } from "./run-inputs.js";

/**
 * Coding takes the person's code folder from onboarding (batch12-design §7.4, decision 43②): the platform finds it by
 * its intake (`accepts: [{ kind: "code_root" }]`) and calls this as the person, once the folder is the project's output. Only the person can call it.
 */
export const codingOnboardingTake = createActionDefinition<InferActionInput<typeof ONBOARDING_CODE_ROOT_TAKE_INPUT_SCHEMA>, OnboardingTakeResult>("coding.onboarding.take", "local_write", {
  title: "从上手接手代码文件夹", title_text: { key: "coding.action.onboarding-take.title" },
  description: "上手时把本人选的代码文件夹交给 Coding：新建一个会话，这一轮带来的材料放进它的下一轮", description_text: { key: "coding.action.onboarding-take.description" },
  audiences: ["user"], permissions: ["storage:private"], subject_kinds: ["coding_session"],
  input_schema: ONBOARDING_CODE_ROOT_TAKE_INPUT_SCHEMA, output_schema: ONBOARDING_TAKE_RESULT_SCHEMA,
  // The platform finds the taker of a code folder by this (contract-design §2.3), naming no plugin.
  intake: { intake_id: "code_root", item_kind: "coding_session", accepts: [{ kind: "code_root" }] },
});

const id = { type: "string", minLength: 1, maxLength: 200 } as const;
const session = { session_id: id } as const;
const versionUuid = ARTIFACT_REFERENCE_SCHEMA.properties.version_uuid;
const round = { session_id: id, run_id: id } as const;
const sessionInput = closed(session), roundInput = closed(round);
/**
 * A session's fields, drafts and selections stay the route's own validation; the contract names the identity it acts on. The rest is
 * carried on whole (`additionalProperties: true`), so the action service does not drop the fields the route reads (W1-b).
 */
const open = <const F extends Record<string, unknown>, const R extends readonly (keyof F & string)[] = readonly (keyof F & string)[]>(properties: F, required?: R) =>
  ({ ...closed(properties, required), additionalProperties: true } as const);
const result: ActionSchema = { type: "object" };
const READS: readonly ActionAudience[] = ["user", "agent", "workflow", "mcp"];
/** Starting, steering and planning rounds change files in authorized directories: only the person at this computer does that. */
const LOCAL: readonly ActionAudience[] = ["user"];

type Translate<I> = {
  toInput(request: PluginRouteRequest): Partial<Record<keyof I, unknown>>;
  toRequest(input: I): Pick<PluginRouteRequest, "params" | "query" | "body"> & { method: PluginRouteMethod };
};
const entry = <I>(definition: ActionDefinition<I>, translate: Translate<I>) => ({ definition, ...translate });

const ACTION_TEXT = {
  "sessions.list": ["coding.action.sessions-list.title", "coding.action.sessions-list.description"],
  "sessions.create": ["coding.action.sessions-create.title", "coding.action.sessions-create.description"],
  "sessions.binding.read": ["coding.action.sessions-binding-read.title", "coding.action.sessions-binding-read.description"],
  "subject.state": ["coding.action.subject-state.title", "coding.action.subject-state.description"],
  "writers.remove": ["coding.action.writers-remove.title", "coding.action.writers-remove.description"],
  "subtasks.conversation": ["coding.action.subtasks-conversation.title", "coding.action.subtasks-conversation.description"],
  "subtasks.wait": ["coding.action.subtasks-wait.title", "coding.action.subtasks-wait.description"],
  "subtasks.request": ["coding.action.subtasks-request.title", "coding.action.subtasks-request.description"],
  "subtasks.command": ["coding.action.subtasks-command.title", "coding.action.subtasks-command.description"],
  "state": ["coding.action.state.title", "coding.action.state.description"],
  "sessions.read": ["coding.action.sessions-read.title", "coding.action.sessions-read.description"],
  "sessions.update": ["coding.action.sessions-update.title", "coding.action.sessions-update.description"],
  "runs.list": ["coding.action.runs-list.title", "coding.action.runs-list.description"],
  "runs.start": ["coding.action.runs-start.title", "coding.action.runs-start.description"],
  "images.keep": ["coding.action.images-keep.title", "coding.action.images-keep.description"],
  "images.read": ["coding.action.images-read.title", "coding.action.images-read.description"],
  "runs.control": ["coding.action.runs-control.title", "coding.action.runs-control.description"],
  "runs.queued": ["coding.action.runs-queued.title", "coding.action.runs-queued.description"],
  "reports.read": ["coding.action.reports-read.title", "coding.action.reports-read.description"],
  "reports.save": ["coding.action.reports-save.title", "coding.action.reports-save.description"],
  "reports.list": ["coding.action.reports-list.title", "coding.action.reports-list.description"],
  "artifacts.list": ["coding.action.artifacts-list.title", "coding.action.artifacts-list.description"],
  "changesets.read": ["coding.action.changesets-read.title", "coding.action.changesets-read.description"],
  "changesets.save": ["coding.action.changesets-save.title", "coding.action.changesets-save.description"],
  "plans.read": ["coding.action.plans-read.title", "coding.action.plans-read.description"],
  "plans.save": ["coding.action.plans-save.title", "coding.action.plans-save.description"],
  "plans.confirm": ["coding.action.plans-confirm.title", "coding.action.plans-confirm.description"],
  "background.stop": ["coding.action.background-stop.title", "coding.action.background-stop.description"],
} as const;

const define = <O>() => <const S extends ActionSchema>(name: keyof typeof ACTION_TEXT, title: string, description: string, operation: ActionShape, input: S,
  permissions: readonly string[], audiences: readonly ActionAudience[], execution?: ActionDefinition["action"]["execution"], scheduling?: "concurrent") =>
  createActionDefinition<InferActionInput<S>, O>(`coding.${name}`, operation, { title, title_text: { key: ACTION_TEXT[name][0] }, description, description_text: { key: ACTION_TEXT[name][1] }, ...(execution ? { execution } : {}), ...(scheduling ? { scheduling } : {}),
    audiences, permissions, subject_kinds: ["coding_session"], input_schema: input, output_schema: result });
function withActionText<I, O>(definition: ActionDefinition<I, O>, titleKey: string, descriptionKey: string): ActionDefinition<Readonly<I>, O> {
  return {
    capability_id: definition.capability_id,
    operation: definition.operation,
    action: { ...definition.action, title_text: { key: titleKey }, description_text: { key: descriptionKey } },
  };
}
const body = (request: PluginRouteRequest) => request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body as Record<string, unknown> : {};
const params = (input: InferActionInput<typeof sessionInput> & Partial<InferActionInput<typeof roundInput>>) =>
  ({ sessionId: input.session_id, ...(typeof input.run_id === "string" ? { runId: input.run_id } : {}) });
const without = <I extends Record<string, unknown>>(input: I, key: keyof I) =>
  Object.fromEntries(Object.entries<unknown>(input).filter(([name]) => name !== key));
const query = <I extends object>(input: I, keys: readonly (keyof I & string)[]) =>
  Object.fromEntries(keys.flatMap(key => input[key] == null ? [] : [[key, String(input[key])] as const]));
export function subjectRange(request: PluginRouteRequest) {
  const { cursor, page_size } = request.query;
  return { ...(cursor === undefined ? {} : { cursor }), ...(page_size === undefined ? {} : { page_size: Number(page_size) }) };
}
const NUMERIC_QUERY_KEYS = new Set(["window", "before", "history_before", "limit", "page_size", "revision"]);
const fromRequest = (request: PluginRouteRequest, keys: readonly string[] = []): Record<string, unknown> => ({ ...(request.params.sessionId ? { session_id: request.params.sessionId } : {}),
  ...(request.params.runId ? { run_id: request.params.runId } : {}),
  ...Object.fromEntries(keys.flatMap(key => {
    const raw = request.query[key];
    if (raw === undefined) return [];
    return [[key, NUMERIC_QUERY_KEYS.has(key) && raw !== "" ? Number(raw) : raw]];
  })) });

const sessionRecord = closed({ project_id: id, session_id: id, title: { type: "string" }, untitled: { type: "boolean" }, delegated: { type: "boolean" }, state: { type: "string" }, archived: { type: "boolean" },
  goal_id: { type: ["string", "null"] }, runtime_id: id, runtime_session_id: { type: ["string", "null"] }, created_at: { type: "string" }, updated_at: { type: "string" },
  execution_state: { enum: ["active", "archived", null] } });
const listSessions = define<unknown>()("sessions.list", "浏览编码会话", "本人分页查看活动或已归档会话；不读取执行正文", "query",
  closed({ archived: { type: "boolean" }, page_size: { type: "integer", minimum: 1 }, cursor: { type: ["string", "null"], minLength: 1, maxLength: 4096 } }, ["archived"]), ["artifact:read"], LOCAL);

const createSession = define<unknown>()("sessions.create", "新建编码会话",
  "新建一个编码会话；第一轮任务开始前不会调用模型",
  "local_write", closed({ title: { type: "string" } }, []), ["storage:private"], READS);
export const codingCreateSessionAction = { ...createSession, action: { ...createSession.action,
  output_schema: closed({ session: open({
    project_id: id, session_id: id, title: { type: "string" }, state: { const: "idle" }, archived: { const: false },
    goal_id: { type: "null" }, runtime_id: id, runtime_session_id: { type: "null" },
    created_at: { type: "string", format: "date-time" }, updated_at: { type: "string", format: "date-time" },
  }) }), result_subject: { id: "session.session_id", revision: "session.updated_at" },
  // The overview's 「从哪开始」 (contract-design §2.4): a blank session, in the words the home showed for it.
  intake: { intake_id: "session", item_kind: "coding_session", title: "编码会话", title_text: { key: "coding.intake.session.title" }, verb: "新建编码会话", describe: "一个新的编码会话：在本机代码文件夹里分几轮完成编码任务",
    accepts: [], examples: [], start: { title: "新建编码会话", title_text: { key: "coding.action.sessions-create.title" }, hint: "新建一个编码会话；第一轮任务开始前不会调用模型", hint_text: { key: "coding.action.sessions-create.description" } } } } };

const sessionBinding = define<unknown>()("sessions.binding.read", "读取会话的执行绑定",
  "本人只读当前业务会话的原执行引用与归档状态，不读取正文或创建执行",
  "query", sessionInput, ["artifact:read"], LOCAL);
const subjectState = define<unknown>()("subject.state", "编码会话的当前可见状态",
  "只读取当前会话是否归档或已不存在，不读取正文",
  "query", SUBJECT_STATE_INPUT_SCHEMA, ["artifact:read"], READS);

const childIdentity = { ...round, child_id: id } as const;
const childSession = closed(childIdentity);
const childParams = (input: InferActionInput<typeof childSession>) => ({ ...params(input), childId: input.child_id });
const childInput = (request: PluginRouteRequest, keys: readonly string[] = []) => ({ ...fromRequest(request, keys), child_id: request.params.childId });

/** Coding's business surface: the Runtime instance redeems these, and the matching routes only forward to them. */
export const codingRouteActions: Readonly<Record<string, { definition: ActionDefinition<Record<string, unknown>, unknown> } & Translate<Record<string, unknown>>>> = {
  "coding.remove-writer-directory": entry(define<unknown>()("writers.remove", "移除独立工作树", "发起工作树移除审查；本人确认后删除，未提交内容会丢失，已提交分支保留", "local_write",
      closed({ workspace_id: id, worktree_id: id, operation_id: id }), ["workspace:read", "vcs:run"], LOCAL), {
    toInput: request => ({ workspace_id: request.params.workspaceId, worktree_id: request.params.worktreeId, operation_id: body(request).operation_id }),
    toRequest: input => ({ method: "POST", params: { workspaceId: input.workspace_id, worktreeId: input.worktree_id }, query: {}, body: { operation_id: input.operation_id } }) }),
  "coding.read-subtask-conversation": entry(define<unknown>()("subtasks.conversation", "Read child conversation", "Read the original child history and exact execution binding", "query", childSession, ["artifact:read"], LOCAL), {
    toInput: request => childInput(request), toRequest: input => ({ method: "GET", params: childParams(input), query: {}, body: {} }) }),
  "coding.wait-subtask-conversation": entry(define<unknown>()("subtasks.wait", "Wait for child progress", "Read after an event, including after the parent ended", "query",
      closed({ ...childIdentity, since: { type: "string", maxLength: 200 }, timeout: { type: "string", pattern: "^[0-9]{1,5}$" } }, childSession.required), ["artifact:read"], LOCAL, { timeout_ms: 30_000 }, "concurrent"), {
    toInput: request => childInput(request, ["since", "timeout"]), toRequest: input => ({ method: "GET", params: childParams(input), query: query(input, ["since", "timeout"]), body: {} }) }),
  "coding.check-subtask-request": entry(define<unknown>()("subtasks.request", "Check original child request", "Query without repeating input or execution", "query", closed({ ...childIdentity, request_id: id }), ["artifact:read"], LOCAL), {
    toInput: request => childInput(request, ["request_id"]), toRequest: input => ({ method: "GET", params: childParams(input), query: query(input, ["request_id"]), body: {} }) }),
  "coding.command-subtask": entry(define<unknown>()("subtasks.command", "Speak to or control a child", "Use the trusted person entry and the frozen child execution", "local_write", closed({ ...childIdentity, command: { type: "object" } }), ["artifact:read", "storage:private"], LOCAL, undefined, "concurrent"), {
    toInput: request => ({ ...childInput(request), command: body(request) }), toRequest: input => ({ method: "POST", params: childParams(input), query: {}, body: input.command }) }),
  "coding.session-binding": entry({ ...sessionBinding, action: { ...sessionBinding.action,
        input_type: MEMORY_SESSION_BINDING_INPUT_TYPE, output_type: MEMORY_SESSION_BINDING_OUTPUT_TYPE,
        output_schema: closed({ session_id: id, project_id: id, archived: { type: "boolean" }, runtime: { anyOf: [{ type: "null" },
          closed({ runtime_id: id, session_id: id })] } }) } }, {
    toInput: request => fromRequest(request), toRequest: input => ({ method: "GET", params: params(input), query: {}, body: {} }) }),
  // One session as a subject: its title, state and latest rounds, by the shared protocol (the Assistant, references).
  "coding.subject-state": entry({ ...subjectState, action: { ...subjectState.action,
        input_type: SUBJECT_REFERENCE_TYPE, output_type: SUBJECT_STATE_TYPE, output_schema: SUBJECT_STATE_OUTPUT_SCHEMA } }, {
    toInput: request => ({ subject_id: request.params.sessionId }), toRequest: input => ({ method: "GET", params: { sessionId: input.subject_id }, query: {}, body: {} }) }),
  "coding.subject": entry(withActionText(defineSubjectContextAction("coding.subject.read", "coding_session", "编码会话", ["artifact:read"]),
      "coding.action.subject-read.title", "coding.action.subject-read.description"), {
    toInput: request => ({ subject_id: request.params.sessionId, ...subjectRange(request) }),
    toRequest: input => ({ method: "GET", params: { sessionId: input.subject_id }, query: query(input, ["cursor", "page_size"]), body: {} }) }),
  // System search: every session of the project by version; its text is read back through `coding.subject`.
  "coding.search-entries": entry(withActionText(defineSearchEntriesAction("coding.search.entries", [{ kind: "coding_session", title: "编码会话", surface: CODING_PLUGIN_ID, glyph: "code" }], "编码会话", ["artifact:read"]),
      "coding.action.search-entries.title", "coding.action.search-entries.description"), {
    toInput: request => ({ cursor: typeof request.query.cursor === "string" && request.query.cursor ? request.query.cursor : null, limit: Number(request.query.limit ?? 500) }),
    toRequest: input => ({ method: "GET", params: {}, query: query(input, ["cursor", "limit"]), body: {} }) }),
  "coding.list-sessions": entry({ ...listSessions, action: { ...listSessions.action,
      output_schema: closed({ items: { type: "array", items: sessionRecord }, next_cursor: { type: ["string", "null"] } }) } }, {
    toInput: request => ({ archived: request.query.archived === "true" ? true : request.query.archived === "false" ? false : request.query.archived, ...fromRequest(request, ["page_size", "cursor"]) }),
    toRequest: input => ({ method: "GET", params: {}, query: { archived: String(input.archived), ...query(input, ["page_size", "cursor"]) }, body: {} }) }),
  "coding.state": entry(define<unknown>()("state", "Coding 概况", "读取本项目的编码会话、可用模型、运行时、方法与当前工作目录", "query", closed({ workspace_id: id }, []), ["artifact:read"], READS), {
    toInput: request => fromRequest(request, ["workspace_id"]), toRequest: input => ({ method: "GET", params: {}, query: query(input, ["workspace_id"]), body: {} }) }),
  "coding.create-session": entry(codingCreateSessionAction, {
    toInput: request => body(request).title === undefined ? {} : { title: body(request).title }, toRequest: input => ({ method: "POST", params: {}, query: {}, body: input }) }),
  "coding.read-session": entry(define<unknown>()("sessions.read", "读取编码会话", "读取会话、最近几轮执行与草稿；window 限制完整读取的轮次", "query",
      closed({ ...session, window: { type: "integer", minimum: 1, maximum: 50 }, known: { type: "string", maxLength: 20_000 }, earlier: { type: "string", maxLength: 200 } }, ["session_id"]), ["artifact:read"], READS), {
    toInput: request => fromRequest(request, ["window", "known", "earlier"]), toRequest: input => ({ method: "GET", params: params(input), query: query(input, ["window", "known", "earlier"]), body: {} }) }),
  "coding.update-session": entry(define<unknown>()("sessions.update", "修改编码会话", "改名、归档，或保存草稿、材料、技能、角色、预算等本会话设置（草稿按最后写入生效并返回被覆盖草稿供一键撤销）", "local_write", open({ ...session, expected_input_revision: { type: "integer", minimum: 0 } }, ["session_id"]), ["storage:private"], LOCAL), {
    toInput: request => ({ ...body(request), session_id: request.params.sessionId }), toRequest: input => ({ method: "PATCH", params: params(input), query: {}, body: without(input, "session_id") }) }),
  "coding.read-runs": entry(define<unknown>()("runs.list", "编码会话的轮次", "分页读取一个编码会话里更早的执行轮次（用 before 往前翻，每页最多 50 条）；只读，不改变会话", "query",
      closed({ ...session, before: { type: "integer", minimum: 0 }, history_before: {type:"integer",minimum:0}, limit: { type: "integer", minimum: 1, maximum: 50 } }, ["session_id"]), ["artifact:read"], READS), {
    toInput: request => fromRequest(request, ["before", "history_before", "limit"]), toRequest: input => ({ method: "GET", params: params(input), query: query(input, ["before", "history_before", "limit"]), body: {} }) }),
  // A long session may first have the round's own model write a digest of its earlier rounds: that wait runs beside the project's queue.
  "coding.start-run": entry(define<unknown>()("runs.start", "开始一轮编码", "在已授权的工作目录按所选方式（讨论、规划、修改、执行、评审、并行写入）开始一轮；写操作仍经审查", "local_write",
      open({ ...session, task: { type: "string", description: "这一轮要做的事；按已确认的计划开始，或重新回答上一轮的提问时可以不写" }, command_prompt: { const: true }, intent: { enum: ["discuss", "plan", "edit", "execute", "review", "collaborate", "parallel"] }, workspace_id: id, worktree_id: id, provider_id: id, model_id: id }, ["session_id", "intent", "workspace_id", "provider_id", "model_id"]),
      ["artifact:read", "storage:private"], LOCAL, { cost: "metered" }, "concurrent"), {
    toInput: request => ({ ...body(request), session_id: request.params.sessionId }), toRequest: input => ({ method: "POST", params: params(input), query: {}, body: without(input, "session_id") }) }),
  // A picture pasted into the composer, kept by the platform as this session's attachment (A3); the material service reads only inside an action.
  "coding.attachments": entry(define<unknown>()("images.keep", "存下一张图片", "把贴进输入框的一张图片存成这个会话的附件，供下一轮发给模型；只收 PNG、JPEG、GIF、WebP，5 MB 以内", "local_write",
      closed({ ...session, name: { type: "string", minLength: 1 }, data: { type: "string", minLength: 1, maxLength: 7_000_000 } }), ["materials:read"], LOCAL, undefined, "concurrent"), {
    toInput: request => ({ ...body(request), session_id: request.params.sessionId }), toRequest: input => ({ method: "POST", params: params(input), query: {}, body: without(input, "session_id") }) }),
  "coding.round-images": entry(define<unknown>()("images.read", "读取一轮带的图片", "读回某一轮发给模型的图片；只读，只认这一轮带过的", "query",
      roundInput, ["materials:read"], LOCAL, undefined, "concurrent"), {
    toInput: request => fromRequest(request),
    toRequest: input => ({ method: "GET", params: params(input), query: {}, body: {} }) }),
  "coding.control-run": entry(define<unknown>()("runs.control", "控制编码轮次", "回答提问、补充要求（可指向要纠正的那条）、撤回还没交给模型的补充、暂停、继续或停止正在进行的一轮，或把它从下一次模型调用起换到另一个已配置的模型", "local_write",
      codingRunControlInput, [], LOCAL), {
    toInput: request => controlInput({ ...body(request), session_id: request.params.sessionId }), toRequest: input => ({ method: "POST", params: params(input), query: {}, body: without(input, "session_id") }) }),
  // Starting a parked round now keeps its follower, a job only a checked command may keep (PG-038).
  "coding.queued-round": entry(define<unknown>()("runs.queued", "现在开始或放弃等待", "停在等待上的会话：现在就开始下一轮（这个等待由你接手），或放弃这个等待", "local_write",
      closed({ ...session, wait_id: id, action: { enum: ["start", "cancel"] } }), ["artifact:read", "storage:private"], LOCAL, { cost: "metered" }, "concurrent"), {
    toInput: request => ({ ...body(request), session_id: request.params.sessionId }), toRequest: input => ({ method: "POST", params: params(input), query: {}, body: without(input, "session_id") }) }),
  "coding.read-report": entry(define<unknown>()("reports.read", "读取执行报告", "读取一轮的固定报告；没有固定版本时按这一轮的记录生成预览", "query",
      closed({ ...round, version_uuid: versionUuid, fixed: { type: "boolean" } }, ["session_id", "run_id"]), ["artifact:read"], READS), {
    toInput: request => ({ ...fromRequest(request, ["version_uuid"]), ...(request.query.fixed === "1" ? { fixed: true } : {}) }),
    toRequest: input => ({ method: "GET", params: params(input), query: { ...query(input, ["version_uuid"]), ...(input.fixed ? { fixed: "1" } : {}) }, body: {} }) }),
  "coding.save-report": entry(define<unknown>()("reports.save", "保存执行报告", "把已结束的一轮保存为固定版本报告；重复保存返回原版本", "local_write", roundInput, ["artifact:read", "artifact:write"], LOCAL), {
    toInput: request => fromRequest(request), toRequest: input => ({ method: "POST", params: params(input), query: {}, body: {} }) }),
  "coding.reports": entry(define<unknown>()("reports.list", "执行报告目录", "列出本项目已保存的固定执行报告（每份是某个会话某一轮的结果）；只读。还没有固定版本的某一轮不在这里，用「读取执行报告」预览", "query", closed({}), ["artifact:read"], READS), {
    toInput: () => ({}), toRequest: () => ({ method: "GET", params: {}, query: {}, body: {} }) }),
  "coding.artifacts": entry(define<unknown>()("artifacts.list", "编码成果目录", "列出本项目已保存的报告与变更", "query", closed({ version_uuid: versionUuid }, []), ["artifact:read"], READS), {
    toInput: request => fromRequest(request, ["version_uuid"]), toRequest: input => ({ method: "GET", params: {}, query: query(input, ["version_uuid"]), body: {} }) }),
  "coding.read-changeset": entry(define<unknown>()("changesets.read", "读取变更", "读取一轮的固定变更；没有固定版本时按这一轮的记录生成预览。只要增减行数时传 stats：只回每个文件落盘后的净增减行，不带文件内容；没有写入落盘时是 0 行，有写入失败或结果不明、或同一文件多次写入对不上时 stats 为 null", "query",
      closed({ ...round, version_uuid: versionUuid, fixed: { type: "boolean" }, stats: { type: "boolean" } }, ["session_id", "run_id"]), ["artifact:read"], READS), {
    toInput: request => ({ ...fromRequest(request, ["version_uuid"]), ...(request.query.fixed === "1" ? { fixed: true } : {}), ...(request.query.stats === "1" ? { stats: true } : {}) }),
    toRequest: input => ({ method: "GET", params: params(input), query: { ...query(input, ["version_uuid"]), ...(input.fixed ? { fixed: "1" } : {}), ...(input.stats ? { stats: "1" } : {}) }, body: {} }) }),
  "coding.save-changeset": entry(define<unknown>()("changesets.save", "保存变更", "把一轮的改动保存为固定版本变更；重复保存返回原版本", "local_write", roundInput, ["artifact:read", "artifact:write"], LOCAL), {
    toInput: request => fromRequest(request), toRequest: input => ({ method: "POST", params: params(input), query: {}, body: {} }) }),
  "coding.read-plan": entry(define<unknown>()("plans.read", "读取编码计划", "读取会话当前计划，或一个已确认的固定修订", "query",
      closed({ ...session, version_uuid: versionUuid, revision: { type: "integer", minimum: 1 } }, ["session_id"]), ["artifact:read"], READS), {
    toInput: request => fromRequest(request, ["version_uuid", "revision"]), toRequest: input => ({ method: "GET", params: params(input), query: query(input, ["version_uuid", "revision"]), body: {} }) }),
  "coding.save-plan": entry(define<unknown>()("plans.save", "保存编码计划", "从规划轮次形成计划，或保存修改后的计划", "local_write",
      open(session), ["storage:private"], LOCAL), {
    toInput: request => ({ ...body(request), session_id: request.params.sessionId }), toRequest: input => ({ method: "POST", params: params(input), query: {}, body: without(input, "session_id") }) }),
  "coding.confirm-plan": entry(define<unknown>()("plans.confirm", "确认编码计划", "把当前计划确认为固定版本，之后可按此计划执行", "local_write",
      closed({ ...session, expected_revision: { type: "integer", minimum: 1, description: "本人看过的计划修订号；计划在这之后改过就不确认" } }), ["artifact:read", "artifact:write"], LOCAL), {
    toInput: request => ({ ...body(request), session_id: request.params.sessionId }), toRequest: input => ({ method: "POST", params: params(input), query: {}, body: without(input, "session_id") }) }),
  // The table of background tasks offers this as a row's command (home-background.ts): the same stop the session's own panel has.
  "coding.background-stop": entry(define<unknown>()("background.stop", "停止后台命令", "停止会话里一条还在跑的后台命令，与会话面板里的停止相同", "local_write",
      closed({ ...session, task_id: id }), ["artifact:read", "storage:private"], LOCAL), {
    toInput: request => ({ session_id: request.params.sessionId, task_id: request.params.taskId }),
    toRequest: input => ({ method: "POST", params: { ...params(input), taskId: input.task_id }, query: {}, body: {} }) }),
};
export const CODING_ACTIONS: readonly ActionDefinition[] = Object.values(codingRouteActions).map(entry => entry.definition);
