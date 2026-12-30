import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { AgentRunRef, AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { trustedSupplementInput } from "../horizontal/agent-host/dist/material-instructions.js";
import { modelDispatch } from "../horizontal/agent-host/dist/model-dispatch.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";
import { testPermissionService } from "./fixtures/test-permissions.js";

// Finding words in earlier conversations (116-4): what the person wrote and what the AI answered, told apart, and nothing the platform put there.
const owner = { project_id: "project-a", plugin_id: "36c0caec-8f06-4e7a-b6a8-e3842d06334e", install_id: "i", actor_id: "person" };
const AT = "2026-12-20T08:00:00.000Z";

async function conversations(t: TestContext, answer: (body: string) => string | Promise<string>) {
  const root = await mkdtemp(join(tmpdir(), "molis-session-search-"));
  const endpoint = await loopbackModel(t, async (_url, init) => cogniaModelResponse(await answer(init.body)));
  const open = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "0f5d2b0e-6f0c-4c53-9c0b-7d2f5c0a4a11", appVersion: "1.0.0" }, storageRoot: join(root, "runtime"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "test-only",
    surfaces: { driverFor: () => null, conversationOver: async (...over) => { closed.push(over); } } });
  const closed: Array<[string, string]> = [];
  let adapter = await open();
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const session = (title: string, whose = owner) => adapter.createSession({ ...whose, role_id: "reader", title });
  /** A round as the Host starts one: the person's own words beside the text the model is given. */
  const start = async (where: AgentSessionRef, words: string, more: { task?: string; written_by?: "person" | "host"; id?: string } = {}, whose = owner) => (await adapter.start({ ...whose, session: where, role_id: "reader", role: { role_id: "reader", execution: "read-only", host_tools: [], prompts: [] },
    task: more.task ?? words, original_input: { input_id: more.id ?? `in-${words.length}-${where.session_id.slice(-6)}`, text: words, written_by: more.written_by ?? "person", occurred_at: AT }, directory: { canonical_path: root, realpath_verified: true } },
    { beforeDispatch: modelDispatch(async () => {}, () => {}, () => undefined) })).ref;
  const ended = (run: AgentRunRef) => until(async () => { const view = await adapter.read(run); return ["completed", "failed", "stopped", "cancelled"].includes(view.phase) ? view : undefined; });
  const say = async (...args: Parameters<typeof start>) => { const run = await start(...args); assert.equal((await ended(run)).phase, "completed"); return run; };
  return { get adapter() { return adapter; }, closed, session, start, say, ended, async restart() { await adapter.close(); adapter = await open(); },
    async find(text: string, sessions: AgentSessionRef[], more: { stop?: () => boolean; whose?: typeof owner } = {}) {
      const found = await Promise.all(sessions.map(({ session_id }) => adapter.searchSession!(more.whose ?? owner, { text, session_id, ...(more.stop ? { stop: more.stop } : {}) }))), passages = found.flatMap(one => one.passages);
      return { passages, unread: found.some(one => one.unread), stopped: found.some(one => one.stopped), said: passages.map(one => [one.who, one.text]) };
    } };
}

test("what the person wrote and what the AI answered are found, apart; what the platform wrote for the model is not", { timeout: 60_000 }, async t => {
  const c = await conversations(t, body => body.includes("第二段") ? "Projector 放在南墙。" : "幕布用白色的。"), first = await c.session("放映"), second = await c.session("器材");
  const run = await c.say(first, "幕布怎么选", { task: "平台说明：幕布\n\n幕布怎么选", id: "in-1" });
  await c.say(second, "第二段：projector 放哪");
  await c.say(second, "第二段：接着看 projector", { written_by: "host", id: "in-host" });
  await c.restart();
  const { passages, unread, stopped } = await c.find("幕布", [first, second]);
  assert.deepEqual(passages, [
    { session_id: first.session_id, run_id: run.run_id, who: "person", inputs: [{ session_id: first.session_id, kind: "original", input_id: "in-1" }], at: AT, text: "幕布怎么选" },
    { session_id: first.session_id, run_id: run.run_id, who: "ai", inputs: [{ session_id: first.session_id, kind: "original", input_id: "in-1" }], at: passages[1]!.at, text: "幕布用白色的。" }]);
  assert.deepEqual([unread, stopped], [false, false]);
  assert.deepEqual((await c.find("平台说明", [first, second])).passages, []);
  assert.deepEqual((await c.find("PROJECTOR", [first, second])).said, [["person", "第二段：projector 放哪"], ["ai", "Projector 放在南墙。"], ["ai", "Projector 放在南墙。"]], "letter case apart; nobody said what a page wrote");
  assert.deepEqual([(await c.find("projector", [first])).passages, (await c.find("  ", [first])).passages], [[], []], "only where it was asked to look");
  const other = { ...owner, project_id: "project-b" };
  assert.deepEqual(await c.find("幕布", [first], { whose: other }), { passages: [], said: [], unread: false, stopped: false }, "another project's are not its to search");
  assert.equal((await c.find("幕布", [first, second], { stop: () => true })).stopped, true);
});

test("a supplement is the person's too, once, and not after they took it back", { timeout: 60_000 }, async t => {
  const reached = Promise.withResolvers<void>(), sent = Promise.withResolvers<void>();
  let turn = 0;
  const c = await conversations(t, async () => { if (!turn++) { reached.resolve(); await sent.promise; } return "音箱按你说的放。"; }), talk = await c.session("放映");
  const run = await c.start(talk, "安排一下");
  await reached.promise;
  const kept = await c.adapter.inputs!.send(run, { text: "音箱放门口", key: "s.1" });
  const dropped = await c.adapter.inputs!.send(run, { text: "音箱放楼上", key: "s.2" });
  await c.adapter.inputs!.send(run, { text: "平台写的音箱提示", key: "s.3", source: "host" });
  // Too long for the model's text: the round is given a reference to it, and its words are in its receipt alone.
  const long = "座位表".repeat(8_000) + "聚光灯对着门口", whole = await c.adapter.inputs!.send(run, trustedSupplementInput({ text: long, key: "send.in-long" }, { use: "supplement", install_id: owner.install_id, written_by: "person", input_id: "in-long", text: long, occurred_at: AT, action: { capability_id: "fixture.say" } }, owner.install_id, true));
  await c.adapter.inputs!.withdraw!(run, dropped.input_id);
  sent.resolve();
  assert.equal((await c.ended(run)).phase, "completed");
  const { passages } = await c.find("音箱", [talk]), added = { session_id: talk.session_id, kind: "supplement", input_id: kept.input_id }, [first, ...answers] = passages;
  assert.deepEqual([first!.who, first!.inputs, first!.text, first!.run_id], ["person", [added], "音箱放门口", run.run_id]);
  // What the AI said there answers what was added as well as what the round began with; what the platform added is nobody's message.
  assert.ok(answers.length);
  for (const one of answers) assert.deepEqual([one.who, one.inputs.map(input => input.kind), one.inputs[1]], ["ai", ["original", "supplement", "supplement"], added]);
  assert.deepEqual((await c.find("聚光灯", [talk])).passages.map(({ who, inputs, text }) => [who, inputs[0]!.input_id, text === long]), [["person", whole.input_id, true]]);
  assert.ok(Date.parse(passages[0]!.at) > Date.parse(AT));
});

test("one that went on in a fresh session is still one conversation, and a branch does not say its beginning again", { timeout: 60_000 }, async t => {
  const c = await conversations(t, () => "好的。"), talk = await c.session("放映");
  const before = await c.say(talk, "海报要竖版");
  const branch = await c.adapter.conversation!.fork(talk), next = await c.adapter.conversation!.continue(talk);
  await c.say(next, "海报再大一点"); await c.say(branch, "海报改成横版");
  const found = await c.find("海报", [next, branch]);
  assert.deepEqual(found.passages.map(({ session_id, run_id, text }) => [session_id, run_id === before.run_id, text]), [
    [next.session_id, false, "海报再大一点"], [talk.session_id, true, "海报要竖版"], [branch.session_id, false, "海报改成横版"]]);
  // Whose words each holds, and one list for several owners, read once.
  const other = { ...owner, project_id: "project-b" }, there = await c.session("别处", other), listed = await c.adapter.sessionsOf!(owner, other);
  assert.deepEqual(listed.sessions.map(one => [one.session_id, one.owner.project_id]).sort(), [[next.session_id, "project-a"], [branch.session_id, "project-a"], [there.session_id, "project-b"]].sort());
  assert.deepEqual([(await c.adapter.sessionOf!(next.session_id))!.sessions, (await c.adapter.sessionOf!(branch.session_id))!.sessions], [[next.session_id, talk.session_id], [branch.session_id, talk.session_id]]);
  assert.equal(await c.adapter.sessionOf!(talk.session_id), undefined, "it is the one it went on in");
  // Its browser page goes by the session it began in, however far it has gone on, and closes with it.
  const same = { conversation: talk.session_id, session_id: next.session_id, title: "放映", owner };
  assert.deepEqual([await c.adapter.conversationOf!(talk.session_id), await c.adapter.conversationOf!(next.session_id)], [same, same]);
  assert.equal((await c.adapter.conversationOf!(branch.session_id))!.conversation, branch.session_id, "a branch is another conversation");
  assert.equal(await c.adapter.conversationOf!("nobody"), undefined);
  await c.adapter.sessionLifecycle!.archive(talk);
  assert.deepEqual(c.closed, [], "one that went on in a later session has left it the page");
  await c.adapter.sessionLifecycle!.archive(next);
  assert.deepEqual(c.closed, [["project-a", talk.session_id]]);
});
