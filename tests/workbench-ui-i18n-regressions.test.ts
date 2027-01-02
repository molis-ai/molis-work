import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { renderPluginEventRecovery } from "../apps/workbench/dist/immersive-shell.js";
import { renderModelSettingsDocument } from "../apps/workbench/dist/settings-models.js";
import { renderPluginSlots } from "../apps/workbench/dist/settings-plugins.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

installHostUiText();

const ROOT_DIR = fileURLToPath(new URL("..", import.meta.url));

class MiniNode extends EventTarget {
  readonly tagName: string;
  readonly dataset: Record<string, string> = {};
  readonly children: MiniNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly style: Record<string, string> = {};
  readonly classList = {
    classes: new Set<string>(),
    add(...names: string[]) { for (const n of names) this.classes.add(n); },
    remove(...names: string[]) { for (const n of names) this.classes.delete(n); },
    toggle(name: string, force?: boolean) {
      const next = force ?? !this.classes.has(name);
      if (next) this.classes.add(name); else this.classes.delete(name);
      return next;
    },
    contains(name: string) { return this.classes.has(name); },
  };
  parentElement: MiniNode | null = null;
  hidden = false;
  disabled = false;
  readOnly = false;
  inert = false;
  open = false;
  isConnected = true;
  id = "";
  name = "";
  type = "";
  value = "";
  title = "";
  ariaLabel: string | null = null;
  ariaDisabled: string | null = null;
  tabIndex = 0;
  private _text = "";
  private _html = "";

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }
  get nodeType() { return 1; }
  get textContent(): string {
    return this.children.length ? this.children.map(c => c.textContent).join("") : this._text;
  }
  set textContent(value: string) {
    this.children.length = 0;
    this._text = String(value ?? "");
    this._html = "";
  }
  get innerHTML() { return this._html; }
  set innerHTML(value: string) { this._html = String(value ?? ""); this._text = ""; this.children.length = 0; }
  get className() { return [...this.classList.classes].join(" "); }
  set className(value: string) { this.classList.classes = new Set(String(value).split(/\s+/u).filter(Boolean)); }
  get parentNode() { return this.parentElement; }
  append(...items: Array<MiniNode | string>) {
    for (const item of items) {
      if (typeof item === "string") this._text += item;
      else { item.parentElement = this; this.children.push(item); }
    }
  }
  prepend(...items: Array<MiniNode | string>) {
    for (const item of items.reverse()) {
      if (typeof item === "string") this._text = item + this._text;
      else { item.parentElement = this; this.children.unshift(item); }
    }
  }
  appendChild(child: MiniNode) { this.append(child); return child; }
  replaceChildren(...items: Array<MiniNode | string>) {
    for (const c of this.children) c.parentElement = null;
    this.children.length = 0;
    this._text = "";
    this.append(...items);
  }
  remove() {
    if (this.parentElement) {
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    this.isConnected = false;
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, String(value));
    if (name === "hidden") this.hidden = true;
    if (name === "id") this.id = String(value);
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/gu, (_, c: string) => c.toUpperCase());
      this.dataset[camel] = String(value);
    }
  }
  getAttribute(name: string): string | null {
    if (name === "hidden") return this.hidden ? "" : null;
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
    if (name === "hidden") this.hidden = false;
    if (name.startsWith("data-")) {
      const camel = name.slice(5).replace(/-([a-z])/gu, (_, c: string) => c.toUpperCase());
      delete this.dataset[camel];
    }
  }
  hasAttribute(name: string) {
    if (name === "hidden") return this.hidden;
    return this.attrs.has(name);
  }
  toggleAttribute(name: string, force?: boolean) {
    const next = force ?? !this.hasAttribute(name);
    if (next) this.setAttribute(name, ""); else this.removeAttribute(name);
    return next;
  }
  matches(selector: string): boolean {
    return selector.split(",").some(part => {
      const s = part.trim();
      if (!s) return false;
      if (s === this.tagName.toLowerCase()) return true;
      if (s.startsWith(".") && this.classList.contains(s.slice(1))) return true;
      if (s.startsWith("#") && this.id === s.slice(1)) return true;
      const attrMatch = /^\[([a-z0-9-]+)(?:=["']?([^"'\]]*)["']?)?\]$/iu.exec(s);
      if (attrMatch) {
        const [, attr, expected] = attrMatch;
        if (expected === undefined) return this.hasAttribute(attr!);
        return this.getAttribute(attr!) === expected;
      }
      return false;
    });
  }
  closest(selector: string): MiniNode | null {
    for (let node: MiniNode | null = this; node; node = node.parentElement) if (node.matches(selector)) return node;
    return null;
  }
  querySelectorAll(selector: string): MiniNode[] {
    const out: MiniNode[] = [];
    const walk = (node: MiniNode) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector: string): MiniNode | null { return this.querySelectorAll(selector)[0] ?? null; }
  contains(node: unknown): boolean {
    for (let cur = node as MiniNode | null; cur; cur = cur.parentElement) if (cur === this) return true;
    return false;
  }
  checkVisibility(): boolean {
    for (let node: MiniNode | null = this; node; node = node.parentElement) {
      if (node.hidden) return false;
      if (node.hasAttribute("popover") && !node.open) return false;
    }
    return this.isConnected;
  }
  getClientRects() { return this.hidden ? [] : [{ left: 0, top: 0, width: 100, height: 24 }]; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 24, width: 100, height: 24 }; }
  focus() {}
  insertAdjacentHTML() {}
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event("close")); }
}

class MiniInput extends MiniNode {
  constructor(tag: "input" | "textarea" = "textarea", name = "", value = "") {
    super(tag);
    this.type = tag === "input" ? "text" : "";
    this.name = name;
    this.value = value;
  }
}

test("P1-11 frame-io trackTeamInputs prunes disconnected DOM controls so detached inputs cannot mis-attest another object's team draft", async () => {
  const captureListeners = new Map<string, Set<(event: unknown) => void>>();
  const doc = {
    body: { inert: false },
    addEventListener(type: string, fn: (event: unknown) => void) { (captureListeners.get(type) ?? captureListeners.set(type, new Set()).get(type)!).add(fn); },
    removeEventListener(type: string, fn: (event: unknown) => void) { captureListeners.get(type)?.delete(fn); },
    emitCapture(event: { type: string; target: unknown; isTrusted: boolean }) {
      for (const fn of captureListeners.get(event.type) ?? []) fn(event);
    },
  };
  const sent: Array<Record<string, unknown>> = [];
  const port = {
    postMessage(data: Record<string, unknown>) { sent.push(data); },
    addEventListener() {},
  };
  const scope = { alive: true, own() {} };
  const { childDrafts } = browserModule("plugin-frame/frame-io", {
    document: doc,
    HTMLInputElement: MiniInput,
    HTMLTextAreaElement: MiniInput,
    Promise,
    Set,
    Map,
    WeakMap,
    JSON,
    Error,
    Object,
    Array,
  }) as { childDrafts: (port: unknown, scope: unknown, team: boolean) => { write(key: string, value: string): Promise<unknown> } };

  const drafts = childDrafts(port, scope, true);
  const oldField = new MiniInput("textarea", "body", "");
  oldField.isConnected = true;
  // User types "Shared team copy" into object A's control.
  doc.emitCapture({ type: "beforeinput", target: oldField, isTrusted: true });
  oldField.value = "Shared team copy";
  doc.emitCapture({ type: "input", target: oldField, isTrusted: true });

  // While connected, writing the draft attests typedBase = "".
  void drafts.write("obj-a", "Shared team copy");
  assert.equal(sent.at(-1)?.typedBase, "");

  // Object A's form is detached when switching to object B.
  oldField.isConnected = false;
  sent.length = 0;
  // Object B saves a team-prefilled draft with the same string/field name; detached oldField MUST NOT attest typedBase or typedFields!
  void drafts.write("obj-b", "Shared team copy");
  assert.equal("typedBase" in sent.at(-1)!, false, "detached input must not attest raw typedBase for another object");

  void drafts.write("obj-b-form", JSON.stringify({ fields: { body: "Shared team copy" }, original: { body: "Shared team copy" } }));
  assert.equal("typedFields" in sent.at(-1)!, false, "detached input must not attest typedFields for another object");
});

test("P1-16 sync dialogs honor hasRemote=false and local_deletion!=true, hiding cloud export and use-cloud button when hasRemote is false", async () => {
  const body = new MiniNode("body");
  const root = new MiniNode("div");
  const error = new MiniNode("p");
  body.append(root, error);
  const doc = {
    body,
    createElement: (tag: string) => new MiniNode(tag),
    createTextNode: (text: string) => Object.assign(new MiniNode("#text"), { textContent: text }),
  };
  const labels: Record<string, string> = {
    "workbench.settings-sync-comparison.not-present": "Not present",
    "workbench.settings-sync-comparison.deleted": "Deleted",
    "workbench.settings-sync-comparison.local-version": "Local version",
    "workbench.settings-sync-comparison.cloud-version": "Cloud version",
    "workbench.settings-sync-comparison.field": "Field",
    "workbench.settings-sync-comparison.entire-item": "Entire item",
    "workbench.settings-sync-comparison.changed-fields": "{count} changed",
    "workbench.settings-sync-comparison.complete-versions": "Complete versions",
    "workbench.settings-sync-comparison.export-complete-version": "Export complete version",
    "workbench.settings-sync-comparison.local-only": "Only a local version",
    "workbench.settings-sync.restore-local": "Restore local version",
    "workbench.settings-sync.restore-cloud": "Restore cloud version",
    "workbench.settings-sync.use-cloud-version": "Use cloud version",
    "workbench.settings-sync.compare-conflicting-versions": "Compare versions",
    "workbench.settings-sync.restore-retained-version": "Restore version",
    "common.control.cancel": "Cancel",
  };
  const { dialogs, compareVersions } = browserModule("settings/sync/dialogs", {
    document: doc,
    location: { origin: "http://127.0.0.1:1" },
    MutationObserver: class { observe() {} disconnect() {} },
    t: { text: (k: string) => labels[k] ?? k },
    numberArg: (n: number) => String(n),
    molisBusy: async (_el: unknown, fn: () => unknown) => fn(),
    molisWorkRequest: Object.assign(async () => ({}), { show() {} }),
  }) as {
    dialogs: (r: unknown, e: unknown, space: () => string) => unknown;
    compareVersions: (page: unknown, views: unknown) => (col: unknown, item: unknown, source: MiniNode, recovery?: boolean) => Promise<void>;
  };

  const openComparison = async (payload: Record<string, unknown>, recovery = false) => {
    for (const d of body.querySelectorAll("dialog")) d.remove();
    const views = dialogs(root, error, () => "space-1");
    const open = compareVersions({
      root, error, space: () => "space-1",
      read: async () => ({ key: "k1", ...(recovery ? { id: "r1", choice: "local" } : { state: "conflict", reason: "edit" }), ...payload }),
      act: async (fn: () => Promise<unknown>) => { await fn(); },
    }, views);
    await open({ selection: { plugin_uuid: "p", collection_id: "c" }, title: "Notes" }, { key: "k1", id: "r1" }, root, recovery);
    return body.querySelector("dialog")!;
  };

  // The recovery has only a local copy. No cloud restore, export, or deletion.
  const noRemote = await openComparison({ local: { title: "Local note" }, remote: null, hasRemote: false, revision: 3 }, true);
  assert.ok(noRemote.textContent.includes("Only a local version"));
  assert.ok(!noRemote.textContent.includes("Cloud version"));
  assert.ok(!noRemote.textContent.includes("Restore cloud version"));
  assert.equal(noRemote.textContent.includes("Deleted"), false, "cloud side must not display Deleted");
  assert.equal(noRemote.textContent.includes("Use cloud version"), false, "Use cloud version button hidden when hasRemote=false");
  assert.equal(noRemote.textContent.includes("Restore local version"), true);
  const exportsNoRemote = noRemote.querySelectorAll("button").filter(b => b.textContent === "Export complete version");
  assert.equal(exportsNoRemote.length, 1, "only local export button shown when hasRemote=false");

  // 2) Conflict with local: null and no local_deletion -> local side displays "Not present" (not "Deleted"), cloud side shown.
  const neverHadLocal = await openComparison({ local: null, remote: { title: "Cloud note" }, revision: 4 }, false);
  assert.ok(neverHadLocal.textContent.includes("Not present"));
  assert.equal(neverHadLocal.textContent.includes("Deleted"), false);
  assert.equal(neverHadLocal.textContent.includes("Use cloud version"), true);

  // 3) Conflict with local: null and local_deletion: true -> local side displays "Deleted".
  const deletedLocally = await openComparison({ local: null, local_deletion: true, remote: { title: "Cloud note" }, revision: 5 }, false);
  assert.ok(deletedLocally.textContent.includes("Deleted"));
  assert.equal(deletedLocally.textContent.includes("Use cloud version"), true);
});

test("P1-22 interaction-client suppresses Escape during WebKit IME compositionend tail", () => {
  const bundled = buildSync({
    stdin: {
      contents: `import { createInteractionClient } from "./packages/design-system/src/interaction-client.ts"; globalThis.__createIx = createInteractionClient;`,
      resolveDir: ROOT_DIR,
      loader: "ts",
    },
    bundle: true, format: "iife", platform: "browser", write: false,
  }).outputFiles[0]!.text;

  const root = new MiniNode("div");
  const asked = new MiniNode("div");
  asked.setAttribute("data-ix-asked", "");
  const askBtn = new MiniNode("button");
  askBtn.setAttribute("data-ix-ask", "");
  (askBtn as unknown as { ariaExpanded: string }).ariaExpanded = "true";
  const answerSlot = new MiniNode("span");
  answerSlot.setAttribute("data-ix-answer", "");
  askBtn.append(answerSlot);
  const more = new MiniNode("div");
  more.className = "mw-ix-ask__more";
  const field = new MiniNode("div");
  field.setAttribute("data-ix-field", "q1");
  const input = new MiniInput("input", "q1", "你好");
  input.setAttribute("data-ix-value", "");
  field.append(input);
  more.append(field);
  asked.append(askBtn, more);
  root.append(asked);

  const ctx: Record<string, unknown> = {
    document: { activeElement: input, documentElement: { lang: "zh" }, createElement: (t: string) => new MiniNode(t) },
    HTMLElement: MiniNode,
    Element: MiniNode,
    HTMLInputElement: MiniInput,
    HTMLTextAreaElement: MiniInput,
    HTMLFormElement: MiniNode,
    performance: { now: () => 1000 },
    setTimeout,
    clearTimeout,
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  runInNewContext(bundled, ctx);
  const createIx = ctx.__createIx as (r: unknown, h?: unknown) => { destroy(): void };
  const client = createIx(root, {});

  // Simulate compositionend at t=1000ms, followed by trailing Escape at t=1050ms.
  const endEv = new Event("compositionend");
  Object.defineProperty(endEv, "target", { value: input });
  Object.defineProperty(endEv, "timeStamp", { value: 1000 });
  root.dispatchEvent(endEv);

  const escTail = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape", isComposing: false, keyCode: 27 });
  Object.defineProperty(escTail, "target", { value: input });
  Object.defineProperty(escTail, "timeStamp", { value: 1050 });
  root.dispatchEvent(escTail);
  assert.equal(escTail.defaultPrevented, false, "trailing Escape during IME tail must not settle/close the answer box");

  // After tail window (>500ms), plain Escape settles normally.
  const escAfter = Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape", isComposing: false, keyCode: 27 });
  Object.defineProperty(escAfter, "target", { value: input });
  Object.defineProperty(escAfter, "timeStamp", { value: 1600 });
  root.dispatchEvent(escAfter);
  assert.equal(escAfter.defaultPrevented, true, "Escape after IME tail settles the answer box");
  client.destroy();
});

test("P2-2 side-tools review-card scopes retryKeys by decision and how so switching decision after check_result uses a fresh idempotency key", async () => {
  const doc = Object.assign(new EventTarget(), {
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  const approval = new MiniNode("div");
  const seenKeys: Array<{ decision: string; key: string; lifespan?: string }> = [];
  let seq = 0;
  let shouldCheckResult = true;
  const { bindReviewCard } = browserModule("side-tools/review-card", {
    document: doc,
    window: {},
    crypto: { randomUUID: () => `uuid-${++seq}` },
    t: { text: (k: string) => k },
    say: { text: (v: unknown) => String(v) },
    CustomEvent,
    setTimeout,
    clearTimeout,
    molisWorkRequest: async (_url: string, opts: { body: { decision: string; lifespan?: string }; key: string }) => {
      seenKeys.push({ decision: opts.body.decision, key: opts.key, lifespan: opts.body.lifespan });
      if (shouldCheckResult) {
        shouldCheckResult = false;
        throw Object.assign(new Error("uncertain"), { recovery: "check_result" });
      }
      return { receipt: { review_id: "rev-1", status: opts.body.decision === "approve" ? "approved" : "rejected" } };
    },
  }) as {
    bindReviewCard: (tool: unknown) => {
      refresh(again?: boolean): Promise<void>;
      decide(decision: "approve" | "reject", how?: Record<string, unknown>): Promise<void>;
    };
  };

  const row = {
    request: {
      review_id: "rev-1",
      plugin_id: "assistant",
      reference: { version: "v1" },
      document: { summary_text: [{ text: "Open site" }], fields: [] },
    },
    decisions: { approve: { available: true }, reject: { available: true } },
  };
  const card = bindReviewCard({
    tab: "browser",
    approval,
    routePrefix: "/projects/p1",
    answerAttribute: "data-browser-action",
    visible: () => true,
    held: () => "",
    read: async () => [row],
    lasting: () => null,
    fail() {},
  });

  await card.refresh(true);
  // First attempt: approve once fails with check_result -> retains key uuid-1 for (rev-1, v1, approve, lifespan:once).
  await card.decide("approve", { lifespan: "once" });
  assert.equal(seenKeys.at(-1)?.key, "uuid-1");

  // Retry SAME decision + how -> reuses uuid-1!
  shouldCheckResult = true;
  await card.decide("approve", { lifespan: "once" });
  assert.equal(seenKeys.at(-1)?.key, "uuid-1", "retrying identical decision/how reuses idempotency key");

  // Switch to opposite decision (reject) -> MUST use a fresh key (uuid-2)!
  await card.decide("reject", {});
  assert.equal(seenKeys.at(-1)?.key, "uuid-2", "switching to reject after check_result must not reuse approve key");
});

test("P2-5 team-space-switcher falls back to announce toast when menu is hidden, and subscription renders re-sign-in when expired=true", async () => {
  // 1) team-space-switcher hidden menu toast fallback
  const body = new MiniNode("body");
  const head = new MiniNode("head");
  const menuNodes = new Map<string, MiniNode>();
  const makeMenuDoc = () => {
    const doc = Object.assign(new EventTarget(), {
      hidden: false,
      head,
      body,
      documentElement: { dataset: {} },
      createElement: (tag: string) => {
        const node = new MiniNode(tag);
        node.querySelector = (sel: string) => {
          let found = menuNodes.get(sel);
          if (!found) {
            found = new MiniNode("div");
            menuNodes.set(sel, found);
          }
          return found;
        };
        node.querySelectorAll = () => [];
        return node;
      },
      querySelector: () => null,
      querySelectorAll: () => [],
    });
    return doc;
  };
  const toasted: string[] = [];
  const doc = makeMenuDoc();
  const { createAccountMenuController } = browserModule("team-space-switcher", {
    document: doc,
    window: { molisToast: (msg: string) => toasted.push(msg) },
    location: { origin: "http://127.0.0.1:1" },
    URL,
    URLSearchParams,
    addEventListener() {},
    sessionStorage: { getItem: () => null, removeItem() {} },
    t: { text: (k: string) => k },
    molisWorkRequest: Object.assign(async () => ({}), { show(target: MiniNode, _err: unknown, fallback: string) { target.textContent = fallback; } }),
  }) as {
    createAccountMenuController: (
      state: () => Record<string, unknown>,
      refresh: () => void,
      select: () => Promise<void>,
    ) => { feedback(text: string, error?: boolean, failure?: unknown): void };
  };
  const ctrl = createAccountMenuController(
    () => ({ identity: null, space: "local", configured: true, loaded: true, busy: false, preparing: false, expired: true }),
    () => {},
    async () => {},
  );
  ctrl.feedback("Sign-in request failed", true);
  assert.deepEqual(toasted, ["Sign-in request failed"], "error feedback with hidden menu falls back to announce toast");

  // 2) subscription/entry.ts expired=true renders data-personal-action="login" and sign-in-again copy
  const makeSubTree = () => {
    const root = new MiniNode("div");
    const parts = new Map<string, MiniNode>();
    const getPart = (sel: string): MiniNode => {
      let n = parts.get(sel);
      if (!n) {
        n = new MiniNode("div");
        n.querySelector = (s: string) => getPart(s);
        n.querySelectorAll = () => [];
        (n as unknown as { options: Array<{ value: string }>; length: number; add(o: { value: string }): void }).options = [];
        (n as unknown as { length: number }).length = 1;
        (n as unknown as { add(o: { value: string }): void }).add = () => {};
        parts.set(sel, n);
      }
      return n;
    };
    root.querySelector = (sel: string) => {
      const n = getPart(sel);
      if (sel === ".sub-body") n.parentElement = root;
      return n;
    };
    return { root, getPart };
  };
  const subDoc = Object.assign(new EventTarget(), {
    querySelector: () => null,
  });
  let subResponse: Record<string, unknown> = { error: "login", expired: true };
  const tFn = Object.assign((k: string) => k, { text: (k: string) => k });
  const { mount } = browserModule("settings/subscription/entry", {
    document: subDoc,
    t: tFn,
    Option: class { constructor(readonly text = "", readonly value = "") {} },
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn: () => void) => { fn(); return 1; },
    AbortController,
    Event,
    Element: MiniNode,
    HTMLElement: MiniNode,
    HTMLSelectElement: MiniNode,
    HTMLDialogElement: MiniNode,
    molisWorkRequest: async () => subResponse,
  }) as { mount: (r: unknown) => void };

  const first = makeSubTree();
  mount(first.root);
  for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r));
  const expiredHtml = first.getPart("[data-overview]").innerHTML;
  assert.ok(expiredHtml.includes('data-personal-action="login"'), `expired login must render data-personal-action="login": ${expiredHtml}`);
  assert.ok(expiredHtml.includes("workbench.account.sign-in-again"));
  assert.ok(expiredHtml.includes("workbench.account-menu.login-expired-note"));

  // Non-expired login error keeps data-unified-account-link (not signed in).
  subResponse = { error: "login" };
  const second = makeSubTree();
  mount(second.root);
  for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r));
  const notSignedHtml = second.getPart("[data-overview]").innerHTML;
  assert.ok(notSignedHtml.includes("data-unified-account-link"));
  assert.ok(notSignedHtml.includes("workbench.account.sign-in-register"));
});

test("P2-6 settings-models avoids contradictory key-unused copy for plugin_key_ids and messaging maps model-api return trip to need.kind=model", () => {
  // 1) settings-models.ts saved keys rendering
  const html = runWithLocale("en", () => renderModelSettingsDocument({
    providers: [],
    health: [],
    templates: [],
    connections: [{
      connection_id: "conn-1",
      service_id: "model-api",
      display_name: "OpenAI Key",
      state: "connected",
      enabled: true,
      source: "personal",
    } as never],
    connection_updated_at: { "conn-1": "2026-12-28T00:00:00Z" },
    plugin_key_ids: ["conn-1"],
    primitives: { escape: (v: unknown) => String(v ?? ""), icon: () => "", readText: (k: string) => k },
  } as never));
  assert.ok(html.includes("Used by a plugin."), "saved key bound to plugin must say used by a plugin");
  assert.equal(html.includes("No model provider uses this key."), false, "must not show contradictory key-unused text when Remove is hidden");
  assert.equal(html.includes('data-model-key-action="remove"'), false, "Remove stays hidden while plugin holds key");

  // 2) plugin-frame/messaging.ts model-api return trip uses need.kind = "model"
  const outer = new EventTarget();
  const openedTrips: Array<Record<string, unknown>> = [];
  outer.addEventListener("molis-work:open-settings-path", event => {
    openedTrips.push((event as CustomEvent).detail);
  });
  outer.addEventListener("molis-work:return-claim", event => {
    (event as CustomEvent).detail.answer = { open: "trip-1" };
  });
  const { pageReturns } = browserModule("plugin-frame/messaging", {
    document: outer,
    window: { top: null },
    location: { origin: "http://127.0.0.1:1" },
    crypto: { randomUUID: () => "id-1" },
    CustomEvent,
    URL,
    URLSearchParams,
  }) as {
    pageReturns: (port: unknown, scope: unknown, root: unknown, pack: unknown, storageScope: string, visible: () => boolean) => {
      connection(service_id: string, slot: { slot_id: string } | null, back: () => void): void;
    };
  };
  const returns = pageReturns(
    { postMessage() {} },
    { alive: true, listen() {}, whenVisible() {}, own() {} },
    { dataset: {}, closest: () => null },
    { id: "p", plugin_id: "plugin-a" },
    "scope-1",
    () => true,
  );
  returns.connection("model-api", { slot_id: "llm" }, () => {});
  assert.deepEqual(JSON.parse(JSON.stringify(openedTrips.at(-1)?.need)), { kind: "model" }, "model-api return trip must use need.kind='model' to match /settings/models saved('model')");
  assert.equal(openedTrips.at(-1)?.href, "http://127.0.0.1:1/settings/models");
});

test("P2-9 intake-receipts verifies [data-context-intake] inside a closed [popover] when outer toolbar is visible and listens to toggle", () => {
  const toolbar = new MiniNode("div");
  const pop = new MiniNode("div");
  pop.setAttribute("popover", "auto");
  pop.open = false; // closed popover!
  const btn = new MiniNode("button");
  btn.setAttribute("data-context-intake", "todo");
  btn.setAttribute("data-context-id", "entry-1");
  const make = new MiniNode("span");
  make.setAttribute("data-context-create", "");
  const open = new MiniNode("span");
  open.setAttribute("data-context-created", "");
  open.hidden = true;
  btn.append(make, open);
  pop.append(btn);
  toolbar.append(pop);

  assert.equal(btn.checkVisibility(), false, "button inside closed popover fails direct checkVisibility()");
  assert.equal(toolbar.checkVisibility(), true, "outer toolbar is visible");

  const doc = Object.assign(new EventTarget(), {
    querySelectorAll: (sel: string) => sel === "[data-context-intake]" ? [btn] : [],
  });
  const posted: unknown[] = [];
  let portListener: ((ev: { data: unknown }) => void) | undefined;
  const port = {
    postMessage(data: unknown) { posted.push(data); },
    addEventListener(_type: string, fn: (ev: { data: unknown }) => void) { portListener = fn; },
  };
  const scope = {
    alive: true,
    own() {},
    whenVisible(fn: () => (() => void) | void) { return fn() ?? (() => {}); },
  };
  const { showIntakeReceipts } = browserModule("plugin-frame/intake-receipts", {
    document: doc,
    MutationObserver: class { observe() {} disconnect() {} },
  }) as { showIntakeReceipts: (scope: unknown, port: unknown) => void };

  showIntakeReceipts(scope, port);
  portListener!({ data: { type: "context-receipts", rows: [{ intake: "todo", source: "entry-1" }] } });
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ type: "context-receipt-shown", intake_id: "todo", id: "entry-1" }],
    "receipt inside closed [popover] must still be verified while outer toolbar is visible");

  // Hidden outer toolbar must NOT verify until visible + toggle.
  posted.length = 0;
  toolbar.hidden = true;
  portListener!({ data: { type: "context-receipts", rows: [{ intake: "todo", source: "entry-1" }] } });
  assert.equal(posted.length, 0, "hidden toolbar does not verify");
  toolbar.hidden = false;
  pop.open = true;
  doc.dispatchEvent(new Event("toggle"));
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ type: "context-receipt-shown", intake_id: "todo", id: "entry-1" }],
    "capturing toggle event triggers re-verification");
});

test("P2-9 settings-plugins carries data-connect-label so unbinding a stale account restores the Connect label", () => {
  const html = runWithLocale("en", () => renderPluginSlots(
    {
      plugin_slots: [{
        install_id: "i1",
        plugin_id: "p1",
        plugin_name: "Git",
        slot_id: "github",
        service_id: "github",
        reason: "Access repos",
        tenant: false,
        connection_id: "stale-1",
      }],
      context_project: null,
    },
    [{ connector_id: "github", title: "GitHub", availability: "available" } as never],
    [{ connection_id: "stale-1", service_id: "github", display_name: "Old", state: "disconnected", enabled: true } as never],
    { escapeHtml: (v: unknown) => String(v ?? ""), mark: () => "" },
  ));
  assert.ok(html.includes('data-connect-label="Connect GitHub"'), `expected data-connect-label in: ${html}`);
  assert.ok(html.includes(">Reconnect GitHub</button>"), `initial stale button says Reconnect GitHub: ${html}`);
});

test("P2-7① announce bounds alertHeld with auto-release timeout, releases on click inside alert/toast, and skips hold for non-holding urgent iframe alerts", () => {
  // 1) immersive-shell initial data-empty
  const eventsHtml = runWithLocale("en", () => renderPluginEventRecovery(k => k));
  assert.match(eventsHtml, /^<section data-plugin-events data-empty hidden>/u, "plugin events section starts with data-empty to avoid flash on first market open");

  // 2) announce.ts bounded alertHeld window
  const bundled = buildSync({
    stdin: {
      contents: `import { announce, installAnnouncer } from "./packages/design-system/src/browser/announce.ts"; globalThis.__announcer = { announce, installAnnouncer };`,
      resolveDir: ROOT_DIR,
      loader: "ts",
    },
    bundle: true, format: "iife", platform: "browser", write: false,
  }).outputFiles[0]!.text;
  const body = new MiniNode("body");
  const frames: Array<() => void> = [];
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let nextTimerId = 1;
  const doc = Object.assign(new EventTarget(), {
    body,
    createElement: (tag: string) => new MiniNode(tag),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
  });
  const win: Record<string, unknown> = {
    document: doc,
    requestAnimationFrame: (fn: () => void) => { frames.push(fn); return frames.length; },
    setTimeout: (fn: () => void, ms = 0) => { const id = nextTimerId++; timers.set(id, { fn, ms }); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
  };
  win.window = win;
  win.globalThis = win;
  win.parent = win;
  runInNewContext(bundled, win);
  const api = win.__announcer as { announce(text: string, options?: { urgent?: boolean; hold?: boolean }): void; installAnnouncer(): void };
  const flushFrames = () => { for (const fn of frames.splice(0)) fn(); };
  api.installAnnouncer();

  api.announce("Initial status");
  flushFrames();
  assert.equal(body.querySelector('[data-mw-announce="polite"]')?.textContent, "Initial status");

  // Urgent alert sets alertHeld with a bounded auto-release timer -> polite announcement dropped briefly while held.
  api.announce("Save refused", { urgent: true });
  flushFrames();
  assert.equal(body.querySelector('[data-mw-announce="assertive"]')?.textContent, "Save refused");
  assert.equal(timers.size, 1, "urgent alert schedules a bounded auto-release timer");
  const [holdTimer] = [...timers.values()];
  assert.ok(holdTimer!.ms > 0 && holdTimer!.ms <= 10_000, `bounded auto-release delay expected, got ${holdTimer!.ms}ms`);

  api.announce("Slow page opened");
  assert.equal(frames.length, 0, "polite announcement must be dropped while alert is held");
  assert.equal(body.querySelector('[data-mw-announce="polite"]')?.textContent, "Initial status");

  // Modifier key alone does NOT release alertHeld.
  const shiftKey = Object.assign(new Event("keydown"), { key: "Shift" });
  Object.defineProperty(shiftKey, "target", { value: body });
  doc.dispatchEvent(shiftKey);
  api.announce("Still dropped after Shift");
  assert.equal(frames.length, 0);

  // Clicking inside an alert/toast (e.g. Retry / Undo / Dismiss) DOES release alertHeld!
  const alertTarget = new MiniNode("div");
  alertTarget.setAttribute("role", "alert");
  const insideClick = new Event("pointerdown");
  Object.defineProperty(insideClick, "target", { value: alertTarget });
  doc.dispatchEvent(insideClick);
  assert.equal(timers.size, 0, "releasing alertHeld clears the pending auto-release timer");
  api.announce("After alert click");
  flushFrames();
  assert.equal(body.querySelector('[data-mw-announce="polite"]')?.textContent, "After alert click");

  // Bounded auto-release timeout releases alertHeld automatically even with zero user input.
  api.announce("Another alert", { urgent: true });
  flushFrames();
  api.announce("Muted before timeout");
  assert.equal(frames.length, 0);
  const autoRelease = [...timers.values()][0]!;
  timers.clear();
  autoRelease.fn();
  api.announce("Spoken after timeout");
  flushFrames();
  assert.equal(body.querySelector('[data-mw-announce="polite"]')?.textContent, "Spoken after timeout");

  // External plugin iframe urgent announcements ({ urgent: true, hold: false }) speak assertively without muting the polite channel.
  api.announce("Plugin iframe alert", { urgent: true, hold: false });
  flushFrames();
  assert.equal(body.querySelector('[data-mw-announce="assertive"]')?.textContent, "Plugin iframe alert");
  assert.equal(timers.size, 0, "non-holding iframe urgent alert must not arm alertHeld");
  api.announce("Workbench polite line survives iframe alert");
  flushFrames();
  assert.equal(body.querySelector('[data-mw-announce="polite"]')?.textContent, "Workbench polite line survives iframe alert");
});

test("P2-9 stream-flow responds to molis:frame-visible hide/show inside a plugin iframe and settles ink cleanly", () => {
  const bundled = buildSync({
    stdin: {
      contents: `import { canReveal, startInk, hasInk } from "./packages/design-system/src/browser/stream-flow.ts"; globalThis.__flow = { canReveal, startInk, hasInk };`,
      resolveDir: ROOT_DIR,
      loader: "ts",
    },
    bundle: true, format: "iife", platform: "browser", write: false,
  }).outputFiles[0]!.text;

  class FlowNode {
    parentNode: FlowNode | null = null;
    childNodes: FlowNode[] = [];
    className = "";
    style: Record<string, unknown> = { getPropertyValue: () => "" };
    ownerDocument: unknown;
    data = "";
    constructor(readonly isText: boolean, data = "", ownerDocument?: unknown) {
      this.data = data;
      this.ownerDocument = ownerDocument;
    }
    get isConnected() { return this.parentNode !== null; }
    get firstChild() { return this.childNodes[0] ?? null; }
    append(...nodes: FlowNode[]) {
      for (const n of nodes) {
        n.parentNode = this;
        this.childNodes.push(n);
      }
    }
    replaceWith(...nodes: FlowNode[]) {
      if (!this.parentNode) return;
      const idx = this.parentNode.childNodes.indexOf(this);
      if (idx < 0) return;
      for (const n of nodes) n.parentNode = this.parentNode;
      this.parentNode.childNodes.splice(idx, 1, ...nodes);
      this.parentNode = null;
    }
    normalize() {}
    contains(other: unknown): boolean {
      if (other === this) return true;
      return this.childNodes.some(c => c.contains(other));
    }
  }
  const doc = Object.assign(new EventTarget(), {
    hidden: false,
    getSelection: () => null,
    createElement: () => new FlowNode(false, "", doc),
  });
  const parentWin = {};
  const winListeners = new EventTarget();
  let cancelledFrame = 0;
  const win: Record<string, unknown> = {
    parent: parentWin,
    location: { origin: "http://127.0.0.1:4310" },
    addEventListener: winListeners.addEventListener.bind(winListeners),
    removeEventListener: winListeners.removeEventListener.bind(winListeners),
    dispatchEvent: winListeners.dispatchEvent.bind(winListeners),
  };
  win.window = win;
  const ctx: Record<string, unknown> = {
    window: win,
    document: doc,
    location: win.location,
    Event,
    EventTarget,
    Symbol,
    performance,
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: () => 42,
    cancelAnimationFrame: (id: number) => { cancelledFrame = id; },
  };
  ctx.globalThis = ctx;
  runInNewContext(bundled, ctx);
  const flow = ctx.__flow as { canReveal(): boolean; startInk(c: unknown, t: unknown[]): void; hasInk(c: unknown, p: unknown): boolean };

  const container = new FlowNode(false, "", doc);
  const root = new FlowNode(false, "", doc);
  root.append(container);
  const textNode = new FlowNode(true, "Streaming reply", doc);
  container.append(textNode);

  assert.equal(flow.canReveal(), true);
  flow.startInk(container, [textNode]);
  assert.equal(flow.hasInk(container, container), true, "active ink wraps fresh text");

  // Spoofed origin or non-parent source must be ignored.
  const spoof = Object.assign(new Event("message"), { source: parentWin, origin: "https://evil.example", data: { type: "molis:frame-visible", visible: false } });
  winListeners.dispatchEvent(spoof);
  assert.equal(flow.canReveal(), true);
  assert.equal(flow.hasInk(container, container), true);

  // Genuine same-origin parent hide settles ink immediately and cancels rAF.
  const hide = Object.assign(new Event("message"), { source: parentWin, origin: "http://127.0.0.1:4310", data: { type: "molis:frame-visible", visible: false } });
  winListeners.dispatchEvent(hide);
  assert.equal(flow.canReveal(), false, "hidden iframe reports canReveal=false");
  assert.equal(Boolean(flow.hasInk(container, container)), false, "hidden iframe settles active ink spans");
  assert.equal(cancelledFrame, 42, "hidden iframe cancels active rAF loop");
  assert.equal(container.childNodes[0], textNode, "text node is unwrapped cleanly back into container");

  // Showing the iframe again re-enables reveal.
  const show = Object.assign(new Event("message"), { source: parentWin, origin: "http://127.0.0.1:4310", data: { type: "molis:frame-visible", visible: true } });
  winListeners.dispatchEvent(show);
  assert.equal(flow.canReveal(), true);
});

test("P2-12 characters/loader does not eagerly load /desktop/pty-client.js", () => {
  const head = new MiniNode("head");
  const root = new MiniNode("div");
  root.setAttribute("data-characters", "");
  const appendedSrcs: string[] = [];
  head.append = (...items: Array<MiniNode | string>) => {
    for (const item of items) {
      if (item instanceof MiniNode && "src" in item) appendedSrcs.push(String((item as MiniNode & { src?: string }).src));
    }
  };
  const doc = Object.assign(new EventTarget(), {
    readyState: "complete",
    head,
    createElement: (tag: string) => Object.assign(new MiniNode(tag), { src: "" }),
    querySelector: (sel: string) => sel === "[data-characters]" ? root : null,
    querySelectorAll: () => [],
  });
  browserModule("characters/loader", {
    document: doc,
    globalThis: {},
  });
  assert.equal(appendedSrcs.some(src => src.includes("pty-client.js")), false, "characters/loader must not eagerly load pty-client.js");
  assert.equal(appendedSrcs.some(src => src.includes("characters")), true, "characters client bundle still loads");
});
