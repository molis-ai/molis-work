/**
 * S-agent-handover (docs/system/security-invariants/S-agent-handover.md): the AI of one plugin hands a part of its work to another plugin
 * that takes work. Real HTTP, catalog, Agent Host, the Assistant and Coding on a Home of their own; only the model's replies are written here.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { PERSONAL_SPACE_PROJECT_ID, workExecutorRoleOf } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PLUGIN_ID, type AssistantSendResult, type AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";

const CODING = builtinPluginUuid("coding"), BUILDER = `plugin:${CODING}:builder`;
type Call = { name: string; input: object };
type Reply = (said: string, request: CodingProviderRequest) => string | Call;
type Row = { request: { review_id: string; reference: { version: string }; run: { session_id: string } | null; remember_tool?: true; document: { kind: string; tool?: string; fields?: { key: string; value?: string }[]; folders?: { chosen: string; items: { workspace_id: string; name: string }[] } } }; receipt: { status: string } | null };

const STEP: Call = { name: "board-open", input: { id: "button", title: "改登录页按钮", onFailure: "block-for-human" } };
const hand = (more: object = {}): Call => ({ name: "delegate-work", input: { title: "登录页按钮", brief: "把登录页按钮改成蓝色", acceptance: "按钮是蓝色的", role: BUILDER, ...more } });
const paint = (color: string): Call => ({ name: "run-command", input: { executable: "node", argv: ["-e", `require("node:fs").writeFileSync("button.css", "${color}")`] } });

/** One project with Coding, and two scripts: what the Assistant's rounds answer their model calls with, and what Coding's do. */
async function chain(t: TestContext, script: { assistant: Reply[]; coding: Reply[] }) {
  const seen = { assistant: [] as CodingProviderRequest[], coding: [] as CodingProviderRequest[] };
  const f = await codingProductHost(t, request => {
    const names = request.tools?.map(tool => tool.name) ?? [];
    if (!names.length) return cogniaModelResponse("{}");
    const who = names.includes("delegate-work") ? "assistant" as const : "coding" as const, said = JSON.stringify(request.messages);
    seen[who].push(request);
    const next = script[who].shift()?.(said, request) ?? "好的。";
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true });
  const { project_id } = f.project;
  const api = async <T>(path: string, body?: unknown, method?: string) => { const { status, body: answer } = await f.call<T>(project_id, path, body, "zh", method); assert.equal(status, 200, JSON.stringify(answer)); return answer; };
  const read = (work_id: string) => api<AssistantWorkView>(`/api/assistant/works/${work_id}`);
  const service = f.host.permissions!.service;
  const person = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id };
  const grants = async () => (await service.listGrants(person, { capabilityPrefix: "hand:" })).items;
  const pending = async (work_id: string) => (await read(work_id)).reviews;
  return { f, seen, api, read, grants, project_id,
    async say(text: string, work_id?: string) { return (await api<AssistantSendResult>("/api/assistant/send", { text, request_id: randomUUID(), scope: project_id, ...(work_id ? { work_id } : {}) })).work.work_id; },
    /** The card on this conversation, once it is there. */
    card: (work_id: string) => until(async () => (await pending(work_id))[0]),
    decide: async (work_id: string, decision: "approve" | "reject", more: object = {}) => { const card = (await pending(work_id))[0]!; return f.call<AssistantWorkView>(project_id, `/api/assistant/works/${work_id}/reviews/${encodeURIComponent(card.review_id)}`, { decision, version: card.version, ...more }, "zh"); },
    parts: async (work_id: string) => (await read(work_id)).delegated ?? [],
    sessions: async () => (await api<{ sessions: { session_id: string; title: string }[] }>(`/api/plugins/${CODING}/state`)).sessions,
    settled: (work_id: string, rounds: number) => until(async () => { const view = await read(work_id); return view.rounds.length === rounds && view.work.state === "completed" ? view : undefined; }) };
}

test("S-agent-handover the Assistant's AI hands a part to Coding: asked once, done in Coding, its approval answered from here, the result back, and called back once", { timeout: 170_000 }, async t => {
  const h = await chain(t, { assistant: [
    said => { assert.match(said, new RegExp(`${BUILDER}[^}]*works[^}]*Coding`, "u"), "the role says where it works"); return STEP; },
    () => hand(), () => "交给 Coding 了。",
    said => { assert.match(said, /按钮改成蓝色了/u, "the result comes back by itself"); const [, id] = /work_id\\+": ?\\+"([0-9a-f-]{36})/u.exec(said) ?? []; assert.ok(id); return { name: "follow-up-delegated-work", input: { work_id: id, text: "再深一点" } }; },
    () => "让它再改深一点。",
    said => { assert.match(said, /改成深蓝了/u); return "都好了。"; }],
  coding: [() => paint("blue"), () => "按钮改成蓝色了。", said => { assert.match(said, /再深一点/u); return paint("navy"); }, () => "改成深蓝了。"] });
  const id = await h.say("把登录页按钮改成蓝色");
  const card = await h.card(id);
  assert.deepEqual([card.kind, card.hand_over, card.remember_tool, card.summary], ["tool-operation", {}, true, "把「登录页按钮」交给 Coding 做"]);
  assert.deepEqual(card.fields.map(field => field.value).slice(1, 3), ["work", "把登录页按钮改成蓝色"]);
  assert.deepEqual([await h.sessions(), await h.parts(id)], [[], []], "nothing exists before the yes");
  assert.equal((await h.decide(id, "approve")).status, 200);
  // It runs in Coding, in the project's folder, and its own approval is on this conversation's part.
  const part = await until(async () => (await h.parts(id))[0]);
  const asks = await h.card(part.work_id);
  assert.equal(asks.kind, "command");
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
  assert.equal(readFileSync(join(h.f.directory, "button.css"), "utf8"), "navy");
  assert.deepEqual([(await h.sessions()).length, (await h.parts(id)).length, (await h.grants()).length], [1, 1, 0], "one conversation, one part, and nothing kept by a yes for once");
  const there = await h.api<{ runs: AgentRunView[] }>(`/api/plugins/${CODING}/sessions/${session!.session_id}`);
  assert.deepEqual(there.runs.map(run => run.phase), ["completed", "completed"]);
  assert.equal(there.runs[0]!.frozen.directory?.canonical_path, h.f.directory);
  assert.ok(!h.seen.coding[0]!.tools!.some(tool => /delegate/u.test(tool.name)), "it hands nothing on");
});

const GRANTS = "/api/settings/authorizations";
type Grant = { owner: string; id: string; expected: string; title: string; actor: string; project_id: string | null; changes: string[] };
/** The person takes 「以后都行」 back where Settings lists it. */
async function takeBack(h: Awaited<ReturnType<typeof chain>>): Promise<Grant> {
  const { f: { web } } = h, { entries } = await web.get<{ entries: Grant[] }>(GRANTS), row = entries.find(entry => entry.owner === "plugin-handover")!;
  await web.post(GRANTS, { owner: row.owner, id: row.id, expected: row.expected, kind: "revoke" });
  return row;
}

test("S-agent-handover C-08 a no hands nothing over; 「以后都行」 stands for this project and this plugin only, is listed in Settings, and taken back is asked for again", { timeout: 170_000 }, async t => {
  const refused = (said: string) => { assert.match(said, /did not let|not agree|declined|said no/iu); return "那我自己先看看。"; };
  const h = await chain(t, { assistant: [() => STEP, () => hand(), refused, () => STEP, () => hand(), () => "交出去了。", () => "收到。", () => STEP, () => hand(), () => "又交了一件。", () => "收到。", () => STEP, () => hand(), refused],
    coding: [() => "第一件好了。", () => "第二件好了。"] });
  const first = await h.say("把登录页按钮改成蓝色");
  await h.card(first);
  assert.equal((await h.decide(first, "reject")).status, 200);
  await h.settled(first, 1);
  assert.deepEqual([await h.sessions(), await h.parts(first), await h.grants()], [[], [], []], "nothing was opened there and nothing is kept");
  const second = await h.say("把登录页按钮改成蓝色");
  await h.card(second);
  assert.equal((await h.decide(second, "approve", { remember: "permanent" })).status, 200);
  await h.settled(second, 2);
  const [grant] = await h.grants();
  assert.deepEqual([grant!.capability, grant!.scope, grant!.subjectKey, grant!.effect], [`hand:${CODING}`, { kind: "partition", partitionId: h.project_id }, "assistant", "allow"]);
  // It is let for good here: no card, and the part is in Coding.
  const third = await h.say("把登录页按钮改成蓝色");
  await h.settled(third, 2);
  assert.deepEqual([(await h.sessions()).length, (await h.read(third)).reviews], [2, []]);
  // Not in another project, whose card says no.
  h.f.requests.length = 0;
  const elsewhere = await h.f.call<AssistantSendResult>(h.f.other.project_id, "/api/assistant/send", { text: "把登录页按钮改成蓝色", request_id: randomUUID(), scope: h.f.other.project_id }, "zh");
  assert.equal(elsewhere.status, 200);
  const row = await takeBack(h);
  assert.deepEqual([row.title, row.actor, row.project_id, row.changes], ["把活交给 Coding", "助理", h.project_id, ["revoke"]]);
  assert.deepEqual(await h.grants(), []);
});
