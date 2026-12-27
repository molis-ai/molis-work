import { boardReport } from "./board-report.js";
import { compactionAnswer } from "./compaction.js";
import { codingPrompts, registeredCodingPrompts } from "./shipped-prompts.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, type AgentStartAuthority, type PrologueNodeAdapterOptions } from "@molis-ai/molis-work-service-agent-host";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { LocalHost } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, type ActionDefinition, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import type { AgentManifest } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { readyWithin } from "./continuation-ready.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import { stripSkillFrontmatter } from "@molis-ai/molis-work-plugin-sdk";
import type { SkillRef, SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { SKILLS_PROVIDER_ID, SKILLS_READ_PERMISSION, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";

/** The bodies of the Skills Coding's roles carry: its own methods and the platform's project-materials method, by Skill id. */
function roleSkillBodies(): Map<string, { name: string; description: string; body: string }> {
  const bodies = new Map((createCodingPlugin().methods ?? []).map(method => [method.skill_id, { name: method.name, description: method.description ?? method.summary, body: method.body }]));
  const materials = readFileSync(fileURLToPath(new URL("../../apps/local-host/methods/project-materials.md", import.meta.url)), "utf8");
  bodies.set("project-materials", { name: "project-materials", description: "Find project materials and read the original.", body: stripSkillFrontmatter(materials) });
  return bodies;
}
import { sameProjectBoards } from "./board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./test-permissions.js";

/**
 * A Coding builder round on the real Node adapter that registers a step's wait on something outside (specs/prologue-adoption
 * §4.6.8), with the Host's action service behind it: a read-only status query, a command, a judgment and a read-only query
 * that asks a model, and switches for the round's plugin instance, its action grant and its directory.
 */
export type ModelReply = { text: string } | { tool: string; input: unknown };
/** A real provider instead of scripted replies (the live eval): its key is read only through `key`, never written anywhere. */
export interface LiveModel { readonly endpoint: string; readonly model: string; readonly key: () => string }
export interface ToolUse { readonly name: string; readonly input: unknown }
/** A tool as the model was offered it: its input schema when the request declared it, none when it is only listed by name. */
export interface OfferedTool { readonly name: string; readonly description: string; readonly schema?: unknown }
export function offeredTools(tools: readonly { name: string; description?: string; input_schema?: unknown }[]): OfferedTool[] {
  // Tools whose shapes were left out are listed by name in find-tools' description: "- <name>: <effect> [<provider id> / <capability id>] <description> …".
  const deferred = [...(tools.find(tool => tool.name === "find-tools")?.description ?? "").matchAll(/^- (act__[\w-]+): (.*)$/gm)];
  return [...tools.map(tool => ({ name: tool.name, description: tool.description ?? "", schema: tool.input_schema })), ...deferred.map(row => ({ name: row[1]!, description: row[2]! }))];
}

/** These fixture descriptions use the English job names. Match what the model actually sees, including the deferred roster. */
export const toolTitled = (tools: readonly OfferedTool[], title: string) => tools.find(tool => tool.name.startsWith("act__") && tool.description.includes("[b3596e29-a4af-47c7-be6f-c26022b0e278 / fixture.jobs.") && tool.description.split("]").at(1)?.trim() === title)?.name ?? `no tool titled ${title}`;

/** What a streamed Anthropic-compatible reply said, as text. */
const textOf = (stream: string) => stream.split("\n").filter(line => line.startsWith("data:")).map(line => {
  try { const event = JSON.parse(line.slice(5)); return event.type === "content_block_delta" && event.delta?.type === "text_delta" ? String(event.delta.text ?? "") : ""; } catch { return ""; }
}).join("");
/** The tokens a streamed Anthropic-compatible reply reports it used; a reply that reports none adds nothing (and is counted apart). */
const usageOf = (stream: string) => stream.split("\n").filter(line => line.startsWith("data:")).reduce((sum, line) => {
  try {
    const event = JSON.parse(line.slice(5)), usage = event.type === "message_start" ? event.message?.usage : event.type === "message_delta" ? event.usage : undefined;
    return usage ? { input: sum.input + (usage.input_tokens ?? 0), cached: sum.cached + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
      output: sum.output + (usage.output_tokens ?? 0), reported: true } : sum;
  } catch { return sum; }
}, { input: 0, cached: 0, output: 0, reported: false });
/** The tool calls in a streamed Anthropic-compatible reply, in order. */
const toolUses = (stream: string): ToolUse[] => {
  const blocks = new Map<number, { name: string; json: string }>();
  for (const line of stream.split("\n")) {
    if (!line.startsWith("data:")) continue;
    let event: { type?: string; index?: number; content_block?: { type?: string; name?: string }; delta?: { type?: string; partial_json?: string } };
    try { event = JSON.parse(line.slice(5)); } catch { continue; }
    if (event.type === "content_block_start" && event.content_block?.type === "tool_use") blocks.set(event.index ?? 0, { name: event.content_block.name ?? "", json: "" });
    if (event.type === "content_block_delta" && event.delta?.type === "input_json_delta") { const block = blocks.get(event.index ?? 0); if (block) block.json += event.delta.partial_json ?? ""; }
  }
  return [...blocks.values()].map(block => { try { return { name: block.name, input: JSON.parse(block.json || "{}") }; } catch { return { name: block.name, input: block.json }; } });
};

const sse = (reply: ModelReply) => {
  const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
  if ("tool" in reply) {
    emit("content_block_start", { index: 0, content_block: { type: "tool_use", id: `call-${Math.random()}`, name: reply.tool, input: {} } });
    emit("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(reply.input) } });
  } else {
    emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: reply.text } });
  }
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: "tool" in reply ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
};

export const until = async (what: string, check: () => Promise<boolean> | boolean, ms = 30_000) => {
  for (const deadline = Date.now() + ms; !(await check());) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
};
export const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const definition = (capability_id: string, operation: "query" | "command", kind: "query" | "operation" | "judgment", title: string, effect: "read" | "local_write" | "external_send" = operation === "query" ? "read" : "local_write", permissions: string[] = []): ActionDefinition => ({
  capability_id, operation, action: { title: `显示 · ${title}`, description: title, kind, effect, ...(permissions.length ? { scheduling: "concurrent" as const } : {}), scope: "project", audiences: ["agent"], permissions, subject_kinds: [],
    input_schema: { type: "object", properties: { job: { type: "string" } }, required: ["job"] },
    output_schema: { type: "object", properties: { state: { type: "string" } }, required: ["state"] } },
});

/** Read-only lookups a round can be given on top of the four job actions ("Lookup alpha" …), each counted apart. */
export const LOOKUPS = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet", "kilo", "lima", "mike", "november",
  "oscar", "papa", "quebec", "romeo", "sierra", "tango", "uniform", "victor", "whiskey", "xray", "yankee", "zulu"];

/** A role beside Coding's own that names no find-tools (every one of Coding's does). */
const PLAIN_ROLE: AgentManifest["roles"][number] = { role_id: "plain", name: "Plain", execution: "operate", prompts: ["coding-base", "coding-builder"],
  host_tools: ["ask-user", "read-file", "list", "search", "write", "edit-file", "run-command", "board-read", "board-open", "board-report", "session-send"] };

export async function externalChecks(t: TestContext, script: (turn: number, messages: string, tools: readonly OfferedTool[]) => ModelReply, live?: LiveModel,
  more: { readonly lookups?: number; readonly eagerToolSchemas?: number; readonly cancelEffect?: "external_send"; /** The status query reaches an outside service. */ readonly statusExternal?: true; readonly owned?: NonNullable<PrologueNodeAdapterOptions["checks"]>["owned"];
    /** The Home's Skill catalog for the Skills Coding's roles carry, as the product lists and reads them (the 127-3 eval). */
    readonly roleSkills?: boolean;
    /** The side panel, for the rounds `authority.sidePanel` gives it to. */
    readonly surfaces?: PrologueNodeAdapterOptions["surfaces"] } = {}) {
  const root = await mkdtemp(join(tmpdir(), "molis-external-checks-"));
  await writeFile(join(root, "README.md"), "sandbox\n");
  const requests: string[] = [], replies: ToolUse[][] = [], said: string[] = [];
  // What the provider reported spending, over every reply; `unreported` counts replies that said nothing (left unknown, not 0).
  const usage = { input_tokens: 0, cache_tokens: 0, output_tokens: 0, unreported: 0 };
  // The runtime calls a local listener; with a real model, the listener passes each call on to it and records the reply.
  const modelEndpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(init.body);
    const messages = JSON.stringify(body.messages);
    requests.push(messages);
    const tools: { name: string; description?: string; input_schema?: unknown }[] = body.tools ?? [];
    const offered = offeredTools(tools);
    if (!live) {
      const snapshot = compactionAnswer(body);
      return sse(snapshot === undefined ? script(requests.length, messages, offered) : { text: snapshot });
    }
    // Only the request's messages and the reply's tool calls are kept; headers (the key) are not.
    const passed = Object.fromEntries(Object.entries(init.headers).filter(([name]) => !["host", "connection", "content-length", "transfer-encoding"].includes(name)));
    const response = await fetch(live.endpoint, { method: init.method, headers: passed, body: init.body });
    const stream = await response.text();
    replies.push(toolUses(stream)); said.push(textOf(stream));
    const spent = usageOf(stream);
    if (spent.reported) { usage.input_tokens += spent.input; usage.cache_tokens += spent.cached; usage.output_tokens += spent.output; } else usage.unreported++;
    return new Response(stream, { status: response.status, headers: { "content-type": response.headers.get("content-type") ?? "text/event-stream" } });
  });
  const switches = { pluginActive: true, actionsGranted: true, directoryAuthorized: true, state: "running" as string | Error };
  const calls = { status: 0, cancel: 0, judge: 0, summary: 0, roundChecks: 0, discovers: 0, lookups: {} as Record<string, number> };
  const local = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } });
  const project = { project_id: "p", storage_key: "memory:p" };
  const provider = { provider_id: "b3596e29-a4af-47c7-be6f-c26022b0e278", kind: "plugin" as const, title: "Jobs" };
  const plain = definition("fixture.jobs.status", "query", "query", "Job status"), status: ActionDefinition = more.statusExternal ? { ...plain, action: { ...plain.action, external: true } } : plain, cancel = definition("fixture.jobs.cancel", "command", "operation", "Cancel job", more.cancelEffect),
    // A judgment asks a model; it is declared a command (Decision 107 #26 forbids command with effect: "read").
    judge = definition("fixture.jobs.judge", "command", "judgment", "Judge job", "local_write"),
    // A query that only reads but asks a model for its answer: it declares model:invoke.
    summary = definition("fixture.jobs.summary", "query", "query", "Summarize job", "read", ["model:invoke"]);
  const lookups = LOOKUPS.slice(0, more.lookups ?? 0).map(word => definition(`fixture.jobs.lookup-${word}`, "query", "query", `Lookup ${word}`));
  const skills = more.roleSkills ? roleSkillBodies() : undefined;
  if (skills) local.actionRegistry(project).registerProvider({ provider: { provider_id: SKILLS_PROVIDER_ID, kind: "system" as const, title: "Skills" },
    definitions: [skillCatalogActions.readBodies], handlers: [{ ...skillCatalogActions.readBodies, handle(_execution: unknown, input: unknown) {
      return { results: (input as { refs: SkillSelection[] }).refs.map(ref => {
        const found = skills.get(ref.skill_id);
        return found ? { ref, ok: true, name: found.name, body: found.body } : { ref, ok: false, reason: "not_current" };
      }) };
    } }] });
  local.actionRegistry(project).registerProvider({ provider, definitions: [status, cancel, judge, summary, ...lookups], handlers: [
    { ...status, handle() { calls.status++; if (switches.state instanceof Error) throw switches.state; return { state: switches.state }; } },
    { ...cancel, handle() { calls.cancel++; return { state: "cancelled" }; } },
    { ...judge, handle() { calls.judge++; return { state: "good" }; } },
    { ...summary, handle() { calls.summary++; return { state: "done" }; } },
    ...lookups.map(one => ({ ...one, handle() { calls.lookups[one.action.description] = (calls.lookups[one.action.description] ?? 0) + 1; return { state: "found" }; } })),
  ] });
  const ref = (definition: ActionDefinition): ExactActionReference => ({ capability_id: definition.capability_id, provider_id: provider.provider_id });
  // The round holds model:invoke, so only the checker's own rule keeps the model-backed query out.
  const caller = { actor_id: "agent:prologue", audience: "agent" as const, principal: { kind: "assistant" as const }, project_id: project.project_id,
    permissions: ["model:invoke", ...(skills ? [SKILLS_READ_PERMISSION] : [])] };
  const authority: AgentStartAuthority = { manifest: { ...codingAgentManifest, roles: [...codingAgentManifest.roles, PLAIN_ROLE] }, prompts: [...codingPrompts], authorizedDirectories: [root],
    ...(skills ? { roleSkills: async (_consumer: string, refs: readonly SkillRef[]) => refs.flatMap(ref => {
      const found = skills.get(ref.skill_id);
      if (!found) return [];
      const entry: SkillCatalogEntry = {
        ref: { ...ref, install_id: "i" }, name: found.name, description: found.description,
        applies_to: ref.skill_id === "project-materials" ? "both" : "coding", user_invocable: true,
        tools: [], resources: [], connector_categories: [], runs_scripts: false, excerpt: "",
        pack: { plugin_id: ref.source.plugin_id, title: "Test methods", publisher_label: "Fixture", scope: "project" },
        state: "manual", settings_revision: 0, availability: { available: true }, assembled: true,
      };
      return [entry];
    }) } : {}),
    // The plugin instance that started the round: the real one throws this once the instance stops (apps/local-host/src/plugin-host-services.ts).
    beforeDispatch: async () => { calls.roundChecks++; if (!switches.pluginActive) throw new ActionError("actions.forbidden", "此插件实例已停止，请重新打开", { text_key: "" }); },
    actions: async (_runtime, { validate } = {}) => {
      const client = local.actionClient(project);
      const current = async () => { if (!switches.actionsGranted) throw new ActionError("actions.forbidden", "动作授权已收回", { text_key: "" }); await validate?.(); };
      return { discover: async () => { calls.discovers++; await current(); return client.discover(caller); },
        invoke: async (reference, input) => { await current(); return client.invoke(caller, reference, input); } };
    } };
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["p"] }) }), reviewed: { kind: string; approved: boolean; what: string }[] = [];
  // With a real model: a file it writes in the sandbox and a call of one of the round's actions are approved (the eval counts which
  // actions ran); any command and any other tool operation is turned down (nothing runs on this machine).
  if (live) queue.observe(request => {
    const document = request.document;
    if (document.kind !== "text-edit" && document.kind !== "command" && document.kind !== "tool-operation") return;
    const approved = document.kind === "text-edit" || document.kind === "tool-operation" && (document.tool.startsWith("act__") || document.tool === "change-capability");
    reviewed.push({ kind: document.kind, approved, what: document.kind === "text-edit" ? document.target_path : document.kind === "command" ? [document.command, ...document.args].join(" ") : document.tool });
    queueMicrotask(() => void queue.respond({ review_id: request.review_id, version: request.reference.version, decision: approved ? "approve" : "reject", actor_id: "user" }).catch(() => undefined));
  });
  const open = () => createPrologueNodeAdapter({ budgets: { ...DEFAULT_ASSISTANT_BUDGETS, ...(more.eagerToolSchemas ? { eagerToolSchemas: more.eagerToolSchemas } : {}) }, permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "2c342280-e644-4e4d-b4bb-45dd2c676308", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: live?.model ?? "fixture", credential_ref: live ? "live:minimax" : "fixture" }),
    resolveCredential: () => live ? live.key() : "test-only", ...(more.surfaces ? { surfaces: more.surfaces } : {}), checks: { owned: more.owned, directoryAuthorized: async (projectId, directory) => switches.directoryAuthorized && projectId === "p" && directory === root,
      // A job a work follows (§6.0o) is looked at with that work's own action client, taken back with the same switch.
      workAuthority: async () => ({ actions: { client: await authority.actions!("prologue") } }) } });
  const adapter = await open();
  t.after(async () => { await adapter.close(); await local.close(); await rm(root, { recursive: true, force: true }); });
  const owner = { project_id: "p", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" }, directory = { canonical_path: root, realpath_verified: true };
  const home = await mkdtemp(join(tmpdir(), "molis-external-prompts-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const prompts = await registeredCodingPrompts(home, owner.plugin_id);
  const host = new AgentHost({ prompts, reviews: queue }); host.register(adapter);
  const session = await adapter.createSession({ ...owner, title: "Waits outside" });
  const start = async (task: string, extra: object = {}, roundMs = live ? 300_000 : 30_000) => {
    const started = await host.start("prologue", { ...owner, session, directory, role_id: "builder", task, session_title: "Waits outside", ...extra } as never, authority);
    await until("the round ends", async () => ["completed", "failed", "cancelled", "stopped"].includes((await adapter.read(started.ref)).phase), roundMs);
    return started;
  };
  const wait = async () => (await adapter.collaboration!.read("p", session.session_id))[0]?.wait;
  const continuation = async () => (await adapter.collaboration!.read("p", session.session_id))[0]?.continuation;
  /**
   * The Host's own meter for this session: its Runs, and the tokens they used as the provider reported them (each Run's usage
   * receipts; a scripted reply reports 30 in and 8 out). Apart from `requests`, which counts what reached the provider.
   */
  const spent = async (on = adapter) => {
    const runs = (await on.readSession(session)).runs;
    let input = 0, output = 0;
    for (const ref of runs) { const { tokens } = (await on.read(ref)).usage; input += tokens.input; output += tokens.output; }
    return { runs: runs.length, input, output };
  };
  /**
   * What the platform has a session's plugin do once a wait is over (`onContinue`): the session's next round starts, which takes the
   * continuation up. Returns the rounds it started.
   */
  const wake = async (task: string, extra: object = {}, ms = 10_000) => {
    const ready = (await readyWithin(adapter.collaboration!, "p", ms)).filter(view => view.session_id === session.session_id);
    const started: Awaited<ReturnType<typeof start>>[] = [];
    while (started.length < ready.length) started.push(await start(task, extra));
    return started;
  };
  return { root, authority, prompts, requests, replies, said, usage, reviewed, switches, calls, adapter, session, start, wait, continuation, spent, wake, refs: { status: ref(status), cancel: ref(cancel), judge: ref(judge), summary: ref(summary), lookups: lookups.map(ref) }, reopen: open };
}

/**
 * A wait belongs to a step the run holds (rc.4: `board-wait` from a run holding none is TASKBOARD_NOT_BOUND). A fresh round
 * holds none, so it first takes one up with `board-open`, as the taskboard prompt tells it.
 */
export const openStep = (id = "wait") => ({ tool: "board-open", input: { id, title: "等外面的结果", onFailure: "block-for-human" } });
const reported = (messages: string, node: string, state: string, note: string) => { const { name: tool, input } = boardReport(messages, node, state, note); return { tool, input }; };
/** The step it holds put down again: blocked, so that the round may end with it unfinished. `messages` is what the model was sent. */
export const setAside = (messages: string, node = "wait") => reported(messages, node, "blocked", "没有可以等的");
/** The round that goes on once the wait is over: from its turn `from` it reads where the board stands, then reports its step done. */
export const finishStep = (turn: number, messages: string, from = 4, node = "wait") => {
  const { input: { board } } = reported(messages, node, "", "");
  return turn === from ? { tool: "board-read", input: { board } } : turn === from + 1 ? reported(messages, node, "succeeded", "等到了") : undefined;
};
/** The model's call that registers the wait, as `board-wait` takes it. */
export const boardWait = (checker: string, params: unknown) => ({ tool: "board-wait", input: { on: [{ kind: "external", checker, params }], reason: "等外面的结果" } });
