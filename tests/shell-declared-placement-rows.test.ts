import { browserExport } from "./fixtures/workbench-browser-module.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { runInNewContext } from "node:vm";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
// W5-06 remainder, slice 1 (BL-387): what a project can make new for a Goal and how its home starts are the enabled plugins' declared
// `creates` and `start`. Goals receives the shown kinds through the public page context.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BUILTIN_PLUGIN_IDS } from "@molis-ai/molis-work-app-local-host";
import { DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard, PREINSTALLED_LIST } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { GoalProjectApplication } from "./fixtures/goal-application.js";
import { CLIENT_SCRIPT } from "@molis-ai/molis-work-app-workbench/testing";
import { buildMolisWorkWebView } from "./fixtures/web-view.js";
import { renderGoalDocumentFragment, renderMolisWorkWeb, type MolisWorkWebView } from "./workbench-renderer-fixture.js";
import { withHostPluginFacts } from "./fixtures/host-plugin-facts.js";

const PLACEMENT_FACTORY_SCRIPT = browserExport("shell/placement", "createPlacement");

/** A hidden Goals instance contributes no page. Check its shell mount before using the browser reader. */
function draw(view: MolisWorkWebView, goalId?: string) {
  const facts = withHostPluginFacts(view as never) as unknown as MolisWorkWebView;
  const shell = renderMolisWorkWeb(facts, goalId);
  if (!goalId || !facts.shown_plugins?.includes(builtinPluginUuid("goals"))) return shell;
  assert.ok(shell.includes(`data-work-surface="${builtinPluginUuid("goals")}"`));
  const body = renderGoalDocumentFragment(facts, goalId);
  assert.ok(body);
  return body;
}

const EVERYTHING = [...BUILTIN_PLUGIN_IDS];

/** The Demo project's view with the plugins the project shows laid over it. */
function withView<T>(run: (view: MolisWorkWebView, goalId: string) => T): T {
  const directory = mkdtempSync(join(tmpdir(), "molis-work-declared-rows-"));
  const databasePath = join(directory, "demo.db");
  seedDemoBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  try {
    const application = new GoalProjectApplication(store);
    application.projectOpened(DEMO_PROJECT_ID);
    // These render-only cases change UI declarations; their sample is written through the real Goals modules, without publishing that test Manifest.
    application.goals.commands.createGoal(DEMO_PROJECT_ID, {
      goal_id: "placement-goal", title: "Placement", outcome: "", why: "", business_logic: "",
      definition_state: "draft", decomposition_state: "abstract", acceptance_criteria: [],
    }, { actor_id: "test-user", idempotency_key: "placement-goal" });
    const view = buildMolisWorkWebView(store, application, { databasePath, projectId: DEMO_PROJECT_ID, demo: true });
    return run(view, view.goals[0]!.goal.goal_id);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
}

const showing = (view: MolisWorkWebView, enabled: readonly string[]) => ({ ...view, enabled_plugins: [...enabled] }) as MolisWorkWebView;
/** A project that has every plugin but the `hidden` ones (they are listed as hidden as well). */
const hiding = (view: MolisWorkWebView, hidden: readonly string[]) => ({ ...view, enabled_plugins: EVERYTHING.filter(id => !hidden.map(builtinPluginUuid).includes(id)) }) as MolisWorkWebView;
const only = (view: MolisWorkWebView, keep: readonly string[]) => ({ ...view,
  enabled_plugins: [builtinPluginUuid("goals"), ...keep.map(builtinPluginUuid)] }) as MolisWorkWebView;
const creates = (html: string) => [...html.matchAll(/data-placement-create="([^"]*)" data-placement-create-title="([^"]*)"[^>]*>([^<]*)</gu)]
  .map(([, station, title, label]) => ({ station, title, label }));

test("RAC-600 the Goal's 「为这个 Goal 新建」 buttons are the shown plugins' declared `creates`, in the declared order", () => {
  withView((view, goalId) => {
    assert.deepEqual(creates(draw(showing(view, EVERYTHING), goalId)).map(({ station, title, label }) => [station, title, label]), [
      ["pages", "文档", "文档"], ["form", "问卷", "问卷"], ["dataset", "数据表", "数据表"], ["ppt", "演示稿", "演示稿"],
    ]);
    assert.deepEqual(creates(draw(only(view, ["ppt"]), goalId)).map(kind => kind.station), ["ppt"], "only the plugins the project shows");
    assert.deepEqual(creates(draw(hiding(view, ["ppt"]), goalId)).map(kind => kind.station).includes("ppt"), false,
      "a plugin the person hid from the project makes nothing new");
    assert.deepEqual(creates(draw(only(view, []), goalId)), []);
  });
});

test("RAC-600 RAC-603 the button reads in the request's language while the declared title stays the key the page names things by", () => {
  withView((view, goalId) => {
    const english = runWithLocale("en", () => creates(draw(only(view, ["ppt", "form"]), goalId)));
    assert.deepEqual(english.map(({ title, label }) => [title, label]), [["问卷", "Form"], ["演示稿", "Presentation"]]);
  });
});

test("RAC-601 a new object and its card are named from the declared title on the button, not a table by plugin in the page script", () => {
  assert.match(CLIENT_SCRIPT, /placementCreateTitle/u, "the placement client reads the title off the button");
  assert.doesNotMatch(CLIENT_SCRIPT, /pages: L\("文档"\)|ppt: L\("演示稿"\)|form: L\("问卷"\)|dataset: L\("数据表"\)/u);
  assert.doesNotMatch(CLIENT_SCRIPT, /names\[station\]/u);
});

test("RAC-602 SCS-11: the page asks the protected homepage for starts instead of embedding a separate list", () => {
  withView(view => assert.doesNotMatch(draw(showing(view, EVERYTHING)), /data-home-starts/u));
  assert.match(CLIENT_SCRIPT, /\/api\/host\/surface-home/u);
});

test("RAC-603 every declared create title is worded in English with its own plugin's words", () => {
  withView((view, goalId) => {
    const html = runWithLocale("en", () => draw(showing(view, EVERYTHING), goalId));
    const texts = creates(html).map(kind => kind.label);
    assert.equal(texts.length, 4);
    for (const text of texts) assert.doesNotMatch(text, /[\u4e00-\u9fff]/u, `${text} reads in English`);
  });
});

const CREATING = ["pages", "form", "dataset", "ppt"].map(builtinPluginUuid);

test("RAC-600 RAC-602 page defaults, an explicit empty selection, plugins listed as hidden and an explicit selection keep their own visible entries", () => {
  withView((view, goalId) => {
    const defaults = { ...view };
    delete defaults.enabled_plugins;
    // PEQ-02: a default project does not enable Goals, so without enabled_plugins no Goal surface is drawn.
    const defaultHtml = draw(defaults, goalId);
    assert.deepEqual(creates(defaultHtml), []);
    assert.doesNotMatch(defaultHtml, new RegExp(String.raw`<[^>]+\b(?:data-work-surface="${builtinPluginUuid("goals")}"|data-goal-inputs\b)`, "u"));

    const emptyHtml = draw({ ...defaults, enabled_plugins: [] }, goalId);
    assert.deepEqual(creates(emptyHtml), [], "an unshown Goals owner draws no Goal input buttons");
    assert.doesNotMatch(emptyHtml, new RegExp(String.raw`<[^>]+\b(?:data-work-surface="${builtinPluginUuid("goals")}"|data-goal-inputs\b)`, "u"));

    // Batch 107: the creating plugins are project plugins like any other; a Goal offers the creates of the ones the project added.
    assert.deepEqual(creates(draw({ ...defaults, enabled_plugins: [builtinPluginUuid("goals")] }, goalId)), [], "a plugin the project did not add offers no create");
    const goalHtml = draw({ ...defaults, enabled_plugins: [builtinPluginUuid("goals"), ...CREATING] }, goalId);
    assert.deepEqual(creates(goalHtml).map(({ station, title, label }) => [station, title, label]), [
      ["pages", "文档", "文档"], ["form", "问卷", "问卷"], ["dataset", "数据表", "数据表"], ["ppt", "演示稿", "演示稿"],
    ], "a shown Goal keeps every shown plugin's declared create");

    const hiddenHtml = draw({ ...defaults, enabled_plugins: [builtinPluginUuid("goals")] }, goalId);
    assert.deepEqual(creates(hiddenHtml), []);

    const explicitHtml = draw(only(view, ["ppt"]), goalId);
    assert.deepEqual(creates(explicitHtml).map(kind => kind.station), ["ppt"]);
  });
});

test("RAC-600 RAC-602 a shown project plugin's declared create reaches the real page, remains absent when unshown, and stays escaped", t => {
  // Today's other creates all belong to the creating plugins. Give a project plugin a legal create declaration so that
  // the page's wrong empty fallback cannot pass just because their declarations hide the difference.
  // The shipped declaration is frozen and shared, so the test ships a changed copy and puts the original back.
  const registrations = PREINSTALLED_LIST as typeof PREINSTALLED_LIST[number][];
  const index = registrations.findIndex(entry => entry.manifest.plugin_uuid === builtinPluginUuid("goals"));
  const goals = registrations[index];
  assert.ok(goals);
  const views = goals.manifest.ui.views!.map(view => view.slot === "navigator"
    ? { ...view, creates: { station: "default-goal", title: '默认 "</button><script>&' } } : view);
  registrations[index] = { ...goals, manifest: { ...goals.manifest, ui: { ...goals.manifest.ui, views } } };
  t.after(() => { registrations[index] = goals; });

  withView((view, goalId) => {
    const defaults = { ...view };
    delete defaults.enabled_plugins;
    assert.deepEqual(creates(draw(defaults, goalId)), [], "PEQ-02: Goals is off by default");

    assert.deepEqual(creates(draw({ ...defaults, enabled_plugins: [builtinPluginUuid("goals")] }, goalId)).map(kind => kind.station), ["default-goal"]);
    const goalHtml = draw({ ...defaults, enabled_plugins: [builtinPluginUuid("goals"), ...CREATING] }, goalId);
    assert.deepEqual(creates(goalHtml).map(kind => kind.station), ["default-goal", "pages", "form", "dataset", "ppt"]);
    assert.deepEqual(creates(goalHtml)[0], { station: "default-goal", title: "默认 &quot;&lt;/button&gt;&lt;script&gt;&amp;", label: "默认 &quot;&lt;/button&gt;&lt;script&gt;&amp;" });
    assert.doesNotMatch(goalHtml, /默认 "<\/button><script>&/u);
    assert.doesNotMatch(goalHtml, /data-home-starts|起点 "<\/script>&/u);

    const empty = draw({ ...defaults, enabled_plugins: [] }, goalId);
    assert.deepEqual(creates(empty), []);
    assert.doesNotMatch(empty, new RegExp(String.raw`<[^>]+\b(?:data-work-surface="${builtinPluginUuid("goals")}"|data-goal-inputs\b)`, "u"));
  });
});

test("placement opens local items in place and carries a foreign record to the target partition", () => {
  const destinations: string[] = [], local: string[][] = [];
  const document = { body: { dataset: { projectId: "p1" }, append() {} }, querySelector() { return null; }, getElementById() { return null; },
    addEventListener() {}, createElement() { return { setAttribute() {} }; } };
  const mount = runInNewContext(PLACEMENT_FACTORY_SCRIPT, { document, window: { addEventListener() {} }, MutationObserver: class { observe() {} },
    URL, location: { origin: "http://localhost", assign: (url: string) => destinations.push(url) }, requestAnimationFrame() {} });
  const placement = mount({ itemTabs: ["artifacts"], openItem: (...args: string[]) => local.push(args), openPluginRecord: (...args: string[]) => local.push(args) });
  placement.openObject({ project_id: "p1", surface: "artifacts", id: "v1" }, "Pinned");
  placement.openObject({ project_id: PERSONAL_SPACE_PROJECT_ID, surface: "artifacts", id: "v2" }, "Pinned copy");
  assert.deepEqual(local, [["artifacts", "v1", "Pinned"]]);
  assert.deepEqual(destinations, ["/projects/personal/?openPlugin=artifacts&openItem=v2&openTitle=Pinned+copy"]);
});
