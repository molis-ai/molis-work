import { BUILDER_PLUGIN_ID, builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { BUILTIN_PLUGIN_CATALOG, HOST_FRAMED_SURFACES, renderStagePage, stageContributionId } from "@molis-ai/molis-work-app-workbench";
import type { UiContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import type { FeedItemRecord, FeedSnapshot } from "@molis-ai/molis-work-plugin-feed";
import { pluginDocuments } from "./fixtures/plugin-documents.js";
import { renderMolisWorkWeb, type MolisWorkWebView } from "./workbench-renderer-fixture.js";
import { withHostPluginFacts } from "./fixtures/host-plugin-facts.js";

/** The page as the Host draws it: the plugins it shows and the marked directory are the Host's (W5-02 B1). */
const draw = (view: MolisWorkWebView, goalId?: string) => renderMolisWorkWeb(withHostPluginFacts(view as Parameters<typeof withHostPluginFacts>[0]) as unknown as MolisWorkWebView, goalId);
import { BUILTIN_PLUGIN_IDS } from "@molis-ai/molis-work-app-local-host";

const PROJECT = "project-declared-stages";

test("FIX-2 the shared view contribution rule preserves default ids and explicit overrides", () => {
  const manifest = { ...BUILTIN_PLUGIN_CATALOG[0]!.manifest, plugin_uuid: "5d654ab9-8adc-4fa8-9806-2b1a997d104c" };
  const view = { view_id: "main", slot: "stage" as const, title: "Probe" };
  assert.equal(stageContributionId({ ...manifest, ui: { contributions: [], views: [view] } }), "5d654ab9-8adc-4fa8-9806-2b1a997d104c.main");
  assert.equal(stageContributionId({ ...manifest, ui: { contributions: [], views: [{ ...view, contribution_id: "explicit.probe" }] } }), "explicit.probe");
});

test("RAC-2519 a registration outside the builtin catalog mounts its declared surfaces independently and keeps main-only factories unchanged", () => {
  const id = "2c468bb5-40a1-4081-8b8b-a58af00cffaa", contribution_id = id + ".stage";
  const manifest = { ...BUILTIN_PLUGIN_CATALOG[0]!.manifest, plugin_uuid: id, name: "External owner", ui: { contributions: [contribution_id], views: [{ view_id: "main", title: "External owner", slot: "stage" as const, contribution_id }] } };
  const contribution: UiContribution = { descriptor: { contribution_id, kind: "primary-page", label: "External owner", slots: [], surfaces: [
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    { surface_id: "directory", target_slot_id: "workbench.directory", format: "declarative-html" },
    { surface_id: "overlays", target_slot_id: "workbench.overlay", format: "declarative-html" },
  ] }, render: request => request.surface === "overlays" ? "" : request.surface === "directory" ? `<aside data-directory-panel="${id}"><button>Own directory</button></aside>` : `<main data-work-surface="${id}">Own workbench</main>` };
  const mounted = renderStagePage(contribution, {}, id, false, undefined, { manifest, client: { clientFactory: "host => {}", clientMounts: "surfaces" } });
  assert.match(mounted.html, /data-plugin-owner="2c468bb5-40a1-4081-8b8b-a58af00cffaa".*data-plugin-contribution="2c468bb5-40a1-4081-8b8b-a58af00cffaa\.stage".*data-plugin-surface="workbench".*data-plugin-slot="workbench.main"/);
  assert.match(mounted.panels, /data-plugin-surface="directory".*data-plugin-slot="workbench.directory"/);
  assert.doesNotMatch(mounted.panels.match(/^<section[^>]*>/)![0], /\shidden(?:\s|>)/, "the outer plugin section owns directory visibility");
  assert.match(mounted.html.match(/^<section[^>]*>/)![0], /\shidden(?:\s|>)/, "main surfaces retain their existing deferred visibility");
  assert.equal(mounted.overlays, "", "empty optional surfaces never mount a second frame");
  assert.match(mounted.html, /data-plugin-document/); assert.match(mounted.panels, /data-plugin-document/);
  const old = renderStagePage(contribution, {}, id, false, undefined, { manifest, client: { clientFactory: "host => {}" } });
  assert.match(old.html, /data-plugin-document/, "every main plugin stage renders inside an opaque plugin frame");
  assert.equal(old.panels.includes("data-plugin-document"), false, "a preexisting factory is still main-only");
  const runtimeNoClient = renderStagePage(contribution, {}, id, false, undefined, { manifest, producer: "inst-1" });
  assert.match(runtimeNoClient.html, /data-plugin-document/, "runtime stage without clientMounts still renders framed instead of injecting direct DOM HTML");
  assert.match(runtimeNoClient.html, /data-plugin-producer="inst-1".*data-plugin-integrated/);
});

function emptyView(): MolisWorkWebView {
  return {
    snapshot: {
      board: {
        project_id: PROJECT,
        title: "Stages",
        active_goal_id: null,
        created_at: "2026-10-23T00:00:00.000Z",
        updated_at: "2026-10-23T00:00:00.000Z",
      },
      cursor: 0,
      goals: [],
      relations: [],
      goal_tree_proposals: [],
      
    },
    project: { project_id: PROJECT, display_name: "Stages" },
    projects: [{ project_id: PROJECT, display_name: "Stages" }],
    route_prefix: `/projects/${PROJECT}`,
    demo: false,
    active_goal_id: null,
    goals: [],
    archived_goals: [],
    trashed_goals: [],
    counts: {},
    input_bindings: [],
    policy_bindings: [],
    events: [],
    feed: { sources: [], feed_items: [], attention_entries: [], runs: [], out_rules: [] },
  } as MolisWorkWebView;
}

test("T405-FULL-15: the first paint reserves only the active, enabled and actually rendered declared directory", () => {
  const id = "9de27d0d-c101-4813-bd08-7d49c3c9d1d5";
  const directory = [{ plugin_id: id, name: "Initial directory", chosen: true,
    ui: { views: [{ view_id: "directory", slot: "navigator" as const, title: "Initial directory", order: 1 }] } }];
  const page = { owner: id, html: `<section data-work-surface="${id}">Runtime stage</section>`, parts: { open_stage: true }, before_global_search: "", after_global_search: "" };
  const panel = { [id]: "<div data-initial-directory-probe>Runtime directory</div>" };
  for (const [name, overrides, expected] of [
    ["declared runtime directory", {}, id],
    ["no actual panel", { plugin_panels: {} }, "root"],
    ["alias-only panel", { plugin_panels: { [id]: '<div data-directory-panel="another-directory">Alias contents</div>' } }, "root"],
    ["explicit owner panel", { plugin_panels: { [id]: `<div data-directory-panel="${id}">Owner directory</div>` } }, id],
    ["no directory declaration", { plugin_directory: [] }, "root"],
    ["disabled plugin", { shown_plugins: [] }, "root"],
    ["root page", { page_stage: undefined }, "root"],
  ] as const) {
    const html = renderMolisWorkWeb({ ...emptyView(), shown_plugins: [directory[0]!.plugin_id], plugin_directory: directory, plugin_panels: panel, page_stage: page, ...overrides });
    const workspace = html.match(/<main class="immersive-workspace[^>]*>/u)![0];
    assert.equal(workspace.includes("is-plugin-directory-empty"), expected === "root", `${name}: initial column width`);
    assert.ok(html.includes(`id="shell-directory-pane" data-desktop-directory="${expected}"`), `${name}: initial aside selection`);
    const section = html.match(new RegExp(`<section[^>]*data-plugin-section="${id}"[^>]*>`, "u"));
    assert.equal(Boolean(section && !/\shidden(?:\s|>)/u.test(section[0])), expected === id, `${name}: the same directory starts active`);
  }
});

test("MEM-V0-A4-L the noncurrent Feed directory frame stays inside its hidden owner section", () => {
  const html = draw({ ...emptyView(), enabled_plugins: ["goals", "feed", "inbox"].map(builtinPluginUuid) } as MolisWorkWebView);
  const section = html.match(new RegExp(String.raw`<section[^>]*data-plugin-section="${builtinPluginUuid("feed")}"[^>]*>`, "u"));
  assert.ok(section, "Feed has its original owner section");
  assert.match(section[0], /\shidden(?:\s|>)/, "a noncurrent outer owner remains hidden and deferred clients do not load below hidden ancestors");
});

test("T405-FULL-15: the shell applies the same project's saved directory width before CSS, with collection isolation and embedded exclusion", () => {
  const key = "molis-work-ui:" + PROJECT;
  for (const scope of [undefined, "account/scope"] as const) {
  const prefix = scope ? "molis-account-cache:" + encodeURIComponent(scope) + ":" : "";
  for (const [collection, width, storage, expected] of [
    ["current", 820, { [key + ":current"]: '{"treeWidth":240}' }, 240],
    ["current", 1440, { [key]: '{"treeWidth":311}' }, 311],
    ["current", 820, { [key + ":current"]: '{"treeWidth":900}', [key]: '{"treeWidth":311}' }, 460],
    ["archive", 820, { [key + ":archive"]: '{"treeWidth":190}', [key + ":current"]: '{"treeWidth":311}' }, 200],
    ["trash", 1440, { [key + ":trash"]: '{"treeWidth":367}' }, 367],
    ["archive", 820, { [key]: '{"treeWidth":311}' }, undefined],
    ["current", 390, { [key + ":current"]: '{"treeWidth":240}' }, undefined],
    ["current", 820, { [key + ":current"]: 'unreadable' }, undefined],
    ["current", 820, {}, undefined],
  ] as const) {
    const page = { owner: "home", html: "", parts: { body_attributes: { "data-board-view": collection } }, before_global_search: "", after_global_search: "" };
    const html = renderMolisWorkWeb({ ...emptyView(), shown_plugins: [], page_stage: page });
    const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]!).find(source => source.includes(key));
    assert.ok(script); assert.ok(html.indexOf(script) < html.indexOf('rel="stylesheet"'), "the preference runs before stylesheet/layout");
    const styles: Array<{ textContent?: string }> = [], reads: string[] = [], localReads: string[] = [];
    const matchMedia = (query: string) => ({ matches: query === "(max-width:600px)" && width <= 600 });
    const window: { parent?: object; top?: object; matchMedia: typeof matchMedia } = { matchMedia };
    window.parent = window; window.top = window;
    const documentElement: { dataset: Record<string, string> } = { dataset: {} };
    runInNewContext(script, { window, innerWidth: width, matchMedia,
      localStorage: { getItem(name: string) { localReads.push(name); return null; } },
      sessionStorage: { getItem(name: string) { reads.push(name); return name.startsWith(prefix) ? (storage as Record<string, string>)[name.slice(prefix.length)] ?? null : null; } },
      document: { querySelector: () => scope ? { content: "page." + scope + ".signature" } : null, documentElement, createElement: () => ({}), head: { append: (style: { textContent?: string }) => styles.push(style) } } });
    // The document supplies the Home skin. Only device preferences are read by this pre-paint script.
    assert.deepEqual(localReads, ["molis-work:theme", "molis-work:density", "molis-work:terminal-theme"]);
    assert.deepEqual(documentElement.dataset, { theme: "system", resolvedTheme: "light", density: "standard", terminalTheme: "auto", resolvedTerminalTheme: "light" });
    assert.deepEqual(styles.map(style => style.textContent), expected === undefined ? [] : [`body.immersive-workbench .immersive-workspace[data-workspace]{--tree-width:${expected}px}`]);
    assert.ok(reads.every(name => name === prefix + key + ":" + collection || collection === "current" && name === prefix + key));
  }
  }
  const embedded = renderMolisWorkWeb({ ...emptyView(), shown_plugins: [], pane_plugin: "home" });
  assert.ok(![...embedded.matchAll(/<script>([\s\S]*?)<\/script>/g)].some(match => match[1]!.includes(key)), "embedded panes do not read the outer project's directory preference");
});

/** Stage pages in the owner document (a framed stage's own document travels inert, so it is not counted). */
const stages = (html: string, surface: string) => (html.match(new RegExp(`\\sdata-work-surface="${surface}"`, "g")) ?? []).length;

/** One stage page's markup in the owner document, up to the next stage page. */
function stage(html: string, surface: string): string {
  const own = pluginDocuments(html).find(body => body.includes('data-work-surface="' + surface + '"'));
  if (own) return own;
  const start = html.indexOf(` data-work-surface="${surface}"`);
  assert.ok(start >= 0, `${surface} has a stage`);
  const next = html.indexOf(" data-work-surface=", start + 1);
  return html.slice(start, next >= 0 ? next : html.length);
}

/** The plugins whose Manifest view opens a stage drawn by their own contribution's `workbench` surface in the main slot. */
// The platform's own framed surface (the studio, 47-1 C) declares its stage the same way.
const declaredStagePlugins = () => [...BUILTIN_PLUGIN_CATALOG, ...HOST_FRAMED_SURFACES].filter(entry => {
  const id = stageContributionId(entry.manifest);
  const contribution = entry.workbench.contributions.find(item => item.descriptor.contribution_id === id);
  return contribution?.descriptor.surfaces?.find(surface => surface.surface_id === "workbench")?.target_slot_id === "workbench.main";
}).map(entry => entry.manifest.plugin_uuid);

test("W5-06 PRR-12 every shown plugin's stage comes from the view that opens it, once", () => {
  const plugins = declaredStagePlugins();
  for (const plugin of [...["feed", "inbox", "schedule", "pages", "form", "dataset", "ppt", "workflows", "lingguang", "todo"].map(builtinPluginUuid), BUILDER_PLUGIN_ID]) {
    assert.ok(plugins.includes(plugin), `${plugin} declares its stage in its Manifest`);
  }
  const html = draw({ ...emptyView(), enabled_plugins: [...BUILTIN_PLUGIN_IDS] } as MolisWorkWebView);
  for (const plugin of plugins) assert.equal(stages(html, plugin), 1, `${plugin} has one stage`);
  assert.equal(stages(html, "sources"), 1, "Feed's source page is still drawn beside its stage");
});

test("W5-06 a plugin the project does not show has no stage, and one a host path drew is not drawn again", () => {
  const todo = BUILTIN_PLUGIN_CATALOG.find(entry => entry.manifest.plugin_uuid === builtinPluginUuid("todo"))!;
  const view = {
    ...emptyView(),
    enabled_plugins: ["goals", "pages"].map(builtinPluginUuid),
    plugin_stage_surfaces: [{ contribution_id: stageContributionId(todo.manifest)!, surface: "workbench" }],
    plugin_stages: [`<section data-work-surface="${builtinPluginUuid("todo")}" data-stage="host"></section>`],
  } as MolisWorkWebView;
  const owner = draw(view);
  assert.equal(stages(owner, builtinPluginUuid("dataset")), 0, "a hidden plugin has no stage");
  assert.equal(stages(owner, builtinPluginUuid("ppt")), 0, "a hidden plugin has no stage");
  assert.equal(stages(owner, builtinPluginUuid("schedule")), 0, "a project plugin the project has not added has no stage");
  assert.equal(stages(owner, builtinPluginUuid("inbox")), 0, "a project plugin the project has not added has no stage");
  assert.equal(stages(owner, "sources"), 0, "RAC-2508 an unshown Feed owner does not draw its Sources stage");
  assert.equal(stages(owner, builtinPluginUuid("pages")), 1, "a shown plugin keeps its stage");
  assert.equal(stages(owner, builtinPluginUuid("todo")), 1, "the host's stage is the only one");
  assert.match(owner + pluginDocuments(owner).join("\n"), /data-stage="host"/);
});

test("W5-06 Feed and Inbox draw their stage from this page's view, not the shared primitives", () => {
  const view = emptyView();
  const item = {
    project_id: PROJECT, item_id: "stage-pin-item", source_id: null, signal_id: null, signal_revision: null, kind: "note",
    title: "Pinned feed entry", summary: "From the page view", body: null, source_kind: "manual", source_label: "Manual",
    external_id: null, url: null, origin_status: "ok", priority: "normal", tags: [], author: null, disposition: "saved",
    linked_goal_id: null, read_at: null, revision: 1, source_created_at: "2026-10-23T00:00:00.000Z",
    source_updated_at: "2026-10-23T00:00:00.000Z", imported_at: "2026-10-23T00:00:00.000Z", updated_at: "2026-10-23T00:00:00.000Z",
    materials: [],
  } as unknown as FeedItemRecord;
  const html = draw({
    ...view,
    enabled_plugins: ["goals", "feed", "inbox"].map(builtinPluginUuid),
    feed: { ...(view as MolisWorkWebView & { feed: FeedSnapshot }).feed, feed_items: [item] },
    stage_data: { [builtinPluginUuid("inbox")]: { entries: [], subjects: [], judgments: [], judgment: { name: "Pinned judgment", enabled: true, available: true, reason: null } } },
  } as MolisWorkWebView);
  assert.match(stage(html, builtinPluginUuid("feed")), /data-feed-item-id="stage-pin-item"/, "Feed's stage lists the view's feed items");
  const inbox = stage(html, builtinPluginUuid("inbox"));
  assert.match(inbox, /data-inbox-functions/, "Inbox's stage reads the view's judgment");
  assert.match(inbox, /Pinned judgment/);
});
