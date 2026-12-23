import assert from "node:assert/strict";
import test from "node:test";
import { AssistantStore, homePrompts } from "@molis-ai/molis-work-app-local-host";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import type { ContextualDraft, ContextualJudgeResponse } from "@molis-ai/molis-work-contracts/services/contextual";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { allowedEditor } from "./fixtures/agent-prompts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { parseFencedMaterials } from "./fixtures/fenced-materials.js";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { openTestHome } from "./fixtures/test-home.js";

test("a project selection asks about the current activity, and only an explicit draft asks a writing model", { timeout: 90_000 }, async t => {
  const judgments: { state: string; instructions: string; choice: string; place: boolean }[] = [];
  const drafts: { system: string; data: string }[] = [];
  const endpoint = await loopbackModel(t, (_url, request) => {
    const { state, questions, system, messages, tools } = JSON.parse(request.body);
    if (questions) {
      const { instructions, criteria } = questions.next;
      const choice = Object.keys(criteria)[0];
      assert.ok(choice);
      judgments.push({ state, instructions, choice, place: Boolean(questions.place) });
      return Response.json({ answers: { next: { choice, probabilities: { [choice]: 1 }, confidence: 1 }, surface: { choice: "none" } } });
    }
    assert.deepEqual(tools.map((tool: { name: string }) => tool.name), ["submit_answer"]);
    const rules = system.map((part: { text: string }) => part.text).join("\\n");
    drafts.push({ system: rules, data: JSON.stringify(messages) });
    return cogniaScriptedResponse({ name: "submit_answer", input: { title: "Confirm the release date" } });
  });
  const home = await openTestHome(t), pages = builtinPluginUuid("pages");
  const project = await home.createProject("Release", [pages, builtinPluginUuid("todo")]);
  const api = `/projects/${project.project_id}/api`;
  const { document } = await home.web.post<{ document: { id: string } }>(`${api}/plugins/${pages}/pages`, { title: "Field notes" });
  await seedConfiguredModels(home.home, [{ provider_id: "writing", model_id: "fixture-model" },
    { provider_id: "select", model_id: "jev-latest" }], new URL(endpoint).origin, home.withCatalog);
  await home.withCatalog({ homeDirectory: home.home }, catalog => {
    catalog.models.upsert({ ...catalog.models.get("select")!, api_format: "typesafe" });
  });
  // Connecting a judging service changes nothing until the person picks it (124-3a).
  const db = openHomeSqliteDatabase(home.home, "home");
  try { new AssistantStore(db).preferences.set(LOCAL_PERSON_ACTOR_ID, "judgment_model", JSON.stringify({ provider_id: "select", model_id: "jev-latest" })); } finally { db.close(); }

  const register = homePrompts(home.home), actor = allowedEditor("web-user");
  const key = (id: string) => `system:contextual/contextual.${id}`;
  const first = "確認をお願いします。", second = "候補日は五月です。";
  const usages = (id: string) => register.uses(key(id));
  const reply = () => register.uses("system:agent-host/reply-language");
  const hints = ["editing", "completed", "comparing", "word"];
  for (const [i, hint] of hints.entries()) {
    const multiple = hint === "comparing", word = hint === "word";
    const targets = (multiple ? [first, second] : [word ? "候補日" : first]).map(text => ({ kind: "text_range", role: "paragraph", text }));
    // A single word has a more specific framing than the page's current editing activity.
    const focus = { context_id: hint, activity: word ? "editing" : hint, plugin_id: pages, granularity: word ? "word" : "range",
      object: { kind: "pages_document", id: document.id, title: "Field notes" }, targets };
    const body = { pane_id: "main", focus };
    const call = () => home.web.post<ContextualJudgeResponse>(`${api}/contextual/judge`, body);
    const judged = await call();
    assert.equal(judged.plan.basis, "judgment", hint);
    await call();
    assert.equal(judgments.length, i + 1, "a repeated selection uses the cached result");
    const { state, instructions, choice, place } = judgments[i]!;
    assert.ok(judged.plan.candidates.some(item => item.key === choice && item.available));
    assert.deepEqual(parseFencedMaterials<{ selection: Array<{ text: string }> }>(state).selection.map(item => item.text), targets.map(item => item.text));
    for (const target of targets) assert.ok(!instructions.includes(target.text));
    assert.equal(reply().length, 0, "the selection judgment has no reply language");
    assert.equal(usages("next").length, judgments.length);
    const callId = usages("next")[0]!.call_id;
    for (const id of [hint, multiple ? "passages" : "passage", "next"]) {
      assert.ok(instructions.includes(register.inForce("system:contextual", `contextual.${id}`).body));
      assert.equal(usages(id)[0]?.call_id, callId);
    }
    // Where the words fit is asked of a passage, not of one word, and its prompt counts as used only then.
    assert.deepEqual([place, usages("place").some(use => use.call_id === callId)], [!word, !word], hint);
    for (const id of hints.filter(name => name !== hint)) {
      assert.ok(!instructions.includes(register.inForce("system:contextual", `contextual.${id}`).body));
      assert.ok(!usages(id).some(use => use.call_id === callId));
    }
  }
  assert.equal(drafts.length, 0);
  assert.equal(usages("draft").length, 0);

  const mine = "Give my task a short English title.", said = "确认一下哪天发布。";
  const original = register.view(key("draft")).body;
  const todos = () => {
    const store = openTodoStore(home.home, undefined, project.project_id);
    try { return store.list({ actor: "user", actorId: "web-user" }); }
    finally { store.close(); }
  };
  const before = todos();
  register.save(key("draft"), mine, actor);
  for (const [index, wording] of [mine, original].entries()) {
    if (index) register.reset(key("draft"), actor);
    const draft = await home.web.post<ContextualDraft>(`${api}/contextual/draft`, {
      action: { capability_id: "todo.items.create" }, intake_id: "todo", said, request_id: `release-${index}`,
    });
    assert.equal(draft.basis, "model", draft.fallback?.reason);
    assert.equal(draft.kept, said);
    assert.equal(draft.input.title, "Confirm the release date");
    assert.equal(drafts.length, index + 1);
    assert.ok(drafts[index]!.system.includes(wording));
    assert.ok(!drafts[index]!.system.includes(index ? mine : original));
    assert.equal(drafts[index]!.system.split("Reply language:").length, 2);
    assert.equal(reply().length, index + 1);
    assert.equal(reply()[0]!.call_id, usages("draft")[0]!.call_id);
    assert.deepEqual(todos(), before, "the draft still needs a person to create the task");
    assert.ok(!drafts[index]!.system.includes(said) && drafts[index]!.data.includes(said));
    assert.equal(usages("draft").length, index + 1);
    assert.equal(usages("draft")[0]!.user_revision, index ? null : 1);
  }
});
