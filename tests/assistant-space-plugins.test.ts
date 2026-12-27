import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { answerInRoom } from "@molis-ai/molis-work-app-local-host/testing";
import type { EvaluationSampleView, EvaluationTask } from "@molis-ai/molis-work-contracts/services/evaluation";
import { PROJECT_GUIDANCE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { pagesManifest } from "@molis-ai/molis-work-plugin-pages";
import { todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { EVALUATION_BANK } from "@molis-ai/molis-work-service-evaluation";
import { isolatedEvalHome } from "@molis-ai/molis-work-service-evaluation/harness";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { CONNECTOR_MCP_PROVIDER_PREFIX } from "@molis-ai/molis-work-contracts/services/connector-host";
import { spaceText } from "@molis-ai/molis-work-service-agent-host";
import { scriptedModelServer } from "./fixtures/connector-assistant-model.js";
import { roundMaterial, roundPointers } from "./fixtures/round-parts.js";

/** What the lookup answered, from the request that carries it back. */
const lookup = (body: Record<string, unknown>) => {
  const last = (body.messages as { content: { type: string; content?: string }[] }[]).at(-1)!;
  return JSON.parse(last.content.find(part => part.type === "tool_result")!.content!) as { capabilities: { provider_id: string; capability_id: string }[] };
};

const SIGNUPS = "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d07";
type Listed = { name: string; summary: string; provider_id?: string }[];
type OtherSources = { name: string; provider_id: string }[];

/** Asks the Assistant in a room of its own and gives back every request its model was sent. */
async function ask(t: TestContext, script: Parameters<typeof scriptedModelServer>[1], task: EvaluationTask) {
  const room = isolatedEvalHome();
  t.after(() => room.remove());
  const { base, requests } = await scriptedModelServer(t, script);
  const now = new Date().toISOString(), model = { model_id: "fixture", enabled: true };
  const sample = { sample_id: "own-space", version: 1, title: "能做什么", purpose: "own", work_mode: "assistant", initial_intent: "能做什么", query: {}, frozen_digest: "d", hold_id: null,
    held_record_count: 0, created_at: now, expectations: [], task } as unknown as EvaluationSampleView;
  const done = await answerInRoom(room.home, sample, { api_key: "k", model, provider: { provider_id: "setup-fixture", display_name: "Fixture", base_url: base, api_format: "anthropic-messages",
    credential_ref: "fixture-ref", enabled: true, prompt_cache: "best-effort", thinking: "off", models: [model], created_at: now, updated_at: now } });
  return { done, requests };
}

test("a round is told the plugins of its space in their own words, and which others could be added", { timeout: 120_000 }, async t => {
  const { done, requests } = await ask(t, (body, turn) => turn === 1
    ? { name: "find-capabilities", input: { provider_id: (roundMaterial(JSON.stringify(body), "space") as { in_use: Listed }).in_use.find(row => row.name === "文档")!.provider_id } }
    : "这里能写文档。", { turns: ["这里能帮我做什么？"], plugins: [pagesManifest.plugin_uuid], capabilities: [{ capability_id: "signups.read", provider_id: SIGNUPS, provider_title: "报名表", title: "读取报名", description: "Read signups.",
      effect: "read", input_schema: { type: "object", properties: {} }, answers: [{ output: { signups: 206 } }] }] });
  assert.equal(done.answer.ended, "finished");

  const raw = JSON.stringify(requests[0]);
  const space = roundMaterial(raw, "space") as { in_use: Listed; can_be_added: Listed; also_here: OtherSources; platform: string[] };
  // The names the person sees in this language, so both mean the same plugin by the same word.
  const [PAGES, TODO] = ["文档", "待办"], has = (list: Listed, name: string) => list.some(row => row.name === name);
  const { provider_id, ...pages } = space.in_use.find(row => row.name === PAGES)!;
  assert.deepEqual(pages, { name: PAGES, summary: pagesManifest.summary }, "a plugin that is on, as the person sees it and in its Manifest's words");
  assert.deepEqual(space.can_be_added.find(row => row.name === TODO), { name: TODO, summary: todoManifest.summary }, "one the person could add");
  assert.ok(!has(space.can_be_added, PAGES!) && !has(space.in_use, TODO!), "each is listed once, where it stands");
  assert.ok([...space.in_use, ...space.can_be_added].every(row => row.summary), "nothing is listed without saying what it is for");
  assert.deepEqual(space.also_here.find(row => row.provider_id === SIGNUPS), { name: "报名表", provider_id: SIGNUPS }, "one with actions and no page of its own is not left out");
  assert.ok(!space.also_here.some(row => ["GitHub", "Gmail", "Slack"].includes(row.name)), "a service nobody connected is not said to be here");
  assert.ok(space.platform.includes(PROJECT_GUIDANCE_PROVIDER_ID), "the platform's own services are named too");
  // Each id is the one a lookup takes: the answer lists that provider's actions and nothing else.
  const found = lookup(requests[1]!);
  assert.ok(found.capabilities.length && found.capabilities.every(row => row.provider_id === provider_id));
  assert.ok(roundPointers(raw).has("capabilities"), "the exact actions stay in the directory, read when needed");
});

test("123-6: the first request gives usable lookup IDs for both sources of the chart question", { timeout: 120_000 }, async t => {
  const task = EVALUATION_BANK.find(q => q.sample_id === "bank.documents.snapshot")?.task;
  assert.ok(task?.capabilities);
  const sources = new Map(task.capabilities.map(c => [c.provider_title, c.provider_id]));
  assert.equal(sources.size, 2);
  const names = [...sources.keys()];
  const { requests, done } = await ask(t, (body, turn) => {
    if (turn > names.length) return "已查到两处来源。";
    const space = roundMaterial(JSON.stringify(body), "space") as { also_here?: OtherSources };
    const source = space.also_here?.find(row => row.name === names[turn - 1]);
    return source ? { name: "find-capabilities", input: { provider_id: source.provider_id } } : "找不到来源。";
  }, task);
  assert.equal(done.answer.ended, "finished");
  const first = roundMaterial(JSON.stringify(requests[0]), "space") as { also_here: OtherSources };
  for (const [index, name] of names.entries()) {
    const provider_id = sources.get(name)!;
    assert.deepEqual(first.also_here.filter(row => row.provider_id === provider_id), [{ name, provider_id }]);
    const expected: string[] = task.capabilities.filter(c => c.provider_id === provider_id).map(c => c.capability_id);
    const { capabilities } = lookup(requests[index + 1]!);
    assert.ok(capabilities.every(c => c.provider_id === provider_id));
    assert.deepEqual(capabilities.map(c => c.capability_id).sort(), expected.sort());
  }
});

test("a service connected in settings is listed by the name the person gave it, not as one of the platform's own; a plugin already listed is not repeated", () => {
  const offered = (provider_id: string, title: string, kind: "system" | "plugin" | "mcp", plugin_id?: string, service_id?: string) =>
    ({ provider: { provider_id, title, kind, ...(plugin_id ? { plugin_id } : {}) }, action: service_id ? { account: { service_id, methods: ["oauth"] } } : {} }) as unknown as ActionView;
  const notion = `${CONNECTOR_MCP_PROVIDER_PREFIX}c1`;
  const text = spaceText({ in_use: [{ plugin_id: "pages", name: "Pages", summary: "Documents" }], can_be_added: [] }, [
    offered("system.mainline", "Work line", "system"), offered(notion, "My Notion", "system"), offered("pages", "Pages", "plugin", "pages"), offered("pages.export", "Pages", "plugin", "pages"),
    offered("outside", "Outside", "mcp"), offered("svc-github", "GitHub", "plugin", "svc-github", "github"), offered("svc-gmail", "Gmail", "plugin", "svc-gmail", "gmail"),
  ], () => new Set(["github"]));
  const space = JSON.parse(text!) as { also_here: OtherSources; platform: string[] };
  assert.deepEqual(space.also_here, [{ name: "Outside", provider_id: "outside" }, { name: "GitHub", provider_id: "svc-github" }, { name: "My Notion", provider_id: notion }], "Gmail has no account");
  assert.deepEqual(space.platform, ["system.mainline"]);
});

// A provider that caches by prefix reads everything after the first changed byte again. DeepSeek puts the instructions ahead of the tools,
// so one sentence said in this round and not the last costs both, some 14,000 tokens.
test("the instructions and tools of a conversation's rounds are the same bytes, whether or not a round brings an attachment", { timeout: 120_000 }, async t => {
  const { requests } = await ask(t, () => "好的。", { turns: ["开门时间是几点？", "谢谢。"], plugins: [pagesManifest.plugin_uuid], materials: [{ title: "场地邮件", text: "周六 18:30 开门，请从东门进场。" }] });
  const [first, second] = requests as { system: unknown; tools: unknown; messages: unknown }[];
  const sources = (request: { messages: unknown }) => JSON.stringify(request.messages).split("first_line").length - 1;
  assert.deepEqual([sources(first!), sources(second!)], [1, 1], "the source to cite is given once, and stands there in the next round");
  assert.deepEqual(second!.system, first!.system);
  assert.deepEqual(second!.tools, first!.tools);
});
