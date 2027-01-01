/**
 * An Agent hands a part of its work to another AI tool on this computer (115-12): the person's yes, one session of its own, one at a time in a folder,
 * what the tool asks, and the way back. The whole Host, with stand-ins for the tools and for the model (fixtures/tool-parts-home.ts).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { CODING, hand, PERSON, toolPartsHome as setup, until, type Call, type Reply } from "./fixtures/tool-parts-home.js";

test("S-agent-handover S-sessions-control-person the Assistant hands a part to another AI tool: asked once with all that goes there, done in a session of its own, what the tool asks is answered here, and the result comes back", { timeout: 300_000 }, async t => {
  const h = await setup(t, [
    () => ({ name: "read-round-text", input: { id: "roles", offset: 0, length: 6000 } }),
    said => { assert.match(said, /tool:claude-code/u, "it is among those work can go to"); return hand("ask"); },
    () => "交给 Claude Code 了。",
    said => { assert.match(said, /delegate_reply[^}]*Done\./u, "its last words come back by themselves"); assert.match(said, /done_by[^,]*Claude Code/u); return "限流加好了，我核对过。"; }]);
  const before = (await h.sessions()).map(one => one.session_key), id = await h.say("给报名接口加个限流");
  const card = await h.card(id), fields = Object.fromEntries(card.fields.map(({ label, value }) => [label, value]));
  assert.equal(card.summary, "将「限流」交给 Claude Code 处理");
  assert.deepEqual([fields["负责方"], fields["目标文件夹"], fields["你的原话"], fields["完成条件"]], ["Claude Code", "work", "给报名接口加个限流", "超过上限时有清楚的提示"]);
  assert.match(String(fields["注意"]), /你自己的账号、额度与设置/u, "it says whose account it uses and what does not hold it back");
  assert.deepEqual([(await h.lines("starts")).filter(line => line.includes("--session-id")), await h.part(id)], [[], undefined], "nothing is started before the yes");
  assert.equal((await h.decide(id, card, "approve")).status, 200);
  // The tool asks before it runs something: the same card as on its own session's page, in the conversation that handed the work out.
  const asks = await until(async () => (await h.read(id)).delegated_reviews?.[0], () => h.read(id)), part = (await h.part(id))!;
  assert.deepEqual([part.state, part.by?.title, part.by?.tool?.entry_id], ["waiting-review", "Claude Code", "claude-code"]);
  assert.match(asks.summary, /Claude Code/u);
  const key = part.by!.tool!.session_key!, made = (await h.sessions()).find(one => one.session_key === key)!;
  assert.deepEqual([before.includes(key), made.title, "attribution" in made && made.attribution.state !== "unfiled" && "project" in made.attribution && made.attribution.project.project_id], [false, "限流", h.project_id], "a session of its own, filed with the project");
  const line = (await h.board(id)).tasks.find(task => task.title === "限流")!;
  assert.deepEqual([line.state, line.holder], ["waiting", { kind: "external", entry_id: "claude-code", session_key: key, tool: "Claude Code", ...("new_count" in line.holder! ? { new_count: line.holder.new_count } : {}), open: { surface: "sessions", id: key } }]);
  // Coding's page is a plugin's: it is told nothing of what the tool asks, and cannot answer it.
  assert.equal((await h.f.onPage(h.project_id, `/api/assistant/works/${id}/reviews/${encodeURIComponent(asks.review_id)}`, { version: asks.version, decision: "approve" })).status === 200, false);
  assert.equal((await h.decide(id, asks, "approve")).status, 200);
  const done = await h.settled(id, 2);
  assert.match(JSON.stringify(done.rounds.at(-1)!.turns), /我核对过/u);
  assert.deepEqual([(await h.part(id))!.state, (await h.grants()).length, (await h.board(id)).tasks.find(task => task.id === line.id)!.state], ["completed", 0, "done"], "a yes for once keeps nothing");
  const [start, ...others] = (await h.lines("starts")).map(one => JSON.parse(one) as { argv: string[]; cwd: string }).filter(one => one.argv.includes("--session-id"));
  assert.deepEqual([start!.cwd, others], [h.f.directory, []], "started once, in the project's folder");
  const told = (await readFile(join(h.user, ".claude/projects/p", `${start!.argv[start!.argv.indexOf("--session-id") + 1]}.jsonl`), "utf8")).split("\n").filter(Boolean).map(one => JSON.parse(one)).find(one => one.type === "user").message.content as string;
  assert.ok(told.startsWith("给报名接口加个限流\n\n") && told.includes("超过上限时有清楚的提示"), "the person's own words first, unchanged");
  assert.doesNotMatch((await readFile(join(h.user, ".claude/projects/p", `${h.own}.jsonl`), "utf8")), /限流/u, "their own session is left alone");
  await h.service().discoveryRun({}, PERSON); await h.service().waitForDiscoveryIdle();
  assert.equal((await h.sessions()).find(one => one.session_key === key)!.title, "限流", "read again, it keeps the title of the work, not all that was told to the tool");
});

test("S-agent-handover without the person's yes no tool is started: a no, a permission taken back, the network off, and a tool whose sessions they do not let be read", { timeout: 300_000 }, async t => {
  const refused = (pattern: RegExp, then: Reply): Reply => (said, request) => { assert.match(JSON.stringify(request.messages.at(-1)), pattern); return then(said, request); };
  const h = await setup(t, [
    () => hand(), refused(/did not let this part go/u, () => "那我自己来。"),
    () => hand("done"), () => "交给它了。", () => "好了。",
    () => hand("done", { title: "限流二" }), () => "又交给它了。", () => "都好了。",
    () => hand("done", { title: "限流三" }), refused(/turned the network off/u, () => "联网关着，没交出去。"),
    () => hand("done", { title: "限流四" }), refused(/role/u, () => "它现在接不了。")]);
  const started = async () => (await h.lines("starts")).filter(line => line.includes("--session-id")).length, id = await h.say("加个限流");
  assert.equal((await h.decide(id, await h.card(id), "reject")).status, 200);
  await h.settled(id, 1);
  assert.deepEqual([await started(), await h.part(id)], [0, undefined]);
  // Let for good, the next one is not asked about; taken back, it is.
  await h.say("还是交给它吧", id);
  assert.equal((await h.decide(id, await h.card(id), "approve", { remember: "permanent" })).status, 200);
  await h.settled(id, 3);
  assert.deepEqual((await h.grants()).map(one => [one.capability, one.subjectKey]), [["hand:tool:claude-code", "assistant"]]);
  await h.say("再来一个", id);
  await h.settled(id, 5);
  assert.deepEqual([await started(), (await h.read(id)).delegated!.map(one => one.state)], [2, ["completed", "completed"]]);
  await h.permissions.setAgentNetwork(h.person, h.project_id, false);
  await h.say("再来一个", id);
  await h.settled(id, 6);
  assert.equal(await started(), 2, "it would go out by itself");
  await h.permissions.setAgentNetwork(h.person, h.project_id, true);
  await h.allow(false);
  await h.say("再来一个", id);
  await h.settled(id, 7);
  assert.equal(await started(), 2);
});

test("S-agent-handover the person ends it: they stop the work, turn the network off or let the tool's sessions be read no more, and the tool ends with what it started; its files stay, and nothing of it goes on by itself", { timeout: 300_000 }, async t => {
  const h = await setup(t, ["限流", "第二份", "第三份", "第四份"].flatMap(title => [() => hand("slow", { title }), () => "交给它了。"])), id = await h.say("加个限流");
  const ends: (() => Promise<unknown>)[] = [
    async () => { const part = (await h.part(id))!, view = await h.api<AssistantWorkView>(`/api/assistant/works/${id}/tools/${part.work_id}/stop`, {}); assert.equal(view.delegated![0]!.state, "stopped"); },
    () => h.api(`/api/assistant/works/${id}/control`, { kind: "stop" }),
    () => h.permissions.setAgentNetwork(h.person, h.project_id, false),
    () => h.allow(false)];
  for (const [at, end] of ends.entries()) {
    if (at) await h.say("再交一份", id);
    assert.equal((await h.decide(id, await h.card(id), "approve")).status, 200);
    const pid = Number(await until(async () => (await h.lines("commands"))[at])), alive = () => { try { return process.kill(pid, 0); } catch { return false; } };
    await until(async () => (await h.read(id)).rounds.at(-1)!.phase === "completed");
    assert.equal(alive(), true);
    await end();
    await until(async () => !alive());
    await until(async () => (await h.read(id)).delegated![at]!.state === "stopped", async () => (await h.read(id)).delegated);
    await h.permissions.setAgentNetwork(h.person, h.project_id, true);
  }
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.deepEqual([(await h.read(id)).rounds.length, h.seen.length], [4, 8], "it waits for their next words");
  // A session of their own is no part of this work, and no way in to one is made of its id.
  assert.equal((await h.f.call(h.project_id, `/api/assistant/works/${id}/tools/${h.own}/stop`, {}, "zh")).status, 200);
});

/** They have Coding at work in the same folder: `at_it` once it is, until `done`. */
async function codingAtWork(h: Awaited<ReturnType<typeof setup>>) {
  const { session: { session_id } } = await h.api<{ session: { session_id: string } }>(`/api/plugins/${CODING}/sessions`, { title: "CODING_ITSELF", workspace_id: h.f.workspaceId, mode: "execute" });
  const run = () => h.api(`/api/plugins/${CODING}/sessions/${session_id}/runs`, { task: "CODING_ITSELF", intent: "execute", workspace_id: h.f.workspaceId, provider_id: "fixture", model_id: "fixture-model", original_input: { input_id: randomUUID(), text: "CODING_ITSELF" } });
  await run();
  return run;
}
const queued = (h: Awaited<ReturnType<typeof setup>>, id: string) => until(async () => { const one = await h.part(id); return one?.state === "queued" && one.by?.tool?.behind ? one : undefined; }, () => h.part(id));

test("S-agent-handover a part that may not begin any more once its turn comes is told as not done, with why, and holds nothing up", { timeout: 300_000 }, async t => {
  const here = Promise.withResolvers<string>(), then = Promise.withResolvers<void>();
  const h = await setup(t, [() => hand(), () => "交给它了。",
    said => { assert.match(said.replaceAll("\\", ""), /"state":"not-started"[^}]*"reason":"agent\.handout_scope"/u); return "没交成。"; }, () => "好，我自己来。"],
    [() => { then.resolve(); return here.promise; }]);
  t.after(() => here.resolve("好了。"));
  await codingAtWork(h);
  await then.promise;
  const id = await h.say("加个限流");
  assert.equal((await h.decide(id, await h.card(id), "approve")).status, 200);
  await queued(h, id);
  await h.permissions.setAgentNetwork(h.person, h.project_id, false);
  here.resolve("改完了。");
  const { delegated } = await h.settled(id, 2);
  assert.equal(delegated![0]!.state, "not-started");
  assert.match(delegated![0]!.by!.tool!.problem!, /当前已关闭联网/u);
  await h.say("那你来", id);
  await h.settled(id, 3);
  assert.equal((await h.lines("starts")).filter(line => line.includes("--session-id")).length, 0);
});

test("S-agent-handover one at a time changes a folder: a part for a tool waits while a round is at work there, and once it has begun that round changes nothing", { timeout: 300_000 }, async t => {
  const here = Promise.withResolvers<string>(), then = Promise.withResolvers<void>(), denied = Promise.withResolvers<void>();
  const h = await setup(t, [() => hand("slow"), () => "交给它了。"], [
    () => { then.resolve(); return here.promise; },
    () => ({ name: "run-command", input: { executable: "node", argv: ["-e", 'require("node:fs").writeFileSync("mine.txt", "x")'] } }),
    (_said, { messages }) => { assert.match(JSON.stringify(messages.at(-1)), /Another AI tool is changing this folder now/u); denied.resolve(); return "等它做完。"; }]);
  t.after(() => here.resolve("好了。"));
  const runs = await codingAtWork(h);
  await then.promise;
  const id = await h.say("加个限流");
  assert.equal((await h.decide(id, await h.card(id), "approve")).status, 200);
  await h.settled(id, 1, "waiting").catch(() => undefined);
  const part = await queued(h, id);
  assert.equal(part.by!.tool!.behind, "Coding", "the person is told what it waits for");
  assert.equal((await h.lines("commands")).length, 0);
  here.resolve("改完了。");
  await until(async () => (await h.lines("commands")).length === 1);
  assert.equal((await h.part(id))!.state, "running");
  // They go on in Coding while the tool is at it: that round may read, and changes nothing.
  await runs();
  await Promise.race([denied.promise, until(async () => false)]);
  await assert.rejects(readFile(join(h.f.directory, "mine.txt")), { code: "ENOENT" });
  assert.equal((await h.part(id))!.state, "running");
});

test("S-agent-handover C-09 what a tool was at when the app closed did not get done: it is told so, nothing is sent a second time, and what waited in line begins then", { timeout: 300_000 }, async t => {
  const told: string[] = [], h = await setup(t, [() => hand("slow"), () => hand("done", { title: "第二份" }), () => "两份都交出去了。",
    said => { told.push(said); return "第一份断了，我看看文件夹。"; }, said => { told.push(said); return "第二份好了。"; }]);
  const id = await h.say("分两份做");
  assert.equal((await h.decide(id, await h.card(id), "approve", { remember: "permanent" })).status, 200);
  await until(async () => (await h.read(id)).rounds[0]?.phase === "completed" && (await h.lines("commands")).length === 1);
  assert.deepEqual((await h.read(id)).delegated!.map(({ title, state }) => [title, state]), [["限流", "running"], ["第二份", "queued"]], "one at a time in a folder");
  await h.f.restart();
  await until(async () => (await h.read(id)).delegated!.every(one => ["failed", "completed"].includes(one.state)), async () => (await h.read(id)).delegated);
  assert.deepEqual((await h.read(id)).delegated!.map(({ title, state }) => [title, state]), [["限流", "failed"], ["第二份", "completed"]]);
  await until(async () => told.some(said => /"title[^}]*限流[^}]*failed/u.test(said.replaceAll("\\", ""))), () => told.map(one => one.slice(-1500)));
  assert.equal((await h.lines("starts")).filter(line => line.includes("--session-id")).length, 2, "each was started once");
});

test("S-sessions-control-person S-agent-handover an Agent reaches no session but the one made for its part: not the person's own, not by its id or key, and not another conversation's part", { timeout: 300_000 }, async t => {
  let part = "", own = "";
  const refused = (then: () => string | Call): Reply => (_said, { messages }) => { assert.match(JSON.stringify(messages.at(-1)), /did not delegate that task|not available|No such/u); return then(); };
  const follow = (work_id: () => string) => ({ name: "follow-up-delegated-work", input: { work_id: work_id(), text: "DO done" } }), stop = (work_id: () => string) => ({ name: "stop-delegated-work", input: { work_id: work_id() } });
  const h = await setup(t, [() => hand("done"), () => "交给它了。", () => "好了。",
    () => follow(() => own), refused(() => stop(() => h.own)), refused(() => "碰不到。"),
    () => follow(() => part), (_said, { messages }) => { assert.match(JSON.stringify(messages.at(-1)), /did not delegate that task/u); return "那是别的对话的。"; }]);
  const id = await h.say("加个限流");
  own = (await h.sessions()).find(one => "identity" in one && one.identity.native_id === h.own)!.session_key;
  assert.equal((await h.decide(id, await h.card(id), "approve")).status, 200);
  await h.settled(id, 2);
  part = (await h.part(id))!.work_id;
  await h.say("把我自己那段也接着做", id);
  await h.settled(id, 3);
  const other = await h.say("接着做");
  await h.settled(other, 1);
  // Words for a turn that is over begin none.
  const [made] = (await h.read(id)).delegated!;
  assert.equal(await h.service().hands.add({ session_key: made!.by!.tool!.session_key!, message_id: randomUUID(), text: "DO done" }, () => {}, PERSON), false);
  assert.equal((await h.lines("starts")).filter(line => line.includes("--resume")).length, 0, "nothing of theirs was taken up");
});
