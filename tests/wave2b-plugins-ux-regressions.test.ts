import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fakeFailureView } from "./fixtures/page-request.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { projectDirectoryActions, projectSettingsCapabilities } from "@molis-ai/molis-work-contracts/modules/projects";
import {
  CODING_DATABASE,
  CODING_PLUGIN_ID,
  createCodingPlugin,
} from "@molis-ai/molis-work-plugin-coding";
import { codingTimelineWords } from "../plugins/native/coding/dist/page/timeline-words.js";
import { createCodingTimeline } from "../plugins/native/coding/dist/page/timeline.js";
import {
  WORKFLOWS_DATABASE,
  WorkflowsStore,
  createWorkflowsActionHandlers,
  ownWorkflowsStores,
  workflowsActions,
} from "@molis-ai/molis-work-plugin-workflows";
import { noWorkflowModel } from "./fixtures/workflows-actions.js";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { chinesePagePacks, installPageClientText, pageTextForPacks, withPagePacks } from "./fixtures/page-text-packs.js";

function openSqlitePort(schema: string) {
  const db = openTestSqlite(":memory:");
  db.exec(schema);
  return {
    db,
    port: {
      get: (sql: string, parameters: readonly unknown[] = []) => db.prepare<unknown[], Record<string, unknown>>(sql).get(...parameters) ?? null,
      all: (sql: string, parameters: readonly unknown[] = []) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...parameters),
      run: (sql: string, parameters: readonly unknown[] = []) => db.prepare(sql).run(...parameters),
      transaction: async <T>(beforeEffect: () => Promise<void>, run: (tx: unknown) => T) => {
        await beforeEffect();
        return db.transaction(() => run({
          get: (sql: string, parameters: readonly unknown[] = []) => db.prepare<unknown[], Record<string, unknown>>(sql).get(...parameters) ?? null,
          all: (sql: string, parameters: readonly unknown[] = []) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...parameters),
          run: (sql: string, parameters: readonly unknown[] = []) => db.prepare(sql).run(...parameters),
        })).immediate();
      },
    },
  };
}

test("Coding P1-20: timeline disables commit draft button when Git handoff is unavailable and workbench bundle has no always-rejecting stub", () => {
  const packs = chinesePagePacks("coding");
  const restore = installPageClientText("zh", packs);
  try {
    const timeline = createCodingTimeline(codingTimelineWords(pageTextForPacks("zh", packs)), () => null, { canCommitDraft: false });
    const footer = {
      className: "coding-run-footer",
      dataset: {} as Record<string, string>,
      innerHTML: "",
      firstElementChild: null,
      querySelector() { return null; },
    };
    const block = {
      lastElementChild: footer,
      querySelector: () => footer,
      append() {},
    };
    withPagePacks("zh", packs, () => {
      timeline.renderFooter(block as never, {
        ref: { runtime_id: "prologue", session_id: "rt-1", run_id: "r-1" },
        phase: "completed",
        started_at: "2026-12-13T00:00:00.000Z",
        ended_at: "2026-12-13T00:00:05.000Z",
        activity: [{ name: "write", activity_kind: "file-change", state: "completed", target: "src/app.ts", at: "2026-12-13T00:00:02.000Z" }],
        turns: [],
      } as never, 0, true, false);
    });
    assert.match(footer.innerHTML, /data-coding-commit-round="r-1"[^>]*disabled[^>]*aria-disabled="true"/, "commit button is disabled upfront when offerCommitDraft is unavailable");
    assert.match(footer.innerHTML, /Git 面板暂不可用/, "disabled commit button explains why Git handoff is unavailable");
    assert.doesNotMatch(
      readFileSync("plugins/native/coding/dist/client.mjs", "utf8"),
      /offerCommitDraft\s*:\s*\(\)\s*=>\s*Promise\.reject/,
      "production coding workbench bundle must not pass a guaranteed-reject offerCommitDraft stub",
    );
  } finally {
    restore();
  }
});

test("Coding P0-10 & P1-26: coding.files has zero 30s TTL, isolates concurrent abort/revocation, and coding.select-goal checks C-09 before storage delete", async t => {
  const dir = mkdtempSync(join(tmpdir(), "coding-wave2b-"));
  const { db, port } = openSqlitePort(CODING_DATABASE.schema);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  writeFileSync(join(dir, "initial.ts"), "export const a = 1;\n");
  const diskFiles = ["initial.ts"];
  let dirScans = 0;
  let scanGate: Promise<void> | null = null;
  let scanEntered: (() => void) | null = null;
  const storageMap = new Map<string, string>();
  const storageDeletes: string[] = [];
  const storageSets: string[] = [];
  let sentDelegations = 0;
  let pluginActions = new Map<string, (caller: unknown, input: unknown) => Promise<unknown>>();

  const context: PluginStartContext = {
    plugin_id: CODING_PLUGIN_ID,
    provider_id: "coding-provider",
    deployment: "local",
    install_id: "coding-test-install",
    installation_generation: "1",
    project_id: "proj-1",
    actor_id: "user-1",
    host_started_at: "2026-12-13T00:00:00.000Z",
    grants: ["workspace:read", "storage:private", "goals:read", "goals:write", "model:read"],
    requireGrant() {},
    services: {
      database: port as never,
      storage: {
        get: (key: string) => storageMap.get(key) ?? null,
        set: (key: string, value: string) => { storageSets.push(key); storageMap.set(key, value); },
        delete: (key: string) => { storageDeletes.push(key); storageMap.delete(key); },
      } as never,
      actions: {
        availability: () => ({ available: true }),
        discover: () => [],
        discoverOne: (ref: { capability_id: string }) => ({
          capability_id: ref.capability_id,
          provider: { provider_id: "coding-provider", plugin_install_id: "coding-test-install" },
          availability: { available: true },
        }),
        invoke: async (definition: { capability_id: string }, input: unknown, control?: {
          signal?: AbortSignal;
          beforeEffect?: () => Promise<void>;
          assert_authority_current?: () => void;
        }) => {
          const own = pluginActions.get(definition.capability_id);
          if (own) {
            return own({
              actor_id: "user-1",
              project_id: "proj-1",
              audience: "user",
              principal: { kind: "human", entry: "workbench" },
              permissions: [...context.grants],
              signal: control?.signal,
              beforeEffect: control?.beforeEffect ?? (async () => {}),
              assert_authority_current: control?.assert_authority_current ?? (() => {}),
            }, input);
          }
          if (definition.capability_id === projectSettingsCapabilities.runtime.capability_id) {
            return null;
          }
          if (definition.capability_id === projectDirectoryActions.get.capability_id) {
            return { directories: [{ workspace_id: "ws-1", canonical_path: dir, realpath_verified: true, default: true }] };
          }
          if (definition.capability_id === workspaceReadActions.file.capability_id) {
            dirScans += 1;
            scanEntered?.();
            if (scanGate) await scanGate;
            control?.signal?.throwIfAborted();
            return {
              outcome: "directory",
              truncated: false,
              entries: diskFiles.map(name => ({ kind: "file", name, path: [name] })),
            };
          }
          if (definition.capability_id === agent.listRuntimes.capability_id) {
            return [{ runtime_id: "prologue", display_name: "Prologue", capabilities: { "session.create": "supported", "run.start": "supported", "session.message": "supported", mcp: "unsupported" } }];
          }
          if (definition.capability_id === agent.createSession.capability_id) {
            return { runtime_id: "prologue", session_id: `rt-${Math.random()}` };
          }
          if (definition.capability_id === agent.sendPeopleMessage.capability_id) {
            sentDelegations += 1;
            return { message_id: "msg-1", state: "queued" };
          }
          return [];
        },
      } as never,
      ui: { invalidate() {} } as never,
      background: { keep: () => ({ stop() {}, done: Promise.resolve() }), start: () => ({ stop() {}, done: Promise.resolve() }) } as never,
    },
  };

  const contribution = await createCodingPlugin().start(context);
  pluginActions = new Map((contribution.actions ?? []).map(binding => [binding.capability_id, binding.handle as (caller: unknown, input: unknown) => Promise<unknown>]));
  const createSession = contribution.routes!.find(r => r.route_id === "coding.create-session")!;
  const filesRoute = contribution.routes!.find(r => r.route_id === "coding.files")!;
  const selectGoal = contribution.routes!.find(r => r.route_id === "coding.select-goal")!;
  const delegateRoute = contribution.routes!.find(r => r.route_id === "coding.delegate")!;

  const created = await createSession.handle({
    method: "POST", pathname: "/sessions", params: {}, query: {}, body: { title: "S1" }, actor_id: "user-1",
    execution: { beforeEffect: async () => {}, assert_authority_current: () => {} },
  } as never);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const sessionId = (created.body as { session: { session_id: string } }).session.session_id;

  // 1. Live files with ZERO 30s stale TTL: newly created file appears immediately on the very next request.
  const firstFiles = await filesRoute.handle({
    method: "GET", pathname: `/sessions/${sessionId}/files`, params: { sessionId }, query: { workspace_id: "ws-1" }, body: {}, actor_id: "user-1",
    execution: { beforeEffect: async () => {}, assert_authority_current: () => {} },
  } as never);
  assert.equal(firstFiles.status, 200);
  assert.deepEqual(firstFiles.body, { entries: [{ path: "initial.ts", kind: "file" }], truncated: false });

  diskFiles.push("brand-new.ts");
  const secondFiles = await filesRoute.handle({
    method: "GET", pathname: `/sessions/${sessionId}/files`, params: { sessionId }, query: { workspace_id: "ws-1" }, body: {}, actor_id: "user-1",
    execution: { beforeEffect: async () => {}, assert_authority_current: () => {} },
  } as never);
  assert.equal(secondFiles.status, 200);
  assert.deepEqual(secondFiles.body, { entries: [{ path: "brand-new.ts", kind: "file" }, { path: "initial.ts", kind: "file" }], truncated: false },
    "new file appears immediately with no 30s TTL");

  // 2. Concurrent coding.files coalesces into one scan; aborting Caller 1 does NOT kill Caller 2; revoked Caller 3 is refused.
  const scansBefore = dirScans;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  scanEntered = () => entered.resolve();
  scanGate = release.promise;
  const abort1 = new AbortController();
  let caller3Allowed = true;
  const c1 = filesRoute.handle({
    method: "GET", pathname: `/sessions/${sessionId}/files`, params: { sessionId }, query: { workspace_id: "ws-1" }, body: {}, actor_id: "user-1",
    execution: { signal: abort1.signal, beforeEffect: async () => { abort1.signal.throwIfAborted(); }, assert_authority_current: () => { abort1.signal.throwIfAborted(); } },
  } as never);
  await entered.promise;
  const c2 = filesRoute.handle({
    method: "GET", pathname: `/sessions/${sessionId}/files`, params: { sessionId }, query: { workspace_id: "ws-1" }, body: {}, actor_id: "user-1",
    execution: { beforeEffect: async () => {}, assert_authority_current: () => {} },
  } as never);
  const c3 = filesRoute.handle({
    method: "GET", pathname: `/sessions/${sessionId}/files`, params: { sessionId }, query: { workspace_id: "ws-1" }, body: {}, actor_id: "user-1",
    execution: {
      beforeEffect: async () => { if (!caller3Allowed) throw new ActionError("actions.forbidden", "revoked", { text_key: "" }); },
      assert_authority_current: () => { if (!caller3Allowed) throw new ActionError("actions.forbidden", "revoked", { text_key: "" }); },
    },
  } as never);
  // Wait for c2 and c3 to finish their pre-coalescer projectFolders read and join the in-flight scan.
  await new Promise(resolve => setImmediate(resolve));
  abort1.abort();
  caller3Allowed = false;
  scanGate = null;
  scanEntered = null;
  release.resolve();
  const [r1, r2, r3] = await Promise.all([c1, c2, c3]);
  assert.notEqual(r1.status, 200, "aborted caller 1 did not receive files");
  assert.equal(r2.status, 200, "surviving caller 2 received files despite caller 1 abort");
  assert.equal(r3.status, 403, "revoked caller 3 refused before receiving coalesced files");
  assert.equal(dirScans - scansBefore, 1, "all three callers coalesced onto one live directory scan");

  // 3. C-09: coding.select-goal (clearing goal_id: null) checks beforeWrite AFTER setGoal before calling storage.delete.
  storageMap.set(`goal-context:${sessionId}`, JSON.stringify({ snapshot: {} }));
  let beforeWriteCalls = 0;
  const revokedAfterSetGoal = await selectGoal.handle({
    method: "PUT", pathname: `/sessions/${sessionId}/goal`, params: { sessionId }, query: {}, body: { goal_id: null }, actor_id: "user-1",
    execution: {
      beforeEffect: async () => {
        beforeWriteCalls += 1;
        // Call 1: route-entry POST/PUT guard, Call 2: inside setGoal transaction; Call 3: post-setGoal before storage.delete.
        if (beforeWriteCalls >= 3) throw new ActionError("actions.forbidden", "revoked after setGoal", { text_key: "" });
      },
      assert_authority_current: () => {},
    },
  } as never);
  assert.equal(revokedAfterSetGoal.status, 403, "revocation after setGoal fails closed");
  assert.equal(storageDeletes.includes(`goal-context:${sessionId}`), false, "post-revocation storage.delete was blocked");

  // 4. C-09: coding.delegate checks beforeWrite AFTER runtimeSession before dispatching sendPeopleMessage.
  let delegateBeforeCalls = 0;
  let createSessionCalls = 0;
  const originalInvoke = context.services!.actions!.invoke;
  (context.services!.actions as { invoke: typeof originalInvoke }).invoke = async (definition, input, control) => {
    if (definition.capability_id === agent.createSession.capability_id) {
      createSessionCalls += 1;
      return { runtime_id: "prologue", session_id: `rt-${createSessionCalls}` } as never;
    }
    return originalInvoke(definition, input, control);
  };
  const revokedBeforeSend = await delegateRoute.handle({
    method: "POST", pathname: `/sessions/${sessionId}/delegations`, params: { sessionId }, query: {}, body: { task: "委派任务" }, actor_id: "user-1",
    execution: {
      beforeEffect: async () => {
        delegateBeforeCalls += 1;
        // Let runtimeSession(target) finish (2nd create-session), then revoke right before sendPeopleMessage.
        if (createSessionCalls >= 2) throw new ActionError("actions.forbidden", "revoked before dispatch", { text_key: "" });
      },
      assert_authority_current: () => {},
    },
  } as never);
  assert.equal(revokedBeforeSend.status, 403, "delegation revoked after runtimeSession fails closed");
  assert.equal(sentDelegations, 0, "sendPeopleMessage never dispatched after post-await revocation");
  assert.ok(delegateBeforeCalls >= 2);
  assert.equal(storageSets.some(key => key.startsWith("materials:")), false);
});

test("Cognia P2: switching domain, source, or clearing filters immediately clears hidden selections", async t => {
  const packs = chinesePagePacks("cognia");
  const restoreText = installPageClientText("zh", packs);
  const g = globalThis as Record<string, unknown>;
  const saved = {
    document: g.document,
    window: g.window,
    Element: g.Element,
    HTMLElement: g.HTMLElement,
    HTMLInputElement: g.HTMLInputElement,
    molisWorkRequest: g.molisWorkRequest,
  };
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const makeNode = (matchesList: readonly string[] = []) => {
    const node = {
      value: "",
      textContent: "",
      innerHTML: "",
      hidden: false,
      disabled: false,
      title: "",
      open: false,
      checked: false,
      dataset: {} as Record<string, string>,
      matches: (sel: string) => matchesList.some(item => sel.split(",").map(s => s.trim()).includes(item)),
      closest: (sel: string) => (matchesList.some(item => sel.split(",").map(s => s.trim()).includes(item)) ? node : null),
      querySelector: () => null,
      querySelectorAll: () => [],
      insertAdjacentHTML() {},
      toggleAttribute() {},
      setAttribute() {},
      addEventListener(type: string, fn: (event: unknown) => void) {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      showModal() { node.open = true; },
      close() { node.open = false; },
      focus() {},
    };
    return node;
  };
  const domainSelect = makeNode(["[data-cognia-domain]"]);
  const sourceSelect = makeNode(["[data-cognia-source]"]);
  const searchInput = makeNode(["[data-cognia-search]"]);
  const selectedEl = makeNode(["[data-cognia-selected]"]);
  const rowsEl = makeNode(["[data-cognia-rows]"]);
  const modelEl = makeNode(["[data-cognia-model]"]);
  const noticeEl = makeNode(["[data-cognia-notice]"]);
  const manageEl = makeNode([".cognia-manage"]);
  const dialogEl = makeNode(["[data-cognia-dialog]"]);
  const formEl = makeNode(["[data-cognia-form]"]);
  const contentEl = makeNode(["[data-cognia-dialog-content]"]);
  const submitEl = makeNode(["[data-cognia-dialog-submit]"]);
  const modelSettingsBtn = makeNode(["[data-cognia-action=model-settings]"]);
  const synthBtn = makeNode(['[data-cognia-action="synthesize"]']);
  const queryBtn = makeNode(['[data-cognia-action="query"]']);
  const synthCurBtn = makeNode(['[data-cognia-action="synthesize-current"]']);
  const bySelector = new Map<string, ReturnType<typeof makeNode>>([
    ["[data-cognia-domain]", domainSelect],
    ["[data-cognia-source]", sourceSelect],
    ["[data-cognia-search]", searchInput],
    ["[data-cognia-selected]", selectedEl],
    ["[data-cognia-rows]", rowsEl],
    ["[data-cognia-model]", modelEl],
    ["[data-cognia-notice]", noticeEl],
    [".cognia-manage", manageEl],
    ["[data-cognia-dialog]", dialogEl],
    ["[data-cognia-form]", formEl],
    ["[data-cognia-dialog-content]", contentEl],
    ["[data-cognia-dialog-submit]", submitEl],
    ["[data-cognia-action=model-settings]", modelSettingsBtn],
    ['[data-cognia-action="synthesize"]', synthBtn],
    ['[data-cognia-action="query"]', queryBtn],
    ['[data-cognia-action="synthesize-current"]', synthCurBtn],
  ]);
  const root = Object.assign(makeNode(["[data-cognia=workbench]"]), {
    querySelector: (sel: string) => bySelector.get(sel) ?? makeNode(),
    querySelectorAll: () => [],
  });
  class FakeElement {}
  class FakeHTMLElement extends FakeElement {}
  class FakeHTMLInputElement extends FakeHTMLElement {}
  Object.setPrototypeOf(domainSelect, FakeHTMLElement.prototype);
  Object.setPrototypeOf(sourceSelect, FakeHTMLElement.prototype);
  const checkbox = Object.assign(makeNode(["[data-cognia-select]"]), { checked: true, dataset: { cogniaSelect: "m-1" } });
  Object.setPrototypeOf(checkbox, FakeHTMLInputElement.prototype);

  Object.assign(globalThis, {
    Element: FakeElement,
    HTMLElement: FakeHTMLElement,
    HTMLInputElement: FakeHTMLInputElement,
    document: {
      querySelector: (sel: string) => (sel === "[data-cognia=workbench]" ? root : null),
      addEventListener() {},
      removeEventListener() {},
      activeElement: null,
    },
    window: { setTimeout, clearTimeout },
  });
  t.after(() => {
    restoreText();
    Object.assign(globalThis, saved);
  });

  const flush = async () => { for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  const api = async (url: string) => {
    const parsed = new URL(url, "http://cognia.test");
    const domain = parsed.searchParams.get("domain_id") ?? "";
    const items = domain === "d-2"
      ? [{ id: "m-2", title: "Other", path: "other.md", role: "material", domain_id: "d-2", source_id: "manual", revision: 1, updated_at: "2026-12-13T00:00:00.000Z", excerpt: "" }]
      : [{ id: "m-1", title: "First", path: "first.md", role: "material", domain_id: "d-1", source_id: "manual", revision: 1, updated_at: "2026-12-13T00:00:00.000Z", excerpt: "" }];
    return {
      items, next_cursor: null, context_complete: true,
      domains: [{ id: "d-1", name: "D1" }, { id: "d-2", name: "D2" }],
      sources: [], drafts: [], ai_available: true, ai_runtime: "Test", ai_unavailable_reason: null,
    };
  };
  g.molisWorkRequest = async (url: string) => api(url);

  const { default: factory } = await import("../plugins/native/cognia/dist/client.mjs");
  factory({
    root,
    scope: { alive: true, signal: new AbortController().signal, own() {}, assertCurrent() {} },
    pluginRoute: (tail: string) => `/api/plugins/cognia${tail}`,
    route: (tail: string) => tail,
    pluginId: "cognia-uuid",
    confirm: async () => true,
    prompt: async () => null,
    returns: { remember() {}, resume() {}, arrived: () => Promise.resolve(null) },
  });
  await flush();

  // Select m-1.
  for (const fn of listeners.get("change") ?? []) fn({ target: checkbox });
  assert.match(selectedEl.textContent, /1/, "selection count shows 1 selected item");

  // Switch domain filter to d-2: hidden selection m-1 must be cleared immediately and after reload.
  domainSelect.value = "d-2";
  for (const fn of listeners.get("change") ?? []) fn({ target: domainSelect });
  assert.match(selectedEl.textContent, /0/, "switching domain filter immediately clears selected count to 0");
  await flush();
  assert.match(selectedEl.textContent, /0/, "selected count stays 0 after filtered list loads");
});

test("Workflows P2: empty-state example uses live enabled stations (zero hardcoded builtin IDs) and title input guards IME composition", async t => {
  const packs = chinesePagePacks("workflows");
  const restoreText = installPageClientText("zh", packs);
  const g = globalThis as Record<string, unknown>;
  const saved = {
    document: g.document,
    window: g.window,
    Element: g.Element,
    HTMLElement: g.HTMLElement,
    sessionStorage: g.sessionStorage,
    MutationObserver: g.MutationObserver,
    molisWorkRequest: g.molisWorkRequest,
  };
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const makeClassList = () => {
    const set = new Set<string>();
    return {
      add: (c: string) => set.add(c),
      remove: (c: string) => set.delete(c),
      contains: (c: string) => set.has(c),
      toggle: (c: string, force?: boolean) => (force === undefined ? (set.has(c) ? (set.delete(c), false) : (set.add(c), true)) : (force ? (set.add(c), true) : (set.delete(c), false))),
    };
  };
  let titleBlurred = false;
  const titleInput = {
    value: "原始标题",
    dataset: {} as Record<string, string>,
    classList: makeClassList(),
    matches: (sel: string) => sel.includes("[data-wf-title]") || sel.includes("input"),
    closest: (sel: string) => (sel.includes("[data-wf-title]") ? titleInput : null),
    blur() { titleBlurred = true; },
    select() {},
    focus() {},
  };
  const exampleBtn = {
    dataset: { wfAction: "example" },
    closest: (sel: string) => (sel.includes("[data-wf-action]") ? exampleBtn : null),
  };
  const fakeOwnerDocument = {
    createElement: () => {
      const tpl = { innerHTML: "", get content() { return tpl.innerHTML; } };
      return tpl;
    },
  };
  const listEl = {
    innerHTML: "",
    ownerDocument: fakeOwnerDocument,
    replaceChildren(content: unknown) { listEl.innerHTML = String(content); },
    dataset: {} as Record<string, string>,
    classList: makeClassList(),
    querySelector: () => null,
    querySelectorAll: () => [],
    contains: () => false,
  };
  const spaceEl = {
    innerHTML: "",
    ownerDocument: fakeOwnerDocument,
    replaceChildren(content: unknown) { spaceEl.innerHTML = String(content); },
    dataset: {} as Record<string, string>,
    classList: makeClassList(),
    hidden: false,
    querySelector: () => null,
    querySelectorAll: () => [],
    contains: () => false,
  };
  const viewEl = {
    innerHTML: "",
    ownerDocument: fakeOwnerDocument,
    replaceChildren(content: unknown) { viewEl.innerHTML = String(content); },
    dataset: {} as Record<string, string>,
    classList: makeClassList(),
    querySelector: (sel: string) => (sel === "[data-wf-title]" ? titleInput : null),
    querySelectorAll: () => [],
  };
  const popEl = { matches: () => false, contains: () => false, dataset: {} as Record<string, string>, classList: makeClassList(), hidePopover() {}, addEventListener() {} };
  const dlgEl = { open: false, dataset: {} as Record<string, string>, classList: makeClassList(), querySelector: () => null, close() {}, addEventListener() {} };
  const formEl = { addEventListener() {}, requestSubmit() {} };
  const toastEl = { innerHTML: "", hidden: true, offsetWidth: 0, dataset: {} as Record<string, string>, classList: makeClassList(), setAttribute() {}, removeAttribute() {}, addEventListener() {} };
  const failures = fakeFailureView();
  const root = {
    hidden: false,
    append() {},
    dataset: { wfMode: "list" } as Record<string, string>,
    classList: makeClassList(),
    contains: () => true,
    setAttribute() {},
    querySelector: (sel: string) => {
      if (sel === "[data-wf-list]") return listEl;
      if (sel === "[data-wf-workspace]") return spaceEl;
      if (sel === "[data-wf-view]") return viewEl;
      if (sel === "[data-wf-pop]") return popEl;
      if (sel === "[data-wf-dialog]") return dlgEl;
      if (sel === "[data-wf-dialog-form]") return formEl;
      if (sel === "[data-wf-toast]") return toastEl;
      return null;
    },
    querySelectorAll: () => [],
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
  };
  const posted: Array<{ path: string; body: Record<string, unknown> }> = [];
  const extA = "11111111-1111-4111-8111-111111111111";
  const extB = "22222222-2222-4222-8222-222222222222";
  const extC = "33333333-3333-4333-8333-333333333333";
  let currentWorkflow: Record<string, unknown> | null = null;

  class FakeElement {}
  class FakeHTMLElement extends FakeElement {}
  Object.assign(globalThis, {
    Element: FakeElement,
    HTMLElement: FakeHTMLElement,
    document: {
      querySelector: (sel: string) => (sel === "[data-workflows=workbench]" ? root : null),
      activeElement: null,
      createElement: failures.element,
      addEventListener() {},
      removeEventListener() {},
    },
    // The frame's platform helpers the editor uses: its save line is the platform's autosave controller (91B-2).
    window: { setTimeout, clearTimeout, matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {},
      molisAutosave: () => ({ state: "idle", markDirty() {}, flush: async () => true, retry: async () => true, dispose() {} }) },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    molisWorkRequest: Object.assign(async (url: string, init?: { method?: string; body?: unknown }) => {
      const path = url.replace("/api/plugins/workflows/workflows", "");
      if (init?.method === "POST") {
        const body = (typeof init.body === "string" ? JSON.parse(init.body) : init.body) as Record<string, unknown>;
        posted.push({ path, body });
        if (path === "") {
          currentWorkflow = { workflow_id: "wf-1", title: String(body.title ?? ""), revision: 1, stations: (body.chain as { stations: unknown[] }).stations, links: (body.chain as { links: unknown[] }).links };
          return { workflow: currentWorkflow };
        }
        return { workflow: { ...currentWorkflow, ...body, revision: 2 } };
      }
      if (path.startsWith("/wf-1/instances")) return { items: [], next_cursor: null, total: 0 };
      if (path === "/wf-1") return { workflow: currentWorkflow, ai_available: true };
      return {
        items: currentWorkflow ? [{ ...currentWorkflow, instance_count: 0, active_count: 0 }] : [],
        next_cursor: null,
        ai_available: true,
        stations: [
          { plugin: extA, label: "Alpha Source", icon: "rss", supported: true, receives: false },
          { plugin: extB, label: "Beta Triage", icon: "inbox", supported: true, receives: true },
          { plugin: extC, label: "Gamma Docs", icon: "file-text", supported: true, receives: true },
        ],
      };
    }, failures.view),
  });
  t.after(() => {
    restoreText();
    Object.assign(globalThis, saved);
  });

  const flush = async () => { for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  const { default: factory } = await import("../plugins/native/workflows/dist/client.mjs");
  factory({
    root,
    route: (tail: string) => `/api/plugins/workflows${tail}`,
    pluginRoute: (tail: string) => `/api/plugins/workflows${tail}`,
    pluginId: "workflows-uuid",
    scope: { alive: true, signal: new AbortController().signal, own() {}, assertCurrent() {} },
    returns: { remember() {}, resume() {}, arrived: () => Promise.resolve(null), go: () => Promise.resolve(null) },
    view: { embed() {} },
  });
  await flush();

  // 1. Empty-state preview renders live station labels and NEVER hardcodes Feed/Inbox/Pages.
  assert.match(listEl.innerHTML, /Alpha Source/, "empty-state preview renders live station 1 label");
  assert.match(listEl.innerHTML, /Beta Triage/, "empty-state preview renders live station 2 label");
  assert.match(listEl.innerHTML, /Gamma Docs/, "empty-state preview renders live station 3 label");
  assert.doesNotMatch(listEl.innerHTML, /<b>Feed<\/b>|<b>Inbox<\/b>|<b>Pages<\/b>/, "no hardcoded builtin plugin names in empty state");

  // 2. Clicking "Start from this example" posts the live station UUIDs, never "feed"/"inbox"/"pages".
  for (const fn of listeners.get("click") ?? []) await fn({ target: exampleBtn });
  await flush();
  assert.ok(posted.length >= 1, "example click created workflow");
  const createdStations = ((posted[0]!.body.chain as { stations: Array<{ plugin: string }> }).stations).map(s => s.plugin);
  assert.deepEqual(createdStations, [extA, extB, extC], "example workflow uses live enabled station plugin IDs");

  // 3. IME composition guard on [data-wf-title]: Enter/Escape during IME composition must NOT blur or revert title.
  titleInput.value = "原始标题pinyin";
  for (const fn of listeners.get("compositionstart") ?? []) fn({ target: titleInput });
  let enterDefaultPrevented = false;
  for (const fn of listeners.get("keydown") ?? []) {
    fn({ target: titleInput, key: "Enter", isComposing: true, keyCode: 229, preventDefault() { enterDefaultPrevented = true; } });
  }
  assert.equal(titleBlurred, false, "Enter during IME composition does not blur title input");
  assert.equal(enterDefaultPrevented, false, "Enter during IME composition is left to the IME");
  for (const fn of listeners.get("keydown") ?? []) {
    fn({ target: titleInput, key: "Escape", isComposing: true, keyCode: 229, preventDefault() {} });
  }
  assert.equal(titleInput.value, "原始标题pinyin", "Escape during IME composition does not wipe typed text");
  assert.equal(titleBlurred, false, "Escape during IME composition does not blur");
  // After compositionend and the 500ms WebKit IME tail guard, normal Enter blurs cleanly.
  titleInput.value = "新中文标题";
  for (const fn of listeners.get("compositionend") ?? []) fn({ target: titleInput, timeStamp: 100 });
  for (const fn of listeners.get("keydown") ?? []) {
    fn({ target: titleInput, key: "Enter", isComposing: false, keyCode: 13, timeStamp: 600, preventDefault() { enterDefaultPrevented = true; } });
  }
  assert.equal(titleBlurred, true, "Enter after compositionend commits and blurs normally");
});

test("Workflows P0-10: undoStep coalescer survives leader abort when a surviving authorized peer waiter is joined", async t => {
  const { db } = openSqlitePort(WORKFLOWS_DATABASE.schema);
  t.after(() => db.close());
  const store = new WorkflowsStore({
    get: (sql, parameters = []) => db.prepare<unknown[], Record<string, unknown>>(sql).get(...parameters) ?? null,
    all: (sql, parameters = []) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...parameters),
    run: (sql, parameters = []) => db.prepare(sql).run(...parameters),
  }, "proj-1");
  const flow = store.create({
    title: "Undo Coalesce",
    chain: {
      stations: [{ station_id: "s1", plugin: "feed" }, { station_id: "s2", plugin: "pages" }],
      links: [{ kind: "function", title_template: "{{title}}", body_template: "{{body}}", instructions: "" }],
    },
  });
  const undoRef = { provider_id: "tickets", capability_id: "tickets.discard" };
  const instance = store.startInstance(flow, { plugin: "feed", item_id: "item-1", title: "T" });
  store.saveInstance(instance, {
    ...instance,
    status: "done",
    current: 1,
    steps: [
      instance.steps[0]!,
      {
        ...instance.steps[1]!,
        status: "done",
        item: { plugin: "pages", item_id: "doc-1", title: "T" },
        undo: { reference: undoRef, input: { id: 1 } },
        arrived_at: "2026-12-13T00:00:01.000Z",
      },
    ],
  });

  let undoInvocations = 0;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const handlers = createWorkflowsActionHandlers("proj-1", {
    ...ownWorkflowsStores(run => run(store)),
    fixedVersions: {} as never,
    content: () => ({} as never),
    textModel: () => noWorkflowModel,
    actions: (caller) => ({
      discover: async () => [{
        capability_id: undoRef.capability_id,
        provider: { provider_id: undoRef.provider_id, title: "Tickets", kind: "plugin" },
        action: { title: "Discard", description: "Discard", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" } },
        availability: { available: true },
      }] as never,
      check: async () => {},
      invoke: async () => {
        undoInvocations += 1;
        entered.resolve();
        await release.promise;
        caller.signal?.throwIfAborted();
        return { ok: true };
      },
    }),
  });
  const undoHandler = handlers.find(h => h.capability_id === workflowsActions.undoStep.capability_id)!;
  const makeCaller = (signal?: AbortSignal) => ({
    actor_id: "user-1",
    project_id: "proj-1",
    audience: "user" as const,
    principal: { kind: "human" as const, entry: "workbench" as const },
    permissions: ["workflows:read", "workflows:write"],
    signal,
    beforeEffect: async () => { signal?.throwIfAborted(); },
    assert_authority_current: () => { signal?.throwIfAborted(); },
  });

  const leaderAbort = new AbortController();
  const leaderPromise = Promise.resolve(undoHandler.handle(makeCaller(leaderAbort.signal) as never, { id: instance.instance_id, step: 1 }));
  await entered.promise;
  const peerPromise = Promise.resolve(undoHandler.handle(makeCaller() as never, { id: instance.instance_id, step: 1 }));
  // Wait for peerPromise to finish mayUndo and join the in-flight undo coalescer.
  await new Promise(resolve => setImmediate(resolve));
  leaderAbort.abort();
  await assert.rejects(leaderPromise, { name: "AbortError" });
  release.resolve();
  const peerResult = await peerPromise as { instance: { steps: Array<{ undone_at?: string }> } };
  assert.ok(peerResult.instance.steps[1]!.undone_at, "surviving peer waiter completes shared undo after leader aborts");
  assert.equal(undoInvocations, 1, "owner undo was invoked exactly once");
});

test("Workflows P1-03: undoStep activeUndoCaller fails over to surviving peer on leader non-abort revocation and blocks writes when all waiters are revoked", async t => {
  const { db } = openSqlitePort(WORKFLOWS_DATABASE.schema);
  t.after(() => db.close());
  const store = new WorkflowsStore({
    get: (sql, parameters = []) => db.prepare<unknown[], Record<string, unknown>>(sql).get(...parameters) ?? null,
    all: (sql, parameters = []) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...parameters),
    run: (sql, parameters = []) => db.prepare(sql).run(...parameters),
  }, "proj-1");
  const flow = store.create({
    title: "Undo Revoke Failover",
    chain: {
      stations: [{ station_id: "s1", plugin: "feed" }, { station_id: "s2", plugin: "pages" }],
      links: [{ kind: "function", title_template: "{{title}}", body_template: "{{body}}", instructions: "" }],
    },
  });
  const undoRef = { provider_id: "tickets", capability_id: "tickets.discard" };
  const makeInstance = (itemId: string) => {
    const instance = store.startInstance(flow, { plugin: "feed", item_id: itemId, title: "T" });
    return store.saveInstance(instance, {
      ...instance,
      status: "done",
      current: 1,
      steps: [
        instance.steps[0]!,
        {
          station_id: "s2",
          plugin: "pages",
          status: "done",
          item: { plugin: "pages", item_id: `doc-${itemId}`, title: "T" },
          arrived_at: "2026-12-13T00:00:01.000Z",
          handoff: null,
          undo: { reference: undoRef, input: { id: itemId } },
        },
      ],
    });
  };

  let undoInvocations = 0;
  let entered = Promise.withResolvers<void>();
  let release = Promise.withResolvers<void>();
  const handlers = createWorkflowsActionHandlers("proj-1", {
    ...ownWorkflowsStores(run => run(store)),
    fixedVersions: {} as never,
    content: () => ({} as never),
    textModel: () => noWorkflowModel,
    actions: () => ({
      discover: async () => [{
        capability_id: undoRef.capability_id,
        provider: { provider_id: undoRef.provider_id, title: "Tickets", kind: "plugin" },
        action: { title: "Discard", description: "Discard", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" } },
        availability: { available: true },
      }] as never,
      check: async () => {},
      invoke: async () => {
        undoInvocations += 1;
        entered.resolve();
        await release.promise;
        return { ok: true };
      },
    }),
  });
  const undoHandler = handlers.find(h => h.capability_id === workflowsActions.undoStep.capability_id)!;
  const makeRevocableCaller = (isAllowed: () => boolean) => ({
    actor_id: "user-1",
    project_id: "proj-1",
    audience: "user" as const,
    principal: { kind: "human" as const, entry: "workbench" as const },
    permissions: ["workflows:read", "workflows:write"],
    beforeEffect: async () => { if (!isAllowed()) throw new ActionError("actions.forbidden", "revoked", { text_key: "" }); },
    assert_authority_current: () => { if (!isAllowed()) throw new ActionError("actions.forbidden", "revoked", { text_key: "" }); },
  });

  // Case 1: leader loses authority (non-abort) while peer remains authorized -> peer completes and writes undone_at.
  const first = makeInstance("item-1");
  let leaderAllowed = true;
  const leaderPromise = Promise.resolve(undoHandler.handle(makeRevocableCaller(() => leaderAllowed) as never, { id: first.instance_id, step: 1 }));
  await entered.promise;
  const peerPromise = Promise.resolve(undoHandler.handle(makeRevocableCaller(() => true) as never, { id: first.instance_id, step: 1 }));
  await new Promise(resolve => setImmediate(resolve));
  leaderAllowed = false;
  release.resolve();
  await assert.rejects(leaderPromise, { code: "actions.forbidden" });
  const peerResult = await peerPromise as { instance: { steps: Array<{ undone_at?: string; undo_sent_at?: string }> } };
  assert.ok(peerResult.instance.steps[1]!.undone_at, "surviving peer writes undone_at when leader is revoked without aborting");
  assert.equal(peerResult.instance.steps[1]!.undo_sent_at, undefined);
  assert.equal(undoInvocations, 1);

  // Case 2: both leader and peer lose authority (non-abort) -> neither receives result and step stays at undo_sent_at (zero writes).
  entered = Promise.withResolvers<void>();
  release = Promise.withResolvers<void>();
  const second = makeInstance("item-2");
  let lead2 = true, peer2 = true;
  const p1 = Promise.resolve(undoHandler.handle(makeRevocableCaller(() => lead2) as never, { id: second.instance_id, step: 1 }));
  await entered.promise;
  const p2 = Promise.resolve(undoHandler.handle(makeRevocableCaller(() => peer2) as never, { id: second.instance_id, step: 1 }));
  await new Promise(resolve => setImmediate(resolve));
  lead2 = false;
  peer2 = false;
  release.resolve();
  await assert.rejects(p1, { code: "actions.forbidden" });
  await assert.rejects(p2, { code: "actions.forbidden" });
  const persisted = store.instance(second.instance_id).steps[1]!;
  assert.ok(persisted.undo_sent_at, "undo_sent_at kept when all waiters lose authority");
  assert.equal(persisted.undone_at, undefined, "undone_at is NOT written when all waiters are revoked");
});

test("Coding P0-10: coding.state keeps single-flight serialization when queued 'next' waiters all abort while 'current' is still running", async t => {
  const dir = mkdtempSync(join(tmpdir(), "coding-state-gate-"));
  const { db, port } = openSqlitePort(CODING_DATABASE.schema);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  let inFlightReads = 0;
  let maxInFlightReads = 0;
  let totalReads = 0;
  const firstEntered = Promise.withResolvers<void>();
  const firstRelease = Promise.withResolvers<void>();
  let pluginActions = new Map<string, (caller: unknown, input: unknown) => Promise<unknown>>();

  const context: PluginStartContext = {
    plugin_id: CODING_PLUGIN_ID,
    provider_id: "coding-provider",
    deployment: "local",
    install_id: "coding-state-install",
    installation_generation: "1",
    project_id: "proj-state",
    actor_id: "user-1",
    host_started_at: "2026-12-13T00:00:00.000Z",
    grants: ["workspace:read", "storage:private", "goals:read", "goals:write", "model:read"],
    requireGrant() {},
    services: {
      database: port as never,
      storage: { get: () => null, set() {}, delete() {} } as never,
      actions: {
        availability: () => ({ available: true }),
        discover: () => [],
        discoverOne: (ref: { capability_id: string }) => ({
          capability_id: ref.capability_id,
          provider: { provider_id: "coding-provider", plugin_install_id: "coding-state-install" },
          availability: { available: true },
        }),
        invoke: async (definition: { capability_id: string }, input: unknown, control?: {
          signal?: AbortSignal;
          beforeEffect?: () => Promise<void>;
          assert_authority_current?: () => void;
        }) => {
          const own = pluginActions.get(definition.capability_id);
          if (own) {
            return own({
              actor_id: "user-1",
              project_id: "proj-state",
              audience: "user",
              principal: { kind: "human", entry: "workbench" },
              permissions: [...context.grants],
              signal: control?.signal,
              beforeEffect: control?.beforeEffect ?? (async () => {}),
              assert_authority_current: control?.assert_authority_current ?? (() => {}),
            }, input);
          }
          if (definition.capability_id === projectSettingsCapabilities.runtime.capability_id) return null;
          if (definition.capability_id === projectDirectoryActions.get.capability_id) return { directories: [] };
          if (definition.capability_id.startsWith("skills.")) return { skills: [] };
          if (definition.capability_id === agent.availableRoles.capability_id) return [{ role_id: "builder", available: true }];
          if (definition.capability_id === agent.listActions.capability_id) return [];
          if (definition.capability_id === agent.listRuntimes.capability_id) {
            totalReads += 1;
            inFlightReads += 1;
            maxInFlightReads = Math.max(maxInFlightReads, inFlightReads);
            try {
              if (totalReads === 1) {
                firstEntered.resolve();
                await firstRelease.promise;
              }
              control?.signal?.throwIfAborted();
              return [{ runtime_id: "prologue", display_name: "Prologue", capabilities: { "session.create": "supported", "run.start": "supported", "session.message": "supported", mcp: "unsupported" } }];
            } finally {
              inFlightReads -= 1;
            }
          }
          return [];
        },
      } as never,
      ui: { invalidate() {} } as never,
      background: { keep: () => ({ stop() {}, done: Promise.resolve() }), start: () => ({ stop() {}, done: Promise.resolve() }) } as never,
    },
  };

  const contribution = await createCodingPlugin().start(context);
  pluginActions = new Map((contribution.actions ?? []).map(binding => [binding.capability_id, binding.handle as (caller: unknown, input: unknown) => Promise<unknown>]));
  const stateRoute = contribution.routes!.find(r => r.route_id === "coding.state")!;
  const callState = (signal?: AbortSignal) => stateRoute.handle({
    method: "GET",
    pathname: "/state",
    params: {},
    query: {},
    body: {},
    actor_id: "user-1",
    execution: {
      signal,
      beforeEffect: async () => { signal?.throwIfAborted(); },
      assert_authority_current: () => { signal?.throwIfAborted(); },
    },
  } as never);

  // Request A enters "current" and blocks inside readState.
  const reqA = callState();
  await firstEntered.promise;
  // Request B enters "next" behind A, then aborts before A finishes.
  const abortB = new AbortController();
  const reqB = callState(abortB.signal);
  await new Promise(resolve => setImmediate(resolve));
  abortB.abort();
  const resB = await reqB;
  assert.notEqual(resB.status, 200, "aborted queued 'next' caller did not succeed");
  // Request C arrives while A is STILL running; it MUST wait behind A (never run concurrently with A).
  const reqC = callState();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(totalReads, 1, "Request C stayed serialized behind A after B aborted");
  assert.equal(maxInFlightReads, 1, "at most one readState in flight while A runs");
  firstRelease.resolve();
  const [resA, resC] = await Promise.all([reqA, reqC]);
  assert.equal(resA.status, 200);
  assert.equal(resC.status, 200);
  assert.equal(totalReads, 2, "Request C ran its serialized read after A completed");
  assert.equal(maxInFlightReads, 1, "single-flight serialization held throughout");
});
