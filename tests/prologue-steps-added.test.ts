// 120-3: the one effect a supplement's receipt claims is a step the AI added to a list it already had, in the very reply that read the words.
// A scripted model drives the real runtime; what the page is given (`steer.read_by`, `added_in`) is read back and matched as the pages match it.
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { isTerminalAgentPhase, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { stepsAddedOn } from "@molis-ai/molis-work-plugin-sdk/ui";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

type Use = { name: string; input: Record<string, unknown> };
/** One model reply: what the person says while it is being written (so the next reply reads it), and the tool it calls; no tool ends the round. */
type Reply = { say?: string[]; use?: (version: number, prefix: string) => Use };

const sse = (use: Use | undefined) => {
  const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: use ? { type: "tool_use", id: "call-" + randomUUID(), name: use.name, input: use.input } : { type: "text", text: "" } });
  if (!use) emit("content_block_delta", { index: 0, delta: { type: "text_delta", text: "好了。" } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: use ? "tool_use" : "end_turn" }, usage: { output_tokens: 8 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
};
const list = (...titles: string[]) => (version: number): Use => ({ name: "board-plan", input: { version, nodes: titles.map(title => ({ id: "n" + Buffer.from(title).toString("hex").slice(0, 12), title })) } });
const look = (): Use => ({ name: "board-read", input: {} });

const owner = { project_id: "board", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "installed", actor_id: "user" };
const plan = { source: { version_uuid: randomUUID() }, title: "办放映会", steps: [{ id: "step-1", title: "写指引", acceptance: "写好" }] };

async function desk(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "molis-steps-added-"));
  let script: Reply[] = [], at = 0, send: (text: string) => Promise<unknown> = async () => {};
  const endpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const raw = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array), body = JSON.parse(raw) as { messages: unknown[]; system: unknown };
    const reply = script[at++] ?? {};
    for (const text of reply.say ?? []) await send(text);
    const version = Number([...JSON.stringify(body.messages).matchAll(/version (\d+)/g)].at(-1)?.[1] ?? 1);
    return sse(reply.use?.(version, JSON.stringify(body.system).match(/cells (plan-\d+)\./)?.[1] ?? ""));
  });
  const open = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "molis.steps-added.test", appVersion: "1.0.0" },
    storageRoot: join(root, "sdk"), reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "test" }), resolveCredential: () => "test-only" });
  let adapter = await open();
  t.after(async () => { await adapter.close?.(); await rm(root, { recursive: true, force: true }); });
  /** Runs one round to its end, in a conversation of its own unless one is given. */
  const round = async (replies: Reply[], options: { session?: Awaited<ReturnType<typeof adapter.createSession>>; planned?: boolean } = {}) => {
    script = replies; at = 0;
    const session = options.session ?? await adapter.createSession({ ...owner, title: "放映会" });
    const handle = await adapter.start({ ...owner, directory: { canonical_path: root, realpath_verified: true }, session, task: "办一场放映会", role_id: "builder",
      ...(options.planned ? { execution_plan: plan, text_materials: [{ material_id: "plan", source_version_uuid: plan.source.version_uuid, title: plan.title, text: JSON.stringify(plan) }] } : {}),
      role: { role_id: "builder", execution: "text-edit", prompts: [], host_tools: ["board-read", "board-plan", "board-open", "board-report"] } } as never);
    send = text => adapter.inputs!.send(handle.ref, { text });
    const run = await until(async () => { const view: AgentRunView = await adapter.read(handle.ref); return isTerminalAgentPhase(view.phase) ? view : undefined; });
    // Steps nobody finished stop the round in the runtime's own words; what was read and added before that is the subject here.
    assert.match(run!.stop_reason ?? "SESSION_OBJECTIVE_STALLED", /SESSION_OBJECTIVE_STALLED/u);
    return { session, run: run!, ref: handle.ref };
  };
  /** What the page says under each supplement of a round: the steps its reply added, by title. */
  const said = async ({ run, session }: { run: AgentRunView; session: { session_id: string } }) => {
    const { tasks } = await adapter.conversationBoard!.read(session as never);
    return Object.fromEntries(run.turns.flatMap(turn => turn.steer ? [[turn.text, stepsAddedOn(run.ref.run_id, turn.steer.read_by, tasks).map(task => task.title)]] : []));
  };
  return { round, said, adapter: () => adapter, restart: async () => { await adapter.close?.(); adapter = await open(); } };
}

test("120-3: a step added in the reply that read a supplement is that supplement's; one added a reply later is nobody's, and a restart changes nothing", { timeout: 60_000 }, async t => {
  const { round, said, adapter, restart } = await desk(t);
  const done = await round([{ use: list("改时间", "通知志愿者"), say: ["票价也写上"] }, { use: list("写票价") }, { use: list("后来想到的") }, {}]);
  const steer = done.run.turns.find(turn => turn.steer)!.steer!;
  assert.equal(steer.state, "read"); assert.ok(steer.read_by, "the record says which reply read it");
  assert.deepEqual(await said(done), { 票价也写上: ["写票价"] });

  const step = (await adapter().conversationBoard!.read(done.session)).tasks.find(task => task.title === "写票价")!;
  await adapter().collaboration!.revise(done.ref.session_id, { kind: "rename", node: step.id, title: "写票价 60 元" }, "user");
  await adapter().collaboration!.revise(done.ref.session_id, { kind: "add", title: "我自己加的" }, "user");
  assert.deepEqual(await said(done), { 票价也写上: ["写票价 60 元"] }, "reworded by the person, it is still the step the AI added; the person's own step is not");

  await restart();
  assert.deepEqual(await said({ ...done, run: await adapter().read(done.ref) }), { 票价也写上: ["写票价 60 元"] }, "read again from what is stored");
  const next = await round([{ use: list("第二轮又列的"), say: ["再短一点"] }, {}], { session: done.session });
  assert.deepEqual(await said(next), { 再短一点: [] }, "a reply that added nothing names nothing, and an earlier round's steps are not this one's");
});

test("120-3: the first list a round writes answers what opened it, never the words it happened to read then", { timeout: 60_000 }, async t => {
  const { round, said } = await desk(t);
  assert.deepEqual(await said(await round([{ use: look, say: ["辛苦了"] }, { use: list("改时间", "通知志愿者") }, {}])), { 辛苦了: [] });
});

test("120-3: words read together share what that reply added; a round that began with a confirmed plan had its list already", { timeout: 60_000 }, async t => {
  const { round, said } = await desk(t);
  assert.deepEqual(await said(await round([{ use: list("改时间"), say: ["票价也写上", "能带狗吗"] }, { use: list("写票价") }, {}])), { 票价也写上: ["写票价"], 能带狗吗: ["写票价"] });
  const open = (_version: number, prefix: string): Use => ({ name: "board-open", input: { node: `${prefix}.step-1` } });
  assert.deepEqual(await said(await round([{ use: open, say: ["再加英文版"] }, { use: list("写英文版") }, {}], { planned: true })), { 再加英文版: ["写英文版"] });
});
