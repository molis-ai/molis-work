import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { SchedulePluginRouteTable, SCHEDULE_NATIVE_PLUGIN_ROUTES } from "./schedule-direct-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import {
  MolisWorkLocalHost, installHostUiText, molisWorkHostProjectReference, registeredBuiltinText, runWithLocale, runWithRegisteredText, withConnectorConnections,
} from "@molis-ai/molis-work-app-local-host";
import {
  SCHEDULE_ACTION_PERMISSIONS, SCHEDULE_CLIENT_FACTORY_SCRIPT, createScheduleRouteHandlers, scheduleActions as s, scheduleManifest, scheduleUiContribution,
  type ScheduleUiModel,
} from "@molis-ai/molis-work-plugin-schedule";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { directScheduleActions } from "./schedule-direct-actions.js";
import { scheduleHost, zh } from "./fixtures/schedule-host.js";
import { chinesePagePacks, installPageClientText } from "./fixtures/page-text-packs.js";
import { initializeBoard } from "./fixtures/goals-board.js";
import { directoriesOf } from "./fixtures/catalog-host.js";

// W2-18 decision 3: creating a scheduled task without a model or a bound workspace shows a hint in the form and still
// allows creation. The workspace is what the runner checks when it wakes up; the model is read from the model catalog as a
// stand-in for the Prologue runtime the runner needs (the hint is advice, not a guarantee).

const verified: ProjectWorkspaceRef = { workspace_id: "w1", canonical_path: "/tmp/schedule-readiness", realpath_verified: true, display_name: "readiness" };

async function withHome<T>(run: (home: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "schedule-readiness-"));
  const previous = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  try { return await run(home); }
  finally {
    resetSecretStoreCache();
    if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous;
    await rm(home, { recursive: true, force: true });
  }
}
/** A text model the way settings saves it: a connection holding the key, and a provider entry pointing at it. */
async function configureModel(home: string, withCatalog: ReturnType<MolisWorkLocalHost["configurePersonalPlanning"]>): Promise<void> {
  await withCatalog({ homeDirectory: home }, catalog => {
    const connection = withConnectorConnections(home, store => {
      const made = store.createToken({ serviceId: "model-api", displayName: "ready", token: "ready-fixture-key" });
      store.assertTarget(made.connection_id, "model-api", "http://127.0.0.1:9");
      return made;
    });
    catalog.models.upsert({ credential_ref: connection.credential_ref!, provider_id: "ready", display_name: "ready", base_url: "http://127.0.0.1:9/v1",
      api_format: "openai-chat-completions", prompt_cache: "off", models: [{ model_id: "ready-model", enabled: true }] });
  });
}

test("the readiness action is a project query that reports what the Host reports, and the route maps to it", { timeout: 60_000 }, async () => withHome(async home => {
  let workspace: ProjectWorkspaceRef | null = null;
  // The Host is bound to no catalog, so it is handed the folders it reads: the output is `workspace` when there is one.
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", workspaceFor: () => workspace, directoriesFor: id => directoriesOf(workspace ? [workspace] : [])(id) });
  const ref = molisWorkHostProjectReference({ databasePath: join(home, "project.sqlite"), projectId: "a" });
  const caller: ActionCallContext = { actor_id: "owner", project_id: "a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SCHEDULE_ACTION_PERMISSIONS };
  try {
    await initializeBoard(host, ref, { actor_id: "owner", idempotency_key: "init" });
    const client = host.actionClient(ref), bound = bindActionClient(client, () => caller);
    const row = (await client.discover(caller)).find(item => item.capability_id === s.readiness.capability_id);
    assert.ok(row, "listed in the one directory");
    assert.equal(s.readiness.operation, "query");
    assert.deepEqual(s.readiness.action.permissions, ["schedule:read"]);
    assert.deepEqual(await bound.invoke(s.readiness, {}), { model: false, workspace: false });
    await assert.rejects(client.invoke({ ...caller, permissions: [] }, s.readiness, {}), { code: "actions.forbidden" });
    await assert.rejects(client.invoke({ ...caller, project_id: "b" }, s.readiness, {}), { code: "actions.scope_mismatch" });

    const routes = new SchedulePluginRouteTable(createScheduleRouteHandlers({ actions: bound }));
    assert.ok(SCHEDULE_NATIVE_PLUGIN_ROUTES.some(route => route.route_id === "schedule.readiness" && route.method === "GET"));
    const get = (pathname: string) => routes.handle({ method: "GET", pathname, query: new URLSearchParams(), body: {} });
    assert.deepEqual((await get("/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/readiness"))?.body, { model: false, workspace: false });
    workspace = verified;
    assert.deepEqual((await get("/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/readiness"))?.body, { model: false, workspace: true }, "read each time, so a model or folder added later shows up");
    workspace = { ...verified, realpath_verified: false };
    assert.deepEqual(await bound.invoke(s.readiness, {}), { model: false, workspace: false }, "an unverified directory does not count");
    workspace = verified;
    await configureModel(home, host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog);
    assert.deepEqual(await bound.invoke(s.readiness, {}), { model: true, workspace: true }, "the public model service reads settings saved after activation");

    // Missing both never stops a task from being made: the hint is advice, not a gate.
    workspace = null;
    const created = await routes.handle({ method: "POST", pathname: "/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/tasks", query: new URLSearchParams(),
      body: { title: "晨报", instructions: "汇总未读", time: "08:30" } });
    assert.equal(created?.status, 201);
    const listed = await bound.invoke(s.list, {});
    assert.equal(listed.tasks.length, 1);
    assert.equal(listed.tasks[0]!.enabled, true, "and it is enabled as before");
  } finally { await host.close(); }
}));

test("a Host that gives no readiness check answers the way other missing host ports do, and the route says why", async () => {
  const unused = () => { throw new Error("unused"); };
  const bound = directScheduleActions({ listJobs: () => [], setEnabled: unused, listTasks: () => [], pageTasks: unused, getTask: unused, createTask: unused, updateTask: unused,
    deleteTask: unused, setTaskEnabled: unused, openTask: unused });
  const routes = new SchedulePluginRouteTable(createScheduleRouteHandlers({ actions: bound }));
  const answered = await routes.handle({ method: "GET", pathname: "/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/readiness", query: new URLSearchParams(), body: {} }).catch(actionErrorResponse);
  assert.deepEqual([answered?.status, (answered?.body as { code: string }).code], [503, "actions.unredeemed"]);
});

function renderReadinessForm(): string {
  installHostUiText();
  const words = registeredBuiltinText(scheduleManifest);
  assert.ok(words);
  const primitives: ScheduleUiModel["primitives"] = { escape: String, icon: name => `<i data-icon="${name}"></i>`, text: zh, formatDate: value => value };
  const model = { route_prefix: "/projects/p1", shown_plugins: [builtinPluginUuid("schedule")], data: { jobs: [], tasks: [] }, primitives };
  return runWithLocale("zh", () => runWithRegisteredText(words, () => scheduleUiContribution.render({
    contribution_id: "io.molis.work.native.schedule.ui.v1", surface: "workbench", model,
  })));
}

test("the new-task form carries two hidden hints, one per missing thing, and nothing in it blocks creating", () => {
  const html = renderReadinessForm();
  // The form is written in the detail pane (batch 18, decided 2026-11-04: no dialog).
  assert.doesNotMatch(html, /data-schedule-create-dialog|<dialog[^>]*data-schedule-create/, "creating opens no dialog");
  const form = html.slice(html.indexOf("data-schedule-create-pane"), html.indexOf("</section>", html.indexOf("data-schedule-create-pane")));
  for (const kind of ["model", "workspace"]) {
    const hint = new RegExp(`<div[^>]*data-schedule-hint="${kind}"[^>]*>`).exec(form)?.[0];
    assert.ok(hint, `a hint for ${kind}`);
    assert.match(hint, /\bhidden\b/, "shown only once the Host says it is missing");
    assert.match(hint, /role="status"/);
  }
  assert.match(form, /还没有设置可用的 AI 模型/);
  assert.match(form, /还没有添加文件夹/);
  assert.match(form, /你可以先建好任务/, "says the task can still be created");
  assert.match(form, /<button class="mw-btn mw-btn--primary" type="submit">/);
  assert.doesNotMatch(form, /type="submit"[^>]*disabled/);
});

test("each hint says where to fix it with a plain link: the model settings, and the project's folder settings", () => {
  const html = renderReadinessForm();
  const hint = (kind: string) => new RegExp(`<div[^>]*data-schedule-hint="${kind}"[^>]*>([\\s\\S]*?)</div>`).exec(html)?.[1] ?? "";
  assert.match(hint("model"), /<a href="\/settings\/models"[^>]*>打开模型设置<\/a>/, "the model settings are global, so the link carries no project prefix");
  assert.match(hint("workspace"), /<a href="\/projects\/p1\/settings\/workspaces"[^>]*>打开文件夹设置<\/a>/, "the project's folders are bound in this project's settings, on the folders page");
  assert.doesNotMatch(hint("model"), /“模型设置”/, "the sentence no longer names a place the person cannot click");
  // .mw-alert is a grid: a link that is a direct child of the alert would drop to its own row and stretch to the full width,
  // so its hit area and focus ring would cover the line. The sentence and its link share one span, and the link keeps its own text's width.
  // A <p> is no alert box either: its default margins add to the grid gap and push the two hints apart (the design system's alert is a div).
  for (const kind of ["model", "workspace"]) {
    assert.match(hint(kind), /^<span>[^<]*<a [^>]*>[^<]*<\/a><\/span>$/, `${kind}: the sentence and its link are one grid item`);
    assert.match(hint(kind), /<a [^>]*style="white-space:nowrap"/, `${kind}: a narrow form moves the whole link to the next line instead of breaking its words`);
  }
  assert.doesNotMatch(html, /<p[^>]*data-schedule-hint/, "the hints are divs, like the design system's alert");
});

// The form asks the Host each time it opens for a new task. The answer belongs to that opening: if the person has since left the
// form and opened an edit, or opened the new-task form again, an earlier answer that lands late must not speak for it.
type Listener = (event: unknown) => void | Promise<void>;
interface FakeNode {
  hidden: boolean; open: boolean; value: string; textContent: string; checked: boolean; disabled: boolean; inert: boolean; scrollTop: number; tabIndex: number;
  dataset: Record<string, string>; listeners: Record<string, Listener[]>;
  classList: { toggle(): void; add(): void; remove(): void };
  addEventListener(type: string, fn: Listener): void; removeEventListener(): void; setAttribute(): void; getAttribute(): null; getAttributeNames(): string[]; hasAttribute(): boolean; removeAttribute(): void; toggleAttribute(): boolean; matches(): boolean; reset(): void; focus(): void;
  showModal(): void; close(): void; closest(): null; remove(): void; append(): void; replaceChildren(): void; reportValidity(): boolean;
  querySelector(selector: string): FakeNode; querySelectorAll(selector: string): FakeNode[];
}
function fakeNode(dataset: Record<string, string> = {}): FakeNode {
  const parts = new Map<string, FakeNode>();
  const node: FakeNode = {
    hidden: false, open: false, value: "", textContent: "", checked: false, disabled: false, inert: false, scrollTop: 0, tabIndex: 0, dataset, listeners: {},
    classList: { toggle() {}, add() {}, remove() {} },
    addEventListener(type, fn) { (node.listeners[type] ??= []).push(fn); }, removeEventListener() {}, setAttribute() {}, getAttribute() { return null; },
    getAttributeNames() { return []; }, hasAttribute() { return false; }, removeAttribute() {}, toggleAttribute() { return false; }, matches() { return false; },
    reset() {}, focus() {}, showModal() { node.open = true; }, close() { node.open = false; }, closest() { return null; }, remove() {}, append() {}, replaceChildren() {},
    reportValidity: () => true,
    querySelector(selector) { let found = parts.get(selector); if (!found) { found = fakeNode(); parts.set(selector, found); } return found; },
    querySelectorAll() { return []; },
  };
  return node;
}

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

async function scheduleDialog() {
  const workbench = fakeNode(), list = fakeNode();
  const hints = new Map([["model", fakeNode({ scheduleHint: "model" })], ["workspace", fakeNode({ scheduleHint: "workspace" })]]);
  for (const hint of hints.values()) hint.hidden = true;
  workbench.querySelectorAll = selector => selector === "[data-schedule-hint]" ? [...hints.values()] : [];
  const pane = workbench.querySelector("[data-schedule-create-pane]"), newButton = workbench.querySelector("[data-schedule-new]");
  pane.hidden = true;
  const asked: Array<(answer: { model: boolean; workspace: boolean }) => Promise<void>> = [];
  const documentListeners: Record<string, Listener[]> = {};
  const saved = { fetch: globalThis.fetch, document: (globalThis as { document?: unknown }).document, storage: Object.getOwnPropertyDescriptor(globalThis, "sessionStorage") };
  Object.assign(globalThis, { document: {
    querySelector: (selector: string) => selector === "[data-schedule-workbench]" ? workbench : selector === "[data-schedule-list]" ? list : null,
    addEventListener: (type: string, fn: Listener) => { (documentListeners[type] ??= []).push(fn); },
  } });
  // The page listens on its own document for a change of language.
  Object.assign(workbench, { ownerDocument: (globalThis as { document?: unknown }).document });
  Object.defineProperty(globalThis, "sessionStorage", { value: { getItem: () => null, removeItem() {} }, configurable: true, writable: true });
  globalThis.fetch = (async (url: string) => {
    // The page asks only whether a task can run now (there is no per-task grant to read, batch 113 P3a).
    assert.match(String(url), /\/api\/plugins\/4bf2ba62-9fbf-4992-afb8-a439d8224336\/readiness$/);
    return new Promise<Response>(resolve => {
      asked.push(async answer => { resolve(new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } })); await flush(); });
    });
  }) as typeof fetch;
  const restoreText = installPageClientText("zh", chinesePagePacks("schedule"));
  const factory = Function(`return (${SCHEDULE_CLIENT_FACTORY_SCRIPT})`)() as (host: unknown) => void;
  factory(scheduleHost());
  const detail = fakeNode();
  detail.querySelector("h1").textContent = "晨报";
  detail.querySelector("[data-schedule-task-notify]").value = "true";
  const edit = { dataset: { scheduleTaskEdit: "T1" }, closest: (selector: string) => selector === "[data-schedule-detail]" ? detail : null };
  return {
    asked, form: { get open() { return !pane.hidden; } },
    shown: () => [...hints].filter(([, hint]) => !hint.hidden).map(([kind]) => kind),
    openNew: async () => { await newButton.listeners.click![0]!({}); await flush(); },
    openEdit: async () => {
      // Every click listener on the workbench sees the click and picks out its own target, as in a browser.
      for (const listener of workbench.listeners.click ?? []) await listener({ target: { closest: (selector: string) => selector === "[data-schedule-task-edit]" ? edit : null } });
      await flush();
    },
    close: () => { pane.hidden = true; },
    modelReady: async () => { for (const listener of documentListeners["molis-work:model-ready"] ?? []) await listener({}); await flush(); },
    setDraft: (title: string, instructions: string) => {
      const form = workbench.querySelector("[data-schedule-create-form]");
      form.querySelector("[name=title]").value = title;
      form.querySelector("[name=instructions]").value = instructions;
    },
    draft: () => {
      const form = workbench.querySelector("[data-schedule-create-form]");
      return { title: form.querySelector("[name=title]").value, instructions: form.querySelector("[name=instructions]").value };
    },
    clickHint: async (kind: string, link: boolean) => {
      const target = { closest: (selector: string) => link && selector === "a" ? {} : null };
      for (const listener of hints.get(kind)!.listeners.click ?? []) await listener({ target });
      for (const listener of workbench.listeners.click ?? []) await listener({ target });
    },
    restore() {
      restoreText();
      globalThis.fetch = saved.fetch; Object.assign(globalThis, { document: saved.document });
      if (saved.storage) Object.defineProperty(globalThis, "sessionStorage", saved.storage); else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    },
  };
}
test("a readiness answer that lands late does not speak for the edit form or for a later opening of the new-task form", async () => {
  const page = await scheduleDialog();
  try {
    await page.openNew();
    assert.equal(page.asked.length, 1, "asked when the new-task form opened");
    assert.deepEqual(page.shown(), [], "nothing is claimed until the Host answers");
    await page.asked[0]!({ model: false, workspace: false });
    assert.deepEqual(page.shown(), ["model", "workspace"], "an answer for the opening that asked is shown");

    // New, closed before the answer comes, then an edit: the edit form shows no hints, whatever lands.
    page.close();
    await page.openNew();
    page.close();
    await page.openEdit();
    assert.equal(page.form.open, true);
    assert.deepEqual(page.shown(), [], "an edit shows none");
    await page.asked[1]!({ model: false, workspace: false });
    assert.deepEqual(page.shown(), [], "and the new-task form's late answer does not unhide them");

    // New, closed, new again: only the answer to the latest opening counts, in whatever order they arrive.
    page.close();
    await page.openNew();
    page.close();
    await page.openNew();
    assert.equal(page.asked.length, 4);
    await page.asked[2]!({ model: false, workspace: false });
    assert.deepEqual(page.shown(), [], "an earlier opening's answer says nothing about this one");
    await page.asked[3]!({ model: true, workspace: false });
    assert.deepEqual(page.shown(), ["workspace"], "the latest opening's answer");
    await page.asked[2]!({ model: false, workspace: true });
    assert.deepEqual(page.shown(), ["workspace"], "and is not replaced by an older one that arrives after it");
  } finally { page.restore(); }
});

// The page that showed "no model" listens for molis-work:model-ready (skills/molis-prologue-ai/SKILL.md step 6). The browser journey is in
// settings-return-trips.e2e.test.ts; here the rules of the form around it.
test("a model that becomes ready takes its hint away from the new-task form that is open, and from no other form", async () => {
  const page = await scheduleDialog();
  try {
    await page.modelReady();
    assert.equal(page.asked.length, 0, "no form on screen: the next opening reads for itself");

    await page.openNew();
    await page.asked[0]!({ model: false, workspace: false });
    assert.deepEqual(page.shown(), ["model", "workspace"]);
    await page.modelReady();
    assert.equal(page.asked.length, 2, "the form on screen reads again");
    assert.deepEqual(page.shown(), ["model", "workspace"], "what was shown stays until the new answer comes, nothing blinks");
    await page.asked[1]!({ model: true, workspace: false });
    assert.deepEqual(page.shown(), ["workspace"], "the model is there now; the folder is another matter");
    assert.equal(page.form.open, true, "and the person's form is not touched");

    // The answer is numbered like an opening: one read before the event, landing after the one that followed it, is out of date.
    page.close();
    await page.openNew();
    await page.modelReady();
    assert.equal(page.asked.length, 4);
    await page.asked[3]!({ model: true, workspace: false });
    await page.asked[2]!({ model: false, workspace: false });
    assert.deepEqual(page.shown(), ["workspace"], "the older read does not bring the model hint back");

    // Neither a closed form nor an edit shows hints, so the event has nothing to take away there.
    page.close();
    await page.modelReady();
    await page.openEdit();
    await page.modelReady();
    assert.equal(page.asked.length, 4, "no read for a closed form or an edit");
    assert.deepEqual(page.shown(), [], "and an edit still shows no hint");
  } finally { page.restore(); }
});

test("a link in a hint leaves the form open and preserves the draft while settings open over the page", async () => {
  const page = await scheduleDialog();
  try {
    await page.openNew();
    page.setDraft("Daily digest", "Summarize open risks");
    await page.asked[0]!({ model: false, workspace: false });
    await page.clickHint("model", true);
    await page.clickHint("workspace", true);
    assert.equal(page.form.open, true, "nothing to leave first: the form is part of the page, not a dialog over it");
    assert.deepEqual(page.draft(), { title: "Daily digest", instructions: "Summarize open risks" }, "clicking readiness hint links must not clear the person's draft");
  } finally { page.restore(); }
});
