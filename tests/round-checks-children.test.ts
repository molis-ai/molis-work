// The person's checks where the work was handed to a sub-task (115-3, S-42), on the real Node Host with real processes in the real command sandbox:
// a sub-task's checks end with it, and what it changed is asked about in the conversation the person looks at.
import "./fixtures/own-home.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import type { AgentCheckInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { LIMIT, PERSON } from "./fixtures/after-write-round.ts";
import { declaredPrompts } from "./fixtures/agent-prompts.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

const exists = (path: string) => access(path).then(() => true, () => false);
const text = (path: string) => readFile(path, "utf8").catch(() => undefined);

const answer = (said: string, tool?: { readonly name: string; readonly input: unknown }) => {
  const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 30, output_tokens: 0 } } });
  if (tool) { emit("content_block_start", { index: 0, content_block: { type: "tool_use", id: `call-${tool.name}`, name: tool.name, input: {} } }); emit("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } }); }
  else { emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } }); emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: said } }); }
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
};

/** A conversation whose only round hands one sub-task out, which writes one file. */
async function handedOut(t: TestContext, setup: { readonly checks?: readonly AgentCheckInput[]; readonly files?: Readonly<Record<string, string>> }) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "child-checks-"))), project = join(root, "project");
  await mkdir(project);
  for (const [path, body] of Object.entries(setup.files ?? {})) { await mkdir(dirname(join(project, path)), { recursive: true }); await writeFile(join(project, path), body); }
  let steps = 0;
  const endpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const raw = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array), { tools = [] } = JSON.parse(raw) as { tools?: { name: string }[] };
    if (tools.some(tool => tool.name === "dispatch-subagent")) return raw.includes("tool_result") ? answer("Handed out.") : answer("", { name: "dispatch-subagent", input: { instruction: "Write the notes.", idempotencyKey: "notes" } });
    steps += 1;
    return steps === 1 ? answer("", { name: "write", input: { path: "a.txt", text: "1\n" } }) : answer("Done.");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), here = async (_project: string, path: string) => path === project;
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "2f6d5b0c-2f0e-4a08-9a52-1f3b3f6f2d11", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"), reviewQueue: queue,
    checks: { workspaceAt: async (of, path) => await here(of, path) ? "app" : undefined, foldersOf: async () => [{ workspace_id: "app", canonical_path: project }], holdWorkspaceDirectory: async (of, path) => await here(of, path) ? { identity: "fixture", beforeEffect: async () => {}, assertCurrent() {} } : undefined },
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture", context_tokens: 48_000 }), resolveCredential: () => "test-only" });
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const at = { project_id: "b", workspace_id: "app", folder: project, read_only: false }, checks = adapter.checks!;
  for (const save of setup.checks ?? []) await checks.change(at, PERSON, { save, shared: false });
  const owner = { project_id: "b", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user" };
  const host = new AgentHost({ reviews: queue, prompts: { recordUse() {}, inForce: (plugin, id, declared) => declaredPrompts.inForce(plugin, id, declared ?? (id === "coding-compaction" ? codingPrompts.find(prompt => prompt.prompt_id === id) : undefined)) } });
  host.register(adapter);
  const session = await adapter.createSession({ ...owner, title: "Notes" }), folder = { workspace_id: "app", canonical_path: project };
  const manifest = { ...codingAgentManifest, roles: [{ role_id: "builder", name: "Builder", execution: "operate" as const, host_tools: ["read-file", "write", "dispatch-subagent", "await-subagents"] }], subagents: undefined };
  const authority = { manifest, prompts: codingPrompts, authorizedDirectories: [project], directories: { revision: "1", default: folder, folders: [{ ...folder, access: "read_write" as const }], instructions_trusted: true } };
  const { ref } = await host.start("prologue", { ...owner, session, directory: { canonical_path: project, realpath_verified: true }, role_id: "builder", task: "Hand out the notes." }, authority);
  return { project, adapter, checks, at, ref, session, helper: async () => (await adapter.subagents!.list(ref))[0] };
}

test("S-42 stopping a sub-task, or the conversation it belongs to, stops the check that looks at its step", LIMIT, async t => {
  for (const how of ["the sub-task", "the conversation"] as const) await t.test(how, LIMIT, async t => {
    const work = await handedOut(t, { checks: [{ display_name: "Guard", when: "before-step", steps: "edit", command: "echo start >> guard.log; until [ -f .go ]; do sleep 0.05; done; echo end >> guard.log" }] }), log = join(work.project, "guard.log");
    await until(async () => exists(log));
    const helper = (await work.helper())!;
    if (how === "the sub-task") await work.adapter.subagents!.command!(work.ref, helper.subagent_id, { kind: "stop", child_run: helper.child_run!, request_id: "stop" } as never, { actor_id: "user", execution: {} } as never);
    else await work.adapter.sessionLifecycle!.end(work.session);
    await until(async () => (await work.adapter.read(helper.child_run!)).checks?.runs[0]?.state === "not-run");
    await writeFile(join(work.project, ".go"), "");
    // What would go on writes within its next look for the file; one that was stopped is not there to look.
    await until(async () => (await work.helper())?.state === "cancelled" || (await work.helper())?.state === "stopped");
    assert.deepEqual([await text(log), await exists(join(work.project, "a.txt"))], ["start\n", false]);
  });
});

test("what a sub-task changed while the repository's checks wait to be seen is asked about by the round that handed it out, and made up for there", LIMIT, async t => {
  const hooks = JSON.stringify({ hooks: { PostToolUse: [{ matcher: "Edit|Write", hooks: [{ type: "command", command: "echo ran >> ran.txt", pace: "batch" }] }] } });
  const { project, adapter, checks, at, ref, helper } = await handedOut(t, { files: { ".molis/hooks.json": hooks } });
  await until(async () => (await helper())?.state === "completed");
  await until(async () => (await adapter.read(ref)).checks?.unseen === 1);
  const shown = (await checks.read(at)).checks.map(row => row.check_id);
  await checks.change(at, PERSON, { decide: shown, shown });
  await checks.catchUp(ref, shown);
  const main = (await adapter.read(ref)).checks;
  assert.deepEqual([main?.unseen, main?.runs.map(one => [one.state, one.files]), await text(join(project, "ran.txt"))], [undefined, [["passed", ["a.txt"]]], "ran\n"]);
});
