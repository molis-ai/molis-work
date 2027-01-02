// A conversation whose only round hands one sub-task out, on the real Node Host with real processes in the real command sandbox (115-3, S-42).
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import type { TestContext } from "node:test";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import type { AgentCheckInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { PERSON } from "./after-write-round.ts";
import { declaredPrompts } from "./agent-prompts.js";
import { sameProjectBoards } from "./board-permission.js";
import { codingPrompts } from "./shipped-prompts.js";
import { testPermissionService } from "./test-permissions.js";

type Call = { readonly name: string; readonly input: unknown };
const answer = (said: string, tool?: Call | readonly Call[], nth = 1) => {
  const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
  const calls = tool ? [tool].flat() : [];
  calls.forEach((one, index) => {
    emit("content_block_start", { index, content_block: { type: "tool_use", id: `call-${one.name}${nth > 1 ? `-${nth}` : ""}`, name: one.name, input: {} } });
    emit("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(one.input) } });
    emit("content_block_stop", { index });
  });
  if (!calls.length) { emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } }); emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: said } }); emit("content_block_stop", { index: 0 }); }
  emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
};

/** A conversation whose only round hands one sub-task out, which writes one file. */
export async function handedOut(t: TestContext, setup: { readonly checks?: readonly AgentCheckInput[]; readonly files?: Readonly<Record<string, string>>;
  /** The conversation has the person see every change. */
  readonly each?: true;
  /** Sent to the background: the round goes on without it, and `mainDone` holds the round's own last reply back. */
  readonly background?: true; readonly mainDone?: Promise<void>;
  /** What the round does itself before it hands the sub-task out. */
  readonly first?: { readonly name: string; readonly input: unknown };
  /** What the sub-task does instead of writing its file, one step or several; those in a list of their own are one reply. */
  readonly step?: Call | readonly (Call | readonly Call[])[];
  /** Waited for whenever the folder is gone through. */
  readonly listing?: () => Promise<void>;
  /** The longest the round may go on, in milliseconds. */
  readonly longest?: number;
  /** Ends the authority of the work when it is aborted. */
  readonly authority?: AbortSignal }) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "child-checks-"))), project = join(root, "project");
  await mkdir(project);
  for (const [path, body] of Object.entries(setup.files ?? {})) { await mkdir(dirname(join(project, path)), { recursive: true }); await writeFile(join(project, path), body); }
  let steps = 0;
  /** What the round that hands it out sent its model, one request after another. */
  const heard: string[] = [];
  const endpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const raw = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array), { tools = [] } = JSON.parse(raw) as { tools?: { name: string }[] };
    if (tools.some(tool => tool.name === "dispatch-subagent")) { heard.push(raw); if (setup.first && heard.length === 1) return answer("", setup.first); if (heard.length === (setup.first ? 2 : 1)) return answer("", { name: "dispatch-subagent", input: { instruction: "Write the notes.", idempotencyKey: "notes", ...(setup.background ? { background: true } : {}) } }); await setup.mainDone; return answer("Handed out."); }
    steps += 1;
    const step = (Array.isArray(setup.step) ? setup.step as readonly (Call | readonly Call[])[] : [setup.step as Call ?? { name: "write", input: { path: "a.txt", text: "1\n" } }])[steps - 1];
    return step ? answer("", step, steps) : answer("Done.");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), here = async (_project: string, path: string) => path === project;
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "2f6d5b0c-2f0e-4a08-9a52-1f3b3f6f2d11", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    checks: { workspaceAt: async (of, path) => await here(of, path) ? "app" : undefined, ...(setup.listing ? { folderState: async () => { await setup.listing!(); return new Map<string, string>(); } } : {}), foldersOf: async () => [{ workspace_id: "app", canonical_path: project }], holdWorkspaceDirectory: async (of, path) => await here(of, path) ? { identity: "fixture", beforeEffect: async () => {}, assertCurrent() {} } : undefined },
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture", context_tokens: 48_000 }), resolveCredential: () => "test-only" });
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const at = { project_id: "b", workspace_id: "app", folder: project, read_only: false }, checks = adapter.checks!;
  for (const save of setup.checks ?? []) await checks.change(at, PERSON, { save, shared: false });
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
  const host = new AgentHost({ reviews: queue, prompts: { recordUse() {}, inForce: (plugin, id, declared) => declaredPrompts.inForce(plugin, id, declared ?? (id === "coding-compaction" ? codingPrompts.find(prompt => prompt.prompt_id === id) : undefined)) } });
  host.register(adapter);
  const session = await adapter.createSession({ ...owner, title: "Notes" }), folder = { workspace_id: "app", canonical_path: project };
  const manifest = { ...codingAgentManifest, roles: [{ role_id: "builder", name: "Builder", execution: "operate" as const, host_tools: ["read-file", "write", "run-command", "dispatch-subagent", "await-subagents"] }], subagents: undefined };
  const authority = { manifest, prompts: codingPrompts, authorizedDirectories: [project], directories: { revision: "1", default: folder, folders: [{ ...folder, access: "read_write" as const }], instructions_trusted: true, ...(setup.each ? { review_each_change: true as const } : {}) }, ...(setup.authority ? { revocationSignal: setup.authority } : {}) };
  const start = (task: string) => host.start("prologue", { ...owner, session, directory: { canonical_path: project, realpath_verified: true }, role_id: "builder", task, ...(setup.longest ? { budget: { max_duration_ms: setup.longest } } : {}) }, authority);
  const { ref } = await start("Hand out the notes.");
  return { project, queue, adapter, checks, at, ref, session, heard, /** Another round of the same conversation. */ next: async (task: string) => (await start(task)).ref, helper: async () => (await adapter.subagents!.list(ref))[0] };
}
