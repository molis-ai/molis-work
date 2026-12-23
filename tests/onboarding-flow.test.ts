import assert from "node:assert/strict";
import test from "node:test";
import type { ArrangementProposal } from "@molis-ai/molis-work-contracts/services/arrangement";
import { createFlow } from "../apps/workbench/src/browser/onboarding/flow.js";
import { planView, type PlanHost } from "../apps/workbench/src/browser/onboarding/plan.js";
import { createSelection } from "../apps/workbench/src/browser/onboarding/selection.js";
import { Choices, createSaves, journeyRequests, Page, Progress, Selection, type Journey, type Talk } from "../apps/workbench/src/browser/onboarding/state.js";

// The course of a round between its steps, against a Host that answers as the real one does. What is drawn and pressed is in onboarding-journey.e2e.

const ASKS = "11111111-1111-4111-8111-111111111111", CODE = "22222222-2222-4222-8222-222222222222", CODING = "33333333-3333-4333-8333-333333333333", BOTH = "44444444-4444-4444-8444-444444444444";
const words = (literal: string) => ({ literal });
const pack = (plugin_id: string, rest: { plugins?: string[] } & Record<string, unknown>) => ({ source: { kind: "package", plugin_id, version: "1", digest: "d" }, title: words("一套"), work: words("做事"), first_task: words("先做这件"), part_ids: ["one"], plugins: [], ...rest });
const PACKS = [
  pack(ASKS, { place: "personal", ask: { prompt: words("盯哪个？"), options: [words("甲"), words("乙")], title: words("{answer}观察"), first_task: words("跟进{answer}") } }),
  pack(CODE, { plugins: [CODING] }),
  pack(BOTH, { plugins: [CODING], ask: { prompt: words("叫什么？"), options: [], title: words("{answer}网站"), first_task: words("做{answer}") } }),
];

function openRound(t: test.TestContext) {
  let host: Journey = { id: "round", phase: "selecting", sources: [], model: null, error: null, summary: null, project_id: "" }, talk: Talk | null = null, change = 0, due: (() => void) | undefined;
  const previews: { path: string; target: { kind: string } }[] = [], said: string[] = [];
  const answer = (path: string, body?: Record<string, unknown>): unknown => {
    if (path === "/api/onboarding/context") return { ai_available: true, folder_takers: [{ plugin_id: CODING, name: "Coding" }], resume: null };
    if (path.endsWith("/library")) return { packs: PACKS };
    if (path.endsWith("/selection")) { host = { ...host, sources: body!.sources as Journey["sources"], wish: body!.wish as string, pick: body!.pick as Journey["pick"], previewed: body!.previewed as boolean }; return host; }
    if (path.endsWith("/start")) return host = { ...host, phase: "arranging", drafts: { plugin_id: null, surface: null, status: "pending", batches: [], total: 0, error: null, timing: { ms: 0, calls: 0 } } };
    if (path.endsWith("/reopen")) return host = { ...host, phase: "selecting" };
    if (path.endsWith("/say")) {
      said.push(body!.text as string);
      const { pick: _dropped, ...rest } = host;
      talk = { work: { work_id: "work", state: "open" }, rounds: [...talk?.rounds ?? [], { run_id: "run-" + said.length, text: body!.text as string, phase: "completed", turns: [], awaiting_input: [] }] };
      return host = { ...rest, phase: "arranging", arrangement: { target: "new_project", proposal: null, ...host.arrangement, work_id: "work" } };
    }
    if (path.endsWith("/preview")) { previews.push({ path, target: body!.target as { kind: string } }); return { preview_id: "p", target: body!.target, source: body!.source, parts: (host.arrangement?.proposal?.plugins ?? []).map(id => ({ part_id: id, decision: "create", proposal: { kind: "plugin", plugin_uuid: id, name: words("插件") } })) }; }
    if (path.endsWith("/apply")) throw new Error("not now");
    if (path.includes("/draft?")) return { draft: { blueprint: { parts: [{ part_id: "one" }] } } };
    if (path.includes("/assistant/works/")) return talk;
    if (path.startsWith("/api/onboarding/context/round")) return host;
    throw new Error("unexpected " + path);
  };
  const listeners = () => {}, told = { text: (key: unknown) => typeof key === "string" ? key : "" };
  const globals = {
    document: { hidden: false, addEventListener: listeners }, window: { addEventListener: listeners, setTimeout: (next: () => void) => { due = next; return 0; } }, sessionStorage: { getItem: () => null, setItem: listeners, removeItem: listeners },
    location: { href: "http://local/onboarding?journey=round", search: "?journey=round", assign: listeners }, t: told, say: told, format: { list: (items: string[]) => items.join("、") },
    molisWorkRequest: async (path: string, { body }: { body?: Record<string, unknown> }) => structuredClone(answer(path, body)),
  };
  for (const [name, value] of Object.entries(globals)) {
    const had = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => { if (had) Object.defineProperty(globalThis, name, had); else Reflect.deleteProperty(globalThis, name); });
  }
  const nothing = async () => {};
  /** The page as it opens on this round, also again after a reload: only what the Host keeps is still there. */
  const open = () => {
    const selection = new Selection(), page = new Page(), choices = new Choices(), saves = createSaves(selection);
    const flow = createFlow({ selection, page, progress: new Progress(), choices, sources: createSelection(selection, false), saves, requests: journeyRequests(selection), render: () => {}, firstRun: false, installWords: async () => false,
    sessions: { refresh: nothing, allow: nothing }, directories: { refreshGrants: nothing } as unknown as Parameters<typeof createFlow>[0]["directories"],
    store: { restoreUploadFiles: nothing, clearJourneyUploads: nothing } as unknown as Parameters<typeof createFlow>[0]["store"] });
    return { flow, page, selection, choices };
  };
  const { flow, page, selection, choices } = open();
  return {
    flow, page, selection, choices, previews, said, open,
    /** Notes or a folder the person brought, already read by the Host. */
    bring(kind: "files" | "directory", path: string) {
      Object.assign(selection.source(kind)!, { selected: true, metadata: { files: [{ path, size: 1, modified_ms: 0, identity: path }], skipped: 0, truncated: false }, staged_digests: { [path]: "d" } });
    },
    /** A folder chosen from where the person is, as the page carries it out; without a path, one with nothing to read. */
    async folder(path?: string) {
      await flow.reopen();
      if (path) { this.bring("directory", path); await flow.toMaterials(); }
      else { page.folder = { state: "empty", kind: "directory", name: "空的" }; page.at = "materials"; }
    },
    /** The Assistant keeps a proposal and its round is over; the page reads it the way its own watch does. */
    async proposes(source: ArrangementProposal["source"] | { plugin_id: string }, { gaps = [], opens = [] }: { gaps?: string[]; opens?: string[] } = {}) {
      const plugins = PACKS.find(one => "plugin_id" in source && one.source.plugin_id === source.plugin_id)?.plugins ?? opens;
      const proposal = { source: "kind" in source ? source : { kind: "package", version: "1", digest: "d", ...source }, title: "它起的名字", first_task: "它说的第一件事", understanding: "", plugins, gaps, put_away: [], unknown_plugins: [] } as unknown as ArrangementProposal;
      host = { ...host, arrangement: { ...host.arrangement!, proposal, replaced: { change_id: "change-" + ++change } } };
      await this.read();
    },
    /** The read the page had put down for later, coming back now. */
    async read() { due?.(); for (let turn = 0; turn < 20; turn++) await new Promise(resolve => setImmediate(resolve)); },
    kept: () => host,
  };
}
const draft = (id: string) => ({ kind: "draft", draft_id: id, revision: 1 }) as ArrangementProposal["source"];

test("118-3 where a scene goes is its own say: the Assistant's next plan does not inherit it, and what the person pressed stays", async t => {
  const round = openRound(t), { flow, selection, previews } = round;
  await flow.load();
  selection.journey!.wish = "跟一个行业"; await flow.begin();
  await round.proposes({ plugin_id: ASKS });
  assert.deepEqual([flow.personal(), previews.at(-1)], [true, { path: "/projects/personal/api/blueprints/preview", target: { kind: "current_project" } }]);
  await flow.back(); selection.journey!.wish = "其实是办放映会"; await flow.begin();
  await round.proposes(draft("screening"));
  assert.deepEqual([flow.personal(), previews.at(-1)!.path, previews.at(-1)!.target.kind], [false, "/api/blueprints/preview", "new_project"]);
  await flow.where();
  await flow.back(); selection.journey!.wish = "放映会，再加一场"; await flow.begin();
  await round.proposes(draft("two-screenings"));
  assert.equal(flow.personal(), true, "pressed by the person, so it holds for the plan that corrects this one");
});

test("118-3 the same scene proposed again opens again, with what the person changed in the last one gone", async t => {
  const round = openRound(t), { flow, page, selection, choices } = round;
  await flow.load();
  selection.journey!.wish = "写代码"; await flow.begin();
  await round.proposes({ plugin_id: ASKS });
  assert.equal(page.at, "plan");
  choices.title = "改过的名字";
  await flow.back(); selection.journey!.wish = "写代码，不用推送"; await flow.begin();
  assert.equal(page.at, "talk");
  await round.proposes({ plugin_id: ASKS }, { gaps: ["没有连 GitHub"] });
  assert.deepEqual([page.at, flow.title()], ["plan", "它起的名字"]);
});

test("118-3 going back from a scene to one's own words leaves the scene behind, with materials read or not", async t => {
  const round = openRound(t), { flow, page, selection } = round;
  await flow.load();
  round.bring("files", "笔记.md");
  await flow.choosePack(ASKS); await flow.answer(); await flow.onward();
  assert.deepEqual([page.at, round.kept().phase, round.kept().pick?.plugin_id], ["plan", "arranging", ASKS]);
  await flow.back(); selection.journey!.wish = "帮我办一场放映会"; await flow.begin();
  assert.deepEqual([round.said, selection.journey!.pick, page.at], [["帮我办一场放映会"], undefined, "talk"]);
  await round.proposes(draft("screening"));
  assert.deepEqual([page.at, flow.title(), flow.personal()], ["plan", "它起的名字", false]);

  // Picked after that plan, then left for the same words again: they are said again, and the Host no longer holds the scene.
  await flow.back(); await flow.choosePack(ASKS); await flow.answer(); await flow.onward(); await flow.back(); await flow.begin();
  await round.read();
  assert.deepEqual([round.said.length, round.kept().pick, page.at, flow.title()], [2, undefined, "plan", "它起的名字"]);
});

test("118-3 a scene picked while an older plan is still being filled in asks its question all the same", async t => {
  const round = openRound(t), { flow, page, selection } = round;
  await flow.load();
  round.bring("files", "笔记.md"); selection.journey!.wish = "办放映会"; await flow.begin(); await flow.onward();
  await round.proposes(draft("screening"));
  await flow.back(); await flow.choosePack(ASKS);
  assert.deepEqual([page.at, flow.asking()?.questions.length], ["talk", 1]);
  await round.read();
  assert.deepEqual([page.at, flow.asking()?.questions.length], ["talk", 1], "a late read does not open the older plan over the question");
});

test("118-3 a scene that works in a code folder starts nothing without one, picked or proposed, and asks its own question before it goes on with one", async t => {
  const round = openRound(t), { flow, page, selection } = round;
  await flow.load();
  selection.journey!.wish = "写代码"; await flow.begin();
  await round.proposes({ plugin_id: CODE });
  assert.deepEqual([page.at, flow.noFolder(), flow.firstTask()], ["plan", true, ""]);

  await flow.back(); await flow.choosePack(CODE);
  assert.deepEqual([page.at, flow.asking()?.folder], ["talk", true]);
  round.bring("directory", "放映站/index.ts"); await flow.toMaterials();
  assert.equal(page.at, "materials");
  await flow.onward();
  assert.deepEqual([page.at, flow.noFolder(), flow.firstTask()], ["plan", false, "先做这件"]);

  await flow.back(); await flow.choosePack(ASKS); await flow.toMaterials();
  assert.deepEqual([page.at, flow.asking()?.questions.length], ["talk", 1], "a folder chosen before the answer does not stand for it");
  flow.replies.set(1, { indexes: new Set([2]), words: "" }); await flow.answer();
  assert.deepEqual([page.at, round.kept().pick?.answer], ["materials", { question: 1, indexes: [2] }]);
});

test("118-3 a folder chosen from the plan of a proposed scene comes back to that plan, as the person left it, and nothing is said for them", async t => {
  const round = openRound(t), { flow, page, selection, choices } = round;
  await flow.load();
  selection.journey!.wish = "写代码"; await flow.begin();
  await round.proposes({ plugin_id: CODE });
  choices.title = "我的站点"; choices.personal = true;
  await round.folder("放映站/index.ts");
  assert.equal(page.at, "materials");
  await flow.onward();
  assert.deepEqual([page.at, flow.title(), flow.personal(), flow.firstTask(), round.said], ["plan", "我的站点", true, "它说的第一件事", ["写代码"]]);
});

test("118-3 a plan of the Assistant's own choice asks for the code folder too, a reload included, keeps its first task meanwhile, and does not ask once that plugin is left out", async t => {
  const round = openRound(t), { flow, page, selection, choices } = round, TODO = "55555555-5555-4555-8555-555555555555";
  await flow.load();
  selection.journey!.wish = "写个小工具，别放 Git"; await flow.begin();
  await round.proposes(draft("tool"), { opens: [TODO] });
  assert.deepEqual([page.at, flow.noFolder(), flow.firstTask()], ["plan", false, "它说的第一件事"], "nothing in it works in a folder");
  await round.proposes(draft("tool"), { opens: [CODING, TODO] }); await flow.openPlan();
  assert.deepEqual([page.at, flow.noFolder(), flow.firstTask()], ["plan", true, "它说的第一件事"], "whoever has no code yet starts all the same");
  choices.left.add(CODING);
  assert.deepEqual([flow.noFolder(), flow.firstTask()], [false, "它说的第一件事"]);
  choices.left.delete(CODING);

  await round.folder("小工具/index.ts");
  const again = round.open(); await again.flow.load();
  assert.equal(again.page.at, "materials");
  await again.flow.onward();
  assert.deepEqual([again.page.at, again.flow.noFolder(), again.flow.firstTask(), round.said], ["plan", false, "它说的第一件事", ["写个小工具，别放 Git"]]);
});

test("118-3 a folder with nothing to read is left behind and the scene goes on, picked or proposed, with what was answered", async t => {
  const round = openRound(t), { flow, page, selection } = round;
  await flow.load();
  selection.journey!.wish = "写代码"; await flow.begin();
  await round.proposes({ plugin_id: CODE });
  await round.folder();
  assert.equal(flow.planAhead(), true);
  await flow.withoutFolder();
  assert.deepEqual([page.at, flow.noFolder(), flow.title(), round.said], ["plan", true, "它起的名字", ["写代码"]]);
  // Back at the first step with nothing changed, the same plan opens and nothing is said again.
  await flow.back(); await flow.begin();
  assert.deepEqual([page.at, round.said], ["plan", ["写代码"]]);

  await flow.back(); await flow.choosePack(BOTH);
  await round.folder(); await flow.withoutFolder();
  assert.deepEqual([page.at, flow.asking()?.questions.length], ["talk", 1], "a question still open is asked again");
  flow.replies.set(1, { indexes: new Set(), words: "放映站" });
  await round.folder(); await flow.withoutFolder();
  assert.deepEqual([page.at, flow.title()], ["plan", "放映站网站"]);
});

test("118-3 a plan that could not be carried out leaves where the next one goes to the next one", async t => {
  const round = openRound(t), { flow, selection } = round;
  await flow.load();
  selection.journey!.wish = "跟一个行业"; await flow.begin();
  await round.proposes({ plugin_id: ASKS });
  await assert.rejects(flow.adopt(), /not now/);
  await flow.back(); selection.journey!.wish = "其实是办放映会"; await flow.begin();
  await round.proposes(draft("screening"));
  assert.equal(flow.personal(), false);
});

test("118-3 a reload while a proposed scene is given its folder goes on with that plan, with the folder or without", async t => {
  const round = openRound(t), { flow, selection } = round;
  await flow.load();
  selection.journey!.wish = "写代码"; await flow.begin();
  await round.proposes({ plugin_id: CODE });
  await round.folder("放映站/index.ts");
  const again = round.open(); await again.flow.load();
  assert.equal(again.page.at, "materials");
  await again.flow.onward();
  assert.deepEqual([again.page.at, again.flow.noFolder(), round.said], ["plan", false, ["写代码"]]);

  await again.flow.reopen(); again.selection.source("directory")!.selected = false; await again.flow.withoutFolder();
  const later = round.open(); await later.flow.load();
  assert.deepEqual([later.page.at, later.flow.noFolder(), later.flow.title(), round.said], ["plan", true, "它起的名字", ["写代码"]]);
  // Gone back and started again with the same words, it is that plan again, a reload after it included.
  await later.flow.back(); await later.flow.begin();
  const same = round.open(); await same.flow.load();
  assert.deepEqual([same.page.at, round.said], ["plan", ["写代码"]]);
  // Back among the first choices, that is where a reload stays, a scene looked at on the way included.
  await later.flow.back();
  const back = round.open(); await back.flow.load();
  assert.equal(back.page.at, "ask");
  await back.flow.choosePack(ASKS); await back.flow.back();
  const still = round.open(); await still.flow.load();
  assert.equal(still.page.at, "ask");
});

/** The plan as the page draws it, in the keys of its words. */
const drawnPlan = ({ selection, page, choices }: Pick<ReturnType<typeof openRound>, "selection" | "page" | "choices">, parts: object[], state: "idle" | "done", steps: [string, object][], rest: object = {}) => planView({ selection, page, choices,
  words: (ref: { literal: string }) => ref.literal, packs: () => [], space: () => null, talk: () => null, replies: new Map(), asking: () => undefined, waiting: () => false,
  preview: () => ({ preview_id: "p", target: { kind: "current_project" }, parts }), adopting: () => ({ state, steps: new Map(state === "done" ? steps : []) }),
  firstTask: () => "", title: () => "", noFolder: () => false, waitsForFolder: () => false, personal: () => false, planAhead: () => false, ...rest } as unknown as PlanHost).left;

test("118-3 a code folder is asked for only while the plan can still be changed", t => {
  const round = openRound(t), PLAN = "workbench.arrange.plan.";
  round.selection.journey = { id: "round", phase: "arranging", sources: [], model: null, error: null, summary: null, project_id: "" };
  for (const [scene, asks] of [[true, "first-folder"], [false, "code-folder"]] as const) {
    const drawn = (state: "idle" | "done") => { const left = drawnPlan(round, [{ part_id: "coding", decision: "create", proposal: { kind: "plugin", plugin_uuid: CODING, name: words("写代码") } }], state, [["coding", { state: "applied" }]], { noFolder: () => true, waitsForFolder: () => scene });
      return ["first-folder", "code-folder", "first"].filter(key => new RegExp(`${PLAN}${key}(?![\\w-])`, "u").test(left)); };
    assert.deepEqual([drawn("idle"), drawn("done")], [scene ? [asks] : [asks, "first"], scene ? [] : ["first"]]);
  }
});

test("118-3 an account still to be connected is said as that: never set up, never failed, for a new space and for one being tidied", t => {
  const { selection, page, choices } = openRound(t), name = "代码托管账号";
  selection.journey = { id: "round", phase: "arranging", sources: [], model: null, error: null, summary: null, project_id: "", existing: true };
  const drawn = (tidy: boolean, state: "idle" | "done", decision: "needs_connection" | "reuse" = "needs_connection", step = decision === "reuse" ? "applied" : "needs_connection") => {
    page.tidy = tidy;
    const left = drawnPlan({ selection, page, choices }, [
      { part_id: "todo", decision: "create", proposal: { kind: "plugin", plugin_uuid: "t", name: words("待办") } },
      { part_id: "source-control", decision, proposal: { kind: "connection", category: "source-control", purpose: words(name) } }], state, [["todo", { state: "applied" }], ["source-control", { state: step }]]);
    return ["workbench.arrange.plan.connection", "source-control", "workbench.arrange.adopt.accounts", "workbench.arrange.adopt.mostly", "workbench.arrange.adopt.tidied-mostly"].filter(word => left.includes(word));
  };
  for (const tidy of [false, true]) for (const state of ["idle", "done"] as const) assert.deepEqual(drawn(tidy, state), ["workbench.arrange.plan.connection"], `${tidy} ${state}`);
  assert.deepEqual([drawn(false, "idle", "reuse"), drawn(false, "done", "reuse")], [[], ["workbench.arrange.adopt.accounts"]], "one that is connected needs no word, and is ticked");
  assert.deepEqual(drawn(false, "done", "reuse", "needs_connection"), ["workbench.arrange.plan.connection"], "one lost on the way is said too");
});
