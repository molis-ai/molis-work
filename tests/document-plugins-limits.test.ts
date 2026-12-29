import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { bindActionClient, type ActionAudience, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors, type PluginDatabase, type PluginModelClient, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { emptyFixedVersions } from "./fixtures/published-object.js";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { formActions, FORM_ACTION_PERMISSIONS, createFormActionHandlers, formResultsCsv } from "@molis-ai/molis-work-plugin-form";
import { openFormStore } from "./fixtures/plugin-home-stores.js";
import { datasetActions, createDatasetActionHandlers } from "@molis-ai/molis-work-plugin-dataset";
import { openDatasetStore } from "./fixtures/plugin-home-stores.js";
import { lingguangActions, lingguangContentActions, createLingguangActionHandlers } from "@molis-ai/molis-work-plugin-lingguang";
import { openLingguangStore } from "./fixtures/plugin-home-stores.js";
import { pagesActions, pagesContentActions, PAGES_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-pages";
import { pptActions, PPT_ACTION_PERMISSIONS, pptManifest, PPT_PLUGIN_ID, createPptActionHandlers, createPptPlugin } from "@molis-ai/molis-work-plugin-ppt";
import { openPptStore } from "./fixtures/plugin-home-stores.js";
import { deliverTo } from "./fixtures/workflows-actions.js";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, openPartitionPluginDatabase, partitionPluginScope } from "@molis-ai/molis-work-app-local-host/testing";
import { inboxContentActions } from "@molis-ai/molis-work-plugin-inbox";
import { feedManifest } from "@molis-ai/molis-work-plugin-feed";
import { initializeBoard } from "./fixtures/goals-board.js";

import { simulatedPrincipal } from "./fixtures/principals.js";
// The Host grants the content hand-offs these permissions (Feed, Pages, 灵光 and Inbox content actions).
const contentPermissions = [...feedManifest.actions!, ...Object.values(pagesContentActions), ...Object.values(lingguangContentActions), ...Object.values(inboxContentActions)]
  .flatMap(definition => definition.action.permissions);
const permissions = [...new Set([...contentPermissions, ...PAGES_ACTION_PERMISSIONS, ...FORM_ACTION_PERMISSIONS, ...PPT_ACTION_PERMISSIONS])];
async function fixture(t: test.TestContext) {
  const home = await mkdtemp(join(tmpdir(), "document-plugins-limits-")), host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: async () => JSON.stringify({ description: "", questions: formQuestionTitles }) });
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });
  const ref = molisWorkHostProjectReference({ databasePath: join(home, "project.sqlite"), projectId: "a" });
  await initializeBoard(host, ref, { actor_id: "owner", idempotency_key: "init" });
  const caller: ActionCallContext = { actor_id: "owner", project_id: "a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions };
  const client = host.actionClient(ref);
  const as = (audience: ActionAudience) => bindActionClient(client, () => ({ ...caller, audience }));
  return { home, host, ref, caller, client, bound: as("user"), as };
}
const formQuestionTitles = Array.from({ length: 45 }, (_, index) => `问题 ${index + 1}？`);
const payload = (title: string, body: string) => ({ title, body, url: null, source: null });

test("a long workflow hand-off is kept whole by its receiver instead of being cut or refused on every retry (W4-6-02, W4-6-03)", async t => {
  const f = await fixture(t);
  const receive = (station: string, content: ReturnType<typeof payload>, request: string) => deliverTo(f.as("workflow"), station, content, request);
  // A long article headline: Pages keeps the whole of it as the title.
  const headline = "An unusually descriptive English article headline that easily runs past eighty characters in length 🟢".repeat(20);
  const page = await receive("pages", payload(headline, "the body"), "workflow:run-1:1");
  const stored = (await f.bound.invoke(pagesActions.get, { id: page.item_id })).document;
  assert.equal(stored.title, headline);
  assert.match(JSON.stringify(stored.body), /the body/);
  // Form (B2 F2): a form has no title or question-count bound, so a long title and a long list are kept whole.
  const list = formQuestionTitles.map(title => "- " + title).join("\n");
  const form = await receive("form", payload("T".repeat(81), list), "workflow:run-2:1");
  const made = (await f.bound.invoke(formActions.get, { id: form.item_id })).form;
  assert.equal(made.title, "T".repeat(81));
  assert.equal(made.source_text, list);
  assert.equal(made.questions.length, 45);
  assert.equal(made.questions[0]!.title, "问题 1？");
  // The same request id is still one form (W4-6-02).
  assert.equal((await receive("form", payload("T".repeat(81), list), "workflow:run-2:1")).item_id, form.item_id);
});

test("a form submission's source comes from the call, not from the input: only a user's fill page records fill", async t => {
  const f = await fixture(t);
  let { form } = await f.bound.invoke(formActions.create, { title: "问卷" });
  form = (await f.bound.invoke(formActions.update, { id: form.id, questions: [{ id: "q", type: "text", title: "Q?" }] })).form;
  form = (await f.bound.invoke(formActions.publish, { id: form.id })).form;
  const submit = async (audience: ActionAudience, source?: "preview" | "fill") =>
    (await f.as(audience).invoke(formActions.submit, { id: form.id, answers: { q: `${audience}-${source ?? "none"}` }, ...(source ? { source } : {}) })).submission.source;
  assert.equal(await submit("user", "fill"), "fill", "the fill page in the workbench names itself");
  assert.equal(await submit("user", "preview"), "preview");
  assert.equal(await submit("user"), "preview");
  for (const audience of ["agent", "mcp", "workflow"] as const) {
    assert.equal(await submit(audience, "fill"), audience, `${audience} cannot label its answers as fill-page answers`);
    assert.equal(await submit(audience, "preview"), audience);
    assert.equal(await submit(audience), audience);
  }
  const submissions = (await f.bound.invoke(formActions.results, { id: form.id })).items;
  assert.deepEqual(submissions.map(submission => submission.source).sort(), ["agent", "agent", "agent", "fill", "mcp", "mcp", "mcp", "preview", "preview", "workflow", "workflow", "workflow"]);
  // Every source has a name in the exported table.
  const csv = formResultsCsv(form, submissions);
  assert.ok(!csv.includes("undefined"), csv);
  for (const label of ["本机填写页", "试填", "助理提交", "外部工具提交", "工作流提交"]) assert.ok(csv.includes("," + label + ","), label);
  // A stopped form still refuses what claims to be the fill page; the claim cannot be made by an agent.
  await f.bound.invoke(formActions.close, { id: form.id });
  await assert.rejects(f.bound.invoke(formActions.submit, { id: form.id, answers: { q: "late" }, source: "fill" }), { code: "form.closed" });
});

/** What the host does for a model call: resolve the runtime (slow), run `beforeDispatch` if one was given, then send. */
function hostModel(state: { revoked: boolean; dispatched: number; sawBeforeDispatch: unknown[] }, reply: string) {
  return async (_prompt: unknown, options?: { beforeDispatch?: () => Promise<void> }) => {
    state.revoked = true; // the grant is revoked while the runtime is being resolved
    state.sawBeforeDispatch.push(typeof options?.beforeDispatch);
    await options?.beforeDispatch?.();
    state.dispatched++;
    return reply;
  };
}
function completeOutline(state: { revoked: boolean; dispatched: number; sawBeforeDispatch: unknown[] }) {
  const value = { title: "Deck", slides: [{ title: "New", bullets: ["point"], notes: "" }] };
  const model = hostModel(state, JSON.stringify(value));
  return async (prompt: unknown, options?: { beforeDispatch?: () => Promise<void> }) => ({ text: await model(prompt, options), value, validateResult: () => {} });
}
const revocable = (state: { revoked: boolean }, audience: ActionAudience = "agent"): ActionExecutionContext => ({ actor_id: "agent-1", project_id: "p", audience, principal: simulatedPrincipal(audience, "agent-1"), permissions: [],
  beforeEffect: async () => { if (state.revoked) throw Object.assign(new Error("grant revoked"), { code: "actions.forbidden" }); } });
const handle = (handlers: ActionHandlerBinding[], capabilityId: string) => handlers.find(handler => handler.capability_id === capabilityId)!;

test("AI actions of Form, Dataset, PPT and 灵光 recheck the grant right before the model request", async t => {
  const home = await mkdtemp(join(tmpdir(), "document-plugins-dispatch-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const forms = openFormStore(home, "p"), datasets = openDatasetStore(home, "p"), decks = openPptStore(home, "p"), sparks = openLingguangStore(home, "p");
  t.after(() => { forms.close(); datasets.close(); decks.close(); sparks.close(); });
  const form = forms.create({ title: "F" }), dataset = datasets.create({ title: "D" }), deck = decks.create({ title: "P" });
  const spark = sparks.create({ title: "S", body: "b" }), conversation = sparks.openConversation([spark.id]).conversation;
  const cases: Array<{ name: string; run: (state: ReturnType<typeof newState>) => Promise<unknown>; unchanged: () => unknown }> = [
    { name: "form.questions.draft", unchanged: () => forms.get(form.id).questions.length,
      run: async state => handle(createFormActionHandlers({ ...ownPartitionStores(run => run(forms)), modelAvailability: () => ({ available: true }),
        complete: async (prompt, options) => {
          const value = { status: "done", questions: [{ title: "题目？", type: "text" }] };
          return { text: await hostModel(state, JSON.stringify(value))(prompt, options), value };
        } }), formActions.draft.capability_id)
        .handle(revocable(state), { id: form.id, prompt: "加一题" }) },
    { name: "dataset.columns.ai", unchanged: () => datasets.get(dataset.id).columns.length,
      run: async state => handle(createDatasetActionHandlers({ ...ownPartitionStores(run => run(datasets)), modelAvailability: () => ({ available: true }), complete: async (prompt, request) => ({ text: await hostModel(state, JSON.stringify({ name: "列" }))(prompt, request), value: { name: "列" } }) }), datasetActions.generateAi.capability_id)
        .handle(revocable(state), { id: dataset.id, prompt: "加一列" }) },
    { name: "ppt.outline_ai", unchanged: () => decks.get(deck.id).version,
      run: async state => handle(createPptActionHandlers({ ...ownPartitionStores(run => run(decks)), modelAvailability: () => ({ available: true }), complete: completeOutline(state) }), pptActions.outlineAi.capability_id)
        .handle(revocable(state), { id: deck.id, text: "整理" }) },
    { name: "lingguang.conversation.message", unchanged: () => sparks.conversation(conversation.id).messages.length,
      run: async state => handle(createLingguangActionHandlers({ ...ownPartitionStores(run => run(sparks)), modelAvailability: () => ({ available: true }),
        completeText: async (prompt, options) => ({ text: await hostModel(state, "回复")(prompt, options), validateResult: () => {} }) }), lingguangActions.message.capability_id)
        .handle(revocable(state, "mcp"), { id: conversation.id, body: "hi" }) },
  ];
  function newState() { return { revoked: false, dispatched: 0, sawBeforeDispatch: [] as unknown[] }; }
  for (const item of cases) await t.test(item.name, async () => {
    const before = item.unchanged(), state = newState();
    await assert.rejects(item.run(state), { code: "actions.forbidden" });
    assert.deepEqual(state.sawBeforeDispatch, ["function"], "the host is handed the authority recheck to run right before it sends");
    assert.equal(state.dispatched, 0, "nothing was sent to the model after the revoke");
    assert.equal(item.unchanged(), before, "nothing was written");
  });
});

/**
 * QA-019 W5-01-PPT-05: the model has answered, then the installation's `model:invoke` grant is withdrawn. The call's own grant still
 * stands, so `beforeEffect` agrees; only the result guard (the Runtime's recheck of this model binding, `validateResult`) can refuse,
 * and PPT runs it inside the Host's write transaction before the first statement. The run without the withdrawal is the control.
 */
test("QA-019 W5-01-PPT-05: a model grant withdrawn after the answer stops ppt.outline_ai at validateResult, before the write's first SQL", async t => {
  for (const withdrawn of [true, false]) await t.test(withdrawn ? "withdrawn" : "control", async st => {
    const home = await mkdtemp(join(tmpdir(), "ppt-result-guard-")), scope = partitionPluginScope(home, "p", PPT_PLUGIN_ID, "ppt-test");
    await mkdir(scope.root, { recursive: true });
    const library = openPartitionPluginDatabase(scope, home, pptManifest, () => {}, { install_id: "ppt-test", installation_generation: "1" });
    st.after(async () => { library.close(); await rm(home, { recursive: true, force: true }); });
    const events: string[] = [], grants = new Set(["model:invoke"]);
    let dispatched = 0;
    const noted = <T>(run: () => T) => { events.push("sql"); return run(); };
    // The Host's own write transaction; each statement inside it is noted, so its order against validateResult shows.
    const database: PluginDatabase = { get: library.client.get, all: library.client.all, requests: library.client.requests,
      transaction: (write, options) => library.client.transaction(transaction => {
        events.push("transaction");
        return write({ requests: transaction.requests, get: (sql, parameters) => noted(() => transaction.get(sql, parameters)),
          all: (sql, parameters) => noted(() => transaction.all(sql, parameters)),
          run: (sql, parameters) => noted(() => transaction.run(sql, parameters)),
          savepoint: body => transaction.savepoint(body) });
      }, options) };
    const model: PluginModelClient = { choices: () => [], availability: () => ({ available: true }),
      async complete() {
        dispatched++; events.push("answered");
        if (withdrawn) grants.delete("model:invoke");
        return { text: "", value: { title: "演示", slides: [{ title: "新的一页", bullets: ["新要点"], notes: "" }] }, validateResult() {
          events.push("validateResult");
          if (!grants.has("model:invoke")) throw pluginErrors.grant_denied("Plugin 没有 model:invoke grant", { key: "" });
        } };
      } };
    const context: PluginStartContext = { install_id: "ppt-test", installation_generation: "1", provider_id: "ppt-test", plugin_id: PPT_PLUGIN_ID, deployment: "local", grants: [...grants],
      project_id: "p", services: { database, fixedVersions: emptyFixedVersions, model, ui: { register: () => {}, unregister: () => {}, invalidate: () => {} } }, requireGrant: () => {} };
    const handlers = (await createPptPlugin().start(context)).actions!;
    const caller: ActionExecutionContext = { actor_id: "owner", project_id: "p", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: PPT_ACTION_PERMISSIONS,
      beforeEffect: async () => { events.push("beforeEffect"); }, assert_authority_current: () => {} };
    const run = async <I, O>(definition: ActionDefinition<I, O>, input: I) => await handlers.find(handler => handler.capability_id === definition.capability_id)!.handle(caller, input) as O;
    const { presentation: deck } = await run(pptActions.create, { title: "P" });
    const { presentation: seeded } = await run(pptActions.outline, { id: deck.id, text: "## 原有一页\n- 原有要点" });
    const rows = () => {
      const inspect = new DatabaseSync(scope.libraryPath(), { readOnly: true });
      try {
        return (inspect.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>)
          .map(({ name }) => [name, inspect.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all()]);
      } finally { inspect.close(); }
    };
    const before = rows();
    events.length = 0;
    const outcome = run(pptActions.outlineAi, { id: deck.id, text: "整理" });
    if (withdrawn) {
      await assert.rejects(outcome, { code: "plugin.grant_denied" });
      assert.equal(dispatched, 1, "the model did answer");
      // Only the order the acceptance names is pinned: the answer came before the write, and inside the write validateResult
      // refused before its first statement. How many times PPT waits on beforeEffect along the way is its own business.
      const written = events.slice(events.indexOf("transaction"));
      assert.ok(events.indexOf("answered") >= 0 && events.indexOf("answered") < events.indexOf("transaction"), "the model answered before the write");
      assert.deepEqual(written, ["transaction", "validateResult"], "validateResult refused inside the transaction, before its first statement");
      // PPT keeps no failure rows of its own: every row of its library, its version and slides among them, is as it was.
      assert.deepEqual(rows(), before);
      assert.deepEqual(await run(pptActions.get, { id: deck.id }), { presentation: seeded, fixed_ordinal: 0 });
    } else {
      const { presentation } = await outcome;
      const written = events.slice(events.indexOf("transaction"));
      assert.deepEqual(written.slice(0, 2), ["transaction", "validateResult"], "the result guard runs first in the write");
      assert.ok(written.length > 2 && written.slice(2).every(event => event === "sql"), "then the outline is written");
      assert.equal(presentation.version, seeded.version + 1);
      assert.equal(presentation.slides.at(-1)?.title, "新的一页");
    }
  });
});

test("extracting tasks again adds no card for a task item longer than the card title", async t => {
  const f = await fixture(t);
  const task = "Follow up with the vendor about the revised contract terms and the delivery schedule for next quarter";
  assert.ok(task.length > 80);
  const item = (text: string) => ({ type: "task_item", attrs: { checked: false }, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
  const { document } = await f.bound.invoke(pagesActions.create, { title: "Tasks", body: { type: "doc", content: [{ type: "task_list", content: [item(task), item("short task")] }] } });
  const cards = async () => (await f.bound.invoke(pagesActions.get, { id: document.id })).document.body.content!.filter(node => (node as { type?: string }).type === "task_card").length;
  assert.equal((await f.bound.invoke(pagesActions.extract, { id: document.id })).cards, 2);
  for (let run = 0; run < 2; run++) assert.equal((await f.bound.invoke(pagesActions.extract, { id: document.id })).cards, 0, `extract again #${run + 1}`);
  assert.equal(await cards(), 2);
});

test("B2 PP1: a deck of 40 pages still takes an outline, typed or from the model, with no page cut", async t => {
  const f = await fixture(t);
  const { presentation } = await f.bound.invoke(pptActions.create, { title: "Deck" });
  const full = (await f.bound.invoke(pptActions.update, { id: presentation.id, slides: Array.from({ length: 40 }, (_, index) => ({ title: "S" + index, bullets: ["b"] })) })).presentation;
  const state = { revoked: false, dispatched: 0, sawBeforeDispatch: [] as unknown[] };
  const store = openPptStore(f.home, f.ref.project_id);
  t.after(() => store.close());
  const handlers = createPptActionHandlers({ ...ownPartitionStores(run => run(store)), modelAvailability: () => ({ available: true }), complete: completeOutline(state) });
  const caller = { ...f.caller, beforeEffect: async () => {} } as ActionExecutionContext;
  const typed = await f.bound.invoke(pptActions.outline, { id: full.id, text: "## A\n- 1\n## B\n- 2" });
  assert.equal(typed.slide_count, 2);
  assert.equal(typed.presentation.slides.length, 42);
  const drafted = await handle(handlers, pptActions.outlineAi.capability_id).handle(caller, { id: full.id, text: "new" }) as { slide_count: number; presentation: { slides: unknown[] } };
  assert.equal(state.dispatched, 1);
  assert.equal(drafted.slide_count, 1);
  assert.equal(drafted.presentation.slides.length, 43);
});
