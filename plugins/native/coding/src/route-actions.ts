import { MATERIAL_NOTICE_OFFSETS_SCHEMA } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { AGENT_TEXT_MATERIAL_ID_CHARS } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CODING_PLUGIN_ID } from "./contract.js";
import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { objectSchema as closed, createActionDefinition, type ActionShape, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { SUBJECT_REFERENCE_TYPE, SUBJECT_STATE_TYPE, SUBJECT_STATE_INPUT_SCHEMA, SUBJECT_STATE_OUTPUT_SCHEMA, defineSearchEntriesAction, defineSubjectContextAction, type ActionAudience, type ActionDefinition, type ActionSchema, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_SESSION_BINDING_INPUT_TYPE, MEMORY_SESSION_BINDING_OUTPUT_TYPE } from "@molis-ai/molis-work-contracts/services/memory";
import { KNOWLEDGE_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/knowledge";
import { ONBOARDING_CODE_ROOT_TAKE_INPUT_SCHEMA, ONBOARDING_TAKE_RESULT_SCHEMA, type OnboardingTakeResult } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import type { PluginRouteMethod, PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codingRunControlInput, controlInput } from "./run-inputs.js";
import { codingErrors } from "./words.js";

/**
 * Coding takes the person's code folder from onboarding (batch12-design §7.4, decision 43②): the platform finds it by
 * its intake (`accepts: [{ kind: "code_root" }]`) and calls this as the person, once the folder is the project's output. Only the person can call it.
 */
export const codingOnboardingTake = createActionDefinition<InferActionInput<typeof ONBOARDING_CODE_ROOT_TAKE_INPUT_SCHEMA>, OnboardingTakeResult>("coding.onboarding.take", "local_write", { owner_only: true,
  title: "在 Coding 中打开初次设置所选的代码目录", title_text: { key: "coding.action.onboarding-take.title" },
  description: "Hand the code folder chosen during onboarding to Coding by opening a session with its brought-in materials.", description_text: { key: "coding.action.onboarding-take.description" },
  audiences: ["user"], permissions: ["storage:private"], subject_kinds: ["coding_session"],
  input_schema: ONBOARDING_CODE_ROOT_TAKE_INPUT_SCHEMA, output_schema: ONBOARDING_TAKE_RESULT_SCHEMA, result_subject: { id: "open.item_id" },
  // The platform finds the taker of a code folder by this (contract-design §2.3), naming no plugin.
  intake: { intake_id: "code_root", item_kind: "coding_session", accepts: [{ kind: "code_root" }] },
});

/** Coding's own drafts: the commit message and the title of an untitled session (`drafts.ts`). */
const DRAFT_INPUT = closed({ prompt: { type: "string", enum: ["coding.commit-draft", "coding.session-title"] }, material: { type: "string", minLength: 1, pattern: "\\S" },
  /** The conversation a title is for. */ session_id: { type: "string", minLength: 1, maxLength: 200 },
  model_selection: closed({ provider_id: { type: "string", minLength: 1 }, model_id: { type: "string", minLength: 1 } }) } as const, ["prompt", "material"]);
export type CodingDraftRequest = InferActionInput<typeof DRAFT_INPUT>;
export interface CodingDraftResult {
  text: string;
  /** The model reached its output limit; what it wrote is kept. */
  truncated: boolean;
  /** For a draft with fields: the answer that fits them. One that does not is a paid answer all the same, kept in `text` (decision 70). */
  value?: unknown;
  json_invalid?: true;
  /** Tokens the call used, when the provider reported them. */
  usage: { input: number; output: number } | null;
}
export const codingWriteDraft = createActionDefinition<InferActionInput<typeof DRAFT_INPUT>, CodingDraftResult>("coding.drafts.write", "local_write", { owner_only: true,
  title: "起草提交说明或对话标题", title_text: { key: "coding.action.drafts-write.title" },
  description: "Draft a commit message or a session title from the supplied material. No conversation or round is created.",
  description_text: { key: "coding.action.drafts-write.description" },
  // Asked for as the person whose page or call wants the draft, and as Coding itself from its background jobs.
  audiences: ["user", "plugin"], permissions: ["model:invoke"], subject_kinds: [], scheduling: "concurrent", execution: { cost: "metered" }, invalidates: [],
  input_schema: DRAFT_INPUT,
  output_schema: { type: "object", required: ["text", "truncated", "usage"], properties: { text: { type: "string" }, truncated: { type: "boolean" }, value: {}, json_invalid: { const: true },
    usage: { anyOf: [{ type: "null" }, closed({ input: { type: "integer", minimum: 0 }, output: { type: "integer", minimum: 0 } })] } } },
});

/** A passage kept for a session (excerpts.ts), read back by whoever its reference was given to: the round's Host, as Coding. It is listed nowhere. */
export const CODING_EXCERPT_KIND = "coding_text_excerpt";

const id = { type: "string", minLength: 1, maxLength: 200 } as const;
const session = { session_id: id } as const;
const versionUuid = ARTIFACT_REFERENCE_SCHEMA.properties.version_uuid;
const round = { session_id: id, run_id: id } as const;
const sessionInput = closed(session), roundInput = closed(round);
/** One change of the person's to a plan (`CodingPlanChange`). */
const PLAN_CHANGE = { oneOf: [
  closed({ kind: { const: "skip" }, step: id, skipped: { type: "boolean" } }),
  closed({ kind: { enum: ["title", "acceptance", "note"] }, step: id, text: { type: "string" } }),
  closed({ kind: { const: "move" }, step: id, by: { enum: [-1, 1] } }),
  closed({ kind: { const: "add" }, title: { type: "string", minLength: 1 } }),
  closed({ kind: { const: "answer" }, question: id, answer: { anyOf: [closed({ option: { type: "integer", minimum: 0 } }), closed({ words: { type: "string", minLength: 1 } }), { type: "null" }] } }),
] } as const;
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
  "sessions.discard": ["coding.action.sessions-discard.title", "coding.action.sessions-discard.description"],
  "sessions.binding.read": ["coding.action.sessions-binding-read.title", "coding.action.sessions-binding-read.description"],
  "subject.state": ["coding.action.subject-state.title", "coding.action.subject-state.description"],
  "worktrees.remove": ["coding.action.worktrees-remove.title", "coding.action.worktrees-remove.description"],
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
  "excerpts.keep": ["coding.action.excerpts-keep.title", "coding.action.excerpts-keep.description"],
  "images.read": ["coding.action.images-read.title", "coding.action.images-read.description"],
  "sources.read": ["coding.action.sources-read.title", "coding.action.sources-read.description"],
  "runs.control": ["coding.action.runs-control.title", "coding.action.runs-control.description"],
  "runs.queued": ["coding.action.runs-queued.title", "coding.action.runs-queued.description"],
  "reports.read": ["coding.action.reports-read.title", "coding.action.reports-read.description"],
  "reports.save": ["coding.action.reports-save.title", "coding.action.reports-save.description"],
  "reports.list": ["coding.action.reports-list.title", "coding.action.reports-list.description"],
  "artifacts.list": ["coding.action.artifacts-list.title", "coding.action.artifacts-list.description"],
  "changesets.read": ["coding.action.changesets-read.title", "coding.action.changesets-read.description"],
  "changesets.save": ["coding.action.changesets-save.title", "coding.action.changesets-save.description"],
  "plans.read": ["coding.action.plans-read.title", "coding.action.plans-read.description"],
  "plans.code": ["coding.action.plans-code.title", "coding.action.plans-code.description"],
  "plans.document": ["coding.action.plans-document.title", "coding.action.plans-document.description"],
  "plans.change": ["coding.action.plans-change.title", "coding.action.plans-change.description"],
  "background.stop": ["coding.action.background-stop.title", "coding.action.background-stop.description"],
  "sessions.end": ["coding.action.sessions-end.title", "coding.action.sessions-end.description"],
} as const;

const define = <O>() => <const S extends ActionSchema>(name: keyof typeof ACTION_TEXT, title: string, description: string, operation: ActionShape, input: S,
  permissions: readonly string[], audiences: readonly ActionAudience[], execution?: ActionDefinition["action"]["execution"], scheduling?: "concurrent") =>
  createActionDefinition<InferActionInput<S>, O>(`coding.${name}`, operation, { owner_only: true, title, title_text: { key: ACTION_TEXT[name][0] }, description, description_text: { key: ACTION_TEXT[name][1] }, ...(execution ? { execution } : {}), ...(scheduling ? { scheduling } : {}),
    audiences, permissions, subject_kinds: ["coding_session"], input_schema: input, output_schema: result,
    ...([input, ...(input.oneOf as readonly ActionSchema[] | undefined) ?? []].some(one => (one.properties as Readonly<Record<string, unknown>> | undefined)?.session_id) ? { input_subject: { id: "session_id" } } : {}) });
/** It acts on a folder of the project and on no session. */
const aboutNoSession = <I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, result_subject: false } });
function withActionText<I, O>(definition: ActionDefinition<I, O>, description: string, titleKey: string, descriptionKey: string): ActionDefinition<Readonly<I>, O> {
  return {
    capability_id: definition.capability_id,
    operation: definition.operation,
    action: { ...definition.action, owner_only: true, description, title_text: { key: titleKey }, description_text: { key: descriptionKey } },
  };
}
const body = (request: PluginRouteRequest) => isRecord(request.body) ? request.body : {};
const sessionBody = (request: PluginRouteRequest) => ({ ...body(request), session_id: request.params.sessionId });
const params = (input: InferActionInput<typeof sessionInput> & Partial<InferActionInput<typeof roundInput>>) =>
  ({ sessionId: input.session_id, ...(typeof input.run_id === "string" ? { runId: input.run_id } : {}) });
const without = <I extends Record<string, unknown>>(input: I, key: keyof I) =>
  Object.fromEntries(Object.entries<unknown>(input).filter(([name]) => name !== key));
const postSession = (input: Parameters<typeof params>[0]) =>
  ({ method: "POST" as const, params: params(input), query: {}, body: without(input, "session_id") });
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

const sessionRecord = closed({ project_id: id, session_id: id, title: { type: "string" }, untitled: { type: "boolean" }, state: { type: "string" }, archived: { type: "boolean" },
  goal_id: { type: ["string", "null"] }, runtime_id: id, runtime_session_id: { type: ["string", "null"] }, created_at: { type: "string" }, updated_at: { type: "string" },
  execution_state: { enum: ["active", "archived", null] } });
const listSessions = define<unknown>()("sessions.list", "浏览 Coding 对话", "Browse active or archived coding sessions page by page without reading run content.",
  "query",
  closed({ archived: { type: "boolean" }, page_size: { type: "integer", minimum: 1 }, cursor: { type: ["string", "null"], minLength: 1, maxLength: 4096 } }, ["archived"]), ["artifact:read"], LOCAL);

const createSession = define<unknown>()("sessions.create", "新建 Coding 对话",
  "Create a coding session. The first model call occurs when a turn starts.",
  "local_write", closed({ title: { type: "string" } }, []), ["storage:private"], READS);
export const codingCreateSessionAction = { ...createSession, action: { ...createSession.action,
  output_schema: closed({ session: open({
    project_id: id, session_id: id, title: { type: "string" }, state: { const: "idle" }, archived: { const: false },
    goal_id: { type: "null" }, runtime_id: id, runtime_session_id: { type: "null" },
    created_at: { type: "string", format: "date-time" }, updated_at: { type: "string", format: "date-time" },
  }) }), // No version: a session goes on, so what it says later is not somebody else's change to what was made.
  result_subject: { id: "session.session_id" },
  undo: { capability_id: "coding.sessions.discard", input: { session_id: "session.session_id", updated_at: "session.updated_at" } },
  // The overview's 「从哪开始」 (contract-design §2.4): a blank session, in the words the home showed for it.
  intake: { intake_id: "session", item_kind: "coding_session", title: "Coding 对话", title_text: { key: "coding.intake.session.title" }, verb: "新建 Coding 对话", describe: "一个新的 Coding 对话：在本机代码文件夹里分几轮完成编码任务",
    accepts: [], examples: [], start: { title: "新建 Coding 对话", title_text: { key: "coding.action.sessions-create.title" }, hint: "新建一个 Coding 对话；第一轮任务开始前不会调用模型", hint_text: { key: "coding.action.sessions-create.description" } } } } };

const discardSession = define<unknown>()("sessions.discard", "撤销新建 Coding 对话",
  "Take back a coding session just created, with the updated_at it was created with. Refused once anything was written, chosen or run in it.",
  "local_write", closed({ ...session, updated_at: { type: "string" } }), ["storage:private"], READS);

const sessionBinding = define<unknown>()("sessions.binding.read", "读取对话的执行绑定",
  "Read only the session's original execution reference and archive state without reading content or starting a run.",
  "query", sessionInput, ["artifact:read"], LOCAL);
const subjectState = define<unknown>()("subject.state", "Coding 对话的当前可见状态",
  "Check only whether the session is archived or no longer exists without reading its content.",
  "query", SUBJECT_STATE_INPUT_SCHEMA, ["artifact:read"], READS);

const childIdentity = { ...round, child_id: id } as const;
const childSession = closed(childIdentity);
const childParams = (input: InferActionInput<typeof childSession>) => ({ ...params(input), childId: input.child_id });
const childInput = (request: PluginRouteRequest, keys: readonly string[] = []) => ({ ...fromRequest(request, keys), child_id: request.params.childId });

const excerptReader = withActionText(defineSubjectContextAction("coding.excerpts.read", CODING_EXCERPT_KIND, "coding text excerpt", ["artifact:read"]),
  "Read a passage the person brought into a coding session from elsewhere, as it was when they chose it.", "coding.action.excerpts-read.title", "coding.action.excerpts-read.description");
// Not the person's alone (`owner_only`): sent into a round under way, a passage is only named to the model, which then reads it itself.
const { owner_only: _owner, ...excerptRead } = excerptReader.action;

/** Coding's business surface: the Runtime instance redeems these, and the matching routes only forward to them. */
export const codingRouteActions: Readonly<Record<string, { definition: ActionDefinition<Record<string, unknown>, unknown> } & Translate<Record<string, unknown>>>> = {
  "coding.remove-worktree": entry(aboutNoSession(define<unknown>()("worktrees.remove", "移除独立工作树", "Request review before removing an independent worktree. Removal discards uncommitted changes and preserves the branch and its commits.",
      "local_write",
      closed({ workspace_id: id, worktree_id: id, operation_id: id }), ["workspace:read", "vcs:run"], LOCAL)), {
    toInput: request => ({ workspace_id: request.params.workspaceId, worktree_id: request.params.worktreeId, operation_id: body(request).operation_id }),
    toRequest: input => ({ method: "POST", params: { workspaceId: input.workspace_id, worktreeId: input.worktree_id }, query: {}, body: { operation_id: input.operation_id } }) }),
  "coding.read-subtask-conversation": entry(define<unknown>()("subtasks.conversation", "Read child conversation", "Read the sub-task's original conversation history and exact execution binding.",
      "query", childSession, ["artifact:read"], LOCAL), {
    toInput: request => childInput(request), toRequest: input => ({ method: "GET", params: childParams(input), query: {}, body: {} }) }),
  "coding.wait-subtask-conversation": entry(define<unknown>()("subtasks.wait", "Wait for child progress", "Read sub-task updates after a given event, including after the parent turn has ended.",
      "query",
      closed({ ...childIdentity, since: { type: "string", maxLength: 200 }, timeout: { type: "string", pattern: "^[0-9]{1,5}$" } }, childSession.required), ["artifact:read"], LOCAL, { timeout_ms: 30_000 }, "concurrent"), {
    toInput: request => childInput(request, ["since", "timeout"]), toRequest: input => ({ method: "GET", params: childParams(input), query: query(input, ["since", "timeout"]), body: {} }) }),
  "coding.check-subtask-request": entry(define<unknown>()("subtasks.request", "Check original child request", "Check the status of an original sub-task request without repeating input or execution.",
      "query", closed({ ...childIdentity, request_id: id }), ["artifact:read"], LOCAL), {
    toInput: request => childInput(request, ["request_id"]), toRequest: input => ({ method: "GET", params: childParams(input), query: query(input, ["request_id"]), body: {} }) }),
  "coding.command-subtask": entry(define<unknown>()("subtasks.command", "Speak to or control a child", "Send a message or control command to a bound sub-task through your personal entry.",
      "local_write", closed({ ...childIdentity, command: { type: "object" } }), ["artifact:read", "storage:private"], LOCAL, undefined, "concurrent"), {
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
  "coding.subject": entry(withActionText(defineSubjectContextAction("coding.subject.read", "coding_session", "coding session", ["artifact:read"]),
      "Read a coding session's title, status, and summary for references and assistant context.", "coding.action.subject-read.title", "coding.action.subject-read.description"), {
    toInput: request => ({ subject_id: request.params.sessionId, ...subjectRange(request) }),
    toRequest: input => ({ method: "GET", params: { sessionId: input.subject_id }, query: query(input, ["cursor", "page_size"]), body: {} }) }),
  // System search: every session of the project by version; its text is read back through `coding.subject`.
  "coding.search-entries": entry(withActionText(defineSearchEntriesAction("coding.search.entries", [{ kind: "coding_session", title: "Coding session", title_text: { key: "coding.intake.session.title" }, surface: CODING_PLUGIN_ID, glyph: "code", watchable: true }], "coding sessions", ["artifact:read"]),
      "List versioned coding session index entries for this project. Full content is read separately.", "coding.action.search-entries.title", "coding.action.search-entries.description"), {
    toInput: request => ({ cursor: typeof request.query.cursor === "string" && request.query.cursor ? request.query.cursor : null, limit: Number(request.query.limit ?? 500) }),
    toRequest: input => ({ method: "GET", params: {}, query: query(input, ["cursor", "limit"]), body: {} }) }),
  "coding.list-sessions": entry({ ...listSessions, action: { ...listSessions.action,
      output_schema: closed({ items: { type: "array", items: sessionRecord }, next_cursor: { type: ["string", "null"] } }) } }, {
    toInput: request => ({ archived: request.query.archived === "true" ? true : request.query.archived === "false" ? false : request.query.archived, ...fromRequest(request, ["page_size", "cursor"]) }),
    toRequest: input => ({ method: "GET", params: {}, query: { archived: String(input.archived), ...query(input, ["page_size", "cursor"]) }, body: {} }) }),
  "coding.state": entry(define<unknown>()("state", "Coding 概况", "Read this project's coding sessions, available models, runtimes, skills, and current workspace folder.",
      "query", closed({ workspace_id: id }, []), ["artifact:read"], READS), {
    toInput: request => fromRequest(request, ["workspace_id"]), toRequest: input => ({ method: "GET", params: {}, query: query(input, ["workspace_id"]), body: {} }) }),
  "coding.create-session": entry(codingCreateSessionAction, {
    toInput: request => body(request).title === undefined ? {} : { title: body(request).title }, toRequest: input => ({ method: "POST", params: {}, query: {}, body: input }) }),
  "coding.discard-session": entry({ ...discardSession, action: { ...discardSession.action, removes_subject: true } }, { toInput: sessionBody, toRequest: postSession }),
  "coding.read-session": entry(define<unknown>()("sessions.read", "读取 Coding 对话", "Read a session, its recent turns, and drafts, with an optional window limiting full turn details.",
      "query",
      closed({ ...session, window: { type: "integer", minimum: 1, maximum: 50 }, known: { type: "string", maxLength: 20_000 }, earlier: { type: "string", maxLength: 200 }, history: { type: "string", maxLength: 200 } }, ["session_id"]), ["artifact:read"], READS), {
    toInput: request => fromRequest(request, ["window", "known", "earlier", "history"]), toRequest: input => ({ method: "GET", params: params(input), query: query(input, ["window", "known", "earlier", "history"]), body: {} }) }),
  "coding.update-session": entry(define<unknown>()("sessions.update", "修改 Coding 对话", "Rename or archive a session, or update its settings, materials and drafts. A newer draft replaces the old one and returns the previous draft for undo.",
      "local_write", open({ ...session, expected_input_revision: { type: "integer", minimum: 0 } }, ["session_id"]), ["storage:private"], LOCAL), {
    toInput: sessionBody, toRequest: input => ({ method: "PATCH", params: params(input), query: {}, body: without(input, "session_id") }) }),
  "coding.read-runs": entry(define<unknown>()("runs.list", "Coding 对话的轮次", "Read earlier turns of a coding session page by page (up to 50 per page). Read-only.",
      "query",
      closed({ ...session, before: { type: "integer", minimum: 0 }, history_before: {type:"integer",minimum:0}, limit: { type: "integer", minimum: 1, maximum: 50 } }, ["session_id"]), ["artifact:read"], READS), {
    toInput: request => fromRequest(request, ["before", "history_before", "limit"]), toRequest: input => ({ method: "GET", params: params(input), query: query(input, ["before", "history_before", "limit"]), body: {} }) }),
  "coding.start-run": entry(define<unknown>()("runs.start", "开始一轮编码", "Start a turn in the chosen mode in an authorized workspace. The host checks permissions for each operation and requests review when required.",
      "local_write",
      open({ ...session, task: { type: "string", description: "The work for this turn. Optional when starting a confirmed plan or replying to a question from the previous turn." }, material_notice_offsets: MATERIAL_NOTICE_OFFSETS_SCHEMA, command_prompt: { const: true }, intent: { enum: ["discuss", "plan", "edit", "execute", "review"] }, workspace_id: id, worktree_id: id, provider_id: id, model_id: id }, ["session_id", "intent", "workspace_id", "provider_id", "model_id"]),
      ["artifact:read", "storage:private"], LOCAL, { cost: "metered" }, "concurrent"), {
    toInput: sessionBody, toRequest: input => {
      // The WorkExecutor invokes the handler in-process. The page cannot claim its answer receipt, choose queue entries or say that somebody else tells of its turn.
      const start = without(input, "session_id");
      if (start.resume_answer !== undefined || start.queued !== undefined) throw codingErrors.invalid("Session has no run to verify", { key: "coding.server.no-run-record" });
      return { method: "POST", params: params(input), query: {}, body: start };
    } }),
  // A picture pasted into the composer, kept by the platform as this session's attachment (A3); the material service reads only inside an action.
  "coding.attachments": entry(define<unknown>()("images.keep", "保存图片附件", "Save an image pasted into the composer as a session attachment for the next turn. Supports PNG, JPEG, GIF, and WebP up to 5 MB.",
      "local_write",
      closed({ ...session, name: { type: "string", minLength: 1 }, data: { type: "string", minLength: 1, maxLength: 7_000_000 } }), ["materials:read"], LOCAL, undefined, "concurrent"), {
    toInput: sessionBody, toRequest: postSession }),
  "coding.excerpts": entry(define<unknown>()("excerpts.keep", "保存摘录", "Keep a passage the person chose elsewhere, with where it came from, as a material for the session's next turn. Nothing is sent and no turn starts.",
      "local_write",
      closed({ ...session, text: { type: "string", minLength: 1, pattern: "\\S" },
        source: closed({ kind: { type: "string", minLength: 1 }, id: { type: "string", minLength: 1 }, title: { type: "string" }, plugin_id: { type: "string" } }, ["kind", "id"]),
        bring: { const: true, description: "Also put it on the session's message box, to go with the next words the person sends there." } }, ["session_id", "text", "source"]),
      ["artifact:read", "artifact:write", "storage:private"], LOCAL, undefined, "concurrent"), {
    toInput: sessionBody, toRequest: postSession }),
  // Read by the round that carries it; no outside client and no workflow is offered what the person chose elsewhere.
  "coding.excerpt": entry({ ...excerptReader, action: { ...excerptRead, audiences: ["user", "agent", "plugin"] } }, {
    toInput: request => ({ subject_id: request.params.excerptId, ...subjectRange(request) }),
    toRequest: input => ({ method: "GET", params: { excerptId: input.subject_id }, query: query(input, ["cursor", "page_size"]), body: {} }) }),
  "coding.round-images": entry(define<unknown>()("images.read", "读取本轮图片", "Read back the images sent to the model in a specific turn. Read-only.",
      "query",
      roundInput, ["materials:read"], LOCAL, undefined, "concurrent"), {
    toInput: request => fromRequest(request),
    toRequest: input => ({ method: "GET", params: params(input), query: {}, body: {} }) }),
  "coding.cited-source": entry(define<unknown>()("sources.read", "读取回答引用的原文", "Read the original of a material a turn's answer cites, at the revision that turn read, with current permission. Read-only.",
      "query",
      closed({ ...round, material: { type: "string", minLength: 1, maxLength: AGENT_TEXT_MATERIAL_ID_CHARS } }), ["artifact:read", "materials:read", KNOWLEDGE_READ_PERMISSION, "storage:private"], LOCAL, undefined, "concurrent"), {
    toInput: request => fromRequest(request, ["material"]),
    toRequest: input => ({ method: "GET", params: params(input), query: query(input, ["material"]), body: {} }) }),
  "coding.control-run": entry(define<unknown>()("runs.control", "控制编码轮次", "Answer a question, send a correction or follow-up, withdraw undelivered input, pause, resume, stop, or switch models for the next call.",
      "local_write",
      codingRunControlInput, [], LOCAL), {
    toInput: request => controlInput(sessionBody(request)), toRequest: postSession }),
  // Starting a parked round now keeps its follower, a job only a checked command may keep (PG-038).
  "coding.queued-round": entry(define<unknown>()("runs.queued", "管理等待或停止后台子任务", "For a queued session, start the next turn right away under your control or cancel the queued wait. For any session, stop every sub-task it left going.",
      "local_write",
      closed({ ...session, wait_id: id, action: { enum: ["start", "cancel", "stop-subtasks"] } }, ["session_id", "action"]), ["artifact:read", "storage:private"], LOCAL, { cost: "metered" }, "concurrent"), {
    toInput: sessionBody, toRequest: postSession }),
  "coding.read-report": entry(define<unknown>()("reports.read", "读取执行报告", "Read a turn's saved report, or generate a preview from its record if none has been saved.",
      "query",
      closed({ ...round, version_uuid: versionUuid, fixed: { type: "boolean" } }, ["session_id", "run_id"]), ["artifact:read"], READS), {
    toInput: request => ({ ...fromRequest(request, ["version_uuid"]), ...(request.query.fixed === "1" ? { fixed: true } : {}) }),
    toRequest: input => ({ method: "GET", params: params(input), query: { ...query(input, ["version_uuid"]), ...(input.fixed ? { fixed: "1" } : {}) }, body: {} }) }),
  "coding.save-report": entry(define<unknown>()("reports.save", "保存执行报告", "Save a finished turn as a fixed report version. Saving again returns the existing version.",
      "local_write", roundInput, ["artifact:read", "artifact:write"], LOCAL, undefined, "concurrent"), {
    toInput: request => fromRequest(request), toRequest: input => ({ method: "POST", params: params(input), query: {}, body: {} }) }),
  "coding.reports": entry(define<unknown>()("reports.list", "执行报告目录", "List saved run reports in this project. Use coding.reports.read for an unsaved preview.",
      "query", closed({}), ["artifact:read"], READS), {
    toInput: () => ({}), toRequest: () => ({ method: "GET", params: {}, query: {}, body: {} }) }),
  "coding.artifacts": entry(define<unknown>()("artifacts.list", "编码成果目录", "List saved coding run reports and changesets in this project.",
      "query", closed({ version_uuid: versionUuid }, []), ["artifact:read"], READS), {
    toInput: request => fromRequest(request, ["version_uuid"]), toRequest: input => ({ method: "GET", params: {}, query: query(input, ["version_uuid"]), body: {} }) }),
  "coding.read-changeset": entry(define<unknown>()("changesets.read", "读取变更", "Read a turn's saved changeset or preview it from the turn record. Optionally return only net added and removed line counts per written file.",
      "query",
      closed({ ...round, version_uuid: versionUuid, fixed: { type: "boolean" }, stats: { type: "boolean" } }, ["session_id", "run_id"]), ["artifact:read"], READS), {
    toInput: request => ({ ...fromRequest(request, ["version_uuid"]), ...(request.query.fixed === "1" ? { fixed: true } : {}), ...(request.query.stats === "1" ? { stats: true } : {}) }),
    toRequest: input => ({ method: "GET", params: params(input), query: { ...query(input, ["version_uuid"]), ...(input.fixed ? { fixed: "1" } : {}), ...(input.stats ? { stats: "1" } : {}) }, body: {} }) }),
  "coding.save-changeset": entry(define<unknown>()("changesets.save", "保存变更", "Save a turn's file changes as a fixed changeset. Saving again returns the existing version.",
      "local_write", roundInput, ["artifact:read", "artifact:write"], LOCAL), {
    toInput: request => fromRequest(request), toRequest: input => ({ method: "POST", params: params(input), query: {}, body: {} }) }),
  "coding.read-plan": entry(define<unknown>()("plans.read", "读取编码计划", "Read the session's current plan, the plan of an earlier planning turn, or the fixed version a turn runs.",
      "query",
      closed({ ...session, run_id: id, version_uuid: versionUuid, revision: { type: "integer", minimum: 1 } }, ["session_id"]), ["artifact:read"], READS), {
    toInput: request => fromRequest(request, ["run_id", "version_uuid", "revision"]), toRequest: input => ({ method: "GET", params: params(input), query: query(input, ["run_id", "version_uuid", "revision"]), body: {} }) }),
  "coding.plan-code": entry(define<unknown>()("plans.code", "读取计划涉及的代码", "Read the lines the current plan names as they stand in the files now, and whether they changed since it was written.",
      "query",
      closed({ ...round }), ["workspace:read"], LOCAL), {
    toInput: request => fromRequest(request, ["run_id"]), toRequest: input => ({ method: "GET", params: { sessionId: input.session_id }, query: { run_id: input.run_id }, body: {} }) }),
  "coding.plan-document": entry(define<unknown>()("plans.document", "记下计划存成的文档", "Remember which document the person saved the current plan as.",
      "local_write",
      closed({ ...round, kind: id, id, of: { type: "string", minLength: 1 } }), ["storage:private"], LOCAL), {
    toInput: sessionBody, toRequest: postSession }),
  "coding.change-plan": entry(define<unknown>()("plans.change", "修改编码计划", "Change one thing of the plan a planning turn wrote, before it runs. Without a change, make that turn's plan the session's plan.",
      "local_write",
      closed({ ...round, change: PLAN_CHANGE }, ["session_id", "run_id"]), ["artifact:read", "storage:private", "workspace:read"], LOCAL), {
    toInput: sessionBody, toRequest: postSession }),
  // The table of background tasks offers this as a row's command (home-background.ts): the same stop the session's own panel has.
  "coding.background-stop": entry(define<unknown>()("background.stop", "停止后台命令", "Stop a running background command in the session, matching the stop action in the session panel.",
      "local_write",
      closed({ ...session, task_id: id }), ["artifact:read", "storage:private"], LOCAL), {
    toInput: request => ({ session_id: request.params.sessionId, task_id: request.params.taskId }),
    toRequest: input => ({ method: "POST", params: { ...params(input), taskId: input.task_id }, query: {}, body: {} }) }),
  // The same table's command for closing the last tab the session is open in: the workbench asks the person first.
  "coding.end-session": entry(define<unknown>()("sessions.end", "停下对话里的工作", "Stop everything under way in the session: the round, its sub-tasks and background commands. Cancel unfinished steps. The session stays and goes on when it is opened again.",
      "local_write",
      closed({ ...session }), ["artifact:read", "storage:private"], LOCAL), {
    toInput: request => ({ session_id: request.params.sessionId }), toRequest: postSession }),
};
export const CODING_ACTIONS: readonly ActionDefinition[] = Object.values(codingRouteActions).map(entry => entry.definition);
