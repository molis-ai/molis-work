import assert from "node:assert/strict";
import test from "node:test";
import type { ArrangementProposal } from "@molis-ai/molis-work-contracts/services/arrangement";
import { keepFirstTask, readFirstTask } from "../apps/workbench/src/browser/first-task.js";
import { createFlow } from "../apps/workbench/src/browser/onboarding/flow.js";
import { folderTaker, planView, type PlanHost } from "../apps/workbench/src/browser/onboarding/plan.js";
import { createSelection } from "../apps/workbench/src/browser/onboarding/selection.js";
import { Choices, createSaves, journeyRequests, Page, Progress, Selection, type Journey, type Space, type Talk } from "../apps/workbench/src/browser/onboarding/state.js";

// The course of a round between its steps, against a Host that answers as the real one does. What is drawn and pressed is in onboarding-journey.e2e.

const ASKS = "11111111-1111-4111-8111-111111111111", CODE = "22222222-2222-4222-8222-222222222222", CODING = "33333333-3333-4333-8333-333333333333", BOTH = "44444444-4444-4444-8444-444444444444";
const TODO = "55555555-5555-4555-8555-555555555555";
const words = (literal: string) => ({ literal });
const TOPIC = "66666666-6666-4666-8666-666666666666";
const pack = (plugin_id: string, rest: { plugins?: string[] } & Record<string, unknown>) => ({ source: { kind: "package", plugin_id, version: "1", digest: "d" }, title: words("一套"), work: words("做事"), first_task: words("先做这件"), part_ids: ["one"], plugins: [], ...rest });
const PACKS = [
  pack(TOPIC, { ask: { prompt: words("行业？"), options: [words("交通")], title: words("{answer}观察"), first_task: words("跟进{answer}") }, first_task: undefined }),
  pack(ASKS, { place: "personal", ask: { prompt: words("盯哪个？"), options: [words("甲"), words("乙")], title: words("{answer}观察"), first_task: words("跟进{answer}") } }),
  pack(CODE, { plugins: [CODING] }),
  pack(BOTH, { plugins: [CODING], ask: { prompt: words("叫什么？"), options: [], title: words("{answer}网站"), first_task: words("做{answer}") } }),
];

type Message = { text: string; request_id: string; purpose?: boolean };
function openRound(t: test.TestContext, { named = "", send, space, reserved, apply }: {
  apply?: (body: Record<string, unknown>) => unknown;
  named?: string; space?: () => Promise<Space>; reserved?: boolean;
  send?: (message: Message, accept: () => Journey) => Journey | Promise<Journey>;
} = {}) {
  let host: Journey = { id: "round", phase: "selecting", sources: [], model: null, error: null, summary: null, project_id: space ? "project" : "", existing: !!space }, talk: Talk | null = null, change = 0, picked = "", due: (() => void) | undefined;
  const previews: { path: string; target: { kind: string } }[] = [], said: string[] = [];
  const routes: string[] = [];
  let rejectPreview = false;
  const selections: boolean[] = [], applied: Record<string, unknown>[] = [], saved = new Map<string, string>();
  let missed = "";
  const project = space ? "?project=project" : "";
  const answer = (path: string, body?: Record<string, unknown>): unknown => {
    if (path === missed) throw new Error("Could not read the result");
    if (path === "/api/onboarding/context" + project) return { ai_available: true, folder_takers: [{ plugin_id: CODING, name: "Coding" }], resume: null };
    if (path === "/api/onboarding/context/round/space?project=project" && space) return space();
    if (path.endsWith("/library")) return { packs: PACKS };
    if (path.endsWith("/selection")) { host = { ...host, sources: body!.sources as Journey["sources"], wish: body!.wish as string, pick: body!.pick as Journey["pick"], previewed: body!.previewed as boolean }; selections.push(host.previewed!); return host; }
    if (path.endsWith("/start")) return host = { ...host, phase: "arranging", drafts: { plugin_id: null, surface: null, status: "pending", batches: [], total: 0, error: null, timing: { ms: 0, calls: 0 } } };
    if (path.endsWith("/folder")) { if (picked) host = { ...host, code_folder: picked }; return { code_folder: picked || null }; }
    if (path.endsWith("/reopen")) return host = { ...host, phase: "selecting" };
    if (path === "/api/onboarding/context/round/say") {
      const message = body as Message;
      const accept = () => {
        said.push(message.text);
        const { pick: _dropped, ...rest } = host;
        talk = { work: { work_id: "work", state: "open" }, rounds: [...talk?.rounds ?? [], { run_id: "run-" + said.length, text: message.text, phase: "completed", turns: [], awaiting_input: [] }] };
        const wish = message.purpose ? message.text.trim() : host.wish;
        const arrangement: NonNullable<Journey["arrangement"]> = { target: space ? "project" : "new_project", proposal: null, ...host.arrangement, work_id: "work" };
        if (wish !== arrangement.wish) arrangement.proposal = null;
        return host = { ...rest, wish, phase: "arranging", arrangement };
      };
      return send ? send(message, accept) : accept();
    }
    if (path.endsWith("/preview") && rejectPreview) { rejectPreview = false; throw new Error("preview unavailable"); }
    if (path.endsWith("/preview")) { previews.push({ path, target: body!.target as { kind: string } }); return { preview_id: "p", target: body!.target, source: body!.source, parts: (PACKS.find(one => one.source.plugin_id === (body!.source as { plugin_id?: string }).plugin_id)?.plugins ?? host.arrangement?.proposal?.plugins ?? []).map(id => ({ part_id: id, decision: "create", proposal: { kind: "plugin", plugin_uuid: id, name: words("插件") } })) }; }
    if (apply && path === "/projects/made/api/blueprints/apply") return { target: { kind: "project", project_id: "made" }, adoption_id: "a", steps: [] };
    if (apply && path.endsWith("/adopt")) return host = { ...host, phase: "complete", project_id: "made" };
    if (path.endsWith("/apply")) { applied.push(body!); if (apply) return apply(body!); throw Object.assign(new Error("not now"), { status: reserved === undefined ? undefined : 409 }); }
    if (path === "/api/blueprints/library?preview=p") return { adoptions: reserved ? [{ project_id: "screening" }] : [] };
    if (path.includes("/draft?")) return { draft: { blueprint: { parts: [{ part_id: "one" }] } } };
    if (path === (space ? "/projects/project/api/assistant/works/work" : "/api/assistant/works/work")) return talk;
    if (path === "/api/onboarding/context/round" + project) return host;
    throw new Error("unexpected " + path);
  };
  const listeners = () => {}, told = { text: (key: unknown) => typeof key === "string" ? key : "" };
  const globals = {
    document: { hidden: false, addEventListener: listeners, querySelector: () => null }, window: { addEventListener: listeners, setTimeout: (next: () => void) => { due = next; return 0; } }, sessionStorage: { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value), removeItem: (key: string) => saved.delete(key) },
    location: { href: "http://local/onboarding?journey=round", search: "?journey=round" + (space ? "&project=project&tidy" : named && "&name=" + encodeURIComponent(named)), assign: (path: string) => routes.push(path) }, t: told, say: told, format: { list: (items: string[]) => items.join("、") },
    molisWorkRequest: Object.assign(async (path: string, { body }: { body?: Record<string, unknown> }) => structuredClone(await answer(path, body)), { text: (error: Error) => error.message }),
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
    async function start(wish: string) {
      await flow.load();
      selection.journey!.wish = wish;
      await flow.begin();
    }
    return { flow, page, selection, choices, start };
  };
  const opened = open(), { flow, selection, page } = opened;
  return {
    ...opened, previews, selections, applied, said, open, opened: routes,
    refuseNextPreview() { rejectPreview = true; },
    miss(path: string) { missed = path; },
    /** Notes or a folder the person brought, already read by the Host. */
    bring(kind: "files" | "directory", path: string) {
      Object.assign(selection.source(kind)!, { selected: true, metadata: { files: [{ path, size: 1, modified_ms: 0, identity: path }], skipped: 0, truncated: false }, staged_digests: { [path]: "d" } });
    },
    /** A folder the person brought that gives nothing: it is empty, or this computer does not let it be read. */
    dead(state: "empty" | "closed") {
      Object.assign(selection.source("directory")!, state === "closed" ? { selected: true, error: "no" } : { selected: true, metadata: { files: [], skipped: 0, truncated: false } });
      page.folder = { state, kind: "directory", name: "空的" }; page.at = "materials";
    },
    /** The folder for the code, from the system's own window; without a path the person closes it. */
    async folder(path = "") { picked = path; await flow.chooseFolder(); },
    /** The Assistant keeps a proposal and its round is over; the page reads it the way its own watch does. */
    async proposes(source: ArrangementProposal["source"] | { plugin_id: string }, { gaps = [], opens = [] }: { gaps?: string[]; opens?: string[] } = {}) {
      const plugins = PACKS.find(one => "plugin_id" in source && one.source.plugin_id === source.plugin_id)?.plugins ?? opens;
      const proposal = { source: "kind" in source ? source : { kind: "package", version: "1", digest: "d", ...source }, title: "它起的名字", first_task: "它说的第一件事", understanding: "", plugins, gaps, put_away: [], unknown_plugins: [] } as unknown as ArrangementProposal;
      host = { ...host, arrangement: { ...host.arrangement!, wish: host.wish, proposal, replaced: { change_id: "change-" + ++change } } };
      await this.read();
    },
    /** The read the page had put down for later, coming back now. */
    async read(fail = "") {
      missed = fail; due?.();
      for (let turn = 0; turn < 20; turn++) await new Promise(resolve => setImmediate(resolve));
      missed = "";
    },
    kept: () => host,
  };
}
const draft = (id: string) => ({ kind: "draft", draft_id: id, revision: 1 }) as ArrangementProposal["source"];

for (const resume of ["retry", "reload"]) test(`ONB-28 ${resume} after a lost creation reply finishes the original project`, async t => {
  const round = openRound(t, { named: "春季  计划", apply: () => {
    if (round.applied.length === 1) throw new TypeError("lost reply");
    return { target: { kind: "project", project_id: "made" }, adoption_id: "a", steps: [] };
  } });
  const { flow, previews, applied: requests } = round;
  await flow.load(); await flow.choosePack(CODE);
  await assert.rejects(flow.adopt(), /lost reply/);
  assert.equal(previews.length, 1);
  const plan = planView({ ...flow, selection: round.selection, page: round.page, choices: round.choices } as unknown as PlanHost);
  assert.equal(flow.adopting().state, "unconfirmed");
  assert.ok(plan.left.includes("workbench.arrange.adopt.unconfirmed"));
  assert.match(plan.actions ?? "", /data-action="adopt"/);
  assert.doesNotMatch(plan.left, /data-state="failed"/);
  const continued = resume === "reload" ? round.open().flow : flow;
  if (resume === "reload") { await continued.load(); await round.read(); }
  else await continued.adopt();
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], requests[0]);
  assert.deepEqual(requests[1]!.part_ids, [CODING]);
  assert.equal(continued.adopting().state, "done");
  continued.land();
  assert.deepEqual(round.opened, ["/projects/made/"]);
});

test("ONB-45 skipping an unconfirmed creation opens the workbench without starting a blank project", async t => {
  const { flow, opened } = openRound(t);
  await flow.load(); await flow.choosePack(CODE);
  await assert.rejects(flow.adopt(), /not now/);
  await flow.skipAction().run();
  assert.deepEqual(opened, ["/projects/personal/"]);
});

test("ONB-50 changing where to apply a setup requires a new preview, even when the first read fails", async t => {
  const round = openRound(t), { flow, selection, page, choices } = round;
  const view = () => planView({ ...flow, selection, page, choices } as unknown as PlanHost);
  await flow.load();
  await flow.choosePack(CODE);
  assert.equal(flow.preview()?.target.kind, "new_project");
  choices.title = "我的  项目";
  choices.firstTask = "检查 A+B";
  for (const personal of [true, false]) {
    round.refuseNextPreview();
    await flow.where();
    assert.equal(flow.personal(), personal);
    assert.equal(round.kept().pick?.personal, personal);
    assert.doesNotMatch(view().actions ?? "", /data-action="adopt"/u);
    assert.match(view().actions ?? "", /data-action="plan-again"/u);
    assert.equal(flow.preview(), null);
    await flow.showPlan();
    assert.equal(round.previews.at(-1)?.path, personal ? "/projects/personal/api/blueprints/preview" : "/api/blueprints/preview");
    assert.equal(flow.preview()?.target.kind, personal ? "current_project" : "new_project");
    assert.equal(flow.title(), "我的  项目");
    assert.equal(flow.firstTask(), "检查 A+B");
    assert.match(view().actions ?? "", /data-action="adopt"/u);
    assert.equal(flow.adopting().state, "idle");
  }
});

test("returning from mail sign-in reads the new account without having to save the sources again", async t => {
  const round = openRound(t), kept = round.kept();
  kept.oauth_status = "pending";
  kept.sources = [{ kind: "mail", service_id: "gmail", selected: true, days: 30 }];
  await round.flow.load();
  kept.oauth_status = "connected";
  kept.sources[0]!.connection_id = "office";
  await round.read("/api/onboarding/context/round/selection");
  assert.equal(round.page.error, "");
  assert.deepEqual(round.selection.picked().map(source => source.connection_id), ["office"]);
});

test("Retry keeps the message, while deliberately repeating the same words starts a new turn", async t => {
  const sent: Message[] = [], text = "先看  入场安排\n别发公告";
  let refuse = false;
  const round = openRound(t, { send(message, accept) {
    sent.push(structuredClone(message));
    if (sent.length === 1) { accept(); throw new Error("Reply lost"); }
    if (refuse) { refuse = false; throw new Error("Not sent"); }
    return message.request_id === sent[0]!.request_id ? round.kept() : accept();
  } });
  const { flow, selection, page, said } = round;
  await round.start(text);
  assert.ok(page.error);
  await flow.again(); await round.read();
  assert.ok(sent[0]?.request_id);
  assert.deepEqual(sent[1], sent[0]);
  assert.deepEqual([page.error, flow.waiting(), flow.talk()?.rounds.length], ["", false, 1]);
  await flow.tell(text); await round.read();
  assert.notEqual(sent[2]?.request_id, sent[0]!.request_id);
  assert.deepEqual(said, [text, text]);

  refuse = true;
  await flow.tell("换地点");
  assert.ok(page.error);
  await flow.again(); await round.read();
  assert.deepEqual(sent[4], sent[3]);
  assert.deepEqual([page.error, said], ["", [text, text, "换地点"]]);
  refuse = true;
  await flow.tell("暂缓");
  selection.journey!.arrangement!.work_id = "another";
  await flow.again();
  assert.equal(sent.length, 6, "a retry cannot go to another conversation");
  assert.deepEqual(said, [text, text, "换地点"]);
});

for (const first of [true, false]) test("Retry only reads an accepted " + (first ? "first message" : "follow-up"), async t => {
  const round = openRound(t), { flow, page } = round;
  await round.start("筹备放映会");
  if (!first) { await round.read(); await flow.tell("换地点"); }
  await round.read(first ? "/api/onboarding/context/round" : "/api/assistant/works/work");
  assert.ok(page.error);
  page.error = ""; // The click handler clears it before calling again().
  await flow.again();
  const expected = first ? ["筹备放映会"] : ["筹备放映会", "换地点"];
  assert.deepEqual(round.said, expected);
  assert.deepEqual(flow.talk()?.rounds.map(turn => turn.text), expected);
  assert.equal(flow.waiting(), false);
});

test("a late project read can be retried without failing the conversation", async t => {
  const pending = Promise.withResolvers<Space>();
  const space = { title: "放映会", plugins: [], roles: ["编辑"] };
  let reads = 0;
  const round = openRound(t, { space: async () => ++reads === 1 ? pending.promise : space }), { flow, page } = round;
  await round.start("整理项目");
  pending.reject(new Error("Project unavailable"));
  await round.read();
  assert.equal(page.error, "");
  assert.ok(page.spaceError);
  await flow.back();
  await flow.readSpace();
  assert.deepEqual([flow.space(), page.spaceError, round.said], [space, "", ["整理项目"]]);
});

for (const target of ["id", "project_id"] as const) test("a late reply cannot replace a new selection after changing " + target, async t => {
  const reply = Promise.withResolvers<Journey>();
  const round = openRound(t, { send: () => reply.promise });
  await round.flow.load();
  const previous = round.selection.journey!, next = { ...previous, [target]: "other", wish: "开读书会" };
  const pending = round.flow.tell("办放映会");
  round.selection.journey = next;
  reply.resolve(previous);
  await pending;
  assert.deepEqual(round.selection.journey, next);
});

test("118-3 where a scene goes is its own say: the Assistant's next plan does not inherit it, and what the person pressed stays", async t => {
  const round = openRound(t), { flow, selection, previews } = round;
  await round.start("跟一个行业");
  await round.proposes({ plugin_id: ASKS });
  assert.deepEqual([flow.personal(), previews.at(-1)], [true, { path: "/projects/personal/api/blueprints/preview", target: { kind: "current_project" } }]);
  await flow.back(); selection.journey!.wish = "其实是办放映会"; await flow.begin();
  await round.proposes(draft("screening"));
  assert.deepEqual([flow.personal(), previews.at(-1)!.path, previews.at(-1)!.target.kind], [false, "/api/blueprints/preview", "new_project"]);
  round.miss("/projects/personal/api/blueprints/preview");
  await flow.where();
  assert.equal(flow.preview(), null, "the previous project's plan cannot be accepted for the personal space");
  round.miss("");
  await flow.showPlan();
  assert.equal(flow.preview()?.target.kind, "current_project");
  await flow.back(); selection.journey!.wish = "放映会，再加一场"; await flow.begin();
  await round.proposes(draft("two-screenings"));
  assert.equal(flow.personal(), true, "pressed by the person, so it holds for the plan that corrects this one");
});

test("118-3 the same scene proposed again opens again, with what the person changed in the last one gone", async t => {
  const round = openRound(t), { flow, page, selection, choices } = round;
  await round.start("写代码");
  await round.proposes({ plugin_id: ASKS });
  assert.equal(page.at, "plan");
  choices.title = "改过的名字";
  await flow.back(); selection.journey!.wish = "写代码，不用推送"; await flow.begin();
  assert.equal(page.at, "talk");
  await round.proposes({ plugin_id: ASKS }, { gaps: ["没有连 GitHub"] });
  assert.deepEqual([page.at, flow.title()], ["plan", "它起的名字"]);
  await flow.tell("给同事看"); await round.proposes({ plugin_id: ASKS });
  const again = round.open(); await again.flow.load(); await again.flow.back();
  assert.equal(again.selection.journey!.wish, "写代码，不用推送");
  await again.flow.begin();
  assert.equal(again.page.at, "plan", "a follow-up keeps the purpose");
  await again.flow.back(); again.selection.journey!.wish = "写代码"; await again.flow.begin();
  assert.deepEqual([again.page.at, round.said], ["talk", ["写代码", "写代码，不用推送", "给同事看", "写代码"]]);
  const pending = round.open(); await pending.flow.load();
  assert.equal(pending.page.at, "talk", "a reply without a new proposal must not reopen the previous one");
  await pending.flow.back(); pending.selection.journey!.wish = "写代码，不用推送"; await pending.flow.begin();
  assert.equal(round.said.at(-1), "写代码，不用推送");
});

test("118-3 the current purpose goes with the materials", async t => {
  const round = openRound(t), { flow, selection } = round;
  await round.start("办放映会"); await round.proposes(draft("screening"));
  await flow.back(); selection.journey!.wish = "写代码"; await flow.begin(); await round.read();
  await flow.back(); await flow.reopen(); round.bring("files", "笔记.md");
  selection.journey!.wish = "办放映会"; await flow.begin(); await flow.onward();
  assert.deepEqual(round.said, ["办放映会", "写代码", "办放映会"]);
});

test("118-3 going back from a scene to one's own words leaves the scene behind, with materials read or not", async t => {
  const round = openRound(t), { flow, page, selection } = round;
  await flow.load();
  round.bring("files", "笔记.md");
  await flow.choosePack(ASKS); await flow.answer();
  assert.deepEqual(round.selections, [false, true], "one save for the scene, one for the answer with its materials");
  await flow.onward();
  assert.deepEqual([page.at, round.kept().phase, round.kept().pick?.scene_id], ["plan", "arranging", ASKS]);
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
  round.bring("files", "笔记.md"); selection.journey!.wish = "办放映会"; await flow.begin();
  assert.deepEqual([round.selections, round.kept().wish], [[true], "办放映会"]);
  await flow.onward();
  await round.proposes(draft("screening"));
  await flow.back(); await flow.choosePack(ASKS);
  assert.deepEqual([page.at, flow.asking()?.questions.length], ["talk", 1]);
  await round.read();
  assert.deepEqual([page.at, flow.asking()?.questions.length], ["talk", 1], "a late read does not open the older plan over the question");
});

/** What the plan says of where the code goes: in the default folder, or in one it names, and who takes that one. */
const codeGoes = ({ flow, selection, page, choices }: Pick<ReturnType<typeof openRound>, "flow" | "selection" | "page" | "choices">) => {
  const host = { ...flow, selection, page, choices } as unknown as PlanHost, left = planView(host).left, says = (key: string) => new RegExp(`workbench\\.arrange\\.plan\\.${key}(?![\\w-])`, "u").test(left);
  return { usual: says("code-folder"), named: says("folder"), taker: folderTaker(host) };
};
const USUAL = { usual: true, named: false, taker: "" }, HANDED = { usual: false, named: true, taker: CODING };

test("118-3 the code of a scene goes in the default folder unless the person chooses one, picked or proposed, with its first task either way", async t => {
  const round = openRound(t), { flow, page, choices } = round;
  await round.start("写代码");
  await round.proposes({ plugin_id: CODE });
  choices.title = "我的站点";
  assert.deepEqual([page.at, codeGoes(round), flow.firstTask()], ["plan", USUAL, "它说的第一件事"]);
  await round.folder();
  assert.deepEqual([page.at, codeGoes(round)], ["plan", USUAL], "a closed window changes nothing");
  await round.folder("/code/放映站");
  assert.deepEqual([page.at, codeGoes(round), flow.title(), flow.firstTask(), round.said], ["plan", HANDED, "我的站点", "它说的第一件事", ["写代码"]]);
  const again = round.open(); await again.flow.load();
  assert.deepEqual([again.page.at, codeGoes(again)], ["plan", HANDED], "a reload keeps the folder");

  await flow.back(); await flow.choosePack(CODE);
  assert.deepEqual([page.at, flow.asking(), codeGoes(round), flow.firstTask()], ["plan", undefined, HANDED, "先做这件"], "nothing is asked first");
});

test("118-3 a folder brought as material is not where the code goes, and the plan says so", async t => {
  const round = openRound(t), { flow, page } = round;
  await flow.load();
  round.bring("directory", "放映站/index.html");
  await flow.choosePack(CODE);
  assert.deepEqual([round.selections, round.kept().pick?.scene_id], [[true], CODE]);
  await flow.onward();
  assert.deepEqual([page.at, codeGoes(round)], ["plan", USUAL]);
});

test("118-3 a plugin taken out of the plan takes no folder, and the plan has no word of one", async t => {
  const round = openRound(t), { flow, page, choices } = round;
  await round.start("写个小工具，别放 Git");
  await round.proposes(draft("tool"), { opens: [TODO] });
  assert.deepEqual([page.at, codeGoes(round).usual, flow.firstTask()], ["plan", false, "它说的第一件事"], "nothing in it works in a folder");
  await round.proposes(draft("tool"), { opens: [CODING, TODO] }); await flow.openPlan();
  assert.deepEqual([page.at, codeGoes(round)], ["plan", USUAL]);
  await round.folder("/code/小工具");
  assert.deepEqual(codeGoes(round), HANDED);
  choices.left.add(CODING);
  assert.deepEqual(codeGoes(round), { usual: false, named: false, taker: "" });
  choices.take = CODING;
  assert.equal(codeGoes(round).taker, "", "also when the person had handed it over themselves before");

  // Handed over by hand, then kept from the plugin, then the same folder chosen again: chosen is handed over.
  choices.left.clear(); choices.take = "";
  assert.deepEqual(codeGoes(round), { usual: true, named: true, taker: "" });
  await round.folder("/code/小工具");
  assert.deepEqual(codeGoes(round), HANDED);
  // Another plan starts from what it says itself, and this one opens nothing that works in a folder.
  choices.take = CODING;
  await flow.back(); await flow.choosePack(ASKS); await flow.answer();
  assert.deepEqual([page.at, codeGoes(round)], ["plan", { usual: false, named: false, taker: "" }]);
});

test("118-3 a scene the person picked speaks for itself: what the Assistant said of its own plan is not in it", async t => {
  const round = openRound(t), { flow, page, selection, choices } = round, gaps = () => planView({ ...flow, selection, page, choices } as unknown as PlanHost).left.includes("自动售票做不了");
  await round.start("办放映会");
  await round.proposes(draft("screening"), { gaps: ["自动售票做不了"] });
  assert.equal(gaps(), true);
  await flow.back(); await flow.choosePack(CODE);
  assert.deepEqual([page.at, gaps()], ["plan", false]);
});

test("118-3 leaving the topic open keeps the message empty after a reload and when the project opens", async t => {
  const round = openRound(t, { apply: () => ({ target: { kind: "project", project_id: "made" }, adoption_id: "a", steps: [] }) });
  const { flow } = round;
  await flow.load(); await flow.choosePack(TOPIC);
  flow.replies.set(1, { indexes: new Set([1]), words: "" });
  await flow.answer();
  assert.deepEqual([flow.title(), flow.firstTask()], ["交通观察", "跟进交通"]);
  await flow.back(); await flow.choosePack(TOPIC);
  flow.replies.set(1, { indexes: new Set(), words: "材料 $&  与设备" });
  await flow.answer();
  assert.equal(flow.firstTask(), "跟进材料 $&  与设备");
  await flow.back(); await flow.choosePack(TOPIC); await flow.answer();
  assert.deepEqual([flow.title(), flow.firstTask()], ["一套", ""]);
  const next = round.open().flow;
  await next.load();
  assert.equal(next.firstTask(), "");
  keepFirstTask("made", "earlier example");
  await next.adopt();
  assert.equal(next.adopting().state, "done");
  next.land();
  assert.deepEqual([round.opened, readFirstTask("made"), round.said], [["/projects/made/"], null, []]);
});

test("118-3 a new project the person named is made, also by a scene that usually goes in the personal space", async t => {
  const { flow, previews } = openRound(t, { named: "半导体周报" });
  await flow.load();
  await flow.choosePack(ASKS); await flow.answer();
  assert.deepEqual([flow.personal(), flow.title(), previews.at(-1)!.target], [false, "半导体周报", { kind: "new_project", display_name: "半导体周报" }]);
});

test("118-3 a folder that gives nothing is left behind and the scene goes on, with what was answered", async t => {
  const round = openRound(t), { flow, page, selection } = round;
  await flow.load();
  for (const state of ["empty", "closed"] as const) {
    await flow.choosePack(BOTH); flow.replies.set(1, { indexes: new Set(), words: "放映站" }); await flow.answer();
    round.dead(state); await flow.withoutFolder();
    assert.deepEqual([page.at, flow.title(), selection.picked().length], ["plan", "放映站网站", 0]);
    await flow.back();
  }
});

for (const reserved of [undefined, true, false]) {
  const result = reserved === undefined ? "reply lost" : reserved ? "refusal after reservation" : "refusal before reservation";
  test(`new project: only an unclaimed plan may be replaced (${result})`, async t => {
    const round = openRound(t, { reserved });
    await round.start("办放映会");
    await round.proposes(draft("screening"), { opens: [CODING, TODO] });
    round.choices.left.add(TODO);
    await assert.rejects(round.flow.adopt(), /not now/);
    if (reserved === false) {
      assert.equal(round.flow.adopting().state, "idle");
      assert.equal(round.previews.length, 2, "the person can change the plan");
      await round.flow.where();
      assert.equal(round.flow.preview()?.target.kind, "current_project");
      return;
    }
    await assert.rejects(round.flow.adopt(), /not now/);
    const reloaded = round.open();
    await reloaded.flow.load();
    assert.equal(round.previews.length, 1);
    const request_id = round.applied[0]?.request_id;
    assert.ok(request_id);
    assert.deepEqual(round.applied, Array(3).fill({ preview_id: "p", part_ids: [CODING], request_id }));
    assert.equal(reloaded.choices.personal, null, "creating a project did not choose a default for later proposals");
  });
}

test("118-3 a plan that could not be carried out leaves where the next one goes to the next one", async t => {
  const round = openRound(t), { flow, selection } = round;
  await round.start("跟一个行业");
  await round.proposes({ plugin_id: ASKS });
  await assert.rejects(flow.adopt(), /not now/);
  await flow.back(); selection.journey!.wish = "其实是办放映会"; await flow.begin();
  await round.proposes(draft("screening"));
  assert.equal(flow.personal(), false);
  await flow.back(); selection.journey!.wish = ""; await flow.reopen();
  assert.equal(selection.journey!.wish, "", "bringing materials leaves a cleared purpose empty");
});

test("118-3 gone back and started again with the same words, it is the same plan again, a reload included; back among the first choices a reload stays there", async t => {
  const round = openRound(t), { flow, page } = round;
  await round.start("写代码");
  await round.proposes({ plugin_id: CODE });
  await flow.back(); await flow.begin();
  assert.deepEqual([page.at, round.said], ["plan", ["写代码"]]);
  await flow.reopen(); await flow.back(); await flow.begin();
  const same = round.open(); await same.flow.load();
  assert.deepEqual([same.page.at, round.said], ["plan", ["写代码"]]);
  await same.flow.back();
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
  firstTask: () => "", title: () => "", usesFolder: () => false, personal: () => false, planAhead: () => false, ...rest } as unknown as PlanHost).left;

test("118-3 a code folder can be chosen only while the plan can still be changed", t => {
  const round = openRound(t), PLAN = "workbench.arrange.plan.";
  round.selection.journey = { id: "round", phase: "arranging", sources: [], model: null, error: null, summary: null, project_id: "" };
  const drawn = (state: "idle" | "done") => { const left = drawnPlan(round, [{ part_id: "coding", decision: "create", proposal: { kind: "plugin", plugin_uuid: CODING, name: words("写代码") } }], state, [["coding", { state: "applied" }]], { usesFolder: () => true });
    return ["code-folder", "first"].filter(key => new RegExp(`${PLAN}${key}(?![\\w-])`, "u").test(left)); };
  assert.deepEqual([drawn("idle"), drawn("done")], [["code-folder", "first"], ["first"]]);
});

test("118-4 the plan of a saved setup says a Skill it turns off is off, what is in its content, and that nothing starts by itself", t => {
  const round = openRound(t), values = { text: (key: unknown, args: Record<string, string | number> = {}) => typeof key === "string" ? [key, ...Object.values(args)].join("=") : "" };
  Object.defineProperty(globalThis, "t", { configurable: true, writable: true, value: values });
  round.selection.journey = { id: "round", phase: "arranging", sources: [], model: null, error: null, summary: null, project_id: "", pick: { scene_id: "mine" } };
  const left = drawnPlan(round, [
    { part_id: "notes", decision: "update", title: words("会议纪要"), proposal: { kind: "skill", skill: { pack: "x", skill_id: "notes" }, state: "off" } },
    { part_id: "flow", decision: "create", title: words("发排片"), proposal: { kind: "content", type: "x.y.v1", body: {}, kind_name: words("工作流"), lines: ["每周一 09:00（打开后才会自己跑）"] } }], "idle", [],
    { packs: () => [{ source: { kind: "saved", setup_id: "mine" }, title: words("放映活动") }] });
  assert.ok(left.includes("workbench.setups.skill-off=会议纪要"), "never as if it came along");
  assert.ok(left.includes("workbench.setups.left-behind"));
  assert.match(left, /data-part="flow"[\s\S]*工作流\n每周一 09:00（打开后才会自己跑）/u, "its owner's words, where it can be left out");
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

test("118-3 unchecked roles leave the mini-workbench and the ob-what trigger stays reachable whenever any part is toggleable", t => {
  const { selection, page, choices } = openRound(t);
  selection.journey = { id: "round", phase: "arranging", sources: [], model: null, error: null, summary: null, project_id: "" };
  const viewFor = (parts: object[]) => planView({
    selection, page, choices,
    words: (ref: { literal: string }) => ref.literal, packs: () => [], space: () => null, talk: () => null, replies: new Map(), asking: () => undefined, waiting: () => false,
    preview: () => ({ preview_id: "p", target: { kind: "new_project" }, parts }), adopting: () => ({ state: "idle", steps: new Map() }),
    firstTask: () => "", title: () => "测试空间", usesFolder: () => false, personal: () => false, planAhead: () => false,
  } as unknown as PlanHost);
  const pluginPart = { part_id: "p1", decision: "create", proposal: { kind: "plugin", plugin_uuid: "u1", name: words("待办") } };
  const rolePart = { part_id: "r1", decision: "create", proposal: { kind: "role", template: { title: words("审稿人") } } };
  const contentPart = { part_id: "c1", decision: "create", title: words("周报模板"), proposal: { kind: "content", type: "x.y.v1", body: {}, kind_name: words("模板") } };

  // Both checked: role appears in miniWorkbench and ob-what trigger is shown.
  const initial = viewFor([pluginPart, rolePart]);
  assert.ok(initial.right?.includes("审稿人"), "checked role shows in miniWorkbench");
  assert.ok(initial.left.includes('popovertarget="ob-what"'));

  // Unchecking the role hides it from miniWorkbench too; unchecking the only plugin still keeps ob-what reachable.
  choices.left.add("r1");
  choices.left.add("p1");
  const unchecked = viewFor([pluginPart, rolePart]);
  assert.equal(unchecked.right?.includes("审稿人"), false, "unchecked role leaves miniWorkbench");
  assert.ok(unchecked.left.includes("workbench.arrange.plan.no-plugins"));
  assert.ok(unchecked.left.includes('popovertarget="ob-what"'), "ob-what stays reachable so unchecked plugins/roles can be re-enabled");

  // Plan with no plugins but a role or content still exposes ob-what.
  choices.left.clear();
  assert.ok(viewFor([rolePart]).left.includes('popovertarget="ob-what"'), "role-only plan exposes ob-what");
  assert.ok(viewFor([contentPart]).left.includes('popovertarget="ob-what"'), "content-only plan exposes ob-what");

  // Plan with nothing toggleable omits ob-what.
  const onlyPutAway = { part_id: "p2", decision: "create", proposal: { kind: "plugin", plugin_uuid: "u2", name: words("收起"), put_away: true } };
  assert.equal(viewFor([onlyPutAway]).left.includes('popovertarget="ob-what"'), false, "no toggleable parts -> no ob-what trigger");
});
