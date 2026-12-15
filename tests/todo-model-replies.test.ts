import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { bindActionClient, presentActionResult, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OnboardingDraftBatch } from "@molis-ai/molis-work-contracts/platform/plugin-onboarding";
import { createTextReader, escapeHtml, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { TODO_ACTION_PERMISSIONS, TODO_PLUGIN_ID, todoActions, todoDateActions, todoManifest, todoOrganizeActions as organize } from "@molis-ai/molis-work-plugin-todo";
import { pagePack, pageText } from "./fixtures/page-text.js";
import { recordingTextModel, wireText } from "./fixtures/recording-text-model.js";
import { parseFencedMaterials } from "./fixtures/fenced-materials.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { openTestHome } from "./fixtures/test-home.js";

function cut(text: string): Response {
  const events = [
    { type: "message_start", message: { id: "cut", type: "message", role: "assistant", model: "fixture-model", content: [], usage: { input_tokens: 20, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 10 } },
    { type: "message_stop" },
  ];
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } });
}

async function fixture(t: TestContext, answer: () => string | Response | Promise<Response>) {
  const env = await openTestHome(t, { host: { completeText: undefined } });
  const model = await recordingTextModel(t, env.home, answer, env.withCatalog);
  const { reference } = await env.createProject("Todo replies", [TODO_PLUGIN_ID]);
  const caller: ActionCallContext = { actor_id: "web-user", project_id: reference.project_id, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: TODO_ACTION_PERMISSIONS };
  return { client: bindActionClient(env.host.actionClient(reference), () => caller), requests: model.requests, host: env.host, projectId: reference.project_id };
}

test("todo.dates.read keeps a cut answer without suggesting a date or writing a to-do", async t => {
  const raw = '  {"dates":[{"phrase":"tomorrow  morning\n🟢  ';
  const { client, requests } = await fixture(t, () => cut(raw));
  const text = "tomorrow  morning send the draft";
  const result = await client.invoke(todoDateActions.read, { text });
  assert.equal(requests.length, 1);
  assert.equal(parseFencedMaterials<{ text: string }>(wireText(requests[0]!)).text, text);
  assert.deepEqual((await client.invoke(todoActions.list, {})).items, []);
  assert.deepEqual(result, { parts: [], raw_reply: raw, json_invalid: true, truncated: true });
});

const materials = ["First", "Second"].map(title => ({ title, text: title + "a".repeat(21_000) }));
const partial = '  {"candidates":[{"title":"Review 🟢\n  ';
const wrong = "  原文  <b> & {name}\n" + "続き".repeat(1_100) + "  end  ";

test("todo.organize.extract keeps each reply and shows the cut on the saved batch and replayed card", t => runWithLocale("ja", async () => {
  const valid = JSON.stringify({ candidates: [{ kind: "request", title: "Send the plan" }], reference_only: [] });
  const replies = [wrong, cut(partial), valid];
  const { client, requests } = await fixture(t, () => replies.shift()!);
  const input = { request_id: "review", materials: [...materials, { title: "Third", text: "Send  the plan" + "c".repeat(21_000) }] };
  const first = await client.invoke(organize.extract, input);
  const saved = await client.invoke(organize.get, { id: first.batch.batch_id });
  const replay = await client.invoke(organize.extract, input);
  assert.equal(requests.length, 3);
  const sent = requests.map(request => parseFencedMaterials<{ materials: { text: string }[] }>(wireText(request)).materials[0]!.text);
  assert.equal(sent.every((text, index) => text === input.materials[index]!.text), true, "the model receives each material unchanged");
  assert.equal(replay.replayed, true);
  assert.deepEqual((await client.invoke(organize.list, {})).items.map(batch => batch.batch_id), [first.batch.batch_id]);
  assert.deepEqual((await client.invoke(todoActions.list, {})).items, []);
  for (const { batch } of [first, saved, replay]) {
    assert.equal(batch.truncated, true);
    assert.deepEqual(batch.raw_replies, [
      { materials: [1], text: wrong, json_invalid: true },
      { materials: [2], text: partial, json_invalid: true, truncated: true },
    ]);
    assert.deepEqual(batch.candidates.map(candidate => candidate.title), ["Send the plan"]);
  }
  assert.equal(presentActionResult(organize.extract.action.result_view, replay)?.truncated, true);
  const subject = await client.invoke(organize.subject, { subject_id: first.batch.batch_id });
  const words = pageText("ja", "todo");
  assert.ok(subject.content.includes(words("todo.review.invalid-reply", { materials: listArg(["First"]) }) + "\n" + wrong));
  assert.ok(subject.content.includes(words("common.model.answer-truncated") + "\n" + partial));
}));

test("todo.onboarding.draft flags a cut-short reply and keeps every reply whole with its reason on draft, get and keep without another model request", t => runWithLocale("ja", async () => {
  let part = 0;
  const { client, requests } = await fixture(t, () => ++part === 1 ? cut(partial) : wrong);
  const action = (name: string) => todoManifest.actions!.find(item => item.capability_id === name)!;
  const input = { origin: "onboarding" as const, title: "Starter", request_id: "starter", materials };
  const { batch } = await client.invoke(action("todo.onboarding.draft"), input) as { batch: OnboardingDraftBatch };
  const { batches } = await runWithLocale("zh", () => client.invoke(action("todo.onboarding.get"), { ids: [batch.batch_id] })) as { batches: OnboardingDraftBatch[] };
  const kept = await runWithLocale("en", () => client.invoke(action("todo.onboarding.keep"), { id: batch.batch_id, keep: [] })) as { batch: OnboardingDraftBatch };
  const replay = await client.invoke(organize.extract, input);
  assert.equal(requests.length, 2);
  assert.equal(replay.replayed, true);
  assert.deepEqual((await client.invoke(todoActions.list, {})).items, []);
  // The onboarding view binds each note the way the platform binds action output: a literal has no owner, a key is the drafting plugin's.
  for (const [snapshot, locale] of [[batch, "ja"], [batches[0]!, "zh"], [kept.batch, "en"]] as const) {
    const reader = createTextReader({ locale, packs: [pagePack("workbench", locale), pagePack("todo", locale)] });
    const words = pageText(locale, "todo");
    const bound = (note: (typeof snapshot.notes)[number]) => "literal" in note ? note : { owner: TODO_PLUGIN_ID, ...note };
    const notes = snapshot.notes.map(note => reader.text(bound(note)));
    assert.ok(snapshot.notes.some(note => reader(bound(note)) === escapeHtml(wrong)));
    // The cut-short reply is flagged on the batch; the onboarding page adds the platform's one sentence (it is not Todo's to write).
    assert.equal(snapshot.truncated, true);
    assert.equal(notes[notes.indexOf(partial) - 1], words("todo.review.reply-for", { materials: listArg(["First"]) }));
    assert.equal(notes[notes.indexOf(wrong) - 1], words("todo.review.invalid-reply", { materials: listArg(["Second"]) }));
    assert.ok(!notes.includes(words("todo.review.invalid-reply", { materials: listArg(["First"]) })));
  }
  assert.deepEqual(replay.batch.raw_replies, [
    { materials: [1], text: partial, json_invalid: true, truncated: true },
    { materials: [2], text: wrong, json_invalid: true },
  ]);
}));

test("revoking Todo's model grant during the second part saves neither the first cut answer nor a batch", { timeout: 60_000 }, async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let first = true;
  const { client, requests, host, projectId } = await fixture(t, async () => {
    if (first) first = false;
    else { entered.resolve(); await release.promise; }
    return cut(partial);
  });
  const refused = assert.rejects(client.invoke(organize.extract, { materials }), { code: "plugin.grant_denied" });
  try {
    await Promise.race([entered.promise, refused.then(() => assert.fail("the second part must reach the model"))]);
    await setServiceSwitch(host.permissions!.service, TODO_PLUGIN_ID, projectId, "model:invoke", false);
  } finally { release.resolve(); }
  await refused;
  assert.equal(requests.length, 2);
  assert.deepEqual((await client.invoke(organize.list, { status: "all" })).items, []);
  assert.deepEqual((await client.invoke(todoActions.list, {})).items, []);
});
