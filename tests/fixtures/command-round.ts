import { agentPrompt, declaredPrompts } from "./agent-prompts.js";
import { sameProjectBoards } from "./board-permission.js";
import { testPermissionService } from "./test-permissions.js";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import type { AgentRunRef, AgentRunView, AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import type { ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";

/** One model turn: run a command (the SDK's `run-command`, a program and its argv, never a shell string), read or write a file in the folder, call the round's one action tool, or finish with text. */
export type ScriptedTurn = { executable: string; argv: string[]; grants?: { network?: boolean } } | { read: string } | { write: { path: string; text: string } } | { action: object } | { text: string };
const toolOf = (turn: Exclude<ScriptedTurn, { text: string }>, actionTool?: string) => "action" in turn ? { name: actionTool ?? "no-action-tool", input: turn.action } : "write" in turn ? { name: "write", input: turn.write } : "read" in turn ? { name: "read", input: { path: turn.read } } : { name: "run-command", input: turn };

const sse = (id: string, turn: ScriptedTurn, actionTool?: string) => {
  const block = "text" in turn
    ? [{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: turn.text } }]
    : [{ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `call-${id}`, name: toolOf(turn, actionTool).name, input: {} } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(toolOf(turn, actionTool).input) } }];
  const frames = [
    { type: "message_start", message: { id, type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 10, output_tokens: 0 } } },
    ...block, { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "text" in turn ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ];
  return new Response(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
};

/** What the description of a round's action says, so the scripted model finds its tool. */
export const ROUND_ACTION = "The round's own action";

/** A plugin's one role that reads and writes files and runs commands in its project folder. */
const runner = {
  manifest: { roles: [{ role_id: "runner", name: "Runner", execution: "operate" as const, prompts: ["base", "runner"], host_tools: ["read-file", "write", "run-command"] }] },
  prompts: [agentPrompt("base", "Run the requested checks.", { layer: "base" }), agentPrompt("runner", "Run each command you are asked to.", { layer: "role" })],
};

/**
 * A command-running round in a real Prologue Node adapter against a scripted model, in a project folder of its own (or the personal
 * space): what the person reviews, what really ran, and a restart that reopens the same SDK storage with a new review queue.
 */
export async function commandRounds(t: { after(fn: () => unknown): void }, options: { project_id?: string } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "command-round-"))), directory = join(root, "work");
  await mkdir(directory);
  const script: ScriptedTurn[] = [];
  let turns = 0;
  const requests: string[] = [];
  const endpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as { tools?: Array<{ name: string; description?: string }> };
    // A request without tools is the Host's own text work (titles, review notes), never a turn of the round.
    if (!body.tools?.length) return sse(`aside-${turns}`, { text: "{}" });
    requests.push(JSON.stringify(body));
    return sse(`turn-${++turns}`, script.shift() ?? { text: "Done." }, body.tools.find(tool => tool.description?.includes(ROUND_ACTION))?.name);
  });
  const owner = { project_id: options.project_id ?? "project-commands", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install", actor_id: "person" };
  // Asked about every command unless a test turns the efficient workspace on.
  const permissions = testPermissionService({ cautious: [owner.project_id] });
  const app = { appId: "molis.command-round.test", appVersion: "1.0.0" };
  const open = async () => {
    const queue = new AgentReviewQueue({ permissions });
    const adapter = await createPrologueNodeAdapter({ permissions, boardPermission: sameProjectBoards, app, storageRoot: join(root, "sdk"), reviewQueue: queue,
      modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "test" }), resolveCredential: () => "test-only" });
    const host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
    host.register(adapter);
    return { queue, adapter, host };
  };
  let current = await open();
  let closed = false;
  const close = async () => { if (closed) return; closed = true; await current.adapter.close(); current.queue.close(); };
  t.after(async () => { await close(); await rm(root, { recursive: true, force: true }); });
  const defaultFolder = "work";
  return {
    directory, owner, permissions, script, folder: defaultFolder,
    /** What the round's model was sent, one entry per call. */
    requests,
    get queue() { return current.queue; }, get adapter() { return current.adapter; },
    /** `beforeDispatch` is the Host's recheck at every real dispatch (a model call or an approved operation). */
    async start(task: string, turnsToRun: ScriptedTurn[], { workspace = defaultFolder, session: held, action_tools, ...hooks }: { workspace?: "work" | "other"; session?: AgentSessionRef; beforeDispatch?: () => void | Promise<void>; action_tools?: ExactActionReference[]; actions?: AgentStartAuthority["actions"] } = {}): Promise<AgentRunRef> {
      const directory = join(root, workspace);
      await mkdir(directory, { recursive: true });
      const location = { canonical_path: directory, realpath_verified: true };
      const folder = { workspace_id: workspace, canonical_path: directory };
      const directories = { revision: "1", default: folder, folders: [{ ...folder, access: "read_write" as const }], instructions_trusted: false };
      script.push(...turnsToRun);
      const session = held ?? await current.adapter.createSession({ ...owner, title: task });
      const handle = await current.host.start("prologue", { ...owner, session, directory: location, role_id: "runner", task, ...(action_tools ? { action_tools } : {}) },
        { ...runner, authorizedDirectories: [directory], directories, ...hooks });
      return handle.ref;
    },
    /** The next review the round waits on, or the round's end if it never asks. */
    async next(ref: AgentRunRef): Promise<{ review?: ReturnType<AgentReviewQueue["list"]>[number]; view?: AgentRunView }> {
      for (const deadline = Date.now() + 20_000; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 15))) {
        const review = current.queue.list(owner.project_id, "pending").find(row => row.run?.run_id === ref.run_id);
        if (review) return { review };
        const view = await current.adapter.read(ref);
        if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) return { view };
      }
      throw new Error("the round neither asked nor ended");
    },
    /** Stop the whole Host (adapter and queue) and open the same SDK storage again, with a new queue, as after a restart. */
    async restart() {
      await current.adapter.close(); current.queue.close();
      current = await open();
      await current.queue.refresh(owner.project_id);
    },
  };
}
