/**
 * S-agent-handover (docs/system/security-invariants/S-agent-handover.md): the AI of one plugin hands a part of its work to another plugin
 * that takes work. Real HTTP, catalog, Agent Host, the Assistant and Coding on a Home of their own; only the model's replies are written here.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { workExecutorRoleOf, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { agentHostCapabilities, agentRoundMessages, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import { heldForPerson, openWait } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { ASSISTANT_PLUGIN_ID, type AssistantPendingReview, type AssistantSendResult, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { ensureSystemAgentService, molisWorkHostProjectReference, PLUGIN_INSTALL_PERMISSIONS, pluginControlActions, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { SKILLS_PERMISSIONS, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { finishSteps } from "./fixtures/board-report.js";
import { packageAuthor } from "./fixtures/code-package.js";
import { CONTENT_PLUGIN_ID, contentBundle } from "./fixtures/content-package.js";
import { mailDesk } from "./fixtures/mail-desk.js";
import { existingPartitionPluginHost } from "@molis-ai/molis-work-app-local-host/testing";
import { withPersonNotices } from "../apps/local-host/dist/notifications/person-notices.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { agentPrompt, bodiesOf, declarationsOf } from "./fixtures/agent-prompts.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { handOut, OWNER, said, step, world, type Body } from "./fixtures/dispatch-world.js";
import { MAKER, TAKER } from "./fixtures/work-taker.js";
import { openThere, partsOfTurnedOff, standingThere, stopThere, takenFor, theirOwn } from "@molis-ai/molis-work-service-agent-host";
import { endPartsOfTurnedOff } from "../apps/local-host/dist/plugin-subagent-recovery.js";
import { mayWork } from "../apps/local-host/dist/may-run-agents.js";
import { keepPluginUp } from "../apps/local-host/dist/partition-plugin-hosts.js";
import { workTakers } from "../apps/local-host/dist/work-takers.js";
import { assistantBackgroundTasks } from "../horizontal/assistant/dist/assistant-line-actions.js";
import { WorkExecutor } from "../horizontal/assistant/dist/work-executor.js";
import { executorInputActions } from "../apps/local-host/dist/assistant/assistant-action-policy.js";
import { LOCAL_OWNER_PERMISSIONS } from "../apps/local-host/dist/local-web-actions.js";
import { openCharacters } from "./fixtures/characters-store.js";
import { assistantStoreFor } from "../apps/local-host/dist/assistant/assistant-host-store.js";
import { currentPluginInvocation, runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { keptFor } from "../horizontal/agent-host/dist/dispatch/kept.js";
import { roundOfPart } from "../horizontal/agent-host/dist/dispatch/parts.js";
import { handWorkPermission, mayHandWork } from "../horizontal/agent-host/dist/review-decisions.js";
import { askInQueue } from "../horizontal/agent-host/dist/person-asks.js";

const executorRoles = codingManifest.actions!.filter(row => workExecutorRoleOf(row.action));
const CODING = builtinPluginUuid("coding"), BUILDER = `plugin:${CODING}/builder`;
type Call = { name: string; input: object };
type Reply = (said: string, request: CodingProviderRequest) => string | Call | Promise<string>;

const hand = (more: object = {}): Call => ({ name: "delegate-work", input: { title: "登录页按钮", brief: "把登录页按钮改成蓝色", acceptance: "按钮是蓝色的", role: BUILDER, ...more } });
const paint = (color: string): Call => ({ name: "run-command", input: { executable: "node", argv: ["-e", `require("node:fs").writeFileSync("button.css", "${color}")`] } });

const NOTE = "只动登录页这一个按钮";
const problems: unknown[] = [];
/** What a script did not expect is said at once, not after a wait for what will never come. */
async function until<T>(read: () => Promise<T>, stands: () => unknown = () => ""): Promise<NonNullable<T>> {
  for (const end = Date.now() + 90_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) {
    if (problems.length) throw problems.shift();
    const value = await read();
    if (value) return value as NonNullable<T>;
  }
  throw new Error(`Expected state not reached ${JSON.stringify(await stands())}`);
}

/** One project with Coding, and two scripts: what the Assistant's rounds answer their model calls with, and what Coding's do. */
async function chain(t: TestContext, script: { assistant: Reply[]; coding: Reply[] }, others: readonly PluginDefinition[] = []) {
  const seen = { assistant: [] as CodingProviderRequest[], coding: [] as CodingProviderRequest[] };
  const f = await codingProductHost(t, async request => {
    const names = request.tools?.map(tool => tool.name) ?? [];
    if (!names.length) return cogniaModelResponse("{}");
    const who = names.includes("check-delegated-work") ? "assistant" as const : "coding" as const, said = JSON.stringify(request.messages);
    seen[who].push(request);
    let next: string | Call = "好的。";
    try { next = await script[who].shift()?.(said, request) ?? next; } catch (error) { problems.push(error); }
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true, ...(others.length ? { pluginFixtures: { project: [...others] } } : {}) });
  const { project_id } = f.project;
  const api = async <T>(path: string, body?: unknown, method?: string) => { const { status, body: answer } = await f.call<T>(project_id, path, body, "zh", method); assert.equal(status, 200, JSON.stringify(answer)); return answer; };
  const read = (work_id: string) => api<AssistantWorkView>(`/api/assistant/works/${work_id}`);
  const service = f.host.permissions!.service;
  const person = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id, actor_id: "web-user", audience: "user" as const, permissions: [] };
  const grants = async () => (await service.listGrants(person, { capabilityPrefix: "hand:" })).items;
  const pending = async (work_id: string) => (await read(work_id)).reviews;
  return { f, seen, api, read, grants, project_id,
    async say(text: string, work_id?: string) { return (await api<AssistantSendResult>("/api/assistant/send", { text, request_id: randomUUID(), scope: project_id, ...(work_id ? { work_id } : {}) })).work.work_id; },
    /** The card on this conversation, once it is there. */
    card: (work_id: string) => until(async () => (await pending(work_id))[0]),
    decide: async (work_id: string, decision: "approve" | "reject", more: object = {}) => { const card = (await pending(work_id))[0]!; return f.call<AssistantWorkView>(project_id, `/api/assistant/works/${work_id}/reviews/${encodeURIComponent(card.review_id)}`, { decision, version: card.version, ...more }, "zh"); },
    parts: async (work_id: string) => (await read(work_id)).delegated ?? [],
    sessions: async () => (await api<{ sessions: { session_id: string; title: string }[] }>(`/api/plugins/${CODING}/state`)).sessions,
    settled: (work_id: string, rounds: number, state = "completed") => until(async () => { const view = await read(work_id); return view.rounds.length === rounds && view.work.state === state ? view : undefined; }, async () => { const { work, rounds: had, reviews, delegated } = await read(work_id); return [work.state, had.map(round => [round.phase, round.turns.map(turn => turn.text)]), reviews.map(review => review.summary), delegated]; }) };
}

test("S-agent-handover a part Coding does for the Assistant that ends on a letter nobody knows was sent: the Assistant goes on, Coding may sleep, and the person is told once and answers on the part, also after a restart", { timeout: 300_000 }, async t => {
  const letter = (outcome: string) => new RegExp(`"title":"登录页按钮".*"writes":\\[\\{"write":"mail-desk · Send a letter","outcome":"${outcome}"\\}\\]`, "u");
  const mail = mailDesk(), h = await chain(t, { assistant: [() => hand(), () => "交给 Coding 了。", said => { assert.match(said.replaceAll("\\", ""), letter("unknown"), "which kind of write it was"); return "信有没有寄出，得你看一下。"; }],
    coding: [() => mail.call("desk.send", { text: "九点开门。" })] }, [mail.definition]);
  const id = await h.say("把登录页按钮改成蓝色");
  await h.card(id);
  assert.equal((await h.decide(id, "approve")).status, 200);
  const { work_id: part } = await until(async () => (await h.parts(id))[0]);
  await h.card(part);
  assert.equal((await h.decide(part, "approve")).status, 200);
  // Held with the part, it waits for the person as well, and shows the same card.
  const giver = await h.settled(id, 2, "needs-check");
  assert.match(JSON.stringify(giver.unsettled_writes), /九点开门/u);
  const about = () => withPersonNotices(h.f.home, false, ({ all }) => all.current().filter(({ content: { text } }) => JSON.stringify(text).includes("登录页按钮")).map(({ key, work_id }) => [key, work_id])) ?? [], asks = async () => (await h.read(part)).unsettled_writes ?? [];
  const [told, ...more] = await until(async () => about().length ? about() : undefined);
  assert.deepEqual([told![1], more, (await h.parts(id))[0]!.state], [part, [], "needs-check"], "it opens the part");
  await until(async () => !existingPartitionPluginHost(h.f.home)!.inUse(h.project_id));
  assert.match(JSON.stringify(await asks()), /九点开门/u, "and there it is asked");
  await h.f.restart();
  const [card, ...others] = await asks();
  assert.deepEqual(others, []);
  await h.api("/api/agent/reviews/recovery", { review_id: card!.review_id, action: "happened" });
  assert.deepEqual([(await h.parts(id))[0]!.state, await asks(), (await h.read(id)).unsettled_writes, (await h.read(id)).work.state], ["failed", [], undefined, "completed"]);
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.deepEqual([about(), (await h.read(id)).rounds.length, mail.sent.length], [[told], 2, 1], "what they said is no news to them, and starts nothing");
  const before = h.seen.assistant.length;
  await h.say("信的事怎么样了？", id);
  await h.settled(id, 3);
  assert.match(JSON.stringify(h.seen.assistant[before]!.messages).replaceAll("\\", ""), letter("happened"), "the next round there knows what they said");
});

test("S-agent-handover a part that ended on a letter nobody knows was sent, and that the round which handed it out has looked at, is not handed back once more", { timeout: 300_000 }, async t => {
  const mail = mailDesk(), looks = Array.from({ length: 12 }, () => (said: string): string | Call => said.includes("needs-check") ? "信有没有寄出，得你看一下。" : { name: "check-delegated-work", input: { wait_seconds: 20 } });
  const h = await chain(t, { assistant: [() => hand(), ...looks], coding: [() => mail.call("desk.send", { text: "九点开门。" })] }, [mail.definition]);
  const id = await h.say("把登录页按钮改成蓝色");
  await h.card(id);
  assert.equal((await h.decide(id, "approve")).status, 200);
  const { work_id: part } = await until(async () => (await h.parts(id))[0]);
  await h.card(part);
  assert.equal((await h.decide(part, "approve")).status, 200);
  await h.settled(id, 1, "needs-check");
  assert.match(JSON.stringify(h.seen.assistant.at(-1)!.messages).replaceAll("\\", ""), /"state":"needs-check","result_run_id":"/u, "what it was told is that part's last word, so it counts as read");
  const before = h.seen.assistant.length;
  await h.say("还有别的吗？", id);
  await h.settled(id, 2, "needs-check");
  assert.doesNotMatch(JSON.stringify(h.seen.assistant[before]!.messages.at(-1)).replaceAll("\\", ""), /"source":"delegate"/u);
});

test("S-agent-handover what the person said became of a part's letter is told once: not again when the part is called back and returns", { timeout: 300_000 }, async t => {
  const deeper = Promise.withResolvers<string>();
  t.after(() => deeper.resolve(""));
  const mail = mailDesk(), h = await chain(t, { assistant: [() => hand(), () => "交给 Coding 了。", () => "信有没有寄出，得你看一下。", () => "知道了，寄出了。",
    () => ({ name: "board-open", input: { id: "again", title: "再改一次", onFailure: "block-for-human" } }), () => ({ name: "follow-up-delegated-work", input: { work_id: part, text: "再深一点。" } }), () => "又交给它了。", () => "改好了。"],
    coding: [() => mail.call("desk.send", { text: "九点开门。" }), () => deeper.promise] }, [mail.definition]);
  let part = "";
  /** How often what the last call was sent says that it happened. */
  const told = () => JSON.stringify(h.seen.assistant.at(-1)!.messages).replaceAll("\\", "").split('"outcome":"happened"').length - 1;
  const id = await h.say("把登录页按钮改成蓝色");
  await h.card(id);
  assert.equal((await h.decide(id, "approve")).status, 200);
  ({ work_id: part } = await until(async () => (await h.parts(id))[0]));
  await h.card(part);
  assert.equal((await h.decide(part, "approve")).status, 200);
  await h.settled(id, 2, "needs-check");
  const [card] = await until(async () => { const { unsettled_writes } = await h.read(part); return unsettled_writes?.length ? unsettled_writes : undefined; });
  await h.api("/api/agent/reviews/recovery", { review_id: card!.review_id, action: "happened" });
  await h.say("信的事怎么样了？", id);
  await h.settled(id, 3);
  assert.equal(told(), 1);
  await h.say("再深一点", id);
  await until(async () => (await h.read(id)).rounds[3]?.phase === "completed");
  const before = told();
  deeper.resolve("改深了。");
  await h.settled(id, 5);
  assert.match(JSON.stringify(h.seen.assistant.at(-1)!.messages), /改深了/u);
  assert.equal(told(), before);
});

for (const gap of [0, 400]) test(`S-agent-handover the person lets a part go to Coding and stops the reply ${gap ? "a moment later" : "in the same breath"}: nothing is asked about it, and their next words can hand work out`, { timeout: 300_000 }, async t => {
  const h = await chain(t, { assistant: [() => hand(), ...Array.from({ length: 6 }, () => (said: string): string | Call => said.includes("再交一次") && !said.includes("AGAIN") ? hand({ title: "登录页标题", brief: "AGAIN 把标题改短" }) : "好的。")], coding: [() => "改好了。", () => "改好了。", () => "改好了。"] });
  const id = await h.say("把登录页按钮改成蓝色");
  await h.card(id);
  assert.equal((await h.decide(id, "approve")).status, 200);
  await new Promise(resolve => setTimeout(resolve, gap));
  const { rounds: [first] } = await h.read(id);
  await h.f.call(h.project_id, `/api/assistant/works/${id}/control`, { kind: "stop", run_id: first!.run_id }, "zh");
  await until(async () => { const { rounds } = await h.read(id); return rounds[0]!.phase !== "running" && rounds[0]!.phase !== "awaiting-review"; });
  await new Promise(resolve => setTimeout(resolve, 500));
  const stopped = await h.read(id);
  assert.deepEqual([stopped.rounds[0]!.phase, stopped.unsettled_writes, stopped.reviews], ["stopped", undefined, []]);
  await h.say("再交一次", id);
  assert.equal((await h.card(id)).summary, "将「登录页标题」交给 Coding 处理");
});

test("S-agent-handover the Assistant's AI hands a part to Coding: asked once, done in Coding, its approval answered from here, the result back, and called back once", { timeout: 300_000 }, async t => {
  const h = await chain(t, { assistant: [
    () => ({ name: "read-round-text", input: { id: "roles", offset: 0, length: 4000 } }),
    said => { assert.match(said, new RegExp(`${BUILDER}[^}]*works[^}]*Coding`, "u"), "the role says where it works"); return hand({ materials: [{ title: "备注", text: `${NOTE}\n${"很长的说明。".repeat(40)}` }], requirements: [{ statement: "字号不变" }] }); },
    () => "交给 Coding 了。",
    said => { assert.match(said, /按钮改成蓝色了/u, "the result comes back by itself"); const [, id] = /work_id\\+": ?\\+"(work-[0-9a-f-]{36})/u.exec(said) ?? []; assert.ok(id); return { name: "follow-up-delegated-work", input: { work_id: id, text: "再深一点" } }; },
    () => "让它再改深一点。",
    said => { assert.match(said, /改成深蓝了/u); return "都好了。"; }],
  coding: [said => { assert.ok(said.includes(NOTE) && said.includes("字号不变"), "what the card showed is what it is told"); return paint("blue"); }, () => "按钮改成蓝色了。", said => { assert.match(said, /再深一点/u); return paint("navy"); }, () => "改成深蓝了。"] });
  const id = await h.say("把登录页按钮改成蓝色");
  const card = await h.card(id);
  assert.deepEqual([card.kind, card.hand_over, card.decisions.keep, card.summary], ["tool-operation", {}, ["permanent"], "将「登录页按钮」交给 Coding 处理"]);
  assert.deepEqual(card.fields.map(({ label, value }) => [label, value]), [["负责方", "Coding"], ["处理方式", "直接改"], ["目标文件夹", "work"], ["你的原话", "把登录页按钮改成蓝色"], ["任务内容", "把登录页按钮改成蓝色"], ["完成条件", "按钮是蓝色的\n- 字号不变"], ["随附材料 · 备注", `${NOTE}\n${"很长的说明。".repeat(40)}`]]);
  assert.deepEqual([await h.sessions(), await h.parts(id)], [[], []], "nothing exists before the yes");
  // The work line has no second card with fewer words: it says what is asked and leads to this one.
  const waiting = await h.read(id), [row] = assistantBackgroundTasks([{ work: assistantStoreFor(h.f.home)().get("web-user", id), state: waiting.work.state, reviews: waiting.reviews }]);
  assert.deepEqual(row!.decisions, [{ id: card.review_id, ask: card.summary, changes: [], answers: [] }]);
  assert.equal((await h.decide(id, "approve")).status, 200);
  // It runs in Coding, in the project's folder, and its own approval is on this conversation's part.
  const part = await until(async () => (await h.parts(id))[0]);
  const asks = await h.card(part.work_id);
  assert.equal(asks.kind, "command");
  // The conversation that handed it out shows the same card and whose it is. It is decided in the part: under this conversation's own id it is refused.
  const above = (await h.read(id)).delegated_reviews as Array<AssistantPendingReview & { html: string }>;
  assert.deepEqual(above.map(one => [one.review_id, one.delegated_from]), [[asks.review_id, { work_id: part.work_id }]]);
  assert.match(above[0]!.html, /Coding 处理「登录页按钮」时需要你确认/u);
  assert.equal((await h.f.call(h.project_id, `/api/assistant/works/${id}/reviews/${encodeURIComponent(asks.review_id)}`, { version: asks.version, decision: "approve" }, "zh")).status, 403);
  assert.equal(existsSync(join(h.f.directory, "button.css")), false);
  const [session] = await h.sessions();
  assert.equal(session!.title, "登录页按钮");
  assert.equal((await h.decide(part.work_id, "approve")).status, 200);
  await until(async () => existsSync(join(h.f.directory, "button.css")));
  assert.equal(readFileSync(join(h.f.directory, "button.css"), "utf8"), "blue");
  // Called back: the same conversation, and the person is not asked again whether it may go there.
  const again = await h.card(part.work_id);
  assert.equal(again.kind, "command", "only what it does there is asked");
  assert.equal((await h.decide(part.work_id, "approve")).status, 200);
  const done = await h.settled(id, 3);
  assert.match(JSON.stringify(done.rounds.at(-1)!.turns), /都好了/u);
  // Its step says who did it and that it was done there, never that nothing was done.
  const [did] = await h.parts(id);
  assert.deepEqual(did!.by, { title: "Coding", plugin: true });
  const { generation, ended, ...seen } = await h.api<{ generation: number; ended?: string }>(`/api/assistant/works/${id}/steps/${encodeURIComponent(did!.steps![0]!.task_id)}`);
  assert.deepEqual(seen, { files: [], commands: [], elsewhere: true });
  assert.deepEqual([generation, ended], [1, "succeeded"], "of its own step it knows how it ended");
  assert.equal(readFileSync(join(h.f.directory, "button.css"), "utf8"), "navy");
  assert.deepEqual([(await h.sessions()).length, (await h.parts(id)).length, (await h.grants()).length], [1, 1, 0], "one conversation, one part, and nothing kept by a yes for once");
  const there = await h.api<{ runs: AgentRunView[] }>(`/api/plugins/${CODING}/sessions/${session!.session_id}`);
  assert.deepEqual(there.runs.map(run => run.phase), ["completed", "completed"]);
  assert.equal(there.runs[0]!.frozen.directory?.canonical_path, h.f.directory);
  assert.ok(!h.seen.coding[0]!.tools!.some(tool => tool.name === "check-delegated-work"), "it may use a helper and hands nothing on");
});

test("S-agent-handover S-character-role-scope C-11 under a role that only reads, the Assistant hands Coding what is only looked at: nothing goes to a role that may change things, nor back into a conversation the person has since set to", { timeout: 300_000 }, async t => {
  const READER = `plugin:${CODING}/reader`, look = (role?: string): Call => hand({ title: "看登录页", brief: "登录页按钮现在是什么颜色", acceptance: "说出颜色", role });
  const refused = (said: string) => assert.match(said.slice(said.lastIndexOf('[{"content":')), /changes nothing, so a part goes only to a role marked `read_only`/u);
  let part = "", session = "";
  const seen = Promise.withResolvers<void>();
  const h = await chain(t, { assistant: [
    () => hand(), said => { refused(said); return look(READER); }, () => "让 Coding 看看。", () => "是红的。",
    () => ({ name: "follow-up-delegated-work", input: { work_id: part, text: "顺手改成蓝色" } }), said => { refused(said); return "这段对话只看不改。"; }],
  coding: [(_said, { tools }) => { assert.deepEqual(tools!.filter(({ name }) => ["write", "edit", "run-command", "change-capability", "delegate-work"].includes(name)), [], "nothing there changes anything"); return seen.promise.then(() => "按钮是红的。"); }] });
  const say = async (text: string, more: object = {}) => (await h.api<AssistantSendResult>("/api/assistant/send", { text, request_id: randomUUID(), scope: h.project_id, ...more })).work.work_id;
  const id = await say("@Coding 登录页按钮现在什么颜色", { character: { kind: "plugin", plugin_id: CODING, role_id: "reader" } });
  const card = await h.card(id);
  assert.deepEqual([card.summary, card.fields.find(({ label }) => label === "处理方式")?.value], ["将「看登录页」交给 Coding 处理", "只看不改"], "the first is refused without asking the person");
  assert.equal((await h.decide(id, "approve")).status, 200);
  await h.settled(id, 1);
  seen.resolve();
  await h.settled(id, 2);
  part = (await h.parts(id))[0]!.work_id;
  session = (await h.sessions())[0]!.session_id;
  const runs = async () => (await h.api<{ runs: AgentRunView[] }>(`/api/plugins/${CODING}/sessions/${session}`)).runs;
  assert.deepEqual((await runs()).map(run => [run.phase, run.frozen.execution]), [["completed", "read-only"]]);
  // The person has it change things there from now on: that is theirs to do, and no way round the role here.
  await h.f.host.actionClient(molisWorkHostProjectReference({ databasePath: h.f.project.database_path, projectId: h.project_id })).invoke({ actor_id: "web-user", project_id: h.project_id, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: ["artifact:read", "artifact:write", "storage:private"] }, executorRoles.find(role => role.capability_id.endsWith("session.update"))!, { session_id: session, mode: "execute" });
  await say("改成蓝色吧", { work_id: id });
  await h.settled(id, 3);
  assert.deepEqual([(await runs()).length, (await h.parts(id)).length, (await h.read(id)).reviews], [1, 1, []]);
});

test("S-character-role-scope C-11 under a role that only reads, the Assistant answers and sends on its own helper, which only reads too, and not one it sent off before the role came", { timeout: 300_000 }, async t => {
  const send = (instruction: string): Call => ({ name: "delegate-work", input: { subagent: { instruction, idempotencyKey: instruction, background: true } } });
  const back = (said: string) => said.slice(said.lastIndexOf('[{"content":')), helper = (said: string) => /sub-[a-z0-9]+-\w+/u.exec(said)![0];
  // A role that only reads and leaves the tools as they are: the round keeps its helpers.
  const plugin_uuid = "7c2f0f0a-52d1-4d7e-9a43-6f1b0c9d2e15", READER = { kind: "plugin", plugin_id: plugin_uuid, role_id: "reader" }, prompts = [agentPrompt("reader", "You look and change nothing.")];
  const office = { manifest: { plugin_uuid, name: "Office", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }], permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    prompts: declarationsOf(prompts), agent: { roles: [{ role_id: "reader", name: "Reader", prompts: ["reader"], execution: "read-only" }] } }, prompt_bodies: bodiesOf(prompts), start: async () => ({ actions: [] }) } as PluginDefinition;
  const told: string[] = [], h = await chain(t, { assistant: [
    () => send("CHECK_QUOTE 核对报价"), () => "在核对。",
    said => ({ name: "follow-up-delegated-work", input: { work_id: helper(said), pending_id: /pending_id\\+":\\+"([^"\\]+)/u.exec(said)![1]!, facts: ["华东"] } }), said => { told.push(back(said)); return "告诉它了。"; },
    said => ({ name: "follow-up-delegated-work", input: { work_id: helper(said), text: "少了四月。" } }), said => { told.push(back(said)); return "让它补四月。"; }, () => "都对。",
    () => send("CHECK_REFUNDS 核对退款"), () => "在核对。", () => "退款对的。", said => ({ name: "follow-up-delegated-work", input: { work_id: helper(said), text: "少了四月。" } }), said => { told.push(back(said)); return "这段对话只看不改。"; }],
  coding: [() => ({ name: "ask-user", input: { purpose: "information", why: "核对哪个地区？" } }), () => "华东报价 1280。", () => "四月也对。", () => "三月是对的。"] }, [office]);
  const say = async (text: string, more: object = {}) => (await h.api<AssistantSendResult>("/api/assistant/send", { text, request_id: randomUUID(), scope: h.project_id, ...more })).work.work_id;
  const id = await say("核查华东的报价", { character: READER });
  await h.settled(id, 4);
  assert.match(told[0]!, /supplied/u, "what the person said already is told it, and they are not asked again");
  assert.match(told[1]!, /follow_ups\\*":1/u);
  assert.equal((await h.read(id)).delegated_questions, undefined);
  // Sent off by a round that might change things, it may still do so: the role that came since lets nothing go on through it.
  const before = await say("核对本周退款");
  await h.settled(before, 2);
  await say("再看看四月", { work_id: before, character: READER });
  await h.settled(before, 3);
  assert.match(told[2]!, /changes nothing, so a part goes only to a role marked `read_only`/u);
});

test("S-agent-handout S-13 what the person says while Coding is at work on a part goes into that round as they wrote it, and is kept there as passed on, not as said by them there", { timeout: 300_000 }, async t => {
  const WORDS = "按钮别用蓝色，\n用「绿色」  ", working = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  let part = "", heard = "";
  const h = await chain(t, { assistant: [() => hand(), () => "交给 Coding 了。", () => ({ name: "follow-up-delegated-work", input: { work_id: part } }), said => { assert.match(said, /What the person said is with it now/u); return "转过去了。"; }, () => "都好了。"],
    coding: [() => { working.resolve(); return held.promise.then(() => "先看到这里。"); }, said => { heard = said; return "按你说的改了。"; }] });
  const id = await h.say("把登录页按钮改成蓝色");
  await h.card(id);
  assert.equal((await h.decide(id, "approve")).status, 200);
  await working.promise;
  await h.settled(id, 1);
  part = (await h.parts(id))[0]!.work_id;
  await h.say(WORDS, id);
  await h.settled(id, 2);
  held.resolve();
  await h.settled(id, 3);
  assert.equal(heard.replaceAll("\\", "").split(WORDS.replace("\n", "n")).length - 1, 1, "word for word, and once");
  const [session] = await h.sessions(), { runs } = await h.api<{ runs: AgentRunView[] }>(`/api/plugins/${CODING}/sessions/${session!.session_id}`);
  assert.deepEqual(runs.map(run => run.turns.filter(turn => turn.steer).map(({ text, steer }) => [text, steer!.source, steer!.original])), [[[WORDS, "host", undefined]]]);
  assert.deepEqual([(await h.read(id)).reviews, (await h.parts(id)).length], [[], 1], "nothing more is asked, and it is the same part");
});

/** The person begins a round of their own in that Coding conversation, on Coding's page. */
const theirsInCoding = (h: Awaited<ReturnType<typeof chain>>, session: string, text: string) => h.api(`/api/plugins/${CODING}/sessions/${session}/runs`,
  { task: text, original_input: { input_id: randomUUID(), text }, intent: "execute", workspace_id: h.f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });

test("S-agent-handout what the person said for a part, and Coding was stopped before it read, is not carried into the round they begin there themselves", { timeout: 300_000 }, async t => {
  const working = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  let part = "";
  const h = await chain(t, { assistant: [() => hand(), () => "交给 Coding 了。", () => ({ name: "follow-up-delegated-work", input: { work_id: part } }), () => "转过去了。"], coding: [() => { working.resolve(); return held.promise.then(() => "没人听见。"); }] });
  const id = await h.say("把登录页按钮改成蓝色");
  await h.card(id);
  assert.equal((await h.decide(id, "approve")).status, 200);
  await working.promise;
  await h.settled(id, 1);
  part = (await h.parts(id))[0]!.work_id;
  await h.say("WORDS 按钮别用蓝色", id);
  await h.settled(id, 2);
  const { session_id } = (await h.sessions())[0]!, there = () => h.api<{ session: { queued_inputs?: unknown[] }; runs: AgentRunView[] }>(`/api/plugins/${CODING}/sessions/${session_id}`);
  await h.api(`/api/plugins/${CODING}/sessions/${session_id}/control`, { run_id: (await there()).runs[0]!.ref.run_id, kind: "stop" });
  await until(async () => (await there()).runs[0]!.phase === "stopped");
  assert.deepEqual((await there()).session.queued_inputs ?? [], [], "nor does it wait there");
  await theirsInCoding(h, session_id, "THEIRS 另外看看标题");
  // Their own round holds the hand-out tools too.
  const theirs = await until(async () => [...h.seen.assistant, ...h.seen.coding].map(({ messages }) => JSON.stringify(messages)).find(said => said.includes("THEIRS")));
  assert.equal(theirs.includes("WORDS"), false);
});

test("S-agent-handout what the person says for a part goes into no round they have going on in Coding themselves, also while the part waits for its helper", { timeout: 300_000 }, async t => {
  const held = Promise.withResolvers<void>(), mine = Promise.withResolvers<void>(), running = Promise.withResolvers<void>();
  t.after(() => { held.resolve(); mine.resolve(); });
  let part = "", answer = "", passed = false;
  // Their own round holds the hand-out tools too, so what it says is told by its words.
  const coding = (said: string): string | Promise<string> => {
    if (said.includes("MIX_THE_PAINT") && !said.includes("登录页按钮改成蓝色")) return held.promise.then(() => "调好了。");
    if (said.includes("THEIRS") && !said.includes("标题好了")) { running.resolve(); return mine.promise.then(() => "标题好了。"); }
    return said.includes("调好了") ? "蓝色好了。" : "先等颜料。";
  };
  const either: Reply = said => {
    if (said.includes("THEIRS")) return coding(said);
    if (!said.includes("WORDS")) return "收到。";
    if (!passed) { passed = true; return { name: "follow-up-delegated-work", input: { work_id: part } }; }
    answer ||= said;
    return "知道了。";
  };
  const h = await chain(t, { assistant: [() => hand(), ...Array.from({ length: 8 }, () => either)],
    coding: [() => ({ name: "delegate-work", input: { subagent: { instruction: "MIX_THE_PAINT", idempotencyKey: "paint", background: true } } }), ...Array.from({ length: 8 }, () => coding)] });
  const id = await h.say("把登录页按钮改成蓝色");
  await h.card(id);
  assert.equal((await h.decide(id, "approve")).status, 200);
  await h.settled(id, 1);
  part = (await h.parts(id))[0]!.work_id;
  const { session_id } = (await h.sessions())[0]!, runs = async () => (await h.api<{ runs: AgentRunView[] }>(`/api/plugins/${CODING}/sessions/${session_id}`)).runs;
  await until(async () => (await runs()).at(-1)?.phase === "completed");
  await theirsInCoding(h, session_id, "THEIRS 另外看看标题");
  await running.promise;
  await h.say("WORDS 用绿色", id);
  await h.settled(id, 2);
  assert.match(answer, /What they said is kept for it as they wrote it/u);
  mine.resolve();
  await until(async () => (await runs())[1]?.phase === "completed");
  assert.equal(JSON.stringify((await runs()).map(run => run.turns)).includes("WORDS"), false);
});

type Grant = { owner: string; id: string; expected: string; title: string; actor: string; project_id: string | null; answers: string[]; removable: boolean };

test("S-agent-handover C-08 a no hands nothing over, and 「以后都行」 stands for this project alone, is listed in Settings with who hands out, and is asked for again once taken back", { timeout: 300_000 }, async t => {
  const refused = (said: string) => { assert.match(said, /handout_scope/u); return "那我自己先看看。"; };
  // Each part is done only once the round that handed it over is, so what comes back starts one of its own.
  const [one, two] = [Promise.withResolvers<string>(), Promise.withResolvers<string>()];
  const h = await chain(t, { assistant: [() => hand(), refused, () => hand(), () => "交出去了。", () => "收到。", () => hand(), () => "又交了一件。", () => "收到。", () => hand(), refused], coding: [() => one.promise, () => two.promise] });
  const say = () => h.say("把登录页按钮改成蓝色"), first = await say();
  await h.card(first);
  assert.equal((await h.decide(first, "reject")).status, 200);
  const no = await h.settled(first, 1);
  assert.deepEqual([await h.sessions(), await h.parts(first), await h.grants()], [[], [], []], "nothing was opened there and nothing is kept");
  assert.deepEqual(no.rounds[0]!.activity.filter(step => step.verb === "delegate").map(({ state, reason }) => [state, reason]), [["failed", "declined"]], "the step is on record as the person's own no, which is no failure (decision 120)");
  const second = await say();
  await h.card(second);
  assert.equal((await h.decide(second, "approve", { remember: "permanent" })).status, 200);
  await h.settled(second, 1);
  one.resolve("第一件好了。");
  await h.settled(second, 2);
  const [kept] = await h.grants();
  assert.deepEqual([kept!.capability, kept!.scope, kept!.subjectKey, kept!.effect], [`hand:${CODING}`, { kind: "partition", partitionId: h.project_id }, "assistant", "allow"]);
  const third = await say();
  await h.settled(third, 1);
  two.resolve("第二件好了。");
  await h.settled(third, 2);
  assert.equal((await h.sessions()).length, 2, "it is let for good here: nothing is asked");
  const { origin, controlToken, web } = h.f, GRANTS = "/api/settings/authorizations", page = await fetch(origin + GRANTS, { headers: { origin, "x-molis-work-control-token": controlToken } });
  const row = (await page.json() as { entries: Grant[] }).entries.find(entry => entry.owner === "plugin-handover")!;
  assert.deepEqual([row.title, row.actor, row.project_id, row.answers, row.removable], ["将工作交给 Coding", "助理", h.project_id, [], true]);
  await web.post(GRANTS, { owner: row.owner, id: row.id, expected: row.expected, answer: null });
  assert.deepEqual(await h.grants(), []);
  const fourth = await say();
  await h.card(fourth);
  assert.equal((await h.decide(fourth, "reject")).status, 200);
  await h.settled(fourth, 1);
  assert.equal((await h.sessions()).length, 2);
});

test("S-agent-handover C-11 S-51 the six actions are closed to every Agent, and a plugin that is off takes nothing", { timeout: 300_000 }, async t => {
  const h = await chain(t, { assistant: [() => ({ name: "change-capability", input: { id: "coding.executor.session.open", provider: CODING, input: { title: "绕过去" } } }), said => { assert.doesNotMatch(said, /runtime_session_id/u); return "没有这个能力。"; },
    () => hand(), said => { assert.match(said, /handout_invalid: The selected role is unavailable/u); return "Coding 现在接不了。"; }], coding: [] });
  const first = await h.say("自己去开一个 Coding 会话");
  await h.settled(first, 1);
  assert.deepEqual([await h.sessions(), (await h.read(first)).reviews], [[], []]);
  const client = h.f.host.actionClient(molisWorkHostProjectReference({ databasePath: h.f.project.database_path, projectId: h.project_id }));
  assert.deepEqual([executorRoles.length, new Set(executorRoles.flatMap(role => role.action.audiences))], [6, new Set(["user"])], "made for the person alone");
  for (const audience of ["agent", "mcp", "plugin", "workflow"] as const) for (const role of executorRoles)
    await assert.rejects(client.invoke({ actor_id: "web-user", project_id: h.project_id, audience, principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write", "storage:private"] }, role, {}), { code: audience === "plugin" ? "host.plugin_caller_invalid" : "actions.forbidden" }, `${audience} ${role.capability_id}`);
  await client.invoke({ actor_id: "web-user", project_id: h.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...PLUGIN_INSTALL_PERMISSIONS], user_action: { source: "management", conversation_ref: "off", message_ref: "off" } }, { capability_id: pluginControlActions.disable.capability_id }, { plugin_id: CODING });
  const second = await h.say("把登录页按钮改成蓝色");
  await h.settled(second, 1);
  assert.deepEqual([(await h.read(second)).reviews, await h.parts(second)], [[], []], "nobody is asked for what cannot be done, and it is not done here instead");
});

test("S-agent-handover C-08 a follow-up that is to hand work to Coding asks the person while they are there: let for good, it goes there when due with nobody asked; a no leaves it to be asked then", { timeout: 300_000 }, async t => {
  const follow = (more: object): Call => ({ name: "change-capability", input: { capability_id: "assistant.followups.add", provider_id: "system.assistant.rules", input: { text: "再把按钮改一次", label: "再改一次", hands_to: [BUILDER], ...more } } });
  const h = await chain(t, { assistant: [() => follow({ after_seconds: 86_400 }), said => { assert.match(said.slice(-1200), /asks_then[^\]]*Coding/u); return "设好了，到时候再问你。"; },
    () => follow({ after_seconds: 3 }), said => { assert.doesNotMatch(said, /asks_then/u); return "设好了。"; }, () => hand(), () => "到点交出去了。", () => "收到。"], coding: [() => "改好了。"] });
  const first = await h.say("明天再改一次按钮");
  // Setting it is asked about like any other change; then whether it may hand work there.
  const set = async (id: string) => { const card = await h.card(id); assert.equal((await h.decide(id, "approve")).status, 200); return until(async () => (await h.read(id)).reviews.find(one => one.review_id !== card.review_id)); };
  const later = JSON.stringify(await set(first));
  assert.match(later, /再把按钮改一次/u, "what it is to hand over is on the card");
  assert.match(later, /到计划时间后/u, "and that it is for later");
  assert.equal((await h.read(first)).scheduled?.length, 1, "it is set, whatever they say to that");
  assert.equal((await h.decide(first, "reject")).status, 200);
  await h.settled(first, 1);
  const second = await h.say("过一会儿再改一次按钮");
  await set(second);
  assert.equal((await h.decide(second, "approve", { remember: "permanent" })).status, 200);
  await until(async () => (await h.parts(second))[0]?.state === "completed");
  const { rounds, reviews } = await h.read(second);
  assert.match(rounds[1]!.text, /再把按钮改一次/u);
  assert.deepEqual([reviews, (await h.sessions()).length, await h.parts(first)], [[], 1, []]);
});

test("S-agent-handover stopping at the question about what a follow-up will hand over leaves it set, and nothing says it is not", { timeout: 300_000 }, async t => {
  let told = "";
  const h = await chain(t, { assistant: [() => ({ name: "change-capability", input: { capability_id: "assistant.followups.add", provider_id: "system.assistant.rules", input: { text: "再把按钮改一次", label: "再改一次", hands_to: [BUILDER], after_seconds: 86_400 } } }), said => { told = said; return "明天会再改一次。"; }], coding: [] });
  const id = await h.say("明天再改一次按钮"), first = await h.card(id);
  assert.equal((await h.decide(id, "approve")).status, 200);
  await until(async () => (await h.read(id)).reviews.find(one => one.review_id !== first.review_id));
  await h.api(`/api/assistant/works/${id}/control`, { kind: "stop" });
  await until(async () => { const { work, scheduled } = await h.read(id); return work.state === "stopped" && scheduled?.length === 1; });
  await h.say("设好了吗？", id);
  const view = await until(async () => { const now = await h.read(id); return now.rounds.length === 2 && now.rounds[1]!.phase === "completed" ? now : undefined; });
  assert.deepEqual([view.scheduled?.length, view.work.state, view.unsettled_writes], [1, "completed", undefined]);
  assert.match(told.replaceAll("\\", ""), /"capability_id":"assistant\.followups\.add"\},"state":"completed"/u);
});

test("S-agent-handover once Coding is turned off, what the Assistant's AI handed over and it finished long ago keeps no conversation from being stopped, put away or deleted with its project", { timeout: 180_000 }, async t => {
  const replying = Promise.withResolvers<void>(), reply = Promise.withResolvers<string>(), done = Promise.withResolvers<string>();
  t.after(() => reply.resolve("太晚了。"));
  const h = await chain(t, { assistant: [() => hand(), () => "交给 Coding 了。", () => "收到。", () => { replying.resolve(); return reply.promise; }], coding: [() => done.promise] });
  const id = await h.say("把登录页按钮改成蓝色");
  await h.card(id);
  await h.decide(id, "approve");
  await h.settled(id, 1);
  done.resolve("按钮改成蓝色了。");
  await h.settled(id, 2);
  const client = h.f.host.actionClient(molisWorkHostProjectReference({ databasePath: h.f.project.database_path, projectId: h.project_id }));
  await client.invoke({ actor_id: "web-user", project_id: h.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...PLUGIN_INSTALL_PERMISSIONS], user_action: { source: "management", conversation_ref: "off", message_ref: "off" } }, { capability_id: pluginControlActions.disable.capability_id }, { plugin_id: CODING });
  await h.say("再写一段长的", id);
  await replying.promise;
  await h.api(`/api/assistant/works/${id}/control`, { kind: "stop" });
  await until(async () => (await h.read(id)).rounds.at(-1)!.phase === "stopped");
  assert.deepEqual((await h.parts(id)).map(part => part.state), ["completed"], "what was done there stands");
  await h.api(`/api/assistant/works/${id}/archive`, { archived: true });
  const { origin, controlToken } = h.f, idempotency_key = randomUUID();
  const left = async () => {
    const answer = await fetch(`${origin}/api/settings/projects/${h.project_id}/delete`, { method: "POST", headers: { origin, "content-type": "application/json", "x-molis-work-control-token": controlToken, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify({ delete_confirmed: true, idempotency_key }) });
    const { deletion } = await answer.json() as { deletion?: { owner_steps: { owner_id: string; state: string; error: string | null }[] } };
    return deletion?.owner_steps.filter(step => step.state !== "complete");
  };
  let pending: unknown = "not asked";
  await until(async () => { const steps = await left(); pending = steps; return steps?.length === 0; }, () => pending);
});

// What a round changes was changed for the piece of work it is at: else a workflow whose step hands work to Coding would be woken by what Coding changes.
for (const giver of ["the Assistant", "another plugin"] as const) test(`S-agent-handover S-partition-wake-scope what Coding does of a part ${giver} handed it is done for the work that is at, in its first round, called back, and gone on with by itself`, { timeout: 300_000 }, async t => {
  const FOR = [{ plugin_uuid: TAKER, work: "run-7" }], OTHER = [{ plugin_uuid: TAKER, work: "run-8" }], done = Promise.withResolvers<string>(), begun = Promise.withResolvers<void>();
  let part = "";
  const assistant: Array<() => string | Call | Promise<Call>> = [() => begun.promise.then(() => hand()), () => "交给 Coding 了。", () => ({ name: "follow-up-delegated-work", input: { work_id: part, text: "再深一点" } }), () => "让它再改深一点。"];
  const coding: Array<string | Call | Promise<string>> = [done.promise, { name: "board-open", input: { id: "ours", title: "Wait for ours.txt", onFailure: "block-for-human" } }, { name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path: "ours.txt" } }], reason: "ours.txt" } }, "等 ours.txt。"];
  let byItself = false;
  const f = await codingProductHost(t, async request => {
    if (!request.tools?.length) return cogniaModelResponse("{}");
    const there = request.tools.some(tool => tool.name === "run-command"), next = await (there ? coding.shift() ?? (byItself ? "改成深蓝了。" : undefined) : assistant.shift()?.()) ?? finishSteps(request.messages as never) ?? "好的。";
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true });
  const { project_id } = f.project, reference = molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: project_id });
  // Each action a round of an Agent's asks for, by its conversation: whose work it says it is.
  const at = new Map<string, unknown[]>(), clientOf = f.host.actionClient.bind(f.host);
  t.mock.method(f.host, "actionClient", (...asked: Parameters<typeof clientOf>) => new Proxy(clientOf(...asked), { get: (client, key) => {
    const method = Reflect.get(client, key) as unknown;
    return typeof method !== "function" ? method : (caller: { audience?: string; runtime_session_id?: string; pieces_of_work?: unknown }, ...rest: unknown[]) => {
      if (caller?.audience === "agent" && caller.runtime_session_id) at.set(caller.runtime_session_id, [...at.get(caller.runtime_session_id) ?? [], caller.pieces_of_work]);
      return method.call(client, caller, ...rest);
    };
  } }));
  const agents = ensureSystemAgentService(f.host, f.home);
  await agents.ready;
  const adapter = agents.agentHost.adapter("prologue"), rounds = async (session_id: string) => { const { runs } = await adapter.readSession({ runtime_id: "prologue", session_id }); return Promise.all(runs.map(run => adapter.read(run))); };
  let there = "", callBack: () => Promise<unknown>, whose = FOR;
  if (giver === "the Assistant") {
    const call = async <T>(path: string, body?: unknown) => { const { status, body: answer } = await f.call<T>(project_id, path, body); assert.equal(status, 200, JSON.stringify(answer)); return answer; };
    const { work: { work_id } } = await call<AssistantSendResult>("/api/assistant/send", { text: "把登录页按钮改成蓝色", request_id: randomUUID(), scope: project_id });
    const read = () => call<AssistantWorkView>(`/api/assistant/works/${work_id}`), settled = (count: number) => until(async () => { const { rounds, work } = await read(); return rounds.length === count && work.state === "completed"; });
    // The conversation that handed it out is among them: what it waits for itself does not hear of what the part does (120-4).
    whose = [...FOR, { plugin_uuid: "system.assistant-waits", work: work_id }];
    // As a plugin's step hands it over (`services.agents.start`).
    assistantStoreFor(f.home)().update("web-user", work_id, null, { handed_for: FOR } as never, false);
    begun.resolve();
    const card = await until(async () => (await read()).reviews[0]);
    await call(`/api/assistant/works/${work_id}/reviews/${encodeURIComponent(card.review_id)}`, { decision: "approve", version: card.version, remember: "permanent" });
    await settled(1);
    part = (await read()).delegated![0]!.work_id;
    ({ runtime_session_id: there } = (await call<{ sessions: { runtime_session_id: string }[] }>(`/api/plugins/${CODING}/state`)).sessions[0]!);
    callBack = async () => {};
  } else {
    // As the platform hands it on for a round that works for that piece, in whatever call there is room for it: that one's own piece is not it.
    const takers = workTakers({ localHost: f.host, homeDirectory: f.home, project: async () => reference }), caller = { actor_id: "web-user", project_id, audience: "plugin", pieces_of_work: OTHER } as never;
    const within = <T>(run: () => Promise<T>) => runInPluginAction({ caller, install_id: TAKER, definition: {} as never } as never, run), words = (text: string) => ({ input_id: randomUUID(), text, written_by: "host" as const, occurred_at: new Date().toISOString() });
    const opened = await within(() => takers.open(project_id, { plugin_id: CODING, role_id: "builder", workspace_id: f.workspaceId } as never, { title: "按钮", done_when: "是蓝色的" }, () => {}));
    const start = (task: string) => within(() => takers.start(project_id, { plugin_id: CODING, session_id: opened.session_id }, { task, original_input: words(task), caller_tells: ["asks", "end"], pieces_of_work: FOR }, () => {}));
    there = opened.runtime_session_id;
    await start("把按钮改成蓝色");
    callBack = () => start("再深一点");
  }
  const over = (count: number) => until(async () => { const all = await rounds(there); return all.length === count && all.at(-1)!.ended_at; }), seen = () => { const all = at.get(there) ?? []; at.delete(there); return [all.length > 0, all.filter(one => JSON.stringify(one) !== JSON.stringify(whose))]; };
  done.resolve("按钮改成蓝色了。");
  await over(1);
  assert.deepEqual(seen(), [true, []], "its first round");
  await callBack();
  await over(2);
  assert.deepEqual(seen(), [true, []], "called back");
  byItself = true;
  await writeFile(join(f.directory, "ours.txt"), "OK\n");
  await until(async () => (await rounds(there)).length === 3 && at.has(there));
  assert.deepEqual(seen(), [true, []], "gone on with by itself, in no call of anybody's");
});

// Turns are given as others end: what was going on just then is not what the next one is for.
test("S-partition-wake-scope a part that waited for its turn is done for the work of the round that handed it out, not of the one that gave its place up", { timeout: 300_000 }, async t => {
  const FOR = [{ plugin_uuid: TAKER, work: "run-7" }], NAMES = ["FIRST", "SECOND", "THIRD"], held = Promise.withResolvers<void>(), asked = new Map<string, number>(), begun: string[] = [];
  t.after(() => held.resolve());
  let role = "";
  const f = await codingProductHost(t, async request => {
    if (!request.tools?.length) return cogniaModelResponse("{}");
    const text = JSON.stringify(request.messages), who = NAMES.find(name => text.includes(`THE_${name}`))!;
    if (!text.includes("HAND_OUT")) { if (!begun.includes(who)) begun.push(who); if (who === "FIRST") await held.promise; return cogniaModelResponse("看完了。"); }
    const turn = (asked.get(who) ?? 0) + 1; asked.set(who, turn);
    if (turn === 1) return cogniaScriptedResponse({ name: "board-open", input: { id: "s", title: "看一遍", onFailure: "block-for-human" } });
    if (turn === 2) return cogniaScriptedResponse({ name: "delegate-work", input: { title: "看一遍", brief: `THE_${who}`, acceptance: "看完", role } });
    const next = turn > 4 ? finishSteps(request.messages as never) : undefined;
    return next ? cogniaScriptedResponse(next as Call) : cogniaModelResponse("在看。");
  }, { memoryExtractAside: true });
  const { project_id } = f.project, reference = molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId: project_id }), people = openCharacters(f.home, "web-user");
  role = `project:${people.service.roles.addMember(project_id, people.service.create({ title: "校对", instructions: "逐行看。", host_tools: ["read-file"] }).character_id).current.member_id}`; people.close();
  const { preferences } = f.host.assistantStore!();
  preferences.set("web-user", "budgets", JSON.stringify({ ...preferences.budgets("web-user"), activeDelegations: 1 }));
  const at = new Map<string, Set<string | undefined>>(), clientOf = f.host.actionClient.bind(f.host);
  t.mock.method(f.host, "actionClient", (...given: Parameters<typeof clientOf>) => new Proxy(clientOf(...given), { get: (client, key) => {
    const method = Reflect.get(client, key) as unknown;
    return typeof method !== "function" ? method : (caller: { audience?: string; runtime_session_id?: string; pieces_of_work?: unknown }, ...rest: unknown[]) => {
      if (caller?.audience === "agent" && caller.runtime_session_id) at.set(caller.runtime_session_id, (at.get(caller.runtime_session_id) ?? new Set()).add(JSON.stringify(caller.pieces_of_work)));
      return method.call(client, caller, ...rest);
    };
  } }));
  const agents = ensureSystemAgentService(f.host, f.home);
  await agents.ready;
  const { handouts } = agents.agentHost.adapter("prologue").collaboration!.boards!, parts: string[] = [];
  // A workflow's, the person's own, and a workflow's again, one at a time.
  for (const [index, name] of NAMES.entries()) {
    const executor = await WorkExecutor.bind(executorInputActions(f.host, reference, LOCAL_OWNER_PERMISSIONS, index === 1 ? {} : { pieces_of_work: FOR }, CODING), CODING), { session_id, runtime_session_id: session } = await executor.open(name);
    await executor.start(session_id, { text: `HAND_OUT THE_${name}` });
    parts.push(await until(async () => { await handouts.load(session); return handouts.of(session)[0]?.part_id; }));
    if (!index) await until(async () => begun.includes("FIRST"));
  }
  assert.deepEqual(begun, ["FIRST"], "the others wait for their turn");
  held.resolve();
  await until(async () => begun.length === NAMES.length && parts.every(part => at.has(part)), () => begun);
  assert.deepEqual([begun, parts.map(part => [...at.get(part)!])], [NAMES, [[JSON.stringify(FOR)], [undefined], [JSON.stringify(FOR)]]]);
  // Nor is anything else of that call its own, such as its language or the plugins it came through.
  const slots = f.host.assistantStore!().dispatchSlots("web-user"), within: unknown[] = [];
  await until(async () => slots.reserve("one"));
  slots.wait("two", { grant: () => { within.push(currentPluginInvocation()); } });
  await runInPluginAction({ caller: { actor_id: "web-user", project_id, audience: "plugin" }, install_id: TAKER, definition: {} } as never, async () => { slots.forget("one"); });
  slots.forget("two");
  assert.deepEqual(within, [undefined]);
});

test("S-agent-handover S-partition-wake-scope a part another plugin took is started there for the work of the round that handed it over", { timeout: 60_000 }, async t => {
  const FOR = [{ plugin_uuid: OWNER.plugin_id, work: "run-7" }], w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over."], part: [() => "Two figures have no source."] }, { taker: true });
  w.holds({ pieces_of_work: FOR });
  await w.start("WRITE_THE_REPORT");
  w.holds({});
  await answer(w, "approve");
  const [part] = await until(async () => { const all = await w.parts(); return all.length ? all : undefined; }), { handouts } = w.adapter.collaboration!.boards!;
  await until(async () => (await w.rounds(part!.part_id))[0]?.ended_at);
  assert.deepEqual([handouts.session(part!.part_id)!.rounds.map(round => round.pieces_of_work), w.failures], [[FOR], []]);
});

// Every round there is told from the others by its own start, never by the one before it: the Assistant's says that its words are not the person's.
test("S-agent-handover S-surface-round what the Assistant hands Coding stays the Assistant's: its first round, a call-back after the person was at work there themselves, and what goes on from that have no side panel and hand nothing on; the person's own round has both, and so has what goes on from it", { timeout: 300_000 }, async t => {
  const PERSONS = ["surface-list", "surface-observe", "surface-act", "check-delegated-work", "follow-up-delegated-work", "stop-delegated-work"], there: Array<{ said: string; tools: string[]; assigned: number }> = [];
  const waits = (path: string): Call[] => [{ name: "board-open", input: { id: path.replace(".", "-"), title: `Wait for ${path}`, onFailure: "block-for-human" } }, { name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path } }], reason: path } }];
  let id = "", part = "";
  const assistant: Array<() => string | Call> = [() => hand({ materials: [{ title: "备注", text: NOTE }] }), () => "交给 Coding 了。", () => "收到。", () => ({ name: "follow-up-delegated-work", input: { work_id: part, text: "CALLED_BACK 再深一点" } }), () => "让它再改深一点。"];
  // What is done before the round that asked is over is still taken up in it.
  const done = Promise.withResolvers<string>(), replies: Array<string | Call | Promise<string>> = [done.promise, ...waits("theirs.txt"), "等 theirs。"];
  const f = await codingProductHost(t, async request => {
    const tools = request.tools?.map(tool => tool.name) ?? [], said = JSON.stringify(request.messages);
    if (!tools.length) return cogniaModelResponse("{}");
    const coding = tools.includes("run-command");
    if (coding) there.push({ said, tools, assigned: said.split("scope the assigned task").length - 1 });
    const next = coding ? await replies.shift() ?? finishSteps(request.messages as never) ?? "好了。" : assistant.shift()?.() ?? "好的。";
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true });
  const { project_id } = f.project, call = async <T>(path: string, body?: unknown) => { const { status, body: answer } = await f.call<T>(project_id, path, body); assert.equal(status, 200, JSON.stringify(answer)); return answer; };
  const read = () => call<AssistantWorkView>(`/api/assistant/works/${id}`), say = async (text: string) => (await call<AssistantSendResult>("/api/assistant/send", { text, request_id: randomUUID(), scope: project_id, ...(id ? { work_id: id } : {}) })).work.work_id;
  const offered = () => { const { tools, assigned } = there.at(-1)!; return [PERSONS.filter(name => tools.includes(name)), assigned]; };
  id = await say("把登录页按钮改成蓝色");
  const card = await until(async () => (await read()).reviews[0]);
  await call(`/api/assistant/works/${id}/reviews/${encodeURIComponent(card.review_id)}`, { decision: "approve", version: card.version, remember: "permanent" });
  const settled = (count: number) => until(async () => { const { rounds, work } = await read(); return rounds.length === count && work.state === "completed"; }, async () => (await read()).rounds.map(round => round.phase));
  await settled(1);
  done.resolve("按钮改成蓝色了。");
  await settled(2);
  part = (await read()).delegated![0]!.work_id;
  assert.deepEqual(offered(), [[], 1], "its first round");
  const [session] = (await call<{ sessions: { session_id: string }[] }>(`/api/plugins/${CODING}/state`)).sessions, at = `/api/plugins/${CODING}/sessions/${session!.session_id}/runs`;
  const runs = async () => (await call<{ runs: AgentRunView[] }>(at)).runs, over = (count: number) => until(async () => { const all = await runs(); return all.length === count && all.at(-1)!.ended_at; }, async () => (await runs()).map(run => run.phase));
  await call(at, { task: "THEIR_OWN 标题也改", original_input: { input_id: randomUUID(), text: "THEIR_OWN 标题也改" }, intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  await over(2);
  assert.deepEqual(offered(), [PERSONS, 1], "the person's own");
  await writeFile(join(f.directory, "theirs.txt"), "OK\n");
  await over(3);
  assert.deepEqual(offered(), [PERSONS, 1], "what goes on from the person's own");
  // It stands on the step it was called back for, and waits on that.
  const again = Promise.withResolvers<string>();
  replies.push(waits("ours.txt")[1]!, again.promise, "改成深蓝了。");
  await say("再深一点");
  await settled(3);
  again.resolve("等 ours。");
  await over(4);
  assert.deepEqual(offered(), [[], 2], "called back");
  await writeFile(join(f.directory, "ours.txt"), "OK\n");
  await over(5);
  assert.deepEqual(offered(), [[], 2], "what goes on from the call-back");
  assert.deepEqual((await call<AssistantWorkView>(`/api/assistant/works/${part}`)).rounds.map(round => round.text), ["把登录页按钮改成蓝色", "THEIR_OWN 标题也改", "", "CALLED_BACK 再深一点", ""], "one that goes on by itself repeats nobody's words on the page");
  assert.ok(there.filter(({ said }) => said.includes("CALLED_BACK")).every(({ tools }) => !PERSONS.some(name => tools.includes(name))));
});

test("S-agent-handover an approval is told in the name of whoever's work asks for it: the Assistant's for a part of its work, Coding's for what the person has going on in that conversation themselves", { timeout: 300_000 }, async t => {
  const done = Promise.withResolvers<string>();
  const h = await chain(t, { assistant: [() => hand(), () => "交给 Coding 了。", () => "收到。", () => paint("green")], coding: [() => paint("blue"), () => done.promise] });
  const waiting = async () => (await h.api<{ notifications: PersonNotifications }>("/api/attention")).notifications.items.filter(one => one.waits), told = () => until(async () => { const items = await waiting(); return items.length ? items : undefined; });
  const id = await h.say("把登录页按钮改成蓝色");
  await h.card(id);
  await h.decide(id, "approve");
  const part = await until(async () => (await h.parts(id))[0]);
  await h.card(part.work_id);
  const [ofPart] = await told();
  assert.ok(ofPart!.work_id, "it opens the Assistant's work");
  await h.decide(part.work_id, "approve");
  await h.settled(id, 1);
  done.resolve("按钮改成蓝色了。");
  await h.settled(id, 2);
  assert.deepEqual(await waiting(), []);
  // Coding's own page, in their own words: that round may hand work on too, so it is the other script that answers it.
  const [session] = await h.sessions();
  const started = await h.f.call(h.project_id, `/api/plugins/${CODING}/sessions/${session!.session_id}/runs`, { task: "改成绿的", original_input: { input_id: randomUUID(), text: "改成绿的" }, intent: "execute", workspace_id: h.f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const [theirs] = await told();
  assert.deepEqual([theirs!.from, theirs!.work_id, theirs!.open?.surface], ["Coding", undefined, CODING]);
  assert.equal((await h.read(id)).delegated_reviews, undefined, "and is not shown as a card of the part");
});

test("S-agent-handover C-09 whatever takes a plugin's AI its work here, asleep or not, ends what it handed out, and turned off also what it had taken, and it is not started for a part any more", { timeout: 300_000 }, async t => {
  const f = await codingProductHost(t, () => cogniaModelResponse("好的。")), project_id = f.project.project_id, other_id = f.other.project_id;
  // Coding is enabled in both projects, and is turned off in one. In each it handed one part out and took one from the Assistant.
  const at = (id: string) => ({ project_id: id, install_id: "one", actor_id: "web-user" }), over = new AbortController(), answers = Promise.withResolvers<void>(), ended: string[] = [];
  t.after(() => { over.abort(); answers.resolve(); });
  await f.call(project_id, `/api/plugins/${CODING}/state`);
  const sessions: Record<string, object> = Object.fromEntries([project_id, other_id].flatMap(id => [[`gives ${id}`, { title: "Gives", board: `gives ${id}`, owner: { ...at(id), plugin_id: CODING } }], [`given ${id}`, { title: "Given", owner: { ...at(id), plugin_id: ASSISTANT_PLUGIN_ID }, handed_from: { taken_as: "x" } }],
    [`asks ${id}`, { title: "Asks", board: `asks ${id}`, owner: { ...at(id), plugin_id: ASSISTANT_PLUGIN_ID } }], [`takes ${id}`, { title: "Takes", owner: { ...at(id), plugin_id: CODING }, handed_from: { taken_as: "y" } }]]));
  const boards = { read: async (board: string) => { if (board === `gives ${project_id}`) await answers.promise; return [{ node_id: "p-00000000-000", state: "ready" }]; }, end: async ({ taskboard_id, actor_id, failed }: { taskboard_id: string; actor_id?: string; failed?: true }) => { ended.push(`${taskboard_id} ${actor_id ?? (failed ? "failed" : "")}`); },
    handouts: { taken: async () => [project_id, other_id].flatMap(id => [{ giver: `gives ${id}`, part: `given ${id}`, node_id: "p-00000000-000" }, { giver: `asks ${id}`, part: `takes ${id}`, node_id: "p-00000000-000" }]), session: (id: string) => sessions[id], of: () => [], load: async () => {}, conversationOf: () => undefined } };
  const service = f.host.permissions!.service, works = (plugin: { plugin_id: string; project_id: string }) => mayWork(f.home, () => service, plugin);
  endPartsOfTurnedOff(f.home, { adapter: () => ({ collaboration: { boards, read: async () => [], control: async () => {} }, readSession: async () => ({ latest_run: null }) }) } as never, {} as never, works, over.signal);
  (await keepPluginUp(f.home, project_id, CODING))!.release();
  assert.deepEqual([ended, works({ plugin_id: CODING, project_id })], [[], true], "it is on");
  const turnOff = (of: { project_id: string; database_path: string }) => f.host.actionClient(molisWorkHostProjectReference({ databasePath: of.database_path, projectId: of.project_id }))
    .invoke({ actor_id: "web-user", project_id: of.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...PLUGIN_INSTALL_PERMISSIONS], user_action: { source: "management", conversation_ref: "off", message_ref: "off" } }, { capability_id: pluginControlActions.disable.capability_id }, { plugin_id: CODING });
  await turnOff(f.project);
  await until(async () => ended.length);
  assert.deepEqual([...new Set(ended)], [`asks ${project_id} failed`], "what it had taken did not get done, and what it gave is still being looked at");
  assert.equal(await keepPluginUp(f.home, project_id, CODING), null);
  (await keepPluginUp(f.home, other_id, CODING))!.release();
  // In the other project the person takes back only its leave to start rounds: what it handed out ends all the same, whoever is still being looked at. What it
  // had taken is held for them there, for they may give that back.
  await service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: other_id }, { scope: { kind: "partition", partitionId: other_id }, subjectKey: `plugin:${CODING}`, capability: capability.action(agentHostCapabilities.startRun.capability_id), origin: "explicit_grant", effect: "deny" });
  await until(async () => ended.includes(`gives ${other_id} web-user`));
  assert.ok(!ended.some(one => one.startsWith(`asks ${other_id}`)));
  assert.equal(works({ plugin_id: CODING, project_id: other_id }), false);
  assert.ok(!ended.some(one => one.startsWith(`gives ${project_id}`)));
  answers.resolve();
  await until(async () => ended.includes(`gives ${project_id} web-user`));
});

// The rest is the platform's own, whichever plugin hands out and whichever takes: here neither is the Assistant nor Coding.
const card = async (w: Awaited<ReturnType<typeof world>>) => until(async () => w.queue.list(OWNER.project_id, "pending")[0]);
const answer = async (w: Awaited<ReturnType<typeof world>>, decision: "approve" | "reject", more: object = {}) => { const { review_id, reference } = await card(w); await w.queue.respond({ review_id, version: reference.version, decision, actor_id: OWNER.actor_id, ...more }); };
const person = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: OWNER.project_id, actor_id: OWNER.actor_id, audience: "user" as const, permissions: [] };
const lasting = async (w: Awaited<ReturnType<typeof world>>) => (await w.queue.permissions.listGrants(person, { capabilityPrefix: "hand:" })).items;
const takeBack = async (w: Awaited<ReturnType<typeof world>>) => { for (const { grantId } of await lasting(w)) await w.queue.permissions.revoke(person, grantId); };
const last = (body: Body) => JSON.stringify(body.messages.at(-1));

test("S-agent-handover any plugin's Agent hands a part to any plugin that takes work: on the round's own step, opened as the person said, and its result starts the next round", { timeout: 120_000 }, async t => {
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over.", ...Array.from({ length: 6 }, () => (body: Body) => { assert.match(said(body), /Two figures have no source/u); return finishSteps(body.messages as never) ?? "The report is ready."; })],
    part: [() => "Two figures have no source."] }, { taker: true });
  const { ref: from } = await w.start("WRITE_THE_REPORT"), { document } = await card(w);
  assert.ok(document.kind === "tool-operation" && !document.folders, "it works in one folder: there is nothing to pick");
  assert.deepEqual(document.fields.map(({ key, value }) => [key, value]), [["hand-to", "Workshop"], ["hand-way", "Maker"], ["hand-folder", "main"], ["hand-task", "CHECK_THE_FIGURES in the draft."], ["hand-done", "Each figure has a source."]]);
  assert.deepEqual(w.taker.opened, []);
  await answer(w, "approve");
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
  assert.deepEqual(w.taker.opened, [{ place: { role_id: "maker", workspace_id: "main" }, given: { title: "Figures", done_when: "Each figure has a source." } }]);
  const [part] = await w.parts(), [shown] = await w.subtasks().list(from);
  assert.deepEqual([part!.role, shown!.subagent_id, shown!.state, shown!.works_in], [MAKER, part!.part_id, "completed", { title: "Workshop", session: { kind: "made_thing", id: `made:${part!.part_id}` } }]);
  assert.deepEqual((await w.adapter.conversationBoard!.read(w.session)).tasks.map(task => [task.title, task.state]), [["Check the figures", "done"], ["Figures", "done"]]);
  // S-agent-network: off where the work came from is off there too, and is not opened from there. The person may close it there alone.
  const talk = w.adapter.conversation!, there = { runtime_id: "prologue", session_id: part!.part_id }, at = async () => Promise.all([w.session, there].map(async one => (await talk.read(one)).network));
  await talk.setNetwork!(there, "off");
  assert.deepEqual(await at(), ["on", "off"]);
  await talk.setNetwork!(there, "on");
  await talk.setNetwork!(w.session, "off");
  assert.deepEqual(await at(), ["off", "off"]);
  await assert.rejects(talk.setNetwork!(there, "on"), { text_key: "workbench.agent-network.error.follows" });
  assert.deepEqual(await at(), ["off", "off"]);
  assert.deepEqual(w.adapter.collaboration!.boards!.handouts.answersTo(part!.part_id), [[part!.part_id], [w.session.session_id]], "it is a conversation there, and of the one it came from: 无痕 of either holds");
  await w.adapter.sessionLifecycle!.remove(w.session);
  assert.deepEqual(w.adapter.collaboration!.boards!.handouts.answersTo(part!.part_id), [[part!.part_id, w.session.session_id]], "that one deleted, what was chosen for it holds here until the person chooses here");
  assert.deepEqual([w.failures, await lasting(w)], [[], []]);
});

for (const tier of ["cautious", "workspace-auto"] as const) test(`S-agent-handover C-08 a round that runs with nobody there hands nothing to another plugin before the person said yes themselves, in a project that is ${tier}`, { timeout: 120_000 }, async t => {
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), body => { assert.match(last(body), /handout_scope/u); return "Not handed over."; }], part: [() => "Two figures have no source."] }, { taker: true });
  await w.queue.permissions.setProjectTrustTier(person, OWNER.project_id, tier);
  w.holds({ startedBy: "job", sidePanel: undefined });
  const { ref } = await w.start("WRITE_THE_REPORT"), { document } = await card(w);
  assert.equal(document.kind === "tool-operation" && document.tool, "delegate-work");
  // It stands and waits: nothing answers it but them.
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.deepEqual([(await w.adapter.read(ref)).phase, w.queue.list(OWNER.project_id, "pending").length, w.taker.opened, w.seen.part.length, await lasting(w)], ["awaiting-review", 1, [], 0, []]);
  await answer(w, "reject");
  await w.ended(ref);
  assert.deepEqual([w.taker.opened, w.seen.part.length, w.failures], [[], 0, []]);
  // Once they let this plugin's AI do it for good, such a round hands over as well.
  w.script.parent.splice(0, Infinity, () => ({ name: "board-open", input: { id: "again", title: "Again", onFailure: "block-for-human" } }), () => handOut(MAKER), () => "Handed over.", ...Array.from({ length: 6 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready."));
  await w.start("WRITE_THE_REPORT again");
  await answer(w, "approve", { remember: "permanent" });
  await until(async () => w.seen.part.length);
  assert.deepEqual([w.taker.opened.length, (await lasting(w)).length], [1, 1]);
});

for (const how of ["works", "asks", "waits for its turn", "waits for something of its own"] as const) test(`S-agent-handover C-09 what another plugin took stops with the conversation that handed it out, while it ${how}, and nothing starts`, { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>(), own = how === "waits for something of its own";
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over."], part: how === "asks" ? [() => ({ name: "ask-user", input: { purpose: "person", why: "Which month counts?" } })]
    : own ? [() => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES: find the sources", idempotencyKey: "sources", background: true } } }), ...Array.from({ length: 4 }, () => async (body: Body) => { if (!body.tools!.some(tool => tool.name === "delegate-work")) await held.promise; return "The helper is looking."; })]
      : [async () => { await held.promise; return "Too late."; }] }, { taker: true, limit: how === "waits for its turn" ? 0 : 3 });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve", { remember: "permanent" });
  await w.ended(ref);
  const { part_id, node_id } = (await w.parts())[0]!, session_id = `made:${part_id}`, there = async () => (await w.takers.read(OWNER.project_id, { plugin_id: TAKER, session_id })).state;
  if (how === "works") await until(async () => w.seen.part.length);
  if (how === "asks") await until(async () => await there() === "waiting-person");
  if (own) await until(async () => await there() === "waiting");
  assert.equal(w.taker.up, how === "waits for its turn" ? 0 : 1, "it is kept up for as long as a round of the part is on there, or a helper of one works");
  await w.dispatches.end(w.session.session_id, { beforeEffect: async () => {}, assertCurrent: () => {} });
  const { boards } = w.adapter.collaboration!;
  await until(async () => (await boards!.read(boards!.handouts.session(w.session.session_id)!.board!)).find(node => node.node_id === node_id)!.state === "cancelled" && ["idle", "ended"].includes(await there()));
  held.resolve();
  w.allow(3);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual((await w.rounds(part_id)).map(round => round.phase), how === "waits for its turn" ? [] : [own ? "completed" : "stopped"]);
  assert.deepEqual([(await w.rounds()).length, w.slots.reserved(part_id), w.slots.waiting(part_id), w.taker.up, w.failures], [1, false, false, 0, []]);
});

const helper = (instruction: string) => ({ name: "delegate-work", input: { subagent: { instruction, idempotencyKey: instruction, background: true } } });
test("S-agent-handover S-agent-works C-09 no round of a part in another plugin starts by itself once the work it is for was taken back, and the person's own there does", { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  let working = false;
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over."], part: [() => helper("CHECK_THE_FIGURES: find the sources"),
    ...Array.from({ length: 5 }, () => async (body: Body) => {
      if (!body.tools!.some(tool => tool.name === "delegate-work")) { working = true; await held.promise; return "Sources listed."; }
      if (!said(body).includes("Just March")) return "The helper is looking.";
      return said(body).includes("CHECK_THE_FIGURES of March") ? "March is right." : helper("CHECK_THE_FIGURES of March");
    })] }, { taker: true });
  const starts = t.mock.method(w.adapter, "start"), { ref: from } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve");
  await w.ended(from);
  const id = (await w.parts())[0]!.part_id;
  await until(async () => working && (await w.rounds(id))[0]?.ended_at);
  assert.deepEqual(w.worked, [from], "asked for the round that handed it out");
  assert.deepEqual(starts.mock.calls.map(({ arguments: [request] }) => "side_panel" in (request as { role: object }).role), [true, false], "S-surface-round: that plugin gives its rounds the side panel, and a part has none");
  w.takeBack(); held.resolve();
  await until(async () => (await w.adapter.collaboration!.read(OWNER.project_id, id))[0]?.continuation?.reason?.code === "agent.continuation_stopped");
  assert.deepEqual([w.worked.length, (await w.rounds(id)).length], [2, 1]);
  const { child_run } = (await w.subtasks().list(from))[0]!;
  assert.equal((await w.subtasks().command!(from, id, { kind: "continue", child_run: child_run!, request_id: "go-on", text: "Just March." }, { actor_id: OWNER.actor_id, original_text: "Just March.", execution: {} } as never)).state, "applied");
  await until(async () => (await w.rounds(id))[2]?.ended_at);
  assert.deepEqual([w.worked.length, (await w.dispatches.parts(w.session.session_id))[0]!.works_for], [2, undefined], "what they start themselves is theirs, and goes on by itself when its helper is back");
});

test("S-agent-handover S-agent-works C-09 what a part waits for is asked about for the work it is for, whatever the person said there meanwhile: taken back, it does not go on", { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over."], part: [() => helper("CHECK_THE_FIGURES: find the sources"), ...Array.from({ length: 4 }, () => async (body: Body) => {
    if (!body.tools!.some(tool => tool.name === "delegate-work")) { await held.promise; return "Sources listed."; }
    return said(body).includes("in the title too") ? "The title too." : "The helper is looking.";
  })] }, { taker: true });
  const { ref: from } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve", { remember: "permanent" });
  await w.ended(from);
  const id = (await w.parts())[0]!.part_id, waits = async () => openWait((await w.adapter.collaboration!.read(OWNER.project_id, id))[0]);
  await until(async () => (await waits())?.wait.state === "waiting");
  await theyAsk(w, id, "CHECK_THE_FIGURES in the title too.");
  await until(async () => (await w.rounds(id))[1]?.ended_at);
  assert.equal((await w.dispatches.parts(w.session.session_id))[0]!.works_for, from.run_id, "it is at work for the one above as before");
  w.takeBack(); held.resolve();
  await until(async () => (await waits())?.continuation?.reason?.code === "agent.continuation_stopped");
  assert.deepEqual([(await w.rounds(id)).length, w.worked], [2, [from, from]]);
});

test("S-agent-handover S-agent-works C-09 a part for another plugin that waited for its turn while the work was taken back never runs", { timeout: 120_000 }, async t => {
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over.", ...Array.from({ length: 4 }, () => (body: Body) => finishSteps(body.messages as never) ?? "I stop here.")], part: [] }, { taker: true, limit: 0 });
  const { ref: from } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve");
  await w.ended(from);
  w.takeBack(); w.allow(3);
  await until(async () => (await w.subtasks().list(from))[0]?.state === "failed");
  assert.deepEqual([w.taker.started, w.seen.part.length, (await w.subtasks().list(from))[0]!.error_code], [[], 0, "agent.work_ended"]);
});

for (const [who, role] of [["a role", undefined], ["another plugin", MAKER]] as const) test(`S-agent-handout S-agent-handover S-agent-works C-09 what ${who} did is called back only while the work it is for may go on, also after the person went on with it, and with room for it at once`, { timeout: 120_000 }, async t => {
  let id = "", codes = "";
  const again = [() => ({ name: "board-open", input: { id: "again", title: "Again", onFailure: "block-for-human" } }), () => ({ name: "follow-up-delegated-work", input: { work_id: id, text: "April is missing." } }), (body: Body) => { codes = last(body); return "Sent back."; }];
  const w = await world(t, { parent: [() => step, () => handOut(role), () => "Handed out.", ...Array.from({ length: 4 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready.")], part: [() => "March is right.", () => "May as well.", () => "April too."] }, { taker: true });
  const { ref: from } = await w.start("WRITE_THE_REPORT");
  if (role) await answer(w, "approve", { remember: "permanent" });
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
  id = (await w.parts())[0]!.part_id;
  const goOn = async () => w.subtasks().command!(from, id, { kind: "continue", child_run: (await w.subtasks().list(from))[0]!.child_run!, request_id: "go-on", text: "And May?" }, { actor_id: OWNER.actor_id, original_text: "And May?", execution: {} } as never);
  await goOn();
  await until(async () => (await w.rounds(id))[1]?.ended_at);
  assert.equal(w.worked.length, 1, "the person's own round asks nobody");
  w.script.parent.splice(0, Infinity, ...again, ...Array.from({ length: 6 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready."));
  const { ref: calls } = await w.start("WRITE_THE_REPORT with April.");
  await until(async () => (await w.rounds(id))[2]?.ended_at);
  assert.deepEqual([w.worked.length, w.worked[1]], [2, calls], "the round that calls it back is the one it is for from then on");
  assert.equal((await w.dispatches.parts(w.session.session_id))[0]!.works_for, calls.run_id);
  await until(async () => (await w.rounds()).every(round => round.ended_at) && (await w.rounds()).length >= 4);
  // The same once that work was taken back: refused, and nothing of it runs.
  w.takeBack(); codes = "";
  w.script.parent.splice(0, Infinity, ...again.map((one, at) => at ? one : () => ({ name: "board-open", input: { id: "once-more", title: "Once more", onFailure: "block-for-human" } })), ...Array.from({ length: 6 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready."));
  await w.start("WRITE_THE_REPORT once more.");
  await until(() => Promise.resolve(codes));
  assert.match(codes, /work_ended/u);
  assert.equal((await w.rounds(id)).length, 3);
});

test("S-agent-handover C-09 「以后都行」 taken back between the yes and the opening, or before the start, lets nothing more out", { timeout: 120_000 }, async t => {
  for (const at of ["open", "start"] as const) await t.test(at, async t => {
    const w = await world(t, { parent: [() => step, () => handOut(MAKER), body => { assert.match(last(body), /handout_scope/u); return "Not handed over."; }], part: [] }, { taker: true });
    // The grant goes in the same moment as the other plugin is about to act: only the check of that very tick can tell.
    w.taker.before = async what => { if (what === at) await takeBack(w); };
    const { ref } = await w.start("WRITE_THE_REPORT");
    await answer(w, "approve", { remember: "permanent" });
    await w.ended(ref);
    assert.deepEqual([w.taker.opened.length, w.taker.started, w.seen.part.length], [at === "open" ? 0 : 1, [], 0]);
    assert.deepEqual((await w.adapter.conversationBoard!.read(w.session)).tasks.filter(task => task.title === "Figures" && task.state === "running"), []);
  });
});

test("S-agent-handover C-09 a part that waits for its turn does not start once 「以后都行」 is taken back, and what already runs there goes on", { timeout: 120_000 }, async t => {
  const first = Promise.withResolvers<string>();
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => handOut(MAKER), () => "Both handed over."], part: [() => first.promise, () => assert.fail("the second never starts") as never] }, { taker: true, limit: 1 });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve", { remember: "permanent" });
  await w.ended(ref);
  assert.deepEqual([w.taker.opened.length, w.taker.started.length], [2, 1], "the second waits for its turn");
  // What was let for good is this plugin's, to that one, in this project, and nobody else's.
  const may = (from: object, to = TAKER) => mayHandWork(w.queue.permissions, { project_id: OWNER.project_id, plugin_id: OWNER.plugin_id, ...from }, { plugin_id: to, title: "" });
  assert.deepEqual([may({}), may({ project_id: "another" }), may({ plugin_id: TAKER }), may({ plugin_id: ASSISTANT_PLUGIN_ID }), may({}, OWNER.plugin_id)], [true, false, false, false, false]);
  await takeBack(w);
  first.resolve("The first is done.");
  await until(async () => { const [one] = await w.parts(); return (await w.rounds(one!.part_id))[0]?.phase === "completed"; });
  await until(async () => { const [, two] = await w.parts(); return !two!.pending; });
  assert.deepEqual([w.taker.started.length, w.seen.part.length], [1, 1]);
});

test("S-agent-handover the AI does not choose among folders: the card asks, beginning with the one it named, also under 「以后都行」; one that is not there is refused, from it and from the page", { timeout: 120_000 }, async t => {
  const inFolder = (folder: string) => ({ ...handOut(MAKER), input: { ...handOut(MAKER).input, folder } });
  const w = await world(t, { parent: [() => step, () => inFolder("attic"), body => { assert.match(last(body), /handout_invalid/u); return inFolder("docs"); }, () => inFolder("docs"), () => handOut(MAKER), () => "Handed over."], part: [() => "One.", () => "Two.", () => "Three."] }, { taker: true });
  w.taker.folders = [{ workspace_id: "main", name: "main" }, { workspace_id: "docs-id", name: "docs" }];
  const { ref } = await w.start("WRITE_THE_REPORT");
  const asked = async (chosen: string) => { const { document, review_id } = await card(w); assert.ok(document.kind === "tool-operation"); assert.deepEqual([document.folders, document.fields.some(field => field.key === "hand-folder")], [{ chosen, items: w.taker.folders }, false]); return (await w.queue.decisions(review_id)).keep?.includes("permanent") === true; };
  assert.ok(await asked("docs-id"));
  await assert.rejects(answer(w, "approve", { folder: "attic" }), { code: "agent.answer_invalid" });
  assert.deepEqual([w.queue.list(OWNER.project_id, "pending").length, w.taker.opened], [1, []], "the card is still theirs to answer");
  await answer(w, "approve", { folder: "main", remember: "permanent" });
  await until(async () => w.taker.opened.length === 1);
  assert.ok(!await asked("docs-id"), "what is let for good already is not offered again");
  await answer(w, "approve");
  await until(async () => w.taker.opened.length === 2);
  await asked("main");
  await answer(w, "approve", { folder: "docs-id" });
  await w.ended(ref);
  assert.deepEqual(w.taker.opened.map(({ place }) => place.workspace_id), ["main", "docs-id", "docs-id"]);
});

test("S-agent-handover C-08 the card shows all that goes there, a text by its title and in full, and too much is refused before anybody is asked", { timeout: 120_000 }, async t => {
  const long = `Only March counts.\n${"The ledger says so. ".repeat(60)}END_OF_THE_NOTE`, given = (count: number) => ({ ...handOut(MAKER), input: { ...handOut(MAKER).input, materials: Array.from({ length: count }, (_, at) => ({ title: `Note ${at + 1}`, text: long })) } });
  let cards = -1;
  const w = await world(t, { parent: [() => step, () => given(4), body => { assert.match(last(body), /handout_limit/u); cards = w.queue.list(OWNER.project_id, "pending").length; return given(1); }, () => "Handed over."], part: [body => { assert.match(said(body), /END_OF_THE_NOTE/u); return "March it is."; }] }, { taker: true });
  const { ref } = await w.start("WRITE_THE_REPORT"), { document } = await card(w);
  assert.equal(cards, 0, "nobody was asked for what cannot go");
  assert.deepEqual(document.kind === "tool-operation" && document.fields.filter(field => field.opens !== undefined).map(({ key, opens, value }) => [key, opens, value]), [["hand-material", "Note 1", long]]);
  await answer(w, "approve");
  await w.ended(ref);
  await until(async () => w.seen.part.length);
});

test("S-agent-handover S-13 S-skill-delegation C-08 what the person wrote, attached and named goes along as theirs: the card says it word for word as it is sent, apart from what the Assistant wrote, and it opens no round of the person's there", { timeout: 300_000 }, async t => {
  const WORDS = "按钮改成蓝色，\n  「别的」都别动\t！", SPEC = "圆角 4px", h = await chain(t, { assistant: [() => hand({ materials: [{ title: "备注", text: NOTE }] }), () => "交给 Coding 了。"], coding: [() => "改好了。"] });
  const person: ActionCallContext = { actor_id: "web-user", project_id: h.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, user_action: { source: "management", conversation_ref: "named-skill", message_ref: "confirm" }, permissions: ["artifact:read", "artifact:write", "storage:private", ...PLUGIN_INSTALL_PERMISSIONS, ...SKILLS_PERMISSIONS] };
  const client = h.f.host.actionClient(molisWorkHostProjectReference({ databasePath: h.f.project.database_path, projectId: h.project_id })), own = <T>({ capability_id }: { capability_id: string }, input: object) => client.invoke(person, { capability_id }, input) as Promise<T>;
  await own(pluginInstallActions.confirm, { preview_id: (await own<{ preview_id: string }>(pluginInstallActions.preview, { bundle: contentBundle(packageAuthor()) })).preview_id, consent: true });
  const { ref, name } = (await own<{ skills: SkillCatalogEntry[] }>(skillCatalogActions.list, {})).skills.find(row => row.pack.plugin_id === CONTENT_PLUGIN_ID)!;
  // Only a Skill the person named may be read at all.
  await own(skillCatalogActions.setState, { scope: "project", install_id: ref.install_id, skill_id: ref.skill_id, state: "manual" });
  const { work: { work_id: id } } = await h.api<AssistantSendResult>("/api/assistant/send", { text: WORDS, request_id: randomUUID(), scope: h.project_id,
    materials: [{ material_id: "spec", kind: "text", title: "规范", text: SPEC, explicit: true }, { material_id: "skill", kind: "method", title: name, explicit: true, method: { kind: "skill", ref } }] });
  const card = await h.card(id), fields = card.fields.map(({ label, value }) => [label, value]);
  for (const row of [["你的原话", WORDS], ["任务内容", "把登录页按钮改成蓝色"], ["指定技能", name], ["你附加的内容 · 规范", SPEC], ["随附材料 · 备注", NOTE]]) assert.ok(fields.some(field => JSON.stringify(field) === JSON.stringify(row)), JSON.stringify([row, fields]));
  await h.decide(id, "approve");
  await until(async () => (await h.parts(id))[0]?.state === "completed");
  const [session] = await h.sessions(), [run] = (await h.api<{ runs: AgentRunView[] }>(`/api/plugins/${CODING}/sessions/${session!.session_id}`)).runs;
  assert.deepEqual(run!.frozen.skills.map(skill => [skill.ref, skill.named]), [[ref, true]]);
  assert.equal(run!.original_input?.written_by, "host", "their words are told in it, and do not open it");
  const [first] = h.seen.coding, raw = (first!.messages as Array<{ content: string | Array<{ text?: string }> }>).map(({ content }) => typeof content === "string" ? content : content.map(part => part.text ?? "").join("\n")).join("\n");
  assert.deepEqual(JSON.parse(/"person_said":(\[[^\n]*?\])\}/u.exec(raw)![1]!), [WORDS], "their words alone are said to be theirs");
  const given = JSON.parse(/"materials":(\[.*\])\}$/mu.exec(raw)![1]!) as Array<{ source: string; title: string; text: string }>;
  assert.deepEqual(given.map(({ source, title, text }) => [source, title, text]), [["person", "规范", SPEC], ["assistant", "备注", NOTE]], "what they attached is told apart from what the Assistant sends");
  assert.ok(!first!.tools!.some(tool => ["surface-list", "surface-act", "check-delegated-work"].includes(tool.name)), "no side panel, and it hands nothing on");
  const [part] = await h.parts(id);
  assert.deepEqual((await h.read(part!.work_id)).rounds.map(round => [round.written_by, round.person_said]), [["host", [WORDS]]]);
});

test("S-agent-handover C-08 a no stands for the round it was said in: asked again there, it is the same no without a card, and the next round may ask again", { timeout: 120_000 }, async t => {
  const refused: string[] = [], hears = (then: object) => (body: Body) => { refused.push(/handout_\w+/u.exec(last(body))?.[0] ?? last(body)); return then as ReturnType<typeof handOut>; };
  const ends = Array.from({ length: 4 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Then not.");
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), hears(handOut(MAKER, "CHECK_THE_FIGURES, asked otherwise.")), hears(step), ...ends], part: [] }, { taker: true });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await answer(w, "reject");
  await w.ended(ref);
  w.script.parent.splice(0, Infinity, () => ({ name: "board-open", input: { id: "again", title: "Again", onFailure: "block-for-human" } }), () => handOut(MAKER), hears(step), ...ends);
  const { ref: next } = await w.start("WRITE_THE_REPORT again");
  await answer(w, "reject");
  await w.ended(next);
  assert.deepEqual([refused, w.taker.opened], [["handout_scope", "handout_scope", "handout_scope"], []]);
});

test("S-agent-handover C-09 calling back goes to the same conversation under the yes it went out with; one let for good is asked again once that is gone", { timeout: 120_000 }, async t => {
  for (const [how, kept] of [["this time", false], ["for good, then taken back", true], ["for good on another card, then taken back", true]] as const) await t.test(how, async t => {
    let part = "";
    const again = () => ({ name: "follow-up-delegated-work", input: { work_id: part, text: "Check April too." } });
    const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over.", async () => { part = (await w.parts())[0]!.part_id; if (kept) await takeBack(w); return again(); },
      body => { if (kept) assert.match(last(body), /handout_scope/u); return "Ready."; }], part: [() => "March is right.", body => { assert.match(said(body), /April/u); return "April too."; }] }, { taker: true });
    await w.start("WRITE_THE_REPORT");
    if (how.includes("another card")) {
      // Another AI of the same plugin asks for the same meanwhile, and that is where the person says 「以后都行」.
      const { document } = await card(w), other = askInQueue(w.queue, { owner: OWNER, by: { operation: { operation_id: "other", kind: "hand-work" } }, signal: new AbortController().signal, assertCurrent() {} },
        { about: "hand", document, target: "Other figures", lasting: handWorkPermission(OWNER, { plugin_id: TAKER, title: "Workshop" }), alone: true });
      const { review_id, reference } = w.queue.list(OWNER.project_id, "pending").find(review => review.operation?.operation_id === "other")!;
      await w.queue.respond({ review_id, version: reference.version, decision: "approve", actor_id: OWNER.actor_id, remember: "permanent" });
      assert.equal((await other).kept, true);
    } else await answer(w, "approve", kept ? { remember: "permanent" } : {});
    if (kept) {
      const { document } = await until(async () => w.queue.list(OWNER.project_id, "pending").find(review => review.document.kind === "tool-operation" && review.document.fields.some(field => field.value === "Check April too.")));
      assert.ok(document);
      await answer(w, "reject");
    } else await until(async () => w.taker.started.length === 2);
    await until(async () => { const all = await w.rounds(); return all[1]?.ended_at; });
    assert.deepEqual([w.taker.opened.length, w.taker.started.length, (await w.rounds(part)).length], [1, kept ? 1 : 2, kept ? 1 : 2]);
  });
});

test("S-agent-handover a part another plugin took is answered and stopped from the page of the plugin that handed it over, like any sub-task there, also after a restart", { timeout: 180_000 }, async t => {
  for (const what of ["answered", "answered after a restart", "stopped", "stopped where it runs"] as const) await t.test(what, async t => {
    const stops = what.startsWith("stopped"), held = Promise.withResolvers<void>();
    t.after(() => held.resolve());
    const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over.", ...Array.from({ length: 5 }, () => (body: Body) => { assert.match(said(body), stops ? /Figures[^}]*stopped/u : /The March figure is right/u); return finishSteps(body.messages as never) ?? "Ready."; })],
      part: stops ? [async () => { await held.promise; return "Too late."; }] : [() => ({ name: "ask-user", input: { purpose: "person", why: "Which month counts?" } }), body => { assert.match(said(body), /March/u); return "The March figure is right."; }] }, { taker: true });
    const { ref: from } = await w.start("WRITE_THE_REPORT");
    await answer(w, "approve");
    await w.ended(from);
    const { part_id } = (await w.parts())[0]!, shown = async () => (await w.subtasks().list(from))[0]!;
    await until(async () => stops ? w.seen.part.length : (await w.rounds(part_id))[0]?.awaiting_input.length);
    if (what.endsWith("restart")) await w.restart();
    const command = async (more: object) => w.subtasks().command!(from, part_id, { child_run: (await shown()).child_run!, request_id: "one", ...more } as never, { actor_id: OWNER.actor_id, by_person: true, execution: {} } as never);
    if (what === "stopped") assert.equal((await command({ kind: "stop" })).state, "applied");
    else if (stops) await w.adapter.control((await w.rounds(part_id))[0]!.ref, { kind: "stop" });
    else {
      const [question] = (await w.subtasks().conversation!(from, part_id)).questions;
      assert.equal((await command({ kind: "answer", pending_id: question!.pending_id, pending_revision: question!.pending_revision, text: "March" })).state, "applied");
    }
    await until(async () => (await shown()).state === (stops ? "cancelled" : "completed"));
    // A part that only came back stopped wakes nobody: the person's next word there is told.
    if (stops) { await until(async () => w.answers.length); assert.deepEqual([(await w.rounds()).length, w.answers.filter(answer => "run" in answer)], [1, []]); await w.start("WRITE_THE_REPORT without them."); }
    await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
    assert.deepEqual(w.failures, []);
  });
});

/** The person's own words in the conversation there, sent on that plugin's page. */
const theyAsk = (w: Awaited<ReturnType<typeof world>>, part_id: string, task: string) => w.takers.start(OWNER.project_id, { plugin_id: TAKER, session_id: `made:${part_id}` },
  { task, caller_tells: [], pieces_of_work: [], original_input: { input_id: randomUUID(), text: task, written_by: "person", occurred_at: new Date().toISOString() } } as never, () => {});
/** One part that Workshop did, and is over. */
const handedOver = async (t: TestContext, more: { parent?: Array<(body: Body) => ReturnType<Parameters<typeof world>[1]["parent"][number]>>; part?: Parameters<typeof world>[1]["part"] } = {}) => {
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over.", ...Array.from({ length: 4 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready.")], part: [() => "March is right.", ...more.part ?? []] }, { taker: true });
  const { ref: from } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve");
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
  const { part_id } = (await w.parts())[0]!;
  w.script.parent.splice(0, Infinity, ...more.parent ?? []);
  return { w, from, part_id, there: { runtime_id: "prologue" as const, session_id: part_id } };
};
const mayPutAway = { beforeEffect: async () => {}, assertCurrent: () => {} };

test("S-agent-handover S-surface-round what the person asks there themselves is theirs: it has the side panel, may hand work out and is told nothing of the assignment; what the platform starts there is a part's", { timeout: 120_000 }, async t => {
  let id = "";
  const { w, part_id } = await handedOver(t, { part: [() => "The title too.", () => "April too."],
    parent: [() => ({ name: "board-open", input: { id: "again", title: "Again", onFailure: "block-for-human" } }), () => ({ name: "follow-up-delegated-work", input: { work_id: id, text: "April is missing." } }), ...Array.from({ length: 5 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready.")] });
  id = part_id;
  const starts = t.mock.method(w.adapter, "start");
  await theyAsk(w, part_id, "CHECK_THE_FIGURES in the title too.");
  await until(async () => (await w.rounds(part_id))[1]?.ended_at);
  await w.start("WRITE_THE_REPORT with April.");
  await until(async () => (await w.rounds(part_id))[2]?.ended_at);
  const theirs = starts.mock.calls.flatMap(({ arguments: [request] }) => (request as { session: { session_id: string } }).session.session_id === part_id ? [request as { role: object }] : []);
  const hands = (body: Body) => body.tools!.some(tool => tool.name === "follow-up-delegated-work"), assigned = (body: Body) => said(body).split("scope the assigned task").length - 1;
  // What it is stands with each task that was handed over, ahead of its words, and stays there: it is no rule of a round, to come and go.
  assert.deepEqual(w.seen.part.map(body => [hands(body), assigned(body)]), [[false, 1], [true, 1], [false, 2]]);
  assert.ok(w.seen.part.every(body => !JSON.stringify(body.system).includes("scope the assigned task")));
  assert.deepEqual(theirs.map(request => "side_panel" in request.role), [true, false]);
  assert.deepEqual(w.failures, []);
});

test("S-agent-handover a part is not called back into what the person has going on there: it is refused as running, and their round is not steered", { timeout: 120_000 }, async t => {
  const mine = Promise.withResolvers<void>();
  t.after(() => mine.resolve());
  let id = "", told = "";
  const { w, part_id } = await handedOver(t, { part: [async () => { await mine.promise; return "The title is done."; }],
    parent: [() => ({ name: "follow-up-delegated-work", input: { work_id: id, text: "ASKED_FROM_ABOVE" } }), body => { told = last(body); return "Later."; }] });
  id = part_id;
  await theyAsk(w, part_id, "CHECK_THE_FIGURES in the title too.");
  await until(async () => w.seen.part.length === 2);
  const { ref } = await w.start("WRITE_THE_REPORT with April.");
  await w.ended(ref);
  assert.match(told, /handout_[a-z]+[^}]*(still|running)/iu);
  mine.resolve();
  const all = await until(async () => { const rounds = await w.rounds(part_id); return rounds[1]?.ended_at ? rounds : undefined; });
  assert.deepEqual([all.length, w.taker.started.length, JSON.stringify(all).includes("ASKED_FROM_ABOVE"), w.seen.part.some(body => said(body).includes("ASKED_FROM_ABOVE"))], [2, 2, false, false]);
});

test("S-agent-handover one part whose plugin is off keeps nothing else back: the others are told, and the conversation goes on and is put away", { timeout: 120_000 }, async t => {
  let told = "";
  const { w, from } = await handedOver(t, { parent: [() => ({ name: "check-delegated-work", input: {} }), body => { told = last(body); return "Seen."; }] });
  w.taker.on = false;
  assert.deepEqual((await w.subtasks().list(from)).map(part => part.state), ["completed"], "it ended, whoever can be asked now");
  const { ref } = await w.start("WRITE_THE_REPORT: how do they stand?");
  await w.ended(ref);
  assert.match(told, /March is right/u);
  await w.dispatches.end(w.session.session_id, mayPutAway);
  assert.deepEqual(w.failures, []);
});

for (const how of ["is turned off", "only sleeps"] as const) test(`S-agent-handout S-agent-handover C-09 when the plugin that handed work out ${how}, what another plugin does of it ${how === "only sleeps" ? "goes on" : "ends there"}`, { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over."], part: [async () => { await held.promise; return "March is right."; }] }, { taker: true });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve", { remember: "permanent" });
  await w.ended(ref);
  const { part_id } = (await w.parts())[0]!;
  await until(async () => w.seen.part.length);
  w.stopPlugin(how === "only sleeps");
  if (how === "only sleeps") { await new Promise(resolve => setTimeout(resolve, 300)); held.resolve(); }
  const [round] = await until(async () => { const all = await w.rounds(part_id); return all[0]?.ended_at ? all : undefined; });
  assert.deepEqual([round!.phase, w.taker.started.length], [how === "only sleeps" ? "completed" : "stopped", 1]);
});

test("S-agent-handover S-agent-network once the conversation that handed it out is deleted, what is left there is the person's own: it goes on by itself and has its own network switch", { timeout: 120_000 }, async t => {
  // The helper is back once the round that sent it is over: before that it is still taken up in it.
  const over = Promise.withResolvers<void>();
  t.after(() => over.resolve());
  const { w, part_id, there } = await handedOver(t, { part: [() => ({ name: "board-open", input: { id: "sources", title: "Sources", onFailure: "block-for-human" } }), () => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES: find the sources", idempotencyKey: "sources", background: true } } }),
    ...Array.from({ length: 6 }, () => async (body: Body) => !body.tools!.some(tool => tool.name === "delegate-work") ? over.promise.then(() => "Sources listed.") : said(body).includes("Sources listed") ? finishSteps(body.messages as never) ?? "All sourced." : "The helper is looking.")] });
  const talk = w.adapter.conversation!;
  await talk.setNetwork!(w.session, "off");
  assert.equal((await talk.read(there)).network, "off");
  await w.dispatches.end(w.session.session_id, mayPutAway);
  await w.adapter.sessionLifecycle!.remove(w.session);
  assert.equal(await takenFor(w.adapter.collaboration!.boards!, part_id), undefined);
  assert.equal((await talk.read(there)).network, "off", "deleting the conversation that was offline opens nothing");
  await talk.setNetwork!(there, "on");
  assert.equal((await talk.read(there)).network, "on");
  await theyAsk(w, part_id, "CHECK_THE_FIGURES once more.");
  await until(async () => (await w.rounds(part_id))[1]?.ended_at);
  over.resolve();
  const all = await until(async () => { const rounds = await w.rounds(part_id); return rounds[2]?.ended_at ? rounds : undefined; });
  assert.deepEqual([all.map(round => round.phase), w.failures], [["completed", "completed", "completed"], []]);
});

test("S-agent-handover C-09 what is held there for the person waits no more once the work it is for is put away", { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>();
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over."], part: [() => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES: find the sources", idempotencyKey: "sources", background: true } } }),
    ...Array.from({ length: 3 }, () => async (body: Body) => { if (body.tools!.some(tool => tool.name === "delegate-work")) return "The helper is looking."; await held.promise; return "Sources listed."; })] }, { taker: true });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve");
  await w.ended(ref);
  const { part_id } = (await w.parts())[0]!, waits = async () => openWait((await w.adapter.collaboration!.read(OWNER.project_id, part_id))[0]);
  await until(async () => (await waits())?.wait.state === "waiting");
  // It may not go on by itself any more as its helper comes back: the runtime holds it for the person.
  w.takeBack(); held.resolve();
  await until(async () => { const open = await waits(); return open && heldForPerson(open); });
  await w.dispatches.end(w.session.session_id, mayPutAway);
  assert.equal(await waits(), undefined);
});

for (const role of [undefined, MAKER]) test(`S-agent-handover S-partition-wake-scope a part for ${role ? "another plugin" : "a role"} that waited for its turn is done for the work it was handed out for`, { timeout: 60_000 }, async t => {
  const FOR = [{ plugin_uuid: TAKER, work: "run-7" }];
  const w = await world(t, { parent: [() => step, () => handOut(role), () => "Handed over."], part: [() => "March is right."] }, { taker: true, limit: 0 });
  w.holds({ pieces_of_work: FOR });
  const { ref } = await w.start("WRITE_THE_REPORT");
  w.holds({});
  if (role) await answer(w, "approve");
  await w.ended(ref);
  const { part_id } = (await w.parts())[0]!;
  w.allow(3);
  await until(async () => (await w.rounds(part_id))[0]?.ended_at);
  assert.deepEqual(w.adapter.collaboration!.boards!.handouts.session(part_id)!.rounds.map(round => round.pieces_of_work), [FOR]);
});

for (const ended of ["the person stopped it there", "it was cut off"] as const) test(`S-agent-handover a round of a part that is over there as ${ended} is ${ended === "it was cut off" ? "no stop of the person's" : "stopped until they go on with it"}`, { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>(), cut = ended === "it was cut off";
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over."], part: [async () => { await held.promise; return "Too late."; }] }, { taker: true });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve", { remember: "permanent" });
  await w.ended(ref);
  const { part_id } = (await w.parts())[0]!, { handouts } = w.adapter.collaboration!.boards!;
  await until(async () => w.seen.part.length);
  await w.adapter.control((await w.rounds(part_id))[0]!.ref, { kind: cut ? "cancel" : "stop" });
  await until(async () => (await w.rounds(part_id))[0]!.phase === (cut ? "cancelled" : "stopped"));
  if (!cut) { await until(async () => handouts.session(part_id)!.handed_from!.stopped); return; }
  // Its end was heard by whoever would mark it: the conversation above may call it back.
  await until(async () => !w.slots.reserved(part_id));
  await w.dispatches.parts(w.session.session_id);
  assert.equal(handouts.session(part_id)!.handed_from!.stopped, undefined);
});

/** What the page of a plugin takes for the end of a sub-task (Coding's `changeCodingSessionLifecycle`, `stopSubtasks`): all else keeps a conversation from being put away, and is stopped with the others. */
const OVER = ["completed", "failed", "cancelled", "tripped"];
for (const how of ["works", "waits for its turn", "waits for something of its own", "needs a check"] as const) test(`S-agent-handover a part another plugin took that ${how} is at work for the conversation above like any other: its page says so, and stopping it there ends it`, { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>(), own = how === "waits for something of its own";
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over."], part: own ? [() => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES: find the sources", idempotencyKey: "sources", background: true } } }),
    ...Array.from({ length: 3 }, () => async (body: Body) => { if (body.tools!.some(tool => tool.name === "delegate-work")) return "The helper is looking."; await held.promise; return "Sources listed."; })]
    : [async () => { await held.promise; return "Too late."; }] }, { taker: true, limit: how === "waits for its turn" ? 0 : 3 });
  const { ref: from } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve", { remember: "permanent" });
  await w.ended(from);
  const { part_id } = (await w.parts())[0]!, shown = async () => (await w.subtasks().list(from))[0]!;
  if (own) await until(async () => openWait((await w.adapter.collaboration!.read(OWNER.project_id, part_id))[0]));
  else if (how !== "waits for its turn") await until(async () => w.seen.part.length);
  if (how === "needs a check") t.mock.method(w.takers, "read", async () => ({ session_id: `made:${part_id}`, title: "", mode: null, runs: [], runtime_session_id: part_id, recovery: null, state: "needs-check" }) as never);
  const at_work = await shown();
  assert.deepEqual([OVER.includes(at_work.state), at_work.state === "reconcile-required", at_work.queued ?? false], [false, how === "needs a check", how === "waits for its turn"]);
  t.mock.restoreAll();
  assert.equal((await w.subtasks().command!(from, part_id, { kind: "stop", ...(at_work.child_run ? { child_run: at_work.child_run } : {}), request_id: "stop" } as never, { actor_id: OWNER.actor_id, by_person: true, execution: {} } as never)).state, "applied");
  await until(async () => OVER.includes((await shown()).state));
  assert.equal(openWait((await w.adapter.collaboration!.read(OWNER.project_id, part_id))[0]), undefined);
  if (!own) return;
  // The work is stopped, not one reply of it: the helper it had looking in the background is too, and nothing of it begins there again.
  await until(async () => (await w.adapter.subagents!.list((await w.rounds(part_id))[0]!.ref)).every(helper => OVER.includes(helper.state)));
  held.resolve();
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.deepEqual([(await w.rounds(part_id)).length, (await w.adapter.subagents!.list((await w.rounds(part_id))[0]!.ref)).map(helper => helper.state)], [1, ["cancelled"]]);
});

for (const when of ["while it answers", "once it has answered"] as const) test(`S-agent-handover a part Coding does is stopped ${when} with the helper it has in the background: Coding's own stop ends one reply, this one the work`, { timeout: 180_000 }, async t => {
  const held = Promise.withResolvers<string>(), writing = Promise.withResolvers<string>(), answers = when === "while it answers";
  t.after(() => { held.resolve(""); writing.resolve(""); });
  let helping = 0, writes = 0;
  const later = (_said: string, request: CodingProviderRequest) => request.tools?.some(tool => tool.name === "delegate-work") ? (writes++, answers ? writing.promise : "帮手在看。") : (helping++, held.promise);
  const h = await chain(t, { assistant: [() => hand(), ...Array.from({ length: 4 }, () => () => "交给 Coding 了。")], coding: [(_said, request) => ({ name: "delegate-work", input: { subagent: {
    character: /molis-child-[0-9a-f-]{36}/u.exec(JSON.stringify(request.system))?.[0], tools: ["read"], instruction: "HELPER: 看看按钮在哪儿", background: true, idempotencyKey: "look" } } }), ...Array.from({ length: 6 }, () => later)] });
  const id = await h.say("把登录页按钮改成蓝色");
  await h.card(id);
  assert.equal((await h.decide(id, "approve")).status, 200);
  const { work_id: part } = await until(async () => (await h.parts(id))[0]);
  await until(async () => helping === 1 && writes === 1);
  const adapter = ensureSystemAgentService(h.f.host, h.f.home).agentHost.adapter("prologue");
  const { runtime_session_id: session_id } = (await h.api<{ sessions: { runtime_session_id: string }[] }>(`/api/plugins/${CODING}/state`)).sessions[0]!, rounds = async () => (await adapter.readSession({ runtime_id: "prologue", session_id })).runs;
  const run = (await rounds())[0]!, helpers = async () => (await adapter.subagents!.list(run)).map(one => one.state);
  if (!answers) await until(async () => (await adapter.read(run)).ended_at);
  assert.deepEqual(await helpers(), ["running"]);
  await h.api(`/api/assistant/works/${part}/control`, { kind: "stop" });
  await until(async () => (await helpers())[0] === "cancelled", helpers);
  held.resolve("在第三行。"); writing.resolve("改好了。");
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal((await rounds()).length, 1, "nothing of it began there again");
});

test("S-agent-handover a command a part has going in the background ends as the part is stopped", { timeout: 180_000 }, async t => {
  const writing = Promise.withResolvers<string>();
  t.after(() => writing.resolve(""));
  let replied = 0;
  const h = await chain(t, { assistant: [() => hand(), ...Array.from({ length: 4 }, () => () => "交给 Coding 了。")],
    coding: [() => ({ name: "start-command", input: { executable: "node", argv: ["-e", "setInterval(() => {}, 1000)"] } }), ...Array.from({ length: 6 }, () => () => (replied++, writing.promise))] });
  const id = await h.say("把登录页按钮改成蓝色");
  await h.card(id);
  assert.equal((await h.decide(id, "approve")).status, 200);
  const { work_id: part } = await until(async () => (await h.parts(id))[0]);
  await h.card(part);
  assert.equal((await h.decide(part, "approve")).status, 200);
  await until(async () => replied === 1);
  const adapter = ensureSystemAgentService(h.f.host, h.f.home).agentHost.adapter("prologue");
  const { runtime_session_id: session_id } = (await h.api<{ sessions: { runtime_session_id: string }[] }>(`/api/plugins/${CODING}/state`)).sessions[0]!, rounds = async () => (await adapter.readSession({ runtime_id: "prologue", session_id })).runs;
  const commands = async () => (await adapter.background!.read(h.project_id, session_id)).map(one => one.state);
  assert.deepEqual(await commands(), ["running"]);
  await h.api(`/api/assistant/works/${part}/control`, { kind: "stop" });
  await until(async () => !(await commands()).includes("running"), commands);
  writing.resolve("好了。");
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal((await rounds()).length, 1);
});

test("S-agent-handover a part stopped while it answers is stopped with the helper it has in the background", { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>(), writing = Promise.withResolvers<void>();
  t.after(() => { held.resolve(); writing.resolve(); });
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over."], part: [() => helper("CHECK_THE_FIGURES: find the sources"),
    ...Array.from({ length: 3 }, () => async (body: Body) => { if (body.tools!.some(tool => tool.name === "delegate-work")) { await writing.promise; return "Too late."; } await held.promise; return "Sources listed."; })] }, { taker: true });
  const { ref: from } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve");
  await w.ended(from);
  const { part_id } = (await w.parts())[0]!, first = async () => (await w.rounds(part_id))[0]!, helpers = async () => (await w.adapter.subagents!.list((await first()).ref)).map(one => one.state);
  await until(async () => w.seen.part.length === 3);
  assert.deepEqual(await helpers(), ["running"]);
  const { child_run } = (await w.subtasks().list(from))[0]!;
  assert.equal((await w.subtasks().command!(from, part_id, { kind: "stop", child_run, request_id: "stop" } as never, { actor_id: OWNER.actor_id, by_person: true, execution: {} } as never)).state, "applied");
  await until(async () => (await helpers())[0] === "cancelled");
  held.resolve(); writing.resolve();
  await new Promise(resolve => setTimeout(resolve, 500));
  assert.deepEqual([(await first()).phase, (await w.rounds(part_id)).length, openWait((await w.adapter.collaboration!.read(OWNER.project_id, part_id))[0])], ["stopped", 1, undefined]);
});

test("S-agent-handover a round that begins there while it is looked at is seen: a conversation that goes on from its wait is never taken for one that is over, nor left running by a stop", async () => {
  const [one, two] = ["one", "two"].map(run_id => ({ session_id: "there", run_id })), wait = { wait_id: "w", session_id: "there", by: "agent", state: "waiting", reason: "", mode: "any", conditions: [] };
  // Whatever is asked first sees it wait after its first round; by the next question it has gone on.
  const looked = () => { let looks = 0, over = false; return {
    collaboration: { boards: { handouts: { load: async () => {}, session: () => undefined } }, read: async () => looks++ ? [{ session_id: "there" }] : [{ session_id: "there", wait }], control: async () => ({}) },
    readSession: async () => ({ recovery: null, latest_run: looks++ ? { ref: two, phase: over ? "stopped" : "running" } : { ref: one, phase: "completed" } }),
    observe: (_run: unknown, listener: (view: object) => void) => { over = true; listener({ phase: "stopped", ended_at: "2026-12-26T00:00:00.000Z" }); return () => {}; },
    withEffect: async (_control: unknown, work: () => unknown) => work() } as never; };
  assert.deepEqual(await openThere(looked(), "space", "there"), { run: two });
  assert.equal(await standingThere(looked(), "space", "there"), "running");
  const stopped: string[] = [], takers = { control: async (_space: string, _taken: unknown, run_id: string) => { stopped.push(run_id); } };
  assert.equal(await stopThere(looked(), { takers, actor_id: "web-user" }, { space: "space", session_id: "there" }, mayPutAway, "part"), "round");
  assert.deepEqual(stopped, ["two"]);
});

test("S-agent-handover what a round came to wait for as it was stopped goes as well, and so does a round that began for it meanwhile: nothing of the part begins again once it is stopped", async () => {
  const waitOf = (wait_id: string) => ({ wait_id, session_id: "there", by: "agent", state: "waiting", reason: "", mode: "any", conditions: [] }), stopped: string[] = [], cancelled: string[] = [];
  let going: string | undefined = "one", waits: string[] = [];
  const adapter = {
    collaboration: { boards: { handouts: { load: async () => {}, session: () => undefined } }, read: async () => [{ session_id: "there", ...(waits.length ? { wait: waitOf(waits[0]!) } : {}) }],
      control: async (_space: string, { wait_id }: { wait_id: string }) => { cancelled.push(wait_id); waits = waits.filter(one => one !== wait_id); } },
    readSession: async () => ({ recovery: null, latest_run: { ref: { session_id: "there", run_id: going ?? "none" }, phase: going ? "running" : "stopped" } }),
    // The first leaves a wait as it ends. The second began for something that came back meanwhile.
    observe: ({ run_id }: { run_id: string }, listener: (view: object) => void) => { setImmediate(() => { going = run_id === "one" ? "two" : undefined; if (run_id === "one") waits = ["left"]; listener({ phase: "stopped", ended_at: "2026-12-26T00:00:00.000Z" }); }); return () => {}; },
    withEffect: async (_control: unknown, work: () => unknown) => work() } as never;
  const takers = { control: async (_space: string, _taken: unknown, run_id: string) => { stopped.push(run_id); } };
  assert.equal(await stopThere(adapter, { takers, actor_id: "web-user" }, { space: "space", session_id: "there" }, mayPutAway, "part"), "round");
  assert.deepEqual([stopped, cancelled, waits, going], [["one", "two"], ["left"], [], undefined]);
});

test("S-agent-handover a stop that was taken is carried through: what it changes itself keeps none of what the round left going, and what is left undone is said", async () => {
  let going = true, waits = ["before"], sure = true;
  const cancelled: string[] = [], ended: string[] = [], run = { session_id: "there", run_id: "one" };
  const adapter = {
    collaboration: { boards: { handouts: { load: async () => {}, session: () => undefined } }, control: async (_space: string, { wait_id }: { wait_id: string }) => { cancelled.push(wait_id); waits = waits.filter(one => one !== wait_id); },
      read: async () => [{ session_id: "there", ...(waits.length ? { wait: { wait_id: waits[0]!, session_id: "there", by: "agent", state: "waiting", reason: "", mode: "any", conditions: [] } } : {}) }] },
    readSession: async () => ({ recovery: null, owner: { actor_id: "web-user" }, runs: [run], latest_run: { ref: run, phase: going ? "running" : "stopped" } }),
    observe: (_run: unknown, listener: (view: object) => void) => { setImmediate(() => { going = false; waits = ["left"]; listener({ phase: "stopped", ended_at: "2026-12-26T00:00:00.000Z" }); }); return () => {}; },
    background: { read: async () => [{ task_id: "server", run_id: "one", state: "running" }], stop: async (_project: string, id: string) => { ended.push(id); } },
    withEffect: async (control: { assert_current(): void }, work: () => unknown) => { control.assert_current(); return work(); } } as never;
  // The work this part belongs to is written to as its round ends, so what was read of it before the stop is no more.
  const control = { beforeEffect: async () => {}, assertCurrent: () => { if (!sure) throw new Error("Work changed before stop"); } }, takers = { control: async () => { sure = false; } };
  assert.equal(await stopThere(adapter, { takers, actor_id: "web-user" }, { space: "space", session_id: "there" }, control, "part"), "round");
  assert.deepEqual([cancelled, ended], [["before", "left"], ["server"]]);
});

test("S-agent-handover whose stop it was stays known where the round was told to stop and what it left could not be ended, and is forgotten where it could not be told", async () => {
  const there = (over = false) => ({ collaboration: { boards: { handouts: { load: async () => {}, session: () => undefined } }, read: async () => [], control: async () => ({}) },
    readSession: async () => ({ recovery: null, owner: { actor_id: "web-user" }, runs: [{ session_id: "there", run_id: "one" }], latest_run: { ref: { session_id: "there", run_id: "one" }, phase: over ? "stopped" : "running" } }),
    observe: (_run: unknown, listener: (view: object) => void) => { over = true; listener({ phase: "stopped", ended_at: "2026-12-26T00:00:00.000Z" }); return () => {}; },
    background: { read: async () => { throw new Error("The list cannot be read"); } }, withEffect: async (_control: unknown, work: () => unknown) => work() } as never);
  const marked = new Set<string>(), mark = ({ run_id }: { run_id: string }) => { marked.add(run_id); return () => { marked.delete(run_id); }; }, at = { space: "space", session_id: "there" };
  await assert.rejects(stopThere(there(), { takers: { control: async () => {} }, actor_id: undefined }, at, mayPutAway, "part", mark), /cannot be read/u);
  assert.deepEqual([...marked], ["one"]);
  marked.clear();
  await assert.rejects(stopThere(there(), { takers: { control: async () => { throw new Error("It does not answer"); } }, actor_id: undefined }, at, mayPutAway, "part", mark), /does not answer/u);
  assert.deepEqual([...marked], []);
});

test("S-agent-handover C-09 a part whose round is cut off while a letter of it is out ends on not knowing: stopping it waits for nothing more, and there is nothing left to stop", async () => {
  const run = { session_id: "part", run_id: "one" }, owner = { project_id: "p", actor_id: OWNER.actor_id, install_id: "i" }, stopped: string[] = [], steps: string[] = [], failed: unknown[] = [];
  let latest: object = { ref: run, phase: "running", ended_at: null }, heard = 0;
  const adapter = { collaboration: { read: async () => [], control: async () => ({}), boards: { read: async () => [{ node_id: "n", state: "running" }], end: async ({ node_id }: { node_id: string }) => { steps.push(node_id); },
    handouts: { load: async () => {}, taken: async () => [{ giver: "giver", part: "part", node_id: "n" }], of: () => [], conversationOf: () => "giver", session: (id: string) => id === "giver" ? { owner: { ...owner, plugin_id: MAKER }, board: "b", title: "", rounds: [] } : { owner: { ...owner, plugin_id: TAKER }, title: "", rounds: [], handed_from: { board: "b", taken_as: "x" } } } } },
    readSession: async () => ({ recovery: null, latest_run: latest }), observe: (_run: unknown, listener: (view: object) => void) => { heard++; listener(latest); return () => {}; } };
  const takers = { control: async (_space: string, _taken: unknown, run_id: string) => { stopped.push(run_id); latest = { ref: run, phase: "reconcile-required", ended_at: "2026-12-24T00:00:00.000Z" }; } };
  const end = partsOfTurnedOff(adapter as never, { takers, isOff: (_plugin, as) => as === "giver", over: () => {}, failed: (_part, error) => { failed.push(error); } });
  await end();
  await end();
  assert.deepEqual([stopped, heard, steps, failed], [["one"], 1, ["n", "n"], []]);
});

const ofItsOwn = [() => ({ name: "delegate-work", input: { subagent: { instruction: "CHECK_THE_FIGURES: find the sources", idempotencyKey: "sources", background: true } } })];
/** Workshop's conversation waits for its own helper, which `held` lets come back, and goes on with what it brought. */
const waitsForHelper = (held: Promise<void>) => [...ofItsOwn, ...Array.from({ length: 4 }, () => async (body: Body) => { if (body.tools!.some(tool => tool.name === "delegate-work")) return said(body).includes("Sources listed") ? "All sourced." : "The helper is looking."; await held; return "Sources listed."; })];
const stepsOf = async (w: Awaited<ReturnType<typeof world>>) => { const { boards } = w.adapter.collaboration!; return (await boards!.read(boards!.handouts.session(w.session.session_id)!.board!)).filter(node => /^p-/u.test(node.node_id)).map(node => node.state); };

test("S-agent-handover what the person has going on there themselves is none of the part's, seen from where it was handed out: it stands as it ended, their stop there is not one of the part, and ending the work above leaves it", { timeout: 120_000 }, async t => {
  const mine = Promise.withResolvers<void>();
  t.after(() => mine.resolve());
  let id = "";
  const { w, from, part_id } = await handedOver(t, { part: [async () => { await mine.promise; return "The title is done."; }, () => "April too.", async () => { await mine.promise; return "Too late."; }],
    parent: [() => ({ name: "board-open", input: { id: "again", title: "Again", onFailure: "block-for-human" } }), () => ({ name: "follow-up-delegated-work", input: { work_id: id, text: "April is missing." } }), ...Array.from({ length: 5 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready.")] });
  id = part_id;
  const shown = async () => (await w.subtasks().list(from))[0]!.state, theirs = async (at: number) => until(async () => (await w.rounds(part_id))[at]);
  await theyAsk(w, part_id, "CHECK_THE_FIGURES in the title too.");
  await until(async () => w.seen.part.length === 2);
  assert.equal(await shown(), "completed", "it is done, whatever goes on there");
  await w.adapter.control((await theirs(1)).ref, { kind: "stop" });
  await until(async () => (await w.rounds(part_id))[1]!.phase === "stopped");
  assert.deepEqual([await shown(), w.adapter.collaboration!.boards!.handouts.session(part_id)!.handed_from!.stopped], ["completed", undefined]);
  await w.start("WRITE_THE_REPORT with April.");
  await until(async () => (await w.rounds(part_id))[2]?.phase === "completed");
  await until(async () => (await w.rounds()).every(round => round.ended_at));
  // Putting the conversation above away, and turning its plugin off, end the part and not this.
  await theyAsk(w, part_id, "CHECK_THE_FIGURES once more.");
  await until(async () => w.seen.part.length === 4);
  await w.dispatches.end(w.session.session_id, mayPutAway);
  w.stopPlugin();
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal((await w.rounds(part_id))[3]!.phase, "running");
  assert.deepEqual(w.failures, []);
});

test("S-agent-handover what the person asks of the part from the page above is the part's, and a stop there holds it", { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const { w, from, part_id } = await handedOver(t, { part: [async () => { await held.promise; return "Too late."; }] });
  const shown = async () => (await w.subtasks().list(from))[0]!, command = async (more: object) => w.subtasks().command!(from, part_id, { child_run: (await shown()).child_run!, request_id: randomUUID(), ...more } as never, { actor_id: OWNER.actor_id, by_person: true, original_text: "And May?", execution: {} } as never);
  await command({ kind: "continue", text: "And May?" });
  await until(async () => w.seen.part.length === 2);
  assert.equal((await shown()).state, "running");
  assert.equal((await command({ kind: "stop" })).state, "applied");
  await until(async () => (await w.rounds(part_id))[1]!.phase === "stopped");
  await until(async () => (await shown()).state === "cancelled");
  assert.ok(w.adapter.collaboration!.boards!.handouts.session(part_id)!.handed_from!.stopped);
});

test("S-agent-handover whose a round there is falls to the part wherever the record does not say it is the person's, so that a stop still reaches it", () => {
  const rounds = [{ run_id: "one", role_id: "", given: { text: "", person: false } }, { run_id: "mine", role_id: "", given: { text: "", person: true } }, { run_id: "on", role_id: "", given: { text: "", person: true } }, { run_id: "silent", role_id: "" }];
  const boards = (more: { board?: string | null; step?: string; taken?: string; known?: boolean } = {}) => ({ stepOf: () => more.step, handouts: { conversationOf: () => "board" in more ? more.board ?? (more.board === null ? null : undefined) : "above",
    session: () => more.known === false ? undefined : { rounds, handed_from: { board: "b", ...("taken" in more ? {} : { taken_as: "there" }) } } } }) as never;
  assert.deepEqual(["one", "mine", "on", "silent"].map(run => theirOwn(boards(), "there", run)), [false, true, true, false], "their round, and what goes on from it by itself; never one with no words on record, whatever was before it");
  assert.equal(theirOwn(boards(), "there"), false, "the latest, where none is named");
  const { handouts } = boards() as unknown as { handouts: Parameters<typeof roundOfPart>[0] }, starts = (opens: Parameters<typeof roundOfPart>[2]) => roundOfPart(handouts, "there", opens);
  assert.deepEqual([starts({ original: { written_by: "person" } }), starts({ from: "mine" }), starts({ from: "on" })], [false, false, false], "the person's: in their words, or going on from those");
  assert.deepEqual([starts({}), starts({ original: { written_by: "host" } }), starts({ original: { written_by: "host" }, from: "mine" }), starts({ from: "one" }), starts({ from: "silent" }), starts({ from: "unheard of" })], Array(6).fill(true), "the part's: all else");
  assert.deepEqual([boards({ known: false }), boards({ board: undefined }), boards({ step: "p-1.r1" }), boards({ taken: undefined })].map(at => theirOwn(at, "there", "mine")), [false, false, false, false],
    "a record that is not there, a board nobody is known to have, a step of the part, a conversation nobody took");
  assert.equal(theirOwn(boards(), "there", "unheard of"), false, "a round the record does not have");
});

test("S-agent-handover C-09 whoever handed a part out is up while a round of it is at work, let go while that waits for the person, and there again as it goes on, so what it asks is told also when that plugin had gone to sleep", { timeout: 120_000 }, async t => {
  const go = Promise.withResolvers<void>();
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over.", ...Array.from({ length: 5 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready.")],
    part: [async () => { await go.promise; return { name: "ask-user", input: { purpose: "person", why: "Which month counts?" } }; }, () => "March it is."] }, { taker: true });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve");
  await w.ended(ref);
  const { part_id } = (await w.parts())[0]!;
  await until(async () => w.seen.part.length);
  assert.deepEqual([w.giver, w.taker.up], [{ up: 1, woken: 0 }, 1]);
  w.stopPlugin(true); go.resolve();
  await until(async () => w.told.get(part_id)?.what === "asks");
  await until(async () => w.giver.up === 0);
  assert.deepEqual([w.giver.woken, w.taker.up], [1, 1], "the person can take days: only the one that does it stays up");
  w.stopPlugin(true);
  const [question] = (await w.rounds(part_id))[0]!.awaiting_input;
  await w.takers.control(OWNER.project_id, { plugin_id: TAKER, session_id: `made:${part_id}` }, (await w.rounds(part_id))[0]!.ref.run_id, { kind: "answer", pending_id: question!.pending_id, pending_revision: question!.pending_revision ?? 1, text: "March" }, () => {});
  await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
  assert.deepEqual([w.giver.woken, w.told.get(part_id), [...new Set(w.toldEver.flatMap(([id, what]) => id === part_id ? [what] : []))], w.giver.up, w.taker.up], [2, undefined, ["asks"], 0, 0]);
  assert.deepEqual(w.failures, []);
});

for (const why of ["is off", "may start no rounds"] as const) test(`S-agent-handover C-09 a part does not go on by itself, and nobody is started for it, once the plugin that handed it out ${why}`, { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>();
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over."], part: waitsForHelper(held.promise) }, { taker: true });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve", { remember: "permanent" });
  await w.ended(ref);
  const { part_id } = (await w.parts())[0]!, waits = async () => openWait((await w.adapter.collaboration!.read(OWNER.project_id, part_id))[0]);
  await until(async () => (await waits())?.wait.state === "waiting");
  // It sleeps while the part waits, and only then is it turned off, or its leave taken back.
  w.stopPlugin(true);
  if (why === "is off") {
    w.stopPlugin();
    await until(async () => !(await waits()) && (await stepsOf(w)).every(state => state === "cancelled"));
    const [firstRound] = await w.rounds(part_id);
    held.resolve();
    await until(async () => {
      const children = await w.adapter.subagents!.list(firstRound!.ref);
      return children.length > 0 && children.every(child => child.state !== "running");
    });
    for (let tick = 0; tick < 5; tick++) await new Promise(resolve => setImmediate(resolve));
  } else {
    w.letStart(false); held.resolve();
    // It was asked whether it may go on, and may not.
    await until(async () => (await waits())?.continuation?.reason || (await w.rounds(part_id)).length > 1);
  }
  assert.deepEqual([(await w.rounds(part_id)).length, w.giver.woken], [1, 0]);
});

test("S-agent-handout S-agent-handover C-09 turning a plugin off ends all that others do for it: one that cannot be stopped is said, and the others are stopped", { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => handOut(MAKER, "CHECK_THE_FIGURES of April."), () => "Both handed over."], part: Array.from({ length: 2 }, () => async () => { await held.promise; return "Too late."; }) }, { taker: true });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve", { remember: "permanent" });
  await w.ended(ref);
  await until(async () => w.seen.part.length === 2);
  const [one, two] = await w.parts(), control = w.takers.control.bind(w.takers), stuck = new Error("it does not answer");
  t.mock.method(w.takers, "control", async (...asked: Parameters<typeof control>) => { if (asked[1].session_id === `made:${one!.part_id}`) throw stuck; return control(...asked); });
  w.stopPlugin();
  await until(async () => (await w.rounds(two!.part_id))[0]?.phase === "stopped");
  await until(async () => w.failures.includes(stuck));
});

test("S-agent-handover C-09 turning a plugin off waits for no other plugin that never answers: that is said, the next part is stopped, and what is answered later still ends its step", { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>(), silent = Promise.withResolvers<void>(), timeout = AbortSignal.timeout.bind(AbortSignal);
  t.after(() => { held.resolve(); silent.resolve(); });
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => handOut(MAKER, "CHECK_THE_FIGURES of April."), () => "Both handed over."], part: Array.from({ length: 2 }, () => async () => { await held.promise; return "Too late."; }) }, { taker: true });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve", { remember: "permanent" });
  await w.ended(ref);
  await until(async () => w.seen.part.length === 2);
  const [one, two] = await w.parts(), control = w.takers.control.bind(w.takers), open = async (part: typeof one) => (await w.adapter.collaboration!.boards!.read(w.adapter.collaboration!.boards!.handouts.session(w.session.session_id)!.board!)).find(cell => cell.node_id === part!.node_id)!.state;
  t.mock.method(w.takers, "control", async (...asked: Parameters<typeof control>) => { if (asked[1].session_id === `made:${one!.part_id}`) await silent.promise; return control(...asked); });
  t.mock.method(AbortSignal, "timeout", (ms: number) => timeout(ms === 10_000 ? 50 : ms));
  w.stopPlugin();
  await until(async () => (await w.rounds(two!.part_id))[0]?.phase === "stopped");
  assert.ok(w.failures.some(error => (error as Error).name === "TimeoutError"));
  assert.equal((await w.rounds(one!.part_id))[0]?.phase, "running");
  silent.resolve();
  await until(async () => (await w.rounds(one!.part_id))[0]?.phase === "stopped" && await open(one) === "cancelled" && await open(two) === "cancelled");
});

test("S-agent-handover C-09 a part whose plugin is turned off while its first round is just being started does not run on", { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over."], part: [async () => { await held.promise; return "Too late."; }] }, { taker: true });
  const start = w.adapter.start.bind(w.adapter);
  t.mock.method(w.adapter, "start", async (...asked: Parameters<typeof start>) => { if ((asked[0] as { plugin_id: string }).plugin_id === TAKER) { w.stopPlugin(); await new Promise(resolve => setTimeout(resolve, 200)); } return start(...asked); });
  await w.start("WRITE_THE_REPORT");
  await answer(w, "approve", { remember: "permanent" });
  const { part_id } = await until(async () => (await w.parts())[0]);
  await until(async () => (await w.rounds(part_id))[0]?.phase === "stopped");
});

test("S-agent-handover C-09 only a plugin that is off stops a round of its part: one that could not be started is said, and the round goes on; what the person starts there does not need the one that handed the part out", async () => {
  const told: unknown[] = [], stopped: string[] = [], crash = new Error("it did not start"), run = { session_id: "there", run_id: "one" };
  const boards = (known: boolean) => ({ handouts: { load: async () => {}, conversationOf: () => known ? "above" : undefined, of: () => [], session: (id: string) => id === "there" ? { rounds: [], handed_from: { board: "b", taken_as: "x" } } : { owner: { plugin_id: "giver" }, rounds: [] } } }) as never;
  let hear = (_view: { phase: string }) => {};
  const adapter = { observe: (_run: unknown, listener: typeof hear) => { hear = listener; listener({ phase: "running" }); return () => {}; }, control: async (at: typeof run) => { stopped.push(at.run_id); } } as never;
  const follows = async (giver: () => { release(): void } | null) => { const kept = await keptFor(boards(true), async (_space, _plugin, as) => as === "giver" ? giver() : { release() {} }, "there", { space: "p", plugin_id: "taker", part: true }); kept!.follow(adapter, run, error => { told.push(error); }); return kept; };
  let on: "yes" | "crashes" | "off" = "yes";
  const giver = () => { if (on === "crashes") throw crash; return on === "off" ? null : { release() {} }; };
  await follows(giver);
  on = "crashes"; hear({ phase: "awaiting-input" }); hear({ phase: "running" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([stopped, told], [[], [crash, crash]]);
  on = "off"; hear({ phase: "awaiting-review" });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(stopped, ["one"]);
  await assert.rejects(follows(giver), { code: "agent.work_ended" }, "and none of it begins");
  const asked: string[] = [], there = (part: boolean) => keptFor(boards(false), async (_space, plugin_id, as) => { asked.push(`${plugin_id} ${as}`); return { release() {} }; }, "there", { space: "p", plugin_id: "taker", part });
  await assert.rejects(there(true), { code: "agent.handout_changed" }, "whose part it is cannot be told");
  (await there(false)).release();
  assert.deepEqual(asked, ["taker taker"], "only the one whose conversation it is");
});

test("S-agent-handover a part that is held there for the person is told to them also when the plugin that handed it out had gone to sleep", { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>();
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over."], part: waitsForHelper(held.promise) }, { taker: true });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve");
  await w.ended(ref);
  const { part_id } = (await w.parts())[0]!;
  await until(async () => openWait((await w.adapter.collaboration!.read(OWNER.project_id, part_id))[0])?.wait.state === "waiting");
  await until(async () => w.giver.up === 0);
  w.stopPlugin(true); w.taker.refuses = "agent.auto_round_cap"; held.resolve();
  await until(async () => w.told.get(part_id)?.what === "held");
  assert.deepEqual([w.giver.woken, w.giver.up, w.failures], [1, 0, []]);
});

for (const whose of ["the person's own round", "a round of the part"] as const) test(`S-agent-handover S-surface-round an answer to what ${whose} there asked before a restart goes on with that one, and is ${whose === "a round of the part" ? "the part's" : "theirs"} as it was`, { timeout: 120_000 }, async t => {
  const own = whose !== "a round of the part", asks = () => ({ name: "ask-user", input: { purpose: "person", why: "Which month counts?" } });
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over.", ...Array.from({ length: 6 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready.")], part: own ? [() => "March is right.", asks, () => "March it is."] : [asks, () => "March it is."] }, { taker: true });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve", { remember: "permanent" });
  await w.ended(ref);
  const { part_id } = (await w.parts())[0]!, at = own ? 1 : 0;
  if (own) { await until(async () => (await w.rounds(part_id))[0]?.ended_at); await theyAsk(w, part_id, "CHECK_THE_FIGURES in the title too."); }
  await until(async () => (await w.rounds(part_id))[at]?.phase === "awaiting-input");
  await w.restart();
  const asked = await until(async () => (await w.rounds(part_id))[at]?.awaiting_input[0]), before = w.seen.part.length;
  assert.ok(asked.parked);
  const { run_id } = (await w.rounds(part_id))[at]!.ref;
  // The runtime may still be taking the conversation up again.
  await until(() => w.takers.control(OWNER.project_id, { plugin_id: TAKER, session_id: `made:${part_id}` }, run_id, { kind: "answer", pending_id: asked.pending_id, pending_revision: asked.pending_revision ?? 1, text: "March" } as never, () => {})
    .then(() => true, error => { if (error.code !== "agent.session_busy") throw error; return false; }));
  await until(async () => (await w.rounds(part_id))[at + 1]?.ended_at);
  assert.equal(w.seen.part[before]!.tools!.some(tool => tool.name === "follow-up-delegated-work"), own);
  assert.equal(theirOwn(w.adapter.collaboration!.boards!, part_id), own);
  const { messages } = await w.subtasks().conversation!(ref, part_id), words = own ? "CHECK_THE_FIGURES in the title too." : "CHECK_THE_FIGURES in the draft.", shown = (all: typeof messages) => all.filter(one => one.text === words).length;
  assert.equal(shown(agentRoundMessages(await w.rounds(part_id))), 1, "what a round opened with is shown there, and not again where it goes on");
  assert.equal(shown(messages), own ? 0 : 1, "the page above shows the part's alone");
});

test("S-agent-handover S-surface-round a plugin that takes work cannot borrow the person's round for a call-back: whatever it says that goes on from, it is the part's, and so is what goes on from it", { timeout: 120_000 }, async t => {
  let id = "";
  const { w, part_id } = await handedOver(t, { part: [() => "The title too.", () => "April too."],
    parent: [() => ({ name: "board-open", input: { id: "again", title: "Again", onFailure: "block-for-human" } }), () => ({ name: "follow-up-delegated-work", input: { work_id: id, text: "April is missing." } }), ...Array.from({ length: 5 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready.")] });
  id = part_id;
  const starts = t.mock.method(w.adapter, "start");
  await theyAsk(w, part_id, "CHECK_THE_FIGURES in the title too.");
  await until(async () => (await w.rounds(part_id))[1]?.ended_at);
  w.taker.claims = (await w.rounds(part_id))[1]!.ref.run_id;
  await w.start("WRITE_THE_REPORT with April.");
  const all = await until(async () => { const rounds = await w.rounds(part_id); return rounds[2]?.ended_at ? rounds : undefined; });
  const begun = starts.mock.calls.map(({ arguments: [request] }) => request as { session: { session_id: string }; role: object }).filter(request => request.session.session_id === part_id);
  assert.deepEqual(begun.map(({ role }) => "side_panel" in role), [true, false]);
  assert.equal(w.seen.part.at(-1)!.tools!.some(tool => tool.name === "follow-up-delegated-work"), false);
  // On record it has the words it was called back with, so nothing that goes on from it is taken for theirs either.
  assert.deepEqual([all[2]!.original_input?.text, all[2]!.original_input?.written_by, all[2]!.frozen.continued_from], ["April is missing.", "host", undefined]);
  assert.equal(roundOfPart(w.adapter.collaboration!.boards!.handouts, part_id, { from: all[2]!.ref.run_id }), true);
});

/** One part handed to Workshop. `told`: what the round that hears of it is told; it then asks for more of it, which is answered with one of `codes`. */
async function handing(t: TestContext, told: (body: Body) => void, part: Parameters<typeof world>[1]["part"], more: { limit?: number } = {}) {
  const codes: Array<string | undefined> = [];
  let id = "";
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over.", body => { told(body); return { name: "follow-up-delegated-work", input: { work_id: id, text: "Go on." } }; },
    body => { codes.push(/agent\.\w+/u.exec(last(body))?.[0]); return "I go on without it."; }, ...Array.from({ length: 4 }, () => (body: Body) => finishSteps(body.messages as never) ?? "Ready.")], part }, { taker: true, ...more });
  const { ref } = await w.start("WRITE_THE_REPORT");
  await answer(w, "approve", { remember: "permanent" });
  await w.ended(ref);
  id = (await w.parts())[0]!.part_id;
  /** Its next round, by itself or because the person asks. */
  const heard = async () => {
    await until(async () => (await w.rounds()).every(round => round.ended_at));
    if (!codes.length) await w.start("WRITE_THE_REPORT: how does it stand?").catch(error => { if (error.code !== "agent.session_busy") throw error; });
    await until(async () => codes.length);
    return codes;
  };
  return { w, id, ref, heard, waits: () => until(async () => { const open = openWait((await w.adapter.collaboration!.read(OWNER.project_id, id))[0]); return open?.wait.state === "waiting" ? open.wait : undefined; }) };
}
/** The person puts that conversation away, or deletes it, on the other plugin's page. */
async function gone(w: Awaited<ReturnType<typeof world>>, id: string, how: "archive" | "remove") {
  const theirs = w.host.dispatches(w.theirs.owner)!;
  await theirs.end(id, mayPutAway);
  await w.adapter.sessionLifecycle![how]({ runtime_id: "prologue", session_id: id });
  theirs.over(id);
}
const isStopped = (body: Body) => { assert.match(said(body), /Figures[^}]*stopped/u, "what became of it"); };

for (const how of ["gives that up", "puts its conversation away", "deletes its conversation"] as const) test(`S-agent-handover a part that waits there for something of its own is stopped as the person ${how} on that plugin's page: whoever handed it out waits no more, is told, and cannot call it back`, { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const { w, id, ref, heard, waits } = await handing(t, isStopped, waitsForHelper(held.promise)), { wait_id } = await waits();
  if (how === "gives that up") await w.adapter.collaboration!.control(OWNER.project_id, { kind: "cancel-wait", wait_id }, OWNER.actor_id);
  else await gone(w, id, how === "deletes its conversation" ? "remove" : "archive");
  assert.equal((await stepsOf(w))[0], "cancelled");
  if (how !== "deletes its conversation") assert.equal((await w.subtasks().list(ref))[0]!.state, "cancelled", "the page above does not call it done");
  assert.deepEqual(await heard(), ["agent.handout_invalid"]);
});

test("S-agent-handover a part that waits for its turn is stopped as the person puts its conversation away there: it never starts, and nobody is told a code of the runtime's for it", { timeout: 120_000 }, async t => {
  const { w, id, heard } = await handing(t, body => { isStopped(body); assert.doesNotMatch(said(body), /SESSION_/u); }, [], { limit: 0 });
  await gone(w, id, "archive");
  assert.deepEqual([await stepsOf(w), (await w.parts())[0]!.pending], [["cancelled"], undefined]);
  w.allow(3);
  assert.deepEqual(await heard(), ["agent.handout_invalid"]);
  assert.deepEqual([(await w.rounds(id)).length, w.failures], [0, []]);
});

test("S-agent-handover S-agent-handout what the AI above stops while it waits there is not said to be stopped by the person", { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const { w, id, waits } = await handing(t, () => {}, waitsForHelper(held.promise));
  await waits();
  w.script.parent.splice(0, Infinity, () => ({ name: "stop-delegated-work", input: { work_id: id } }), () => "Stopped it.");
  await w.start("WRITE_THE_REPORT without the figures.");
  await until(async () => (await stepsOf(w))[0] === "cancelled");
  const { boards } = w.adapter.collaboration!, [cell] = (await boards!.read(boards!.handouts.session(w.session.session_id)!.board!)).filter(node => /^p-/u.test(node.node_id));
  assert.deepEqual([cell!.ended_by_person, boards!.handouts.session(id)!.handed_from!.stopped], [undefined, undefined]);
});

for (const how of ["waits for something of its own", "waits for its turn"] as const) test(`S-agent-handover C-09 a part whose plugin is turned off while it ${how} did not get done: whoever handed it out goes on, told that and nothing of what was done`, { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>(), waiting = how !== "waits for its turn";
  t.after(() => held.resolve());
  const { w, id, heard, waits } = await handing(t, body => { assert.match(said(body), /Figures[^}]*failed/u); assert.doesNotMatch(said(body), /The helper is looking/u); }, waitsForHelper(held.promise), waiting ? {} : { limit: 0 });
  if (waiting) await waits();
  w.taker.on = false;
  await w.turnedOff();
  assert.deepEqual([(await stepsOf(w))[0], (await w.parts())[0]!.pending], ["failed", undefined]);
  w.allow(3); held.resolve();
  assert.match((await heard())[0]!, /^agent\./u, "and it takes no more while it is off");
  assert.equal((await w.rounds(id)).length, waiting ? 1 : 0);
});

for (const how of ["the app is closed", "the Host itself stops its round"] as const) test(`S-agent-handover S-agent-handout a part that is cut off there as ${how} did not get done, and whoever handed it out is told so`, { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>(), unreadable = () => ({ name: "ask-user", input: { purpose: 7, questions: "none" } });
  t.after(() => held.resolve());
  const { w, heard } = await handing(t, body => { assert.match(said(body), /Figures[^}]*failed/u); }, how === "the app is closed" ? [async () => { await held.promise; return "Too late."; }] : [unreadable, unreadable]);
  await until(async () => w.seen.part.length);
  if (how === "the app is closed") await w.restart();
  await until(async () => (await stepsOf(w))[0] === "failed");
  await heard();
});

const WHO = [["a role", undefined], ["another plugin", MAKER]] as const;
for (const [who, role] of WHO) for (const speaks of [false, true]) test(`S-agent-handout S-agent-handover what the app was killed over is held for the person, and once they close it it did not get done: whoever handed it out goes on, told so, however long that took them${speaks ? " and whatever they said there meanwhile" : ""}, from ${who}`, { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>(), closed: boolean[] = [];
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(role), () => "Handed over.", ...(speaks ? [() => "It is not back yet."] : []), ...Array.from({ length: 5 }, () => (body: Body) => { closed.push(/Figures[^}]*failed/u.test(said(body))); return finishSteps(body.messages as never) ?? "I go on without it."; })],
    part: [async () => { await held.promise; return "Too late."; }] }, { taker: true });
  const { ref } = await w.start("WRITE_THE_REPORT");
  if (role) await answer(w, "approve");
  await w.ended(ref);
  const { part_id } = (await w.parts())[0]!, at = { runtime_id: "prologue" as const, session_id: part_id }, state = async () => (await w.dispatches.standing(await w.dispatches.own(w.session.session_id))).state;
  await until(async () => w.seen.part.length);
  await w.kill();
  // The runtime asks whether the conversation may go on: not yet, and nobody stopped anything.
  await until(async () => w.answers.length);
  assert.deepEqual([w.answers.at(-1), await state()], [{ later: { code: "agent.handout_changed" } }, "waiting"], "nobody can say yet what it did");
  if (speaks) await w.ended((await w.start("WRITE_THE_REPORT: how is it going?")).ref);
  const before = (await w.rounds()).length, [cut] = (await w.adapter.recovery!.inspect(at)).runs;
  assert.deepEqual([before, (await stepsOf(w)).includes("failed")], [speaks ? 2 : 1, false]);
  await w.adapter.recovery!.close(at, cut!.run_id, cut!.version);
  await until(async () => (await w.rounds())[before]?.ended_at, async () => [await stepsOf(w), w.answers, w.failures.map(String)]);
  assert.deepEqual([await stepsOf(w), (await w.rounds())[before]!.phase, closed.every(Boolean), (await w.rounds()).length, w.failures], [["failed"], "completed", true, before + 1, []]);
});

for (const [who, role] of WHO) test(`S-agent-handout S-continuation-start C-09 once the person stopped all it had handed out, a conversation is theirs to go on with and does not read as at work, also after a restart: from ${who}`, { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(role), () => "Handed over.", ...Array.from({ length: 5 }, () => (body: Body) => finishSteps(body.messages as never) ?? "I do it myself.")], part: [async () => { await held.promise; return "Too late."; }] }, { taker: true });
  const { ref } = await w.start("WRITE_THE_REPORT");
  if (role) await answer(w, "approve");
  await w.ended(ref);
  const { part_id } = (await w.parts())[0]!, state = async () => (await w.dispatches.standing(await w.dispatches.own(w.session.session_id))).state;
  await until(async () => w.seen.part.length);
  assert.equal(await state(), "waiting");
  const shown = (await w.subtasks().list(ref)).find(one => one.subagent_id === part_id)!;
  await w.subtasks().command!(ref, part_id, { kind: "stop", child_run: shown.child_run!, request_id: "stop-it" }, { actor_id: OWNER.actor_id, by_person: true, execution: {} });
  await until(async () => await state() === "waiting-person", state);
  assert.deepEqual(w.answers.at(-1), { refused: { code: "agent.stopped_by_person" } });
  await w.restart();
  await until(async () => await state() === "waiting-person", state);
  assert.equal((await w.rounds()).length, 1, "nothing starts by itself");
  await w.ended((await w.start("WRITE_THE_REPORT yourself.")).ref);
  await until(async () => await state() === "ended", state);
  assert.deepEqual(w.failures, []);
});

for (const how of ["archive", "remove"] as const) test(`S-agent-handover S-continuation-start C-09 what the app was killed over ends as the person puts its conversation away there: the one that handed it out does not wait for ever, and is theirs to go on with: ${how}`, { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over.", ...Array.from({ length: 5 }, () => (body: Body) => finishSteps(body.messages as never) ?? "I do it myself.")], part: [async () => { await held.promise; return "Too late."; }] }, { taker: true });
  const { ref } = await w.start("WRITE_THE_REPORT"), state = async () => (await w.dispatches.standing(await w.dispatches.own(w.session.session_id))).state;
  await answer(w, "approve");
  await w.ended(ref);
  const { part_id } = (await w.parts())[0]!;
  await until(async () => w.seen.part.length);
  await w.kill();
  await until(async () => w.answers.length);
  assert.equal(await state(), "waiting");
  await gone(w, part_id, how);
  await until(async () => await state() === "waiting-person", async () => [await state(), await stepsOf(w), w.answers]);
  assert.deepEqual([await stepsOf(w), "refused" in w.answers.at(-1)!, (await w.rounds()).length], [["cancelled"], true, 1]);
});

for (const spoke of [false, true]) test(`S-agent-handout S-continuation-start C-09 what comes back after the person gave up waiting for it starts nothing by itself${spoke ? ", also where they had said something there before" : ""}, and their next round is told of it`, { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>(), told: string[] = [];
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed over.", ...(spoke ? [() => "Not yet."] : []), ...Array.from({ length: 5 }, () => (body: Body) => { told.push(said(body)); return finishSteps(body.messages as never) ?? "Ready."; })], part: [async () => { await held.promise; return "March is right."; }] });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  await until(async () => w.seen.part.length);
  if (spoke) await w.ended((await w.start("WRITE_THE_REPORT: how is it going?")).ref);
  const before = (await w.rounds()).length, wait = await until(async () => openWait((await w.adapter.collaboration!.read(OWNER.project_id, w.session.session_id))[0])?.wait);
  await w.adapter.collaboration!.control(OWNER.project_id, { kind: "cancel-wait", wait_id: wait.wait_id }, OWNER.actor_id);
  held.resolve();
  await until(async () => (await stepsOf(w))[0] === "succeeded");
  await w.restart();
  assert.equal(openWait((await w.adapter.collaboration!.read(OWNER.project_id, w.session.session_id))[0]), undefined);
  assert.deepEqual([(await w.rounds()).length, told.length, w.answers.length], [before, 0, 0]);
  await w.ended((await w.start("WRITE_THE_REPORT: go on.")).ref);
  assert.match(told[0]!, /March is right/u);
  assert.deepEqual(w.failures, []);
});

test("S-agent-handout S-continuation-start C-09 a conversation whose part may not go back to it, with nobody having stopped anything, waits for the person and does not say that they stopped it", { timeout: 120_000 }, async t => {
  const held = Promise.withResolvers<void>();
  t.after(() => held.resolve());
  const w = await world(t, { parent: [() => step, () => handOut(), () => "Handed over.", ...Array.from({ length: 5 }, () => (body: Body) => finishSteps(body.messages as never) ?? "I do it myself.")], part: [async () => { await held.promise; return "March is right."; }] });
  await w.ended((await w.start("WRITE_THE_REPORT")).ref);
  await until(async () => w.seen.part.length);
  w.choose(false); held.resolve();
  const state = async () => (await w.dispatches.standing(await w.dispatches.own(w.session.session_id))).state;
  await until(async () => await state() === "waiting-person", state);
  assert.deepEqual([w.answers.at(-1), (await w.rounds()).length], [{ refused: { code: "agent.handout_changed" } }, 1]);
  await until(async () => w.told.get(w.session.session_id)?.what === "held");
  w.choose(true);
  await w.ended((await w.start("WRITE_THE_REPORT yourself.")).ref);
  await until(async () => await state() === "ended", state);
});

for (const [who, role] of WHO) for (const what of ["a part", "a call-back"] as const) test(`S-agent-handout S-agent-handover what the app closed on before it began, though its step was there, did not start, and whoever handed it out is told and goes on: ${what} for ${who}`, { timeout: 120_000 }, async t => {
  const reached = Promise.withResolvers<void>(), told: string[] = [], again = what === "a call-back";
  let id = "", lets = again;
  const w = await world(t, { parent: [() => step, () => handOut(role), ...(again ? [() => "Handed over.", () => ({ name: "follow-up-delegated-work", input: { work_id: id, text: "Once more." } })] : []),
    ...Array.from({ length: 6 }, () => (body: Body) => { told.push(said(body)); return finishSteps(body.messages as never) ?? "I do it myself."; })], part: [() => "March is right."] }, { taker: true });
  const start = w.host.start.bind(w.host);
  t.mock.method(w.host, "start", (...asked: Parameters<typeof start>) => {
    if ((asked[1] as { session: { session_id: string } }).session.session_id === w.session.session_id) return start(...asked);
    if (lets) { lets = false; return start(...asked); }
    reached.resolve();
    return new Promise(() => {});
  });
  await w.start("WRITE_THE_REPORT");
  if (role) await answer(w, "approve", { remember: "permanent" });
  id = (await until(async () => (await w.parts())[0])).part_id;
  await reached.promise;
  await w.restart();
  await until(async () => told.length, async () => [await stepsOf(w), w.failures.map(String)]);
  assert.match(told[0]!, again ? /Figures[^}]*follow-up-not-started/u : /Figures[^}]*[^-]not-started/u);
  await until(async () => (await w.rounds()).at(-1)!.ended_at);
  assert.deepEqual([(await w.rounds(id)).length, (await stepsOf(w)).includes("ready"), w.slots.reserved(id), w.slots.waiting(id)], [again ? 1 : 0, false, false, false]);
  assert.deepEqual(w.failures, []);
});

for (const what of ["the part itself", "a call-back"] as const) for (const where of ["there", "on the page above"] as const) if (what === "a call-back" || where === "there")
  test(`S-agent-handover what the person says ${where} while ${what} waits for its turn does not take that turn: each is answered for itself`, { timeout: 120_000 }, async t => {
    let id = "";
    const again = what === "a call-back", results: string[] = [], hears = (body: Body) => { results.push(...[...said(body).matchAll(/delegate_reply[\\": ]+([^"\\]+)/gu)].map(([, words]) => words!)); return finishSteps(body.messages as never) ?? "Ready."; };
    const w = await world(t, { parent: [() => step, () => handOut(MAKER), () => "Handed over.", ...Array.from({ length: 6 }, () => hears)], part: [...(again ? [() => "March is right."] : []), () => "The title is done.", () => "April too."] }, { taker: true, limit: again ? 3 : 0 });
    const { ref: from } = await w.start("WRITE_THE_REPORT");
    await answer(w, "approve", { remember: "permanent" });
    await w.ended(from);
    id = (await w.parts())[0]!.part_id;
    if (again) {
      await until(async () => { const all = await w.rounds(); return all.length === 2 && all[1]!.ended_at; });
      w.allow(0);
      w.script.parent.splice(0, Infinity, () => ({ name: "board-open", input: { id: "again", title: "Again", onFailure: "block-for-human" } }), () => ({ name: "follow-up-delegated-work", input: { work_id: id, text: "CHECK_THE_FIGURES of April." } }), () => "Asked again.", ...Array.from({ length: 6 }, () => hears));
      await w.ended((await w.start("WRITE_THE_REPORT with April.")).ref);
    }
    if (where === "there") await theyAsk(w, id, "CHECK_THE_FIGURES in the title too.");
    else assert.equal((await w.subtasks().command!(from, id, { kind: "continue", child_run: (await w.subtasks().list(from))[0]!.child_run!, request_id: "go-on", text: "CHECK_THE_FIGURES in the title too." }, { actor_id: OWNER.actor_id, execution: {} } as never)).state, "applied");
    await until(async () => (await w.rounds(id)).at(-1)?.turns.some(turn => turn.text === "The title is done."));
    assert.ok((await w.parts())[0]!.pending, "it still waits for its turn");
    results.length = 0;
    w.allow(3);
    await until(async () => results.includes("April too."));
    assert.deepEqual((await w.rounds(id)).slice(-2).map(({ original_input }) => original_input!.written_by), ["person", "host"]);
  });
