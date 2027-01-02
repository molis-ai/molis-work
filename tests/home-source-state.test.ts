import assert from "node:assert/strict";
import test from "node:test";
import { attentionSurfaceEntries, type AttentionPartition } from "@molis-ai/molis-work-service-attention";
import { SurfaceCompositionService, type SurfaceComposePorts } from "@molis-ai/molis-work-service-surfaces";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { keepWhileReading, replaceHomeSlice } from "../apps/workbench/src/browser/home-slice.js";
import { newPen } from "../apps/workbench/src/browser/home/pieces.js";
import { renderHome, renderPositionGroup } from "../apps/workbench/src/browser/project-home-render.js";
import { pageTextForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { MiniElement } from "./fixtures/mini-element.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

const owner = testPluginUuid("example.waiting");
const when = "2026-11-08T08:00:00Z";
const display = { owners: {}, rows: [] };
const view = { since: null, readAt: when, settingsHref: () => "#", cells: {
  editing: false, open: null, figures: new Map(), drawings: new Map(), pen: newPen(),
  picture: () => "", media: () => "", frame: () => "", drawing: () => undefined, request: () => undefined, staysHere: () => false,
} };
const empty: SurfaceHomeDisplay = { composed_by: "rules", corrections_revision: "0", revision: "r", groups: [], display };
const clock = { from: when, to: when, now: when };

test("a failed attention source remains distinct from an empty list through composition and recovery", async () => {
  const partition: AttentionPartition = {
    project_id: "test", home: undefined, db: { prepare: () => assert.fail("unexpected entry") },
    owners: [{ owner_plugin_uuid: owner, declaration: { subjects: [{ type: "note", object_kind: "note", reasons: [{ id: "review" }] }] },
      library: { kind: "unavailable" } }],
  };
  let available = false;
  const service = new SurfaceCompositionService();
  const ports: SurfaceComposePorts = {
    caller: { actor_id: "person", project_id: "test", audience: "user", principal: { kind: "human", entry: "workbench" } },
    current() {}, async beforeEffect() {}, catalog: () => [], discover: () => ({ views: [], retain: () => () => {} }),
    corrections: { read: () => ({ corrections: [], revision: "0" }), correct: async () => assert.fail() },
    attention: onIncomplete => attentionSurfaceEntries(available ? { ...partition, owners: [] } : partition, undefined, onIncomplete),
    relations: () => [], values: async () => assert.fail(), subject: async () => assert.fail(),
    home: { overview: async () => assert.fail(), acceptsEmptyInput: () => true, retainCatalog: () => () => {}, hiddenAboveLabel: () => assert.fail() },
  };
  for (const kind of ["home", "attention"] as const) {
    available = false;
    const partial = await service.compose({ slot: { kind } }, ports);
    available = true;
    const restored = await service.compose({ slot: { kind } }, ports);
    assert.equal(partial.groups[0]?.state, "unreadable");
    assert.equal(restored.groups[0]?.state, "ok");
    assert.notEqual(restored.revision, partial.revision);
  }
});

test("a split Home opens the arrangement for its project and refreshes attention after a correction", () => {
  const document = new EventTarget(), updates: string[] = [];
  document.addEventListener("molis-work:attention-refresh", () => updates.push("attention"));
  const { createEditing } = browserModule("shell/navigation-surfaces", {
    document, CustomEvent, molisWorkHomeView: { mountHome: (host: unknown) => host },
  });
  function open(project_id: string) {
    const page = {
      project: { project_id }, route: (path: string) => "/projects/" + project_id + path,
      projectHome: { sync: () => updates.push("main") }, projectPositions: { invalidate: () => updates.push("positions") },
      tabWorkspace: null as null | { mountHomeClone(root: MiniElement): { root: MiniElement; arrangeHref?: string; changed(): void } },
    };
    createEditing(page, (host: object) => ({ ...host, syncHomeClones: () => updates.push("split") }));
    const root = new MiniElement("section"), home = page.tabWorkspace!.mountHomeClone(root);
    assert.equal(home.root, root);
    root.innerHTML = withPagePacks("zh", [shippedPagePack("workbench", "zh")], () =>
      renderHome(empty, new Map(), { ...view, arrangeHref: home.arrangeHref, personal: project_id === PERSONAL_SPACE_PROJECT_ID }).column);
    return home;
  }
  const project = open("north west");
  project.changed();
  const link = project.root.querySelector('[data-home-start="scene"]')?.getAttribute("href");
  assert.deepEqual({ link, updates: updates.sort() }, {
    link: "/onboarding?mode=new-project&project=north%20west", updates: ["attention", "main", "positions", "split"],
  });
  assert.ok(open(PERSONAL_SPACE_PROJECT_ID).root.querySelector('[data-home-control="picker"]'));
});

for (const locale of ["zh", "en", "ja"]) {
  const packs = [shippedPagePack("workbench", locale)], text = pageTextForPacks(locale, packs);
  test(`Home offers refresh for a failed waiting list without treating it as a new project (${locale})`, () => withPagePacks(locale, packs, () => {
    const page = (state: "ok" | "unreadable") => renderHome({ ...empty, groups: [{ kind: "attention", state, items: [] }] }, new Map(), view);
    assert.ok(page("ok").column.includes('data-home-group="start"'));
    const warning = page("unreadable").column;
    assert.ok(warning.includes('data-home-control="refresh"'));
    assert.ok(!warning.includes('data-home-group="start"'));
    assert.ok(!warning.includes("workbench.home."));
  }));
  test(`a failed recent source does not claim there were no changes (${locale})`, () => withPagePacks(locale, packs, () => {
    const recent = { window: clock, events: [], issues: [{ owner, partition: "test", message: "offline" }] };
    const page = renderHome({ ...empty, recent }, new Map(), view);
    assert.ok(page.column.includes('data-home-recent-issue="0"'));
    assert.ok(!page.column.includes(text("workbench.home.recent-empty")));
  }));
  test(`Home labels earlier events accurately and can fold a short list again (${locale})`, () => withPagePacks(locale, packs, () => {
    const event = (id: string, occurred_at: string) => ({
      owner, partition: "test", id, event_id: id, occurred_at, title: id, summary: "", open: null,
      source: { provider_id: owner, capability_id: "example.events" }, origin: { title: "Example", surface: "example", icon: "calendar" },
    });
    const events = [event("newer", "2026-11-08T08:10:00Z"), event("older", "2026-11-08T08:00:00Z")];
    const recent = { window: { ...clock, to: "2026-11-08T09:00:00Z", now: "2026-11-08T08:30:00Z" }, events, issues: [] };
    const render = (showAll: boolean) => renderHome({ ...empty, recent }, new Map(), { ...view, since: when, showAll }).column;
    const folded = render(false);
    assert.ok(folded.includes(text("workbench.home.since")));
    assert.ok(folded.includes('data-home-recent="newer"') && !folded.includes('data-home-recent="older"'));
    assert.ok(folded.includes('data-home-control="more"'));
    const all = render(true);
    assert.ok(all.includes('data-home-recent="newer"') && all.includes('data-home-recent="older"'));
    assert.ok(all.includes('data-home-control="less"'));
    assert.ok(all.includes(text("workbench.home.recent")) && !all.includes(text("workbench.home.since")));
    assert.equal(render(false), folded);
  }));
  test(`Home distinguishes a quiet source from no source and hides raw plugin identifiers (${locale})`, () => withPagePacks(locale, packs, () => {
    assert.equal(renderHome(empty, new Map(), view).margin, "");
    const personal = { ...view, personal: true };
    const page = renderHome({ ...empty, groups: [{ kind: "plugin", owner_plugin_id: owner, state: "ok", items: [] }] }, new Map(), personal);
    assert.ok(page.margin.includes(text("workbench.home.quiet-sources", { count: 1 })));
    assert.ok(!page.margin.includes(text("workbench.home.no-sources")));
    assert.ok(renderHome(empty, new Map(), personal).margin.includes(text("workbench.home.no-sources")));
    const missing = renderHome({ ...empty, groups: [{ kind: "plugin", owner_plugin_id: owner, state: "unreadable", items: [] }] }, new Map(), view);
    assert.ok(missing.margin.includes(text("workbench.home.plugin-name-unavailable")));
    assert.ok(!missing.margin.replace(/<[^>]*>/gu, "").includes(owner));
  }));
}

test("partial updates keep readable items and signal the failed source until a full read", () => {
  const first = { owner_plugin_id: owner, subject: { kind: "note", id: "a" }, form: "row" as const, state: "ok" as const, fields: [], actions: [] };
  const other = testPluginUuid("example.other");
  const initial: SurfaceHomeDisplay = { ...empty, groups: [{ kind: "attention", state: "ok", items: [first] }] };
  const failed: SurfaceHomeDisplay = { ...empty, groups: [{ kind: "attention", state: "unreadable", items: [] }] };
  const next = replaceHomeSlice(initial, failed, other, "test");
  assert.deepEqual(next.groups[0]?.items, [first]);
  assert.equal(next.groups[0]?.state, "unreadable");
  assert.equal(replaceHomeSlice(next, initial, owner, "test").groups[0]?.state, "unreadable");
  const plugin = { kind: "plugin" as const, owner_plugin_id: owner, items: [] };
  const refresh = keepWhileReading(
    { ...next, groups: [...next.groups, { ...plugin, state: "ok" }] },
    { ...initial, groups: [...initial.groups, { ...plugin, state: "reading" }], slice_partitions: { [owner]: ["test"] } },
  );
  assert.equal(refresh.groups[1]?.state, "ok");
  assert.equal(refresh.groups[0]?.state, "ok");
  assert.deepEqual(refresh.groups[0]?.items, [first]);
  assert.equal(next.groups[0]?.state, "unreadable");
});

test("the assistant list keeps its own retry action when a source is unavailable", () => {
  const page: SurfaceHomeDisplay = { ...empty, groups: [{ kind: "attention", state: "unreadable", items: [] }] };
  const render = () => renderPositionGroup(page, 0, new Map());
  const result = withPagePacks("zh", [shippedPagePack("workbench", "zh")], render);
  assert.ok(result.html.includes("data-home-position-retry"));
  assert.equal(result.count, 0);
});
