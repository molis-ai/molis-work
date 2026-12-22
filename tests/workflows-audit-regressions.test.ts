import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { buildSync } from "esbuild";
import {
  WORKFLOWS_ACTION_PERMISSIONS,
  WORKFLOWS_DATABASE,
  WORKFLOWS_PLUGIN_ID,
  WORKFLOWS_STYLES,
  WorkflowsStore,
  createWorkflowContentPorts,
  createWorkflowsActionHandlers,
  workflowsActions,
  workflowsManifest,
} from "@molis-ai/molis-work-plugin-workflows";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { installTextForTest, pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { emptyFixedVersions } from "./fixtures/published-object.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";

function loadHandoffExports() {
  const bundle = buildSync({
    stdin: {
      contents: `export { dataHtml, safeHttpUrl } from "./plugins/native/workflows/src/browser/handoff.ts";`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    format: "iife",
    globalName: "handoffMod",
    platform: "browser",
    write: false,
  });
  const context = vm.createContext({
    URL,
    crypto,
    navigator: { platform: "MacIntel" },
    window: { matchMedia: () => ({ matches: true }) },
    document: { documentElement: {}, querySelector: () => null },
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(pageTextScript("en", "workflows") + bundle.outputFiles[0]!.text, context);
  return context.handoffMod as {
    safeHttpUrl(raw: string): string | null;
    dataHtml(data: { title: string; body: string; url?: string }): string;
  };
}

function loadWireRootHarness() {
  const bundle = buildSync({
    stdin: {
      contents: `export { wireRoot } from "./plugins/native/workflows/src/browser/root-events.ts";`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    format: "iife",
    globalName: "rootEventsMod",
    platform: "browser",
    write: false,
  });
  const listeners = new Map<string, ((event: Record<string, unknown>) => void)[]>();
  const addListener = (type: string, fn: (event: Record<string, unknown>) => void) => {
    const list = listeners.get(type) ?? [];
    list.push(fn);
    listeners.set(type, list);
  };
  let now = 10_000;
  class FakeDate extends Date {
    static override now() { return now; }
  }
  const makeTarget = (selectorSet: string[], extras: Record<string, unknown> = {}) => {
    const target: Record<string, unknown> = {
      value: "Draft title",
      matches: (sel: string) => selectorSet.includes(sel),
      closest: (sel: string) => selectorSet.includes(sel) ? extras.closestResult ?? target : null,
      blur() { extras.blurred = true; },
      requestSubmit() { extras.submitted = true; },
      ...extras,
    };
    return target;
  };
  const root = {
    dataset: { wfMode: "workflow" },
    addEventListener: addListener,
  };
  const pop = { contains: () => false };
  const dlg = { open: false, addEventListener() {}, querySelector: () => null };
  const formEl = { addEventListener() {} };
  const pendingEdits = new Map<string, { timer: ReturnType<typeof setTimeout> }>();
  const ui: Record<string, unknown> = {
    workflow: { workflow_id: "w1", title: "Saved title", stations: [], links: [] },
    handoff: { index: 0, mode: "manual", input: { title: "a", body: "b" }, draft: { title: "a", body: "b" } },
    busy: null,
  };
  const view = { querySelector: () => null, querySelectorAll: () => [] };
  const page = {
    root,
    pop,
    ui,
    view,
    dlg,
    formEl,
    pendingEdits,
    host: { scope: { signal: new AbortController().signal } },
  };
  const context = vm.createContext({
    Date: FakeDate,
    URL,
    crypto,
    navigator: { platform: "MacIntel" },
    window: { matchMedia: () => ({ matches: true }) },
    document: { documentElement: {}, querySelector: () => null },
    setTimeout: () => 1,
    clearTimeout: () => {},
  });
  vm.runInContext(pageTextScript("en", "workflows") + bundle.outputFiles[0]!.text, context);
  (context.rootEventsMod as { wireRoot(p: unknown): void }).wireRoot(page);
  const emit = (type: string, event: Record<string, unknown>) => {
    for (const fn of listeners.get(type) ?? []) fn({ preventDefault() { event.prevented = true; }, ...event });
  };
  return {
    advance(ms: number) { now += ms; },
    makeTarget,
    emit,
    ui,
  };
}

test("workflows dataHtml allows only http/https links and escapes unsafe schemes as plain text", () => {
  const { safeHttpUrl, dataHtml } = loadHandoffExports();
  assert.equal(safeHttpUrl("https://example.com/a?b=1"), "https://example.com/a?b=1");
  assert.equal(safeHttpUrl("http://example.com"), "http://example.com/");
  for (const unsafe of ["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "file:///etc/passwd", "/relative/path", "not a url"]) {
    assert.equal(safeHttpUrl(unsafe), null, `expected ${unsafe} to be refused`);
    const html = dataHtml({ title: "T", body: "B", url: unsafe });
    assert.doesNotMatch(html, /<a\b/i, `unsafe URL ${unsafe} must not render an anchor`);
    assert.match(html, /<span translate="no">/);
  }
  const safe = dataHtml({ title: "T", body: "B", url: "https://example.com/page" });
  assert.match(safe, /<a href="https:\/\/example\.com\/page" target="_blank" rel="noopener noreferrer">https:\/\/example\.com\/page<\/a>/);
});

test("workflows root-events protects title and manual handoff from IME composition and WebKit 500ms tail", () => {
  const h = loadWireRootHarness();
  const titleState: Record<string, unknown> = {};
  const titleInput = h.makeTarget(["[data-wf-title]"], titleState);
  h.emit("compositionstart", { target: titleInput });
  h.emit("keydown", { target: titleInput, key: "Escape", isComposing: false, keyCode: 27 });
  assert.equal(titleState.blurred, undefined, "Escape during composition must not blur title");
  h.emit("compositionend", { target: titleInput });
  h.advance(250);
  h.emit("keydown", { target: titleInput, key: "Escape", isComposing: false, keyCode: 27 });
  assert.equal(titleState.blurred, undefined, "Escape inside 500ms IME tail must not blur title");
  h.advance(300);
  h.emit("keydown", { target: titleInput, key: "Escape", isComposing: false, keyCode: 27 });
  assert.equal(titleState.blurred, true, "Escape after 500ms IME tail must blur title");

  const manualState: Record<string, unknown> = {};
  const manualForm = { requestSubmit() { manualState.submitted = true; } };
  const manualField = h.makeTarget(["[data-wf-manual]"], { closestResult: manualForm });
  h.emit("compositionstart", { target: manualField });
  h.emit("keydown", { target: manualField, key: "Enter", metaKey: true, isComposing: false, keyCode: 13 });
  assert.equal(manualState.submitted, undefined, "Cmd+Enter during composition must not submit");
  h.emit("compositionend", { target: manualField });
  h.advance(200);
  h.emit("keydown", { target: manualField, key: "Escape", isComposing: false, keyCode: 27 });
  assert.ok(h.ui.handoff, "Escape inside 500ms IME tail must not cancel manual handoff");
  h.advance(350);
  h.emit("keydown", { target: manualField, key: "Enter", metaKey: true, isComposing: false, keyCode: 13 });
  assert.equal(manualState.submitted, true, "Cmd+Enter after 500ms IME tail must submit");
});

test("workflows styles keep 44px coarse targets, borderless raised overlays, and drop dead --plugin-* lookups", () => {
  assert.match(WORKFLOWS_STYLES, /--station-tint:\s*var\(--muted\);/);
  assert.doesNotMatch(WORKFLOWS_STYLES, /var\(--plugin-(?!tint)/);
  assert.match(WORKFLOWS_STYLES, /\.wf-station__tools\s*\{[^}]*border:\s*0;/);
  assert.match(WORKFLOWS_STYLES, /\.wf-pop\s*\{[^}]*border:\s*0;/);
  const coarseAt = WORKFLOWS_STYLES.indexOf("@media (pointer: coarse)");
  assert.ok(coarseAt >= 0, "missing @media (pointer: coarse) block");
  assert.match(WORKFLOWS_STYLES.slice(coarseAt), /\.wf-tool,\s*\[data-workflows="workbench"\]\s*\.wf-add\s*\{\s*min-width:\s*44px;\s*min-height:\s*44px;\s*\}/);
});

test("workflows deleted workflow title uses locale dictionary and cross-realm ActionError shapes are preserved", async t => {
  const db = openTestSqlite(":memory:");
  t.after(() => db.close());
  db.exec(WORKFLOWS_DATABASE.schema);
  const store = new WorkflowsStore({
    get: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).get(...params),
    all: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...params),
    run: (sql, params = []) => db.prepare(sql).run(...params),
  }, "p1");
  const workflow = store.create({ title: "Original", chain: { stations: [{ station_id: "s1", plugin: "a" }, { station_id: "s2", plugin: "b" }], links: [{ kind: "manual", title_template: "", body_template: "{body}", instructions: "" }] } });
  const run = store.startInstance(workflow, { plugin: "a", item_id: "i1", title: "Run" });
  store.delete(workflow.workflow_id);

  for (const locale of ["zh", "en", "ja"] as const) {
    const dict = JSON.parse(readFileSync(`plugins/native/workflows/locales/${locale}.json`, "utf8")) as { messages: Record<string, string> };
    assert.ok(dict.messages["workflows.flow.deleted"], `${locale} missing workflows.flow.deleted`);
    assert.ok(dict.messages["workflows.search.action-step"], `${locale} missing workflows.search.action-step`);
  }
  assert.doesNotMatch(pageText("en", "workflows")("workflows.flow.deleted"), /[\u4e00-\u9fff]/);
  assert.doesNotMatch(pageText("en", "workflows")("workflows.search.action-step"), /[\u4e00-\u9fff]/);

  const uninstall = installTextForTest({
    locale: "en",
    packs: [JSON.parse(readFileSync("plugins/native/workflows/locales/en.json", "utf8"))],
    owners: [pluginTextOwner(workflowsManifest)],
  });
  t.after(uninstall);
  const crossRealmForbidden = { code: "actions.forbidden", kind: "forbidden", message: "Denied from another realm", text_key: "workflows.content-client.plugin-unauthorized" };
  const handlers = createWorkflowsActionHandlers("p1", {
    ...ownPartitionStores(fn => fn(store)),
    fixedVersions: emptyFixedVersions,
    textModel: () => ({ available: false, code: "actions.model_required", reason: "No model", text_key: "common.error.model-required" }),
    actions: () => ({ discover: async () => [], check: async () => {}, invoke: async () => { throw crossRealmForbidden; } }),
    content: () => createWorkflowContentPorts({
      discover: async () => { throw crossRealmForbidden; },
      discoverOne: async () => undefined,
      invoke: async () => { throw crossRealmForbidden; },
    }),
  });
  const service = new ActionService();
  service.registerProvider({
    provider: { provider_id: WORKFLOWS_PLUGIN_ID, title: "Workflows", kind: "plugin", project_id: "p1" },
    definitions: [workflowsActions.instance],
    handlers: handlers.filter(h => h.capability_id === workflowsActions.instance.capability_id),
  });
  const answer = await service.invoke(
    { actor_id: "u1", project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: WORKFLOWS_ACTION_PERMISSIONS },
    workflowsActions.instance,
    { id: run.instance_id },
  ) as { workflow_title: string; instance: { chain: { stations: { availability?: { available: boolean; reason?: string } }[] } } };
  assert.equal(answer.workflow_title, pageText("en", "workflows")("workflows.flow.deleted"));
  assert.equal(answer.instance.chain.stations[0]?.availability?.available, false);
  assert.equal(answer.instance.chain.stations[0]?.availability?.reason, pageText("en", "workflows")("workflows.content-client.plugin-unauthorized"));
});

test("workflows README matches current observation fact and stays under 20 KB", () => {
  const readme = readFileSync("plugins/native/workflows/README.md");
  assert.ok(readme.byteLength <= 20_480, `README is ${readme.byteLength} bytes`);
  const text = readme.toString("utf8");
  assert.doesNotMatch(text, /io\.molis\.work\.native\.workflows\.step/);
  assert.match(text, /738c293f-f4f6-4752-9526-2580d65c2ae4\.step/);
});
