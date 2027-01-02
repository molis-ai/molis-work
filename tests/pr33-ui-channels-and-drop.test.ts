// Regression tests for PR-33: P1-37 (visible error channels), P1-38 (tab-workspace file drop), and P2-24 (characters view/drawer).
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { ARTIFACT_ORIGINAL_INLINE_MAX_BYTES } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderCharacters } from "@molis-ai/molis-work-app-workbench/testing";
import { renderSideBrowser, SIDE_CONTROLS_SCRIPT } from "../apps/workbench/dist/side-panel.js";
import { pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { browserExport, browserModule } from "./fixtures/workbench-browser-module.js";

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function makeRealm(extra: Record<string, unknown>) {
  const realm: Record<string, unknown> = {
    document: { documentElement: { lang: "en" } },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; },
    Event,
    CustomEvent,
    AbortController,
    AbortSignal,
    CSS: { escape: (value: string) => value },
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
    encodeURIComponent,
    decodeURIComponent,
    URL,
    URLSearchParams,
    Uint8Array,
    btoa: (str: string) => Buffer.from(str, "binary").toString("base64"),
    ...extra,
  };
  realm.globalThis = realm;
  realm.window ??= realm;
  const ctx = vm.createContext(realm);
  vm.runInContext(pageTextScriptForPacks("en", [shippedPagePack("workbench", "en")]), ctx);
  return ctx;
}

// ============================================================================
// P1-37 Part A: Side-panel browser visible error channel ([data-browser-live])
// ============================================================================

test("P1-37 side-panel browser surfaces WS, HTTP, sites toggle, and copy failures visibly with callId/recovery and preserves alert until user acts outside live", async t => {
  const makeNode = (selector: string) => {
    const node = Object.assign(new EventTarget(), {
      selector,
      hidden: selector === "[data-browser-live]" || selector === "[data-browser-pages]" || selector === "[data-browser-sites]" || selector === "[data-search-picker]",
      disabled: false,
      checked: true,
      value: "",
      innerHTML: "",
      textContent: "",
      title: "",
      ariaLabel: "",
      style: {} as Record<string, string>,
      dataset: {} as Record<string, string>,
      matches: () => false,
      contains: () => false,
      closest: () => null as unknown,
      focus() {},
      select() {},
      blur() {},
      click() {},
      getAttribute: () => null,
      setAttribute() {},
      getContext: () => ({ drawImage() {} }),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      querySelector: () => null,
      querySelectorAll: () => [],
      setPointerCapture() {},
    });
    return node;
  };
  const nodes = new Map<string, ReturnType<typeof makeNode>>();
  const getNode = (selector: string) => {
    let found = nodes.get(selector);
    if (!found) {
      found = makeNode(selector);
      nodes.set(selector, found);
    }
    return found;
  };
  const root = getNode("[data-browser]");
  root.querySelector = ((sel: string) => getNode(sel)) as never;
  const live = getNode("[data-browser-live]");
  const sitesBox = getNode("[data-browser-sites]");
  const keys = getNode("[data-browser-keys]");

  const sockets: Array<{ listeners: Record<string, Array<(e: unknown) => void>>; sent: string[] }> = [];
  class FakeWebSocket {
    static OPEN = 1;
    readyState = 1;
    binaryType = "blob";
    listeners: Record<string, Array<(e: unknown) => void>> = {};
    sent: string[] = [];
    constructor() { sockets.push(this); }
    addEventListener(type: string, fn: (e: unknown) => void) { (this.listeners[type] ??= []).push(fn); }
    send(data: string) { this.sent.push(data); }
    close() {}
  }

  const announced: Array<{ text: string; urgent?: boolean }> = [];
  const shown: Array<{ node: unknown; error: unknown; fallback?: string }> = [];
  let nextRequestError: unknown = null;
  const doc = Object.assign(new EventTarget(), {
    activeElement: null,
    visibilityState: "visible",
    documentElement: { lang: "en" },
    body: { dataset: { projectId: "proj-1", routePrefix: "/projects/proj-1" }, hasAttribute: () => false },
    querySelector: (sel: string) => (sel === "[data-browser]" ? root : null),
  });
  const request = Object.assign(
    async (url: string) => {
      if (nextRequestError) throw nextRequestError;
      if (url.includes("reviews")) return { reviews: [] };
      return {};
    },
    {
      token: () => "tok",
      text: (error: unknown, fallback?: string) => (error instanceof Error && error.message ? error.message : fallback ?? "fallback"),
      show(node: ReturnType<typeof makeNode>, error: unknown, fallback?: string) {
        shown.push({ node, error, fallback });
        const err = error as { message?: string; callId?: string; recovery?: string };
        node.textContent = err?.message || fallback || "fallback";
      },
    },
  );
  const realm = makeRealm({
    document: doc,
    location: { protocol: "http:", host: "127.0.0.1:1" },
    devicePixelRatio: 1,
    navigator: { platform: "MacIntel", clipboard: { writeText: async () => { throw new Error("clipboard denied"); } } },
    window: {
      location: { protocol: "http:", host: "127.0.0.1:1" },
      devicePixelRatio: 1,
      molisAnnounce: (text: string, opts?: { urgent?: boolean }) => announced.push({ text, urgent: opts?.urgent }),
    },
    WebSocket: FakeWebSocket,
    ResizeObserver: class { observe() {} },
    MutationObserver: class { observe() {} },
    molisWorkRequest: request,
    TextEncoder,
  });

  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));
  const panel = renderSideBrowser({ icon: () => "", readText: String, escapeHtml: String });
  assert.match(panel, /data-browser-live\b/u, "the rendered browser needs a visible error channel");
  vm.runInContext(SIDE_CONTROLS_SCRIPT, realm);
  assert.equal(sockets.length, 1, "mounting the browser opens one connection");
  const ws = sockets[0]!;

  // 1. WebSocket plain { type: "error", message } must surface its real message visibly in data-browser-live.
  for (const fn of ws.listeners.message ?? []) fn({ data: JSON.stringify({ type: "error", message: "Browser engine crashed" }) });
  await flush();
  assert.equal(live.hidden, false, "WS error unhides data-browser-live");
  assert.equal(live.textContent, "Browser engine crashed");
  assert.equal(announced.at(-1)?.urgent, true);

  // Clicking inside data-browser-live (e.g. copy diagnostic ID) keeps the alert visible.
  const insideLive = new Event("pointerdown", { bubbles: true });
  Object.defineProperty(insideLive, "target", { value: { closest: (sel: string) => (sel === "[data-browser-live]" ? live : null) } });
  root.dispatchEvent(insideLive);
  assert.equal(live.hidden, false, "interacting inside data-browser-live must not dismiss it");

  // Pointerdown outside data-browser-live clears and hides it.
  const outside = new Event("pointerdown", { bubbles: true });
  Object.defineProperty(outside, "target", { value: { closest: () => null } });
  root.dispatchEvent(outside);
  assert.equal(live.hidden, true);
  assert.equal(live.innerHTML, "");

  // 2. HTTP failure (give/capture) passes the original error with callId & recovery into molisWorkRequest.show(live, ...).
  const httpErr = Object.assign(new Error("Capture failed"), { callId: "call-12345678", recovery: "retry" });
  nextRequestError = httpErr;
  const giveBtn = {
    nodeType: 1,
    dataset: { browserAction: "give" },
    matches: () => false,
    closest: (sel: string) => (sel.includes("data-browser-action") ? giveBtn : null),
  };
  const clickGive = new Event("click", { bubbles: true });
  Object.defineProperty(clickGive, "target", { value: giveBtn });
  root.dispatchEvent(clickGive);
  await flush();
  assert.equal(live.hidden, false);
  assert.equal(shown.at(-1)?.node, live);
  assert.equal(shown.at(-1)?.error, httpErr);

  // 3. Sites assistant toggle failure displays visibly in data-browser-live (not only sr-only).
  const toggleErr = Object.assign(new Error("Toggle rejected"), { callId: "call-toggle" });
  nextRequestError = toggleErr;
  const checkbox = {
    nodeType: 1,
    checked: false,
    matches: (sel: string) => sel === "input[data-browser-ai]",
  };
  const toggleEv = new Event("change", { bubbles: true });
  Object.defineProperty(toggleEv, "target", { value: checkbox });
  sitesBox.dispatchEvent(toggleEv);
  await flush();
  assert.equal(checkbox.checked, true, "failed toggle reverts checkbox");
  assert.equal(live.hidden, false);
  assert.equal(shown.at(-1)?.node, live);
  assert.equal(shown.at(-1)?.error, toggleErr);

  // 4. Copy failure routes through showError/live as well.
  for (const fn of ws.listeners.message ?? []) fn({ data: JSON.stringify({ type: "ready" }) });
  const copyEv = new Event("copy", { cancelable: true });
  keys.dispatchEvent(copyEv);
  await flush();
  // `copy` waits for WS copied reply; send empty copied reply to trigger copy rejection.
  for (const fn of ws.listeners.message ?? []) fn({ data: JSON.stringify({ type: "copied", text: "", request_id: 1 }) });
  await flush();
  assert.equal(live.hidden, false, "copy failure shows visibly in data-browser-live");

  // 5. A paste over the channel's limit is not sent (the server would close the connection): the person reads that it did not go in.
  const paste = (text: string) => {
    ws.sent.length = 0;
    const event = new Event("paste", { cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
    keys.dispatchEvent(event);
  };
  root.dispatchEvent(outside);
  paste("粘".repeat(400_000)); // 1.2 MB in UTF-8, though only 400,000 characters.
  assert.deepEqual(ws.sent, [], "nothing of the oversize paste is sent");
  assert.equal(live.hidden, false);
  assert.equal(live.textContent, "That text is too long to enter at once. Paste it in smaller parts.");
  root.dispatchEvent(outside);
  paste("粘".repeat(300_000));
  assert.deepEqual(ws.sent.map(raw => JSON.parse(raw)), [{ type: "text", text: "粘".repeat(300_000) }], "a paste under the limit goes in whole");
  assert.equal(live.hidden, true);
});

// ============================================================================
// P1-37 Part B & P2-24 ④: Characters drawer notice, disabled row menus, undo
// ============================================================================

function inlineRoleEditor(options: {
  request?: (method: string, path: string, body?: unknown) => Promise<unknown>;
  reload?: () => Promise<void>;
  members?: () => unknown[];
} = {}) {
  const storage = new Map<string, string>();
  const doc = { activeElement: null as object | null, body: {}, documentElement: { lang: "en" }, createElement: (): object => part("retry") };
  doc.activeElement = doc.body;
  const makePart = (name: string) => ({
    name,
    value: "",
    checked: true,
    hidden: false,
    disabled: false,
    textContent: "",
    innerHTML: "",
    dataset: {} as Record<string, string>,
    classList: { toggle() {} },
    attributes: new Map<string, string>(),
    setAttribute(k: string, v: string) { this.attributes.set(k, v); },
    replaceChildren(...items: unknown[]) { this.textContent = items.map(String).join(""); },
    focus() { doc.activeElement = this; },
    onclick: null as null | (() => Promise<void>),
    append() {},
    closest: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  const parts = new Map<string, ReturnType<typeof makePart>>();
  const part = (name: string) => {
    let found = parts.get(name);
    if (!found) { found = makePart(name); parts.set(name, found); }
    return found;
  };
  const drawerNotice = part("drawer-notice");
  const scroller = { scrollTop: 240 };
  const opener = { isConnected: true, focus() { doc.activeElement = this; } };
  const rolePage = { contains: (node: object): boolean => node === opener || panel.contains(node) };
  const panel = Object.assign(new EventTarget(), {
    dataset: {} as Record<string, string>,
    hidden: true,
    closest: (selector: string) => selector === ".settings-content" ? scroller : selector.includes("[data-characters]") ? rolePage : null,
    contains: (node: object) => [...parts.values()].some(control => control === node),
    querySelector: (sel: string) => (sel === "[data-character-drawer-notice]" ? drawerNotice : null),
    querySelectorAll: () => [],
  });
  const pageFailures: unknown[] = [];
  const shown: Array<{ node: unknown; error: unknown }> = [];
  const toasts: Array<{ message: string; options?: { undo?: () => Promise<void> } }> = [];
  const requests: Array<{ method: string; path: string; body?: unknown }> = [];
  const realm = makeRealm({
    document: doc,
    HTMLElement: class {},
    window: {
      molisToast(message: string, options?: { undo?: () => Promise<void> }) { toasts.push({ message, options }); },
    },
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
    molisWorkRequest: Object.assign(async () => ({}), {
      show(node: ReturnType<typeof makePart>, error: unknown, fallback?: string) {
        shown.push({ node, error });
        node.textContent = error instanceof Error ? error.message : fallback ?? "";
      },
    }),
  });
  const { RoleDrawer } = browserModule("characters/drawer", realm);
  const drawer = new RoleDrawer({
    q: (name: string) => (name === "drawer" ? panel : name === "editor" ? Object.assign(new EventTarget(), {}) : part(name)),
    scope: "project",
    api: "/projects/p1/api/platform/characters",
    request: async (method: string, path: string, body?: unknown) => {
      requests.push({ method, path, body });
      if (options.request) return options.request(method, path, body);
      if (method === "POST" && path === "/originals") return { character: { character_id: "char-9" } };
      if (method === "POST" && path === "/members") return { role: { current: { member_id: "mem-9", original: { character_id: "char-9" } }, sections: { work_style: { mode: "follow" }, capabilities: { mode: "follow" } }, state: "active" } };
      if (method === "POST" && path === "/roles/content") return { title: "Reviewer", instructions: "Check code", host_tools: null };
      return {};
    },
    actions: { value: () => null, render() {}, controls() {} },
    skills: { value: () => [], render() {}, controls() {}, async refresh() {}, personalWarning: () => "" },
    catalog: () => ({ defaults: { personal: null, project: null }, effective: { kind: "assistant", source: "assistant" }, originals: [], members: options.members?.() ?? [], plugin_roles: [] }),
    reload: options.reload ?? (async () => undefined),
    note() {},
    failure: (error: unknown) => pageFailures.push(error),
    landed() {},
    imported() {},
  });

  return { drawer, doc, panel, part, opener, scroller, pageFailures, drawerNotice, requests, shown, toasts };
}

test("P1-37 the inline character editor keeps failed saves visible and returns to the list on undo", async (t) => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));
  const html = renderCharacters({
    route_prefix: "/projects/p1",
    scope: "project",
    primitives: { escape: (value: unknown) => String(value) },
  });
  const formStart = html.indexOf("data-character-editor");
  const formEnd = html.indexOf("</form>", formStart);
  assert.ok(formStart >= 0 && formEnd > formStart);
  assert.ok(html.slice(formStart, formEnd).includes("data-character-drawer-notice"), "save failure is inside the editor form");

  const options: Parameters<typeof inlineRoleEditor>[0] = { request: async () => { throw new Error("Save exploded"); } };
  const { drawer, doc, panel, part, opener, scroller, pageFailures, drawerNotice, requests, shown, toasts } = inlineRoleEditor(options);
  opener.focus();
  await drawer.open({ kind: "new" }, opener);
  assert.equal(scroller.scrollTop, 0);
  assert.equal(doc.activeElement, part("title"));
  drawer.escape();
  assert.equal(panel.hidden, true);
  assert.equal(scroller.scrollTop, 240);
  assert.equal(doc.activeElement, opener);

  await drawer.open({ kind: "new" }, opener);
  assert.equal(panel.hidden, false);
  part("title").value = "Reviewer";
  part("instructions").value = "Check code";
  drawer.changed();
  drawer.escape();
  assert.equal(panel.hidden, false, "a draft must be confirmed before leaving");
  drawer.escape();
  assert.equal(part("title").value, "Reviewer");
  assert.equal(await drawer.saveNow(), false);
  assert.equal(pageFailures.length, 0, "the roster and its notice are hidden while editing");
  assert.equal(panel.hidden, false);
  assert.equal(part("instructions").value, "Check code");
  assert.equal(shown.length, 1);
  assert.equal(shown[0]!.node, drawerNotice);
  assert.equal(drawerNotice.textContent, "Save exploded");

  // P2-24 ④: Creating in project scope and clicking Undo removes the added member AND disables the original.
  delete options.request;
  assert.equal(await drawer.saveNow(), true);
  assert.equal(drawerNotice.textContent, "", "notice clears on next action");
  assert.equal(toasts.length, 1);
  requests.length = 0;
  opener.isConnected = false;
  Object.assign(part("body"), { querySelector: () => part("add-role") });
  await toasts[0]!.options!.undo!();
  assert.equal(panel.hidden, true);
  assert.equal(doc.activeElement, part("add-role"));
  assert.deepEqual(
    JSON.parse(JSON.stringify(requests.map(r => [r.method, r.path, r.body]))),
    [
      ["POST", "/members/mem-9/state", { state: "removed" }],
      ["POST", "/originals/char-9/state", { state: "disabled" }],
    ],
    "undo removes project member before disabling original so no orphan row remains",
  );
});

test("Editing back to the old wording after a role save stays unsaved across a failed refresh and a read-only retry", async () => {
  for (const failsAt of ["list", "content"]) {
    let offline = false;
    const read = (path: string) => {
      if (offline && path === failsAt) throw new Error("Offline");
    };
    const ui = inlineRoleEditor({
      request: async (method, path) => {
        if (method === "PUT") return {};
        assert.equal(path, "/roles/content");
        read("content");
        return { title: "Reviewer", instructions: writes().length ? "Use B" : "Use A", host_tools: null };
      },
      reload: async () => read("list"),
    });
    const writes = () => ui.requests.filter(r => r.method === "PUT");
    const text = ui.part("instructions");
    await ui.drawer.open({ kind: "original", id: "char-9" }, null);
    text.value = "Use B";
    ui.drawer.changed();
    offline = true;
    await ui.drawer.saveNow();
    assert.equal(writes().length, 1);
    text.value = "Use A";
    ui.drawer.changed();
    assert.equal(ui.drawer.isDirty(), true, "A differs from the saved B");
    assert.equal(ui.drawerNotice.textContent, "Role saved. Couldn’t refresh the role details.");
    await ui.part("retry").onclick!();
    assert.equal(ui.drawer.isDirty(), true);
    offline = false;
    await ui.part("retry").onclick!();
    assert.equal(ui.drawerNotice.textContent, "");
    assert.equal(text.value, "Use A");
    assert.equal(ui.drawer.isDirty(), true);
    assert.equal(writes().length, 1);
    ui.drawer.escape();
    assert.equal(ui.panel.hidden, false, "leaving still requires confirmation");
    ui.drawer.escape();
    assert.equal(await ui.drawer.saveNow(), true);
    assert.deepEqual(writes().map(r => (r.body as { instructions: string }).instructions), ["Use B", "Use A"]);
  }
});

test("Undo after another member save restores the project wording from the refreshed member", async () => {
  let offline = true, mode = "follow", current = "Original";
  const ui = inlineRoleEditor({
    members: () => [{ title: "Reader", role: { current: { member_id: "mem", original: { kind: "personal", character_id: "orig" } },
      sections: { work_style: { mode }, capabilities: { mode: "follow" } } } }],
    request: async (method, path, body) => {
      if (method === "PUT") {
        assert.equal(path, "/members/mem");
        const patch = body as { work_style?: { instructions: string } };
        current = patch.work_style?.instructions ?? "Original";
        return {};
      }
      assert.equal(path, "/roles/content");
      const ref = (body as { role: { kind: string } }).role;
      return { title: "Reader", instructions: ref.kind === "personal" ? "Original" : current, host_tools: null };
    },
    reload: async () => { if (offline) throw new Error("Offline"); mode = "override"; },
  });
  await ui.drawer.open({ kind: "member", id: "mem" }, null);
  ui.part("instructions").value = "First";
  ui.drawer.changed();
  assert.equal(await ui.drawer.saveNow(), true);
  ui.part("instructions").value = "Second";
  ui.drawer.changed();
  assert.equal(await ui.drawer.saveNow(), false);
  assert.equal(current, "First");
  assert.equal(ui.part("instructions").value, "Second");
  assert.equal(ui.drawer.isDirty(), true);
  offline = false;
  assert.equal(await ui.drawer.saveNow(), true);
  assert.equal(current, "Second");
  await ui.toasts.at(-1)!.options!.undo!();
  assert.equal(current, "First");
  assert.equal(ui.part("instructions").value, "First");
  assert.deepEqual(JSON.parse(JSON.stringify(ui.requests.filter(r => r.method === "PUT").map(r => r.body))), [
    { work_style: { instructions: "First" } },
    { work_style: { instructions: "Second" } },
    { work_style: { instructions: "First" }, follow: [] },
  ]);
});

test("A newly saved role keeps its receipt and undo after a failed list refresh", async () => {
  let offline = true;
  const ui = inlineRoleEditor({ reload: async () => { if (offline) throw new Error("Offline"); } });
  await ui.drawer.open({ kind: "new" }, null);
  ui.part("title").value = "Reviewer";
  ui.drawer.changed();
  assert.equal(await ui.drawer.saveNow(), true);
  assert.equal(ui.part("saved-name").textContent, "Reviewer");
  assert.equal(ui.drawerNotice.textContent, "Role saved. Couldn’t refresh the role details.");
  offline = false;
  await ui.part("retry").onclick!();
  assert.equal(ui.drawerNotice.textContent, "");
  assert.deepEqual(ui.requests.map(r => r.path), ["/originals", "/members"]);
  await ui.toasts[0]!.options!.undo!();
  assert.equal(ui.panel.hidden, true);
  assert.deepEqual(ui.requests.map(r => r.path), ["/originals", "/members", "/members/mem-9/state", "/originals/char-9/state"]);
});

test("A late role read or retry leaves the composer focused", async () => {
  let read = Promise.withResolvers<object>();
  const { drawer, doc, part, drawerNotice } = inlineRoleEditor({ request: () => read.promise });
  const composer = {};
  const opening = drawer.open({ kind: "original", id: "char-9" }, null);
  doc.activeElement = composer;
  read.reject(new Error("Offline"));
  await opening;
  assert.equal(drawerNotice.textContent, "Offline");
  assert.equal(doc.activeElement, composer);

  read = Promise.withResolvers<object>();
  part("retry").focus();
  const retrying = part("retry").onclick!();
  doc.activeElement = composer;
  read.resolve({ title: "Reader", instructions: "Check the notes", host_tools: null });
  await retrying;
  assert.equal(part("instructions").value, "Check the notes");
  assert.equal(doc.activeElement, composer);
});

test("Opening a copy after the person switched to chat keeps the composer focused", async () => {
  const { drawer, doc, part, opener } = inlineRoleEditor();
  const composer = {};
  doc.activeElement = composer;
  const from = { title: "Reader", instructions: "Read both pages", host_tools: null };
  await drawer.open({ kind: "new", from, sourceId: "char-9" }, opener);
  assert.equal(part("instructions").value, from.instructions);
  assert.equal(doc.activeElement, composer);
});

test("P2-24 disabled character rows keep their remaining menu actions (remove for member, duplicate for original)", () => {
  const realm = makeRealm({
    format: { list: { text: (items: string[]) => items.join(", ") } },
  });
  const view = browserModule("characters/client", realm);
  const catalog: CharacterRoleCatalog = {
    defaults: { personal: null, project: null },
    effective: { kind: "assistant", source: "assistant" },
    in_project: false, plugin_roles: [],
    originals: [{
      ref: { kind: "personal", character_id: "orig-1" },
      title: "Orig Role",
      state: "disabled",
      availability: { available: false, reason: "original_disabled" },
      use: { projects: 0 },
    } as never],
    members: [{
      title: "Member Role",
      availability: { available: false, reason: "member_disabled" },
      role: {
        layer: "project",
        state: "disabled",
        current: { member_id: "mem-1", original: { kind: "personal", character_id: "orig-1" } },
        sections: { work_style: { mode: "follow" }, capabilities: { mode: "follow" } },
      },
    } as never],
  };

  const projectHtml = view.projectBody(catalog, { add: false, menu: "member:mem-1", diff: null, flash: null });
  assert.match(projectHtml, /data-roles-act="member-remove"/u, "disabled member keeps remove action in menu");
  assert.doesNotMatch(projectHtml, /data-roles-act="stop(?:-do)?"/u, "disabled member hides turn-off and confirmation actions");

  const personalHtml = view.personalBody(catalog, { add: false, menu: "original:orig-1", diff: null, flash: null });
  assert.match(personalHtml, /data-roles-act="copy"/u, "disabled original keeps duplicate action in menu");
  assert.doesNotMatch(personalHtml, /data-roles-act="stop(?:-do)?"/u, "disabled original hides turn-off and confirmation actions");
});

test("G-10 the role page offers each plugin's role with its plugin's name and a switch, and says why one cannot be used", () => {
  const view = browserModule("characters/client", makeRealm({ format: { list: { text: (items: string[]) => items.join(", ") } } }));
  const role = (role_id: string, state: "active" | "disabled", reason?: "disabled" | "plugin_stopped"): CharacterRoleCatalog["plugin_roles"][number] => ({ ref: { kind: "plugin", plugin_id: "plugin-a", role_id }, title: "角色" + role_id, purpose: "用途",
    plugin_title: "写作工具", state, host_tools: null, availability: reason ? { available: false, reason } : { available: true } });
  const gone = { kind: "plugin", plugin_id: "plugin-a", role_id: "gone" } as const;
  const catalog = { in_project: true, originals: [], members: [], plugin_roles: [role("on", "active"), role("off", "disabled", "disabled"), role("stopped", "active", "plugin_stopped")],
    defaults: { personal: null, project: gone }, effective: { kind: "assistant", source: "assistant", stopped_project_default: gone } } satisfies CharacterRoleCatalog;
  const html = view.projectBody(catalog, { add: false, menu: null, diff: null, flash: null });
  const row = (id: string) => html.split("data-roles-plugin-row=").find((part: string) => part.startsWith(`"plugin:plugin-a/${id}"`))!;
  for (const id of ["on", "off", "stopped"]) assert.match(row(id), /写作工具/u);
  assert.match(row("on"), /role="switch"[^>]*checked/u);
  assert.match(row("off"), /role="switch"/u);
  assert.doesNotMatch(row("off"), /role="switch"[^>]*checked/u);
  assert.match(row("stopped"), /Plugin disabled/u);
  assert.doesNotMatch(row("stopped"), /role="switch"/u, "a stopped plugin's role is not switched here");
  assert.match(html, /value="plugin:plugin-a\/on"/u, "it can be the project's default");
  assert.doesNotMatch(html, /value="plugin:plugin-a\/(?:off|stopped)"/u);
  assert.match(html, /The previous default role is no longer available/u, "a default whose plugin left is said, not left blank");
});

// ============================================================================
// P1-38: Main-area file drop (no-match toast, multi-handler chooser, L5 cap)
// ============================================================================

test("P1-38 tab-workspace drop asks where unmatched files can go, opens chooser for multi-handler files, and enforces L5 byte cap before arrayBuffer()", async () => {
  const PLUGIN_A = "11111111-1111-4111-8111-111111111111";
  const PLUGIN_B = "22222222-2222-4222-8222-222222222222";
  const directory = [
    {
      id: PLUGIN_A,
      name: "Alpha Tool",
      slot: "stage",
      file_handlers: [{ extensions: [".dual", ".single"], preview_view: "alpha-view" }],
    },
    {
      id: PLUGIN_B,
      name: "Beta Importer",
      slot: "stage",
      file_handlers: [{ extensions: [".dual", ".big"], import_action: "beta.import" }],
    },
  ];

  const createdMenus: Array<MiniNode> = [];
  class MiniNode extends EventTarget {
    tagName: string;
    className = "";
    textContent = "";
    innerHTML = "";
    type = "";
    hidden = false;
    isConnected = true;
    offsetWidth = 200;
    offsetHeight = 100;
    dataset: Record<string, string> = {};
    style: Record<string, string> = {};
    attributes = new Map<string, string>();
    children: MiniNode[] = [];
    classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
    constructor(tag = "div") { super(); this.tagName = tag.toUpperCase(); }
    setAttribute(k: string, v: string) { this.attributes.set(k, v); }
    getAttribute(k: string) { return this.attributes.get(k) ?? null; }
    hasAttribute(k: string) { return this.attributes.has(k); }
    removeAttribute(k: string) { this.attributes.delete(k); }
    append(...items: MiniNode[]) { this.children.push(...items); }
    replaceChildren(...items: MiniNode[]) { this.children = [...items]; }
    remove() { this.isConnected = false; }
    matches() { return false; }
    contains() { return false; }
    focus() {}
    showPopover() { createdMenus.push(this); }
    hidePopover() { this.dispatchEvent(Object.assign(new Event("toggle"), { newState: "closed" })); }
    closest() { return null; }
    querySelector(sel: string): MiniNode | null {
      if (sel === "[data-plugin-directory]" || sel === "script[data-plugin-directory]") return dirScript;
      if (sel === "#workbench-plugin-titles") return titlesScript;
      return null;
    }
    querySelectorAll() { return []; }
    getBoundingClientRect() { return { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }; }
  }
  const dirScript = new MiniNode("script");
  dirScript.textContent = JSON.stringify(directory);
  const titlesScript = new MiniNode("script");
  titlesScript.textContent = JSON.stringify({ [PLUGIN_A]: "Alpha Tool", [PLUGIN_B]: "Beta Importer" });

  const root = new MiniNode("div");
  const panesEl = new MiniNode("div");
  const pool = new MiniNode("div");
  const body = new MiniNode("body");
  const openFileEvents: Array<Record<string, unknown>> = [];
  const doc = Object.assign(new EventTarget(), {
    activeElement: null,
    body,
    documentElement: { lang: "en" },
    createElement: (tag: string) => new MiniNode(tag),
    querySelector(sel: string) {
      if (sel === "[data-tab-workspace]") return root;
      if (sel === "[data-tab-panes]") return panesEl;
      if (sel === "[data-surface-pool]") return pool;
      if (sel === "[data-plugin-directory]" || sel === "script[data-plugin-directory]") return dirScript;
      if (sel === "#workbench-plugin-titles") return titlesScript;
      return null;
    },
    querySelectorAll: () => [],
  });
  doc.addEventListener("molis-work:open-file", (event) => {
    openFileEvents.push((event as CustomEvent<Record<string, unknown>>).detail);
  });

  const toasts: Array<{ msg: string; error: boolean }> = [];
  const realm = makeRealm({
    document: doc,
    innerWidth: 1280,
    innerHeight: 800,
    location: { href: "http://127.0.0.1:4100/projects/p1/", pathname: "/projects/p1/", origin: "http://127.0.0.1:4100", search: "", hash: "" },
    navigator: { platform: "MacIntel", userAgent: "" },
    history: { state: null, replaceState() {}, pushState() {} },
    HTMLElement: MiniNode,
    Element: MiniNode,
    Node: MiniNode,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    molisWorkRequest: Object.assign(async () => ({}), { show() {} }),
  });

  const factory = vm.runInContext(`(${browserExport("shell/tab-workspace", "createTabWorkspace")})`, realm) as (host: Record<string, unknown>) => void;
  factory({
    showToast(msg: string, error = false) { toasts.push({ msg, error }); },
    translate: (key: string, values?: Record<string, unknown>) => realm.t.text(key, values),
    getSurface: () => "home",
    setWorkSurface() {},
    setDirectory() {},
    setWorkspaceMode() {},
    setMobileView() {},
    getProjectId: () => "p1",
    route: (path: string) => `/projects/p1${path}`,
    prepareSurface: async () => {},
  });

  const drop = (files: unknown[]) => {
    const ev = Object.assign(new Event("drop", { bubbles: true, cancelable: true }), {
      clientX: 300,
      clientY: 200,
      // As a browser hands them over: every file is an item too, and says whether it is a folder.
      dataTransfer: { types: ["Files"], files, items: files.map(file => ({ kind: "file", getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory: false }) })) },
    });
    panesEl.dispatchEvent(ev);
  };

  // Native drag data never pretends to be a directory entry. Only OS files opt in to a drop.
  const foreign = { types: ["text/plain"], files: [], getData: () => JSON.stringify({ plugin: PLUGIN_A, itemId: "foreign" }) };
  for (const type of ["dragover", "drop"]) {
    const event = Object.assign(new Event(type, { cancelable: true }), { dataTransfer: foreign });
    panesEl.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false);
  }
  const transfer = { types: ["Files"], dropEffect: "none" };
  const offered = Object.assign(new Event("dragover", { cancelable: true }), { dataTransfer: transfer });
  panesEl.dispatchEvent(offered);
  assert.equal(offered.defaultPrevented, true);
  assert.equal(transfer.dropEffect, "copy");
  assert.equal(openFileEvents.length, 0);

  // 1. A file nothing opens is not opened: the person is asked where it can go, at the place they let go (119-4).
  const unopened: { files: { name: string }[]; x: number; y: number }[] = [];
  doc.addEventListener("molis:files", event => { unopened.push((event as CustomEvent).detail); });
  drop([{ name: "mystery.xyz", type: "", size: 42 }]);
  await flush();
  assert.equal(openFileEvents.length, 0);
  assert.equal(unopened.map(({ files, x, y }) => `${files.map(file => file.name).join()} ${x} ${y}`).join(), "mystery.xyz 300 200");
  assert.equal(toasts.length, 0);

  // 2. Multi-handler file shows a chooser popover (never picks matches[0] silently) and dispatches the chosen handler.
  drop([{ name: "shared.dual", type: "", size: 12 }]);
  await flush();
  assert.equal(openFileEvents.length, 0, "multi-handler drop waits for explicit choice");
  assert.equal(createdMenus.length, 1);
  const menu = createdMenus[0]!;
  assert.equal(menu.getAttribute("role"), "menu");
  const buttons = menu.children.filter(child => child.getAttribute("role") === "menuitem");
  assert.equal(buttons.length, 2);
  buttons[1]!.dispatchEvent(new Event("click"));
  await flush();
  assert.equal(openFileEvents.length, 1);
  assert.equal(openFileEvents[0]!.surfaceId, PLUGIN_B);
  assert.equal(openFileEvents[0]!.mode, "import");

  // 3. Oversized file refuses before calling arrayBuffer().
  let readCalls = 0;
  drop([{
    name: "huge.big",
    type: "application/octet-stream",
    size: ARTIFACT_ORIGINAL_INLINE_MAX_BYTES + 1,
    arrayBuffer: async () => { readCalls += 1; return new ArrayBuffer(1); },
  }]);
  await flush();
  assert.equal(readCalls, 0, "L5 size check must run before arrayBuffer()");
  assert.equal(openFileEvents.length, 1, "oversized drop dispatches no event");
  assert.equal(toasts.length, 1);
  assert.match(toasts[0]!.msg, /huge\.big/u);

  // 4. Lying file size (> cap only in arrayBuffer) is still refused before Base64 encoding.
  drop([{
    name: "lying.big",
    type: "application/octet-stream",
    size: 100,
    arrayBuffer: async () => new ArrayBuffer(ARTIFACT_ORIGINAL_INLINE_MAX_BYTES + 1),
  }]);
  await flush();
  assert.equal(openFileEvents.length, 1, "buffer exceeding L5 cap dispatches no event");
  assert.equal(toasts.length, 2);
  assert.match(toasts[1]!.msg, /lying\.big/u);

  drop([{ name: "notes.single", type: "", size: 7 }]);
  await flush();
  assert.equal(openFileEvents.length, 2);
  assert.equal(openFileEvents[1]!.surfaceId, PLUGIN_A);
  assert.equal((openFileEvents[1]!.file as { name: string }).name, "notes.single");
  assert.equal(createdMenus.length, 1, "one handler needs no chooser");
  assert.equal(unopened.length, 1, "what something opens is not asked about");
});
