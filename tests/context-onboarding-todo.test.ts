import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { onboardingProposal, onboardingText } from "./fixtures/onboarding-model.js";
import { fakeBoundActionClient } from "@molis-ai/molis-work-test-kit";
import assert from "node:assert/strict";
import { test as nodeTest, type TestContext } from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionDefinition, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { placementActions, type PlacedObject } from "@molis-ai/molis-work-contracts/services/placement";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo/contract";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { openPagesStore, openTodoStore } from "./fixtures/plugin-home-stores.js";
import { todoOrganizeActions } from "@molis-ai/molis-work-plugin-todo";
import { MolisWorkLocalHost, installHostUiText, molisWorkHostProjectReference, onboardingTakers, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { withContextJourneys } from "../apps/local-host/dist/context-onboarding-store.js";
import { adoptContextJourney, reopenContextJourney, selectContextSources, stageContextFile, startContextJourney, waitContextJourney } from "../apps/local-host/dist/context-onboarding-service.js";
import { modelPromptText, type ModelPromptInput } from "@molis-ai/molis-work-contracts/platform/model-prompts";

// A journey runs in the language of the request that started it, in the Host's text context, as the Host's onboarding routes do: the batches'
// titles are its words. (Before batch 44 the Host's discovery of Todo's organizer happened to install the context first.)
installHostUiText();
type Body = (t: TestContext) => unknown;
function test(name: string, options: { timeout?: number } | Body, body?: Body) {
  const [settings, run] = typeof options === "function" ? [{}, options] : [options, body!];
  return nodeTest(name, settings, t => runWithLocale("zh", () => run(t)) as void | Promise<void>);
}

const MAIL = "小王你好，请周五前发新版方案，预算等小李确认。另外，下周的团建改到周四，大家知悉。";
const TODOS = JSON.stringify({
  candidates: [
    { ref: "c1", kind: "request", title: "发送新版方案", why: "张总要求周五前收到", owner: { who: "你", stated: true }, due: { date: null, phrase: null },
      evidence: [{ material: 1, excerpt: "请周五前发新版方案" }], depends_on: ["c2"] },
    { ref: "c2", kind: "waiting", title: "等待小李确认预算", why: "预算要小李确认", owner: { who: "小李", stated: true }, due: { date: null, phrase: null },
      waiting: { who: "小李", what: "确认预算" }, evidence: [{ material: 1, excerpt: "预算等小李确认" }] },
    { ref: "c3", kind: "suggestion", title: "今天催小李确认预算", why: "预算影响周五交付", owner: { who: "你", stated: false }, due: { date: null, phrase: null },
      evidence: [{ material: 1, excerpt: "预算等小李确认" }] },
  ],
  reference_only: [{ summary: "团建改到周四（通知）", material: 1 }],
});

async function fixture(t: TestContext, todoModel: ((input: ModelPromptInput) => Promise<string>) | null) {
  const dir = await mkdtemp(join(tmpdir(), "molis-context-todo-"));
  const host = new MolisWorkLocalHost({ homeDirectory: dir, completeText: todoModel });
  t.after(async () => { await host.close(); await rm(dir, { recursive: true, force: true }); });
  const withCatalog = host.configurePersonalPlanning(dir, host.ensureWebCatalog(dir, openMolisWorkProjectCatalog).withCatalog);
  // Drafts are made in the personal space (a new project does not exist yet) and kept in the new project (batch 108).
  const take = async (_home: string, projectId: string, definition: ActionDefinition, signal?: AbortSignal) => {
    const project = await withCatalog({ homeDirectory: dir }, catalog => catalog.getProject(projectId));
    const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
    return bindActionClient(host.actionClient(reference), () => ({ actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...definition.action.permissions], ...(signal ? { signal } : {}) }));
  };
  const ports = {
    withCatalog,
    model: async () => ({ completeText: async () => onboardingProposal("新版方案", "张总要求周五前发新版方案，预算等小李确认。", ["S1"]) }),
    actions: async (_home: string, projectId: string, original_file?: { path: string; install_id: string }) => {
      const project = await withCatalog({ homeDirectory: dir }, catalog => catalog.getProject(projectId));
      const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
      return bindActionClient(host.actionClient(reference), () => ({ actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["pages:read", "pages:write", "artifacts:read", "artifacts:write", "todo:read", "todo:write"], ...original_file ? { original_file } : {} }));
    },
    // Onboarding's drafts go to the plugin that declares it takes them (contract-design §2.5), each action called with its own permissions.
    takers: onboardingTakers,
    take,
    // The platform's move of each batch into the new project, as the person.
    move: async (_home: string, object: PlacedObject, to: string) => {
      await bindActionClient(host.homeActionClient(), () => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...placementActions.move.action.permissions] }))
        .invoke(placementActions.move, { object, to_project_id: to });
    },
    /** Todo's own batches in a partition (the personal space unless named), as its page reads them. */
    todoBatches: async (projectId = PERSONAL_SPACE_PROJECT_ID) => (await (await take(dir, projectId, todoOrganizeActions.list)).invoke(todoOrganizeActions.list, {})).items,
  };
  // Todo is in the personal space, where onboarding drafts: the platform adds no plugin there on its own (V6).
  await withCatalog({ homeDirectory: dir }, catalog => catalog.addProjectPlugin({ project_id: PERSONAL_SPACE_PROJECT_ID, plugin_id: builtinPluginUuid("todo"), actor_id: LOCAL_PERSON_ACTOR_ID }));
  const id = randomUUID();
  withContextJourneys(dir, store => store.create(id));
  selectContextSources(dir, id, { sources: [{ kind: "browser", selected: true, text: MAIL }] });
  return { dir, id, ports };
}

// PG031-F03: real organizer regression after moving its limit import; tracked-consumer search and build check the export wiring.
test("onboarding gives an overview and todo drafts; the kept drafts become the new project's todos, once; the rest wait in Todo", async t => {
  let calls = 0;
  const { dir, id, ports } = await fixture(t, async () => { calls += 1; return TODOS; });
  startContextJourney(dir, id, ports);
  const ready = await waitContextJourney(dir, id);
  assert.equal(ready.phase, "review", ready.error ?? "");
  assert.deepEqual([ready.drafts?.status, ready.drafts?.plugin_id], ["ready", TODO_PLUGIN_ID], "Todo, the one plugin that declares it drafts, drafts");
  const candidates = ready.drafts!.batches[0]!.snapshot!.candidates;
  assert.deepEqual(candidates.map(candidate => [candidate.title, candidate.selected]), [["发送新版方案", true], ["等待小李确认预算", true], ["今天催小李确认预算", false]]);
  assert.deepEqual((await ports.todoBatches()).map(batch => [batch.batch_id, batch.origin]), [[ready.drafts!.batches[0]!.batch_id, "onboarding"]], "Todo keeps the batch as one from onboarding");
  const kept = candidates.filter(candidate => candidate.selected).map(candidate => candidate.candidate_id);
  const adopted = await adoptContextJourney(dir, id, { title: "新版方案", body: ready.summary!.body, keep: kept }, ports);
  assert.equal(adopted.phase, "complete", adopted.error ?? "");
  assert.equal(adopted.drafts?.added?.length, 2);
  // The batch went with the new project: the kept drafts are its todos, and nothing of it is left in the personal space.
  assert.deepEqual(await ports.todoBatches(), []);
  const store = openTodoStore(dir, undefined, adopted.project_id);
  try {
    const items = store.list({ actor: "user", actorId: "test" });
    const send = items.find(item => item.title === "发送新版方案")!, wait = items.find(item => item.title === "等待小李确认预算")!;
    assert.equal(wait.status, "waiting");
    assert.deepEqual(send.sources[0]!.label_ref, { owner: send.sources[0]!.plugin_id, key: "todo.source.onboarding" });
    assert.deepEqual(send.links.map(link => link.subject.id), [wait.id]);
  } finally { store.close(); }
  await adoptContextJourney(dir, id, { title: "重复请求" }, ports);
  const again = openTodoStore(dir, undefined, adopted.project_id);
  try { assert.equal(again.list({ actor: "user", actorId: "test" }).length, 2, "重试不重复加入"); } finally { again.close(); }
  assert.equal(calls, 1, "草稿只整理一次");
  const actions = await ports.actions(dir, adopted.project_id);
  const { items: batches } = await actions.invoke((await import("@molis-ai/molis-work-plugin-todo")).todoOrganizeActions.list, {});
  assert.deepEqual(batches.map(batch => batch.candidates.filter(candidate => !candidate.decision).map(candidate => candidate.title)), [["今天催小李确认预算"]]);
});

test("when the drafts cannot be made, the overview still comes and the project is still adopted", async t => {
  const { dir, id, ports } = await fixture(t, null);
  startContextJourney(dir, id, ports);
  const ready = await waitContextJourney(dir, id);
  assert.equal(ready.phase, "review");
  assert.equal(ready.drafts?.status, "failed");
  assert.match(ready.drafts!.error!, /文字模型/);
  const adopted = await adoptContextJourney(dir, id, { title: "新版方案", body: ready.summary!.body, keep: [] }, ports);
  assert.equal(adopted.phase, "complete", adopted.error ?? "");
});

// The kernel refuses an action it has not registered; the platform no longer discovers first, so the refusal is the kernel's own words.
const MISSING_DRAFTER = /能力未注册或已失效/u;
for (const mode of ["missing", "cancelled"] as const) {
  test(`PG031-F01 ${mode} Todo drafting stays visible beside the overview and writes no drafts or items`, async t => {
    let calls = 0;
    const { dir, id, ports } = await fixture(t, async () => { calls++; return TODOS; });
    const cancelled = new AbortController();
    // missing: the drafting action a taker declares is not one the Home has registered (contract-design §2.5: the platform calls what is declared).
    const takers = (kind: Parameters<typeof onboardingTakers>[0]) => onboardingTakers(kind).map(taker => mode === "missing" && kind === "drafts"
      ? { ...taker, take: { ...taker.take, capability_id: "todo.onboarding.unregistered" } } : taker);
    startContextJourney(dir, id, { ...ports, takers, take: async (home: string, projectId: string, definition: ActionDefinition, signal?: AbortSignal): Promise<BoundActionClient> => {
      if (definition.capability_id !== "todo.onboarding.draft") return ports.take(home, projectId, definition, signal);
      const client = await ports.take(home, projectId, definition, AbortSignal.any([signal!, cancelled.signal!]));
      return fakeBoundActionClient({ discover: () => client.discover(), invoke: (action, input, control) => { if (mode === "cancelled") cancelled.abort(); return client.invoke(action, input, control); } });
    } });
    const ready = await waitContextJourney(dir, id);
    assert.equal(ready.phase, "review", ready.error ?? "");
    assert.equal(ready.drafts?.status, "failed");
    assert.match(ready.drafts!.error!, mode === "missing" ? MISSING_DRAFTER : /取消|abort/iu);
    assert.equal(calls, 0, "the rejected action never invokes the model");
    assert.equal(ready.drafts!.batches.length, 0);
    assert.equal((await ports.todoBatches()).length, 0);
    const store = openTodoStore(dir, undefined, PERSONAL_SPACE_PROJECT_ID);
    try {
      assert.equal(store.database().get("SELECT count(*) AS items FROM todo_items")?.items, 0);
    } finally { store.close(); }
  });
}

test("PG031-F01 a retry with every Todo batch checkpointed needs no action client or new cancellation window", async t => {
  let calls = 0;
  const { dir, id, ports } = await fixture(t, async () => { calls++; return TODOS; });
  startContextJourney(dir, id, ports);
  const first = await waitContextJourney(dir, id);
  assert.equal(first.drafts?.status, "ready", first.drafts?.error ?? "");
  withContextJourneys(dir, store => {
    const journey = store.get(id);
    journey.phase = "failed"; journey.drafts!.status = "pending";
    store.save(journey);
  });
  let bindings = 0;
  startContextJourney(dir, id, { ...ports, take: async () => { bindings++; throw new Error("No new batch needs an action client"); } });
  const resumed = await waitContextJourney(dir, id);
  assert.equal(resumed.phase, "review", resumed.error ?? "");
  assert.equal(resumed.drafts?.status, "ready", resumed.drafts?.error ?? "");
  assert.deepEqual(resumed.drafts!.batches, first.drafts!.batches);
  assert.equal(bindings, 0); assert.equal(calls, 1);
});

// No 50-material cap (user 2026-10-22): Todo's organizer takes 50 materials a call and reads 60,000 characters of each, so the
// drafts come in batches, a long material in parts; the batches' drafts are one list, and the kept ones from every batch are added.
test("ONB-LIM-05 todo drafts come in batches of 50 materials, a long one in parts, and the kept drafts of every batch are added", { timeout: 120_000 }, async t => {
  const prompts: string[] = [];
  const { dir, id, ports } = await fixture(t, async input => { prompts.push(modelPromptText(input)); return TODOS; });
  const files = [await stageContextFile(dir, id, "long.md", Buffer.from("# Long\n" + "预算等小李确认。\n".repeat(15_000)))];
  for (let i = 0; i < 99; i++) files.push(await stageContextFile(dir, id, `m-${i}.md`, Buffer.from(`# 邮件 ${i}\n\n${MAIL}`)));
  selectContextSources(dir, id, { sources: [{ kind: "files", selected: true, files: files.map(file => ({ path: file.path, staged: file.staged })) }] });
  const summarize = async (input: ModelPromptInput) => typeof input !== "string" && input.instruction.prompt_id === "onboarding.notes"
    ? onboardingText("要点") : onboardingProposal("新版方案", "要点", ["S1"]);
  const signals: AbortSignal[] = [], titles: string[] = [];
  const run = { ...ports, model: async () => ({ completeText: summarize }), take: async (home: string, projectId: string, definition: ActionDefinition, signal?: AbortSignal): Promise<BoundActionClient> => {
    if (definition.capability_id !== "todo.onboarding.draft") return ports.take(home, projectId, definition, signal);
    signals.push(signal!);
    const client = await ports.take(home, projectId, definition, signal!);
    return fakeBoundActionClient({
      discover: () => client.discover(),
      invoke: (action, input, control) => {
        assert.deepEqual([action.capability_id, action.provider_id], ["todo.onboarding.draft", TODO_PLUGIN_ID]);
        titles.push((input as { title: string }).title);
        return client.invoke(action, input, control);
      },
    });
  } };
  startContextJourney(dir, id, run);
  const ready = await waitContextJourney(dir, id);
  assert.equal(ready.phase, "review", ready.error ?? "");
  assert.equal(ready.drafts?.status, "ready", ready.drafts?.error ?? "");
  assert.equal(ready.drafts!.total, 3); assert.equal(ready.drafts!.batches.length, 3);
  // Decision 70 (D-30): every batch receives the caller's cancellation signal with no artificial per-batch wall-clock cap.
  assert.equal(signals.length, 3); assert.ok(signals.every(one => one === signals[0] && one instanceof AbortSignal));
  assert.equal(ready.drafts!.timing.calls, 3, "ONB-LIM-10 each todo batch's call is timed, so the page can say how long the rest may take");
  assert.ok(prompts.some(prompt => prompt.includes("Long · 第 3 / 3 部分")), "the long material goes in parts Todo reads whole");
  assert.deepEqual(titles, [1, 2, 3].map(k => `开始使用时整理的待办（第 ${k} / 3 批）`));
  assert.deepEqual((await ports.todoBatches()).map(batch => batch.title).sort(), [...titles].sort(), "Todo keeps each batch under the title it was given");
  const snapshots = ready.drafts!.batches.map(batch => batch.snapshot!);
  const kept = snapshots.flatMap(batch => batch.candidates.filter(candidate => candidate.selected).map(candidate => candidate.candidate_id));
  assert.ok(snapshots.every(batch => batch.candidates.some(candidate => candidate.selected)), "every batch has drafts to keep");
  const adopted = await adoptContextJourney(dir, id, { title: "新版方案", body: ready.summary!.body, keep: [...kept, "not-a-draft"] }, run);
  assert.equal(adopted.phase, "complete", adopted.error ?? "");
  assert.equal(adopted.drafts?.added?.length, kept.length, "the kept drafts of every batch are added");
  assert.deepEqual(adopted.adoption!.keep, kept, "only this round's drafts can be kept");
});

// Drafts belong to the materials they came from (review 2026-10-22): after the person goes back and chooses other materials, the
// drafts are made again from those, not kept from the first choice nor mixed with its batches.
test("ONB-LIM-06 after the person chooses other materials, the todo drafts are made again from them", async t => {
  const prompts: string[] = [];
  const { dir, id, ports } = await fixture(t, async input => { prompts.push(modelPromptText(input)); return TODOS; });
  startContextJourney(dir, id, ports);
  const first = await waitContextJourney(dir, id);
  assert.equal(first.drafts?.status, "ready", first.drafts?.error ?? "");
  reopenContextJourney(dir, id);
  selectContextSources(dir, id, { sources: [{ kind: "browser", selected: true, text: "第二封：请周一前交预算表。" }] });
  startContextJourney(dir, id, ports);
  const second = await waitContextJourney(dir, id);
  assert.equal(second.drafts?.status, "ready", second.drafts?.error ?? "");
  assert.equal(prompts.length, 2, "the new materials are organized");
  assert.ok(prompts[1]!.includes("请周一前交预算表"), "from the materials chosen now");
  assert.equal(second.drafts!.batches.length, 1);
  assert.notEqual(second.drafts!.batches[0]!.batch_id, first.drafts!.batches[0]!.batch_id, "not the first choice's drafts");
});

// The text of each part as runs ("🟢×60000 \n×1 x×39999"), so a part of 60,000 characters is read at a glance and a cut inside a 🟢 shows as a run of its own.
const runs = (text: string) => [...text].reduce<[string, number][]>((all, character) => {
  if (all.at(-1)?.[0] === character) all.at(-1)![1]++; else all.push([character, 1]);
  return all;
}, []).map(([character, count]) => `${character === "\n" ? "\\n" : character}×${count}`).join(" ");
const described = (sent: { title: string; text: string }[]) => sent.map(material => `${material.title}: ${runs(material.text)}`);

// A journey over files named and filled as given: the parts the Host sends Todo's organizer, and the finished journey.
async function journeyOver(t: TestContext, files: [name: string, text: string][]) {
  const { dir, id, ports } = await fixture(t, async () => TODOS);
  const staged: { path: string; staged: string }[] = [];
  for (const [name, text] of files) { const file = await stageContextFile(dir, id, name, Buffer.from(text)); staged.push({ path: file.path, staged: file.staged }); }
  selectContextSources(dir, id, { sources: [{ kind: "files", selected: true, files: staged }] });
  const sent: { title: string; text: string }[] = [];
  const summarize = async (input: ModelPromptInput) => typeof input !== "string" && input.instruction.prompt_id === "onboarding.notes"
    ? onboardingText("要点") : onboardingProposal("新版方案", "要点", ["S1"]);
  const run = { ...ports, model: async () => ({ completeText: summarize }), take: async (home: string, projectId: string, definition: ActionDefinition, signal?: AbortSignal): Promise<BoundActionClient> => {
    if (definition.capability_id !== "todo.onboarding.draft") return ports.take(home, projectId, definition, signal);
    const client = await ports.take(home, projectId, definition, signal!);
    return fakeBoundActionClient({
      discover: () => client.discover(),
      invoke: (action, input, control) => {
        if (action.capability_id === "todo.onboarding.draft") sent.push(...(input as { materials: { title: string; text: string }[] }).materials);
        return client.invoke(action, input, control);
      },
    });
  } };
  startContextJourney(dir, id, run);
  const ready = await waitContextJourney(dir, id);
  assert.equal(ready.phase, "review", ready.error ?? "");
  return { dir, id, run, ready, sent };
}

test("RAC-1853 todo parts of a long material hold 60,000 characters, a 🟢 counted as one, and none ends inside one", { timeout: 120_000 }, async t => {
  // A 🟢 (U+1F7E2) is one character and two UTF-16 units: 90,000 of them are parts of 60,000 and 30,000 characters, not three of 30,000. After one
  // "a", the first part is that "a" and 59,999 🟢, not 60,000, which would end inside a pair; the rest is 10,001.
  const { sent } = await journeyOver(t, [["emoji.md", "🟢".repeat(90_000)], ["odd.md", "a" + "🟢".repeat(70_000)]]);
  assert.deepEqual(described(sent), [
    "emoji · 第 1 / 2 部分: 🟢×60000", "emoji · 第 2 / 2 部分: 🟢×30000",
    "odd · 第 1 / 2 部分: a×1 🟢×59999", "odd · 第 2 / 2 部分: 🟢×10001",
  ]);
});

test("RAC-1854 todo parts end after a line end in the second half of 60,000 characters, the half counted in characters, and a last part is left whole", { timeout: 120_000 }, async t => {
  // The second half starts at 30,000 characters. late: the line end is after 40,000 🟢, which is 80,000 units, past the 60,000 a part may hold in units, so
  //   only a cut by characters finds it. early: after 20,000 🟢, which is 40,000 units, in the second half by units but not by characters (20,000 < 30,000).
  // half: after exactly 30,000 characters, which is in the second half. below: after 29,999, which is not. last: 55,001 characters are one part, so the line end
  //   in it is not a cut.
  const { sent } = await journeyOver(t, [
    ["late.md", "🟢".repeat(40_000) + "\n" + "x".repeat(30_000)],
    ["early.md", "🟢".repeat(20_000) + "\n" + "x".repeat(50_000)],
    ["half.md", "x".repeat(30_000) + "\n" + "y".repeat(40_000)],
    ["below.md", "x".repeat(29_999) + "\n" + "y".repeat(40_001)],
    ["last.md", "x".repeat(50_000) + "\n" + "y".repeat(5_000)],
  ]);
  assert.deepEqual(described(sent), [
    "late · 第 1 / 2 部分: 🟢×40000 \\n×1", "late · 第 2 / 2 部分: x×30000",
    "early · 第 1 / 2 部分: 🟢×20000 \\n×1 x×39999", "early · 第 2 / 2 部分: x×10001",
    "half · 第 1 / 2 部分: x×30000 \\n×1", "half · 第 2 / 2 部分: y×40000",
    "below · 第 1 / 2 部分: x×29999 \\n×1 y×30000", "below · 第 2 / 2 部分: y×10001",
    "last: x×50000 \\n×1 y×5000",
  ]);
});

test("RAC-1855 pages parts stay counted in UTF-16 units and back off a pair the cut would split", { timeout: 180_000 }, async t => {
  // Pages limits what a body encodes to, so its parts are 400,000 units, not characters. The text Pages gets is a 29-unit lead (原标题：long, 来源：long.md ·
  // 版本 1, and their blank lines) and 250,000 🟢: 500,029 units, 250,014 characters. Unit 400,000 is half of a 🟢, so the first part ends one unit before it.
  // Counted in characters it would be one part of 500,029 units.
  const { dir, id, run, ready } = await journeyOver(t, [["long.md", "🟢".repeat(250_000)]]);
  const adopted = await adoptContextJourney(dir, id, { title: "Pages parts", body: ready.summary!.body, keep: [] }, run);
  assert.equal(adopted.phase, "complete", adopted.error ?? "");
  const pages = openPagesStore(dir, adopted.project_id);
  try {
    const parts = pages.list().filter(document => document.id !== adopted.summary_open!.id).sort((a, b) => a.title.localeCompare(b.title, "en", { numeric: true }));
    assert.deepEqual(parts.map(part => part.title.replace(/^\[S\d+\] /u, "")), ["long · 第 1 / 2 部分", "long · 第 2 / 2 部分"]);
    const body = parts.map(part => JSON.stringify(pages.get(part.id).body)).join("");
    assert.equal(body.split("🟢").length - 1, 250_000, "no 🟢 is split between the parts");
  } finally { pages.close(); }
});

// A Todo part's title is the material's name cut to the 200 whole characters Todo keeps (a 😀 is one character, though two UTF-16 units).
const TODO_TITLES = [
  { name: "150 😀 are 150 characters: kept whole", heading: "😀".repeat(150), title: "😀".repeat(150) },
  { name: "the 199th character is a 😀: kept, then …", heading: "a".repeat(198) + "😀" + "b".repeat(50), title: "a".repeat(198) + "😀…" },
  { name: "250 😀 are cut to 199, then …", heading: "😀".repeat(250), title: "😀".repeat(199) + "…" },
  { name: "200 one-unit characters: kept whole", heading: "题".repeat(200), title: "题".repeat(200) },
  { name: "201 one-unit characters are cut to 199, then …", heading: "题".repeat(201), title: "题".repeat(199) + "…" },
];

test("RAC-2105 a single-part material's title for Todo is counted and cut in whole characters, 200 at most", async t => {
  const { ready, sent } = await journeyOver(t, TODO_TITLES.map((c, index) => [`t-${index + 1}.md`, `# ${c.heading}\n\n预算等小李确认。`] as [string, string]));
  assert.equal(ready.drafts?.status, "ready", ready.drafts?.error ?? "");
  assert.equal(sent.length, TODO_TITLES.length);
  for (const [index, c] of TODO_TITLES.entries()) await t.test(c.name, () => assert.equal(sent[index]!.title, c.title));
});

// The number of a part, " · 第 k / 2 部分", is 13 characters, each one UTF-16 unit.
const partOf2 = (k: number) => ` · 第 ${k} / 2 部分`;

test("RAC-2106 the parts of a long material keep their number: the title is cut to leave room for it, in whole characters", { timeout: 120_000 }, async t => {
  // A heading and 61,000 more characters are over the 60,000 a part holds, whatever the characters are: two parts each.
  const body = "x".repeat(61_000);
  const { ready, sent } = await journeyOver(t, [["fit.md", `# ${"😀".repeat(187)}\n\n${body}`], ["cut.md", `# ${"😀".repeat(188)}\n\n${body}`]]);
  assert.equal(ready.drafts?.status, "ready", ready.drafts?.error ?? "");
  const cases = [
    { name: "187 😀 and the number are exactly 200 characters: part 1 kept whole", title: "😀".repeat(187) + partOf2(1) },
    { name: "187 😀 and the number are exactly 200 characters: part 2 kept whole", title: "😀".repeat(187) + partOf2(2) },
    { name: "188 😀 are one too many: cut to 186, then …, then the number: part 1", title: "😀".repeat(186) + "…" + partOf2(1) },
    { name: "188 😀 are one too many: cut to 186, then …, then the number: part 2", title: "😀".repeat(186) + "…" + partOf2(2) },
  ];
  assert.equal(sent.length, cases.length);
  for (const [index, c] of cases.entries()) await t.test(c.name, () => assert.equal(sent[index]!.title, c.title));
});

// What a failed Todo draft keeps of the error is the first 300 whole characters of its message (a 🙂 is one character, though two UTF-16 units).
const DRAFT_CUTS = [
  { name: "the 300th character is a 🙂: kept whole", message: "x".repeat(299) + "🙂" + "tail", kept: "x".repeat(299) + "🙂" },
  { name: "the first slice ends inside a 🙂: x and 400 🙂 are cut to x and 299 🙂", message: "x" + "🙂".repeat(400), kept: "x" + "🙂".repeat(299) },
  { name: "400 🙂 are cut to 300", message: "🙂".repeat(400), kept: "🙂".repeat(300) },
  { name: "301 one-unit characters are cut to 300", message: "x".repeat(301), kept: "x".repeat(300) },
];
// An error of 300 characters or fewer is kept whole, whatever its length in UTF-16 units.
const DRAFT_FITS = [
  { name: "299 one-unit characters and a 🙂 (300 characters, 301 units)", message: "x".repeat(299) + "🙂" },
  { name: "300 🙂 (300 characters, 600 units)", message: "🙂".repeat(300) },
  { name: "300 one-unit characters", message: "x".repeat(300) },
  { name: "a short message", message: "待办整理服务暂时不可用" },
];

// A round whose Todo drafts fail where the organizer is called, with `thrown`: the Todo part of the journey as the Host kept it. The overview still comes.
async function draftsFailing(t: TestContext, thrown: unknown) {
  const { dir, id, ports } = await fixture(t, async () => TODOS);
  startContextJourney(dir, id, { ...ports, take: async (home: string, projectId: string, definition: ActionDefinition, signal?: AbortSignal): Promise<BoundActionClient> => {
    if (definition.capability_id !== "todo.onboarding.draft") return ports.take(home, projectId, definition, signal);
    const client = await ports.take(home, projectId, definition, signal!);
    return fakeBoundActionClient({ discover: () => client.discover(), invoke: async () => { throw thrown; } });
  } });
  const ready = await waitContextJourney(dir, id);
  assert.equal(ready.phase, "review", ready.error ?? "");
  assert.equal(ready.drafts?.status, "failed");
  return ready.drafts!;
}

for (const c of DRAFT_CUTS) test(`RAC-2122 a failed Todo draft keeps the first 300 whole characters of the error: ${c.name}`, async t => {
  assert.equal((await draftsFailing(t, new Error(c.message))).error, c.kept);
});

for (const c of DRAFT_FITS) test(`RAC-2123 a failed Todo draft keeps an error of 300 characters or fewer whole: ${c.name}`, async t => {
  assert.equal((await draftsFailing(t, new Error(c.message))).error, c.message);
});

test("RAC-2124 a failed Todo draft whose error is not an Error keeps the plain text of its own, not a cut of the value", async t => {
  assert.equal((await draftsFailing(t, "x".repeat(700))).error, "待办草稿没整理成");
});

test("onboarding keeps an adopted dependency across choices 80 and 81", { timeout: 120_000 }, async t => {
  let calls = 0;
  const { dir, id, ports } = await fixture(t, async () => {
    const sample = JSON.parse(TODOS).candidates;
    if (++calls === 1) return JSON.stringify({ reference_only: [], candidates: Array.from({ length: 79 }, (_, index) => ({
      ...sample[0], ref: "p" + index, title: "前置样本 " + index, depends_on: [],
    })) });
    return JSON.stringify({ reference_only: [], candidates: sample.slice(0, 2).map((candidate: { evidence: { excerpt: string }[] }) =>
      ({ ...candidate, evidence: candidate.evidence.map(entry => ({ ...entry, material: 2 })) })) });
  });
  const files = await Promise.all(["一", "二"].map(name => stageContextFile(dir, id, name + ".md", Buffer.from(MAIL + name.repeat(22_000)))));
  selectContextSources(dir, id, { sources: [{ kind: "files", selected: true, files: files.map(file => ({ path: file.path, staged: file.staged })) }] });
  startContextJourney(dir, id, ports);
  const ready = await waitContextJourney(dir, id);
  assert.equal(ready.drafts?.status, "ready", ready.drafts?.error ?? "");
  const candidates = ready.drafts!.batches[0]!.snapshot!.candidates;
  assert.equal(candidates.length, 81);
  assert.deepEqual(candidates.slice(79).map(c => c.title), ["发送新版方案", "等待小李确认预算"]);
  const adopted = await adoptContextJourney(dir, id, { title: "分次采用", body: ready.summary!.body, keep: candidates.map(c => c.candidate_id) }, ports);
  assert.equal(adopted.phase, "complete", adopted.error ?? "");
  await adoptContextJourney(dir, id, { title: "重试" }, ports);
  const reopened = openTodoStore(dir, undefined, adopted.project_id);
  try {
    const items = reopened.list({ actor: "user", actorId: "web-user" });
    assert.equal(items.length, 81);
    const target = items.find(item => item.title === "等待小李确认预算")!;
    assert.deepEqual(items.find(item => item.title === "发送新版方案")!.links.map(link => [link.relation, link.subject.id]), [["blocked_by", target.id]]);
  } finally { reopened.close(); }
});
