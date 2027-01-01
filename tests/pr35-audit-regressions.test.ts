// PR-35 audit regressions: P1-41 (C-08 confirms, kit draft/undo/restore, guidance await & pagination, skill-picks overlay)
// and P1-43 (side-enable accountRegistration barrier, project-home custom block release_text).
import assert from "node:assert/strict";
import test from "node:test";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import type { SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { mountHome } from "../apps/workbench/src/browser/project-home.js";
import { mountSkillPicks } from "../apps/workbench/src/browser/skill-picks.js";
import { mount as mountGuidance } from "../apps/workbench/src/browser/settings/project/guidance.js";
import { bindAccounts } from "../apps/workbench/src/browser/settings/connectors/accounts.js";
import type { PromptRecordResponse, PromptUndoState } from "../apps/workbench/src/browser/kit/page.js";
import { FakeDocument, FakeElement, FakeEvent } from "./fixtures/fake-page.js";

function installFakeDom(t: test.TestContext) {
  const doc = new FakeDocument();
  const assigned: string[] = [];
  const saved: Record<string, PropertyDescriptor | undefined> = {};
  const setGlobal = (key: string, value: unknown) => {
    if (!(key in saved)) saved[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  setGlobal("document", doc);
  setGlobal("Element", FakeElement);
  setGlobal("HTMLElement", FakeElement);
  setGlobal("HTMLInputElement", FakeElement);
  setGlobal("HTMLTextAreaElement", FakeElement);
  setGlobal("HTMLSelectElement", FakeElement);
  setGlobal("CustomEvent", FakeEvent);
  setGlobal("Event", FakeEvent);
  setGlobal("MutationObserver", class { observe() {} disconnect() {} });
  setGlobal("location", { origin: "http://127.0.0.1:4321", pathname: "/projects/p1/settings/guidance", search: "", href: "http://127.0.0.1:4321/projects/p1/settings/guidance", assign: (url: string) => assigned.push(url) });
  setGlobal("history", { replaceState() {} });
  setGlobal("innerWidth", 1280);
  setGlobal("innerHeight", 800);
  setGlobal("matchMedia", () => ({ matches: true }));
  setGlobal("t", { text: (key: string, params?: Record<string, unknown>) => key + (params ? ":" + JSON.stringify(params) : "") });
  setGlobal("window", globalThis);
  setGlobal("sessionStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  setGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
  setGlobal("molisWorkRequest", Object.assign(async () => ({}), { show() {}, text: (e: unknown) => String(e) }));
  setGlobal("molisWorkPageConfirm", async () => true);
  t.after(() => {
    for (const [k, desc] of Object.entries(saved)) {
      if (desc === undefined) delete (globalThis as Record<string, unknown>)[k];
      else Object.defineProperty(globalThis, k, desc);
    }
  });
  return { doc, assigned, setGlobal };
}

test("PR-35 P1-43 S3-3-P1-14 a drawn block reads what the page holds and takes no surface_text grant of its own", async t => {
  const { doc, setGlobal } = installFakeDom(t);
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));
  const surface = doc.createElement("div");
  surface.setAttribute("data-work-surface", "home");
  const groups = doc.createElement("div");
  groups.setAttribute("data-home-groups", "");
  const status = doc.createElement("div");
  status.setAttribute("data-home-status", "");
  const margin = doc.createElement("div");
  margin.setAttribute("data-home-margin", "");
  const peek = doc.createElement("dialog");
  peek.setAttribute("data-home-peek", "");
  const peekContent = doc.createElement("div");
  peekContent.setAttribute("data-home-peek-content", "");
  peek.append(peekContent);
  surface.append(groups, status, margin, peek);
  doc.body.append(surface);

  const releasedLocal: string[][] = [];
  setGlobal("molisWorkSurfaceText", { release: (ids: string[]) => releasedLocal.push(ids) });
  setGlobal("IntersectionObserver", undefined);
  setGlobal("navigator", { language: "en" });
  setGlobal("molisWorkMainline", undefined);
  setGlobal("getComputedStyle", () => ({ getPropertyValue: () => "", fontFamily: "sans-serif", colorScheme: "light" }));

  const piece = { piece_id: "asset-1", created_at: "2026-12-08T00:00:00.000Z", content: { kind: "page", html: "<p>hi</p>", css: "", js: "", asked: "" } };
  const initialDisplay = {
    groups: [],
    display: { rows: [], owners: {} },
    layout: {
      can_undo: false,
      layout: { blocks: [{ id: "b1", name: "Widget", kind: "piece", piece_id: "asset-1" }] },
    },
    pieces: { "asset-1": piece },
    surface_text: [{ ref: "grant-initial", owner: "p", key: "k" }],
  } as unknown as SurfaceHomeDisplay;

  // Materialize the custom block slot when reconcileSurfaceRows populates its <template>.
  const section = doc.createElement("section");
  section.dataset.homeCustomBlock = "b1";
  section.dataset.homeCustomAsset = "asset-1";
  const slot = doc.createElement("div");
  slot.dataset.homeCustomSlot = "asset-1";
  section.append(slot);
  const origInnerDesc = Object.getOwnPropertyDescriptor(FakeElement.prototype, "innerHTML")!;

  const windowListeners: Array<(e: unknown) => void> = [];
  setGlobal("addEventListener", (type: string, fn: (e: unknown) => void) => {
    if (type === "message") windowListeners.push(fn);
  });
  setGlobal("removeEventListener", (type: string, fn: (e: unknown) => void) => {
    if (type === "message") {
      const idx = windowListeners.indexOf(fn);
      if (idx >= 0) windowListeners.splice(idx, 1);
    }
  });

  let refreshReply: Record<string, unknown> | undefined;
  let handshakeDone: (() => void) | undefined;
  const refreshed = new Promise<void>(resolve => { handshakeDone = resolve; });
  const fakeFrameWindow = {};
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag: string) => {
    const el = origCreate(tag);
    if (tag === "template") {
      const content = origCreate("fragment");
      Object.assign(el, { content });
      Object.defineProperty(el, "innerHTML", {
        get: () => origInnerDesc.get!.call(el),
        set(val: string) {
          origInnerDesc.set!.call(el, val);
          if (val.includes("data-home-custom-block")) content.append(section);
        },
      });
    }
    if (tag === "iframe") {
      Object.assign(el, { contentWindow: fakeFrameWindow, srcdoc: "" });
      Object.defineProperty(el, "srcdoc", {
        set(html: string) {
          const match = /"challenge":"([^"]+)"/u.exec(html);
          if (!match) return;
          const handshake = new MessageChannel();
          handshake.port1.onmessage = ev => {
            const port = ev.ports[0];
            if (!port) return;
            port.onmessage = replyEvent => {
              // The frame also receives its theme on connect. Match the outstanding read like the block bridge.
              if (replyEvent.data?.type !== "reply" || replyEvent.data.id !== 1) return;
              refreshReply = replyEvent.data as Record<string, unknown>;
              handshake.port1.close();
              port.close();
              handshakeDone?.();
            };
            port.postMessage({ type: "readData", id: 1, query: { refresh: true } });
          };
          handshake.port1.start();
          queueMicrotask(() => {
            for (const fn of [...windowListeners]) {
              fn({ isTrusted: true, source: fakeFrameWindow, origin: "null", data: { type: "molis-custom-block-hello", challenge: match[1] }, ports: [handshake.port2] });
            }
          });
        },
      });
    }
    return el;
  };

  const sentBodies: unknown[] = [];
  let reads = 0;
  const mounted = mountHome({
    root: surface as unknown as HTMLElement,
    shown: () => true,
    objects: async () => [], openTask() {}, positions: () => null, keepPicture: () => Promise.reject(new Error("no pictures here")),
    projectKey: "p1",
    translate: k => k,
    changed() {},
    receipt() {},
    navigationFrom: () => () => true,
    market() {},
    async offerApi() { return {}; },
    offers: () => ({ refresh() {}, clear() {} }),
    async words() {},
    async keepWords() {},
    async read(_suffix, body) {
      sentBodies.push(body);
      if (body && typeof body === "object" && "release_text" in (body as Record<string, unknown>)) return {} as never;
      reads += 1;
      if (reads === 1) return initialDisplay as never;
      throw new Error("the home is read once");
    },
  });
  assert.ok(mounted);
  try {
    await Promise.race([refreshed, new Promise((_, reject) => setTimeout(() => reject(new Error("custom block handshake timed out")), 400))]);
    assert.equal(refreshReply?.ok, true, "custom block refresh readData succeeds");
    assert.deepEqual(refreshReply?.result, { items: [] });
    assert.equal(reads, 1, "asking for a refresh reads the page's own copy: no second home read, so no grant that somebody has to release");
    assert.deepEqual(releasedLocal, []);
  } finally {
    mounted!.dispose();
  }
  assert.ok(sentBodies.some(b => b && typeof b === "object" && Array.isArray((b as { release_text?: unknown }).release_text) && (b as { release_text: string[] }).release_text.includes("grant-initial")),
    "initial surface_text grant released on dispose");
});

test("PR-35 P1-41 S3-3-P1-15 skill-picks details dispatches molis-work:open-settings-path instead of full navigation", async t => {
  const { doc, assigned, setGlobal } = installFakeDom(t);
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));
  const entry = {
    ref: { install_id: "inst-1", skill_id: "skill-1" },
    name: "My Skill",
    description: "Helps",
    when_to_use: "When needed",
    applies_to: "both",
    state: "auto",
    availability: { available: true },
    pack: { title: "My Pack", scope: "home" },
    enabled: { scope: "home" },
  } as unknown as SkillCatalogEntry;
  const writes: unknown[] = [];
  setGlobal("molisWorkRequest", async (path: string, { body, readOnly }: { body: { state?: string }; readOnly: boolean }) => {
    if (readOnly && path === "/projects/proj-1/api/skills/list") return { skills: [entry] };
    writes.push([path, body, readOnly]);
    return { ...entry, state: body.state, local_state: body.state };
  });

  let undo: (() => void) | undefined;
  mountSkillPicks({ project: "proj-1", card: (_title, _detail, actions) => { undo = actions[0]?.run; } });
  const dispatched: FakeEvent[] = [];
  doc.addEventListener("molis-work:open-settings-path", event => {
    dispatched.push(event);
    event.preventDefault();
  });

  const click = async (label: string, twice = false) => {
    doc.dispatchEvent(new FakeEvent("molis:skill-pick-open", {
      cancelable: true,
      detail: {
        reply: "r1",
        consumer: "assistant",
        picks: [{ ref: entry.ref, name: entry.name, picked: "auto" }],
        index: 0,
        box: { x: 10, y: 10, width: 80, height: 24 },
      },
    }));
    await new Promise(resolve => setImmediate(resolve));
    const pop = doc.querySelector("[data-skill-why]");
    assert.ok(pop, "popover mounted");
    const popBody = pop!.querySelector(".mw-skill-why__body")!;
    const matches = [...popBody.innerHTML.matchAll(/data-skill-why-action="(\d+)"[^>]*>([\s\S]*?)<\/button>/gu)]
      .filter(([, , content]) => content!.includes(label));
    assert.equal(matches.length, 1, label);
    const btn = doc.createElement("button");
    btn.dataset.skillWhyAction = matches[0]![1];
    popBody.append(btn);
    const press = () => popBody.dispatchEvent(Object.assign(new FakeEvent("click"), { target: btn }));
    press();
    if (twice) { press(); await new Promise(resolve => setImmediate(resolve)); }
    assert.equal(pop.open, false, "popover closes before opening settings or after saving");
  };
  await click("View this Skill in Settings");

  assert.equal(dispatched.length, 1, "dispatches molis-work:open-settings-path");
  const skill = new URL((dispatched[0]!.detail as { href: string }).href);
  assert.equal(skill.origin + skill.pathname, "http://127.0.0.1:4321/projects/proj-1/settings/kit");
  assert.deepEqual(Object.fromEntries(skill.searchParams), { install: "inst-1", skill: "skill-1" });
  assert.equal(assigned.length, 0, "does not call location.assign when settings overlay handles the event");
  await click("Turn off", true);
  assert.ok(undo);
  undo();
  await new Promise(resolve => setImmediate(resolve));
  const change = (state: string) => ["/projects/proj-1/api/skills/set", { scope: "project", ...entry.ref, state }, false];
  assert.deepEqual(writes, [change("off"), change("inherit")]);
  assert.equal(undo, undefined);
});

for (const editing of [false, true]) test(`PR-35 P1-41 S3-2-P1-13 guidance on page 2: ${editing ? "preserves a manual edit" : "promotes memory and awaits done()"}`, async t => {
  const { doc, setGlobal } = installFakeDom(t);
  const scope = doc.createElement("div");
  scope.dataset.routePrefix = "/projects/p1";
  const editor = doc.createElement("div");
  editor.setAttribute("data-guidance-editor", "");
  editor.hidden = true;
  const form = doc.createElement("form");
  form.setAttribute("data-guidance-form", "");
  const titleEl = doc.createElement("h2");
  titleEl.setAttribute("data-guidance-editor-title", "");
  const descEl = doc.createElement("p");
  descEl.setAttribute("data-guidance-editor-description", "");
  const errorBox = doc.createElement("div");
  errorBox.setAttribute("data-guidance-editor-error", "");
  const submit = doc.createElement("button");
  submit.type = "submit";
  submit.setAttribute("type", "submit");
  const mkField = (name: string) => {
    const input = doc.createElement("input");
    input.setAttribute("name", name);
    return input;
  };
  const actionInput = mkField("action"), idInput = mkField("guidance_id"), kindInput = mkField("kind"), contentInput = mkField("content"), reasonInput = mkField("reason");
  form.append(errorBox, submit, actionInput, idInput, kindInput, contentInput, reasonInput);
  editor.append(titleEl, descEl, form);

  const dataNode = doc.createElement("script");
  dataNode.setAttribute("data-project-guidance-json", "");
  dataNode.textContent = JSON.stringify({ entries: [{ guidance_id: "g1", active: true, kind: "context", content: "Friday" }], inactive_entries: [], proposals: [] });

  const edit = doc.createElement("button");
  edit.dataset.guidanceEdit = "g1";
  const actionBtn = doc.createElement("button");
  actionBtn.setAttribute("data-guidance-action", "deactivate");
  actionBtn.dataset.guidanceId = "g1";
  const receipt = doc.createElement("div");
  receipt.setAttribute("data-guidance-receipt", "");
  const receiptText = doc.createElement("span");
  receiptText.setAttribute("data-guidance-receipt-text", "");
  receipt.append(receiptText);
  const proposalError = doc.createElement("div");
  proposalError.setAttribute("data-guidance-proposal-error", "");
  scope.append(editor, dataNode, edit, actionBtn, receipt, proposalError);
  doc.body.append(scope);

  const shownErrors: unknown[] = [];
  const pageTwo = Promise.withResolvers<void>();
  setGlobal("molisWorkRereadSettings", async () => { throw new Error("reread failed"); });
  setGlobal("molisWorkRequest", Object.assign(async (url: string) => {
    if (url.endsWith("/draft-reference/take")) return { text: JSON.stringify(["mem-page-2", 3]) };
    if (url.includes("/api/memory/page?")) {
      const input = JSON.parse(decodeURIComponent(new URL(url, "http://127.0.0.1:4321").searchParams.get("input")!));
      if (!input.cursor) {
        return { items: [{ memory_id: "mem-page-1", spaces: ["*"], version: 1, text: "first" }], exhausted: false, cursor: "cur-2" };
      }
      assert.equal(input.cursor, "cur-2");
      await pageTwo.promise;
      return { items: [{ memory_id: "mem-page-2", spaces: ["other", "p1"], version: 3, text: "  Page two rule  " }], exhausted: true };
    }
    return { entry: { guidance_id: "g1", kind: "convention", content: "x" }, changed: true };
  }, { show: (_el: unknown, err: unknown) => shownErrors.push(err), text: (e: unknown) => String(e) }));

  mountGuidance(scope as unknown as Parameters<typeof mountGuidance>[0], { search: "?draft_ref=ref-1" });
  await new Promise(resolve => setImmediate(resolve));
  if (editing) {
    edit.click();
    contentInput.value = "Friday at noon";
  }
  pageTwo.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(editor.hidden, false);
  if (editing) {
    assert.deepEqual([actionInput.value, idInput.value, contentInput.value], ["edit", "g1", "Friday at noon"]);
    return;
  }
  assert.equal(kindInput.value, "convention");
  assert.equal(contentInput.value, "Page two rule");

  actionBtn.click();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(actionBtn.disabled, false, "button re-enabled when awaited done() rejects");
  assert.equal(shownErrors.length, 1, "rejection from done() is caught and surfaced");
  assert.equal(proposalError.hidden, false);
});

test("PR-35 P1-41 connector disconnect/remove require C-08 confirmation", async t => {
  const { doc, setGlobal } = installFakeDom(t);
  const confirms: Array<{ title: string; body?: string; confirmLabel?: string; tone?: string }> = [];
  let allowConfirm = false;
  setGlobal("molisWorkPageConfirm", async (opts: { title: string; body?: string; confirmLabel?: string; tone?: string }) => {
    confirms.push(opts);
    return allowConfirm;
  });

  // Connector disconnect / remove confirmation (while disable stays direct)
  const box = doc.createElement("div");
  const scope = doc.createElement("section");
  scope.dataset.connectionScope = "conn-1";
  scope.dataset.connectionService = "github";
  scope.dataset.connectionRevision = "rev-1";
  const facts = doc.createElement("div");
  facts.className = "connection-facts";
  const acct = doc.createElement("strong");
  acct.textContent = "octocat";
  facts.append(acct);
  const disconnectBtn = doc.createElement("button");
  disconnectBtn.setAttribute("data-connection-disconnect", "conn-1");
  const removeBtn = doc.createElement("button");
  removeBtn.setAttribute("data-connection-manage", "remove");
  const disableBtn = doc.createElement("button");
  disableBtn.setAttribute("data-connection-manage", "disable");
  const resultEl = doc.createElement("div");
  resultEl.setAttribute("data-connection-result", "");
  scope.append(facts, disconnectBtn, removeBtn, disableBtn, resultEl);
  box.append(scope);

  const calls: Array<{ path: string; method: string }> = [];
  bindAccounts({
    box,
    click: (selector: string, handler: (btn: FakeElement) => void) => {
      box.querySelectorAll(selector).forEach(node => node.addEventListener("click", () => handler(node)));
    },
    api: async (path: string, _body: unknown, method = "POST") => { calls.push({ path, method }); return {}; },
    busy() {},
    resultFor: () => resultEl,
    perform: async (_btn: unknown, _res: unknown, run: () => Promise<void>) => run(),
    completed: async () => {},
    fail() {},
    connectionPath: (id: string) => "connections/" + id,
    output() {},
    make: (tag: string) => doc.createElement(tag),
    reach() {},
    glue: (...parts: string[]) => parts.join(" "),
    itemOf: () => box,
    detailOf: () => box,
    nameFor: () => "GitHub",
    step() {},
    showState() {},
    restoreState() {},
    reload: async () => {},
    settled() {},
    connectionAction(selector: string, run: (s: FakeElement, b: FakeElement) => Promise<void>) {
      box.querySelectorAll(selector).forEach(node => node.addEventListener("click", () => void run(node.closest("[data-connection-scope]")!, node)));
    },
  } as unknown as Parameters<typeof bindAccounts>[0]);

  confirms.length = 0;
  allowConfirm = false;
  disconnectBtn.click();
  removeBtn.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(confirms.length, 2);
  assert.match(confirms[0]!.title, /octocat/u, "disconnect confirm names the account");
  assert.match(confirms[1]!.title, /octocat/u, "remove confirm names the account");
  assert.equal(calls.length, 0, "cancelling disconnect/remove issues zero API calls");

  disableBtn.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(confirms.length, 2, "reversible disable does not prompt");
  assert.deepEqual(calls, [{ path: "connections/conn-1/manage", method: "POST" }]);

  allowConfirm = true;
  disconnectBtn.click();
  removeBtn.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.slice(1), [
    { path: "connections/conn-1", method: "DELETE" },
    { path: "connections/conn-1/manage", method: "POST" },
  ]);
});

test("PR-35 P1-41 S3-2-P1-12 kit prompt-editor preserves undo across remount and writing confirms dirty discard", async t => {
  const { doc, setGlobal } = installFakeDom(t);

  // Ensure globalThis.t is installed before evaluating kit/common.ts (top-level `globalThis.t.text`).
  const [
    { mountKitPromptEditor: mountPrompt },
    { skillWriting },
    { blank },
    { skillActions },
    { writingContext },
    { editorTyping },
  ] = await Promise.all([
    import("../apps/workbench/src/browser/kit/page.js"),
    import("../apps/workbench/src/browser/kit/writing.js"),
    import("../apps/workbench/src/browser/kit/editor.js"),
    import("../apps/workbench/src/browser/kit/writing.js"),
    import("../apps/workbench/src/browser/kit/writing.js"),
    import("../apps/workbench/src/browser/kit/writing.js"),
  ]);

  // 1) Prompt editor undo survives remount via onSaved(next, undo) -> initialUndo.
  const container = doc.createElement("div");
  doc.body.append(container);
  let cached: { data: PromptRecordResponse; undo?: PromptUndoState } | undefined;
  setGlobal("molisWorkRequest", Object.assign(async (url: string, init?: { body?: { body?: string } }) => {
    if (url.includes("/prompt/reset")) {
      return { prompt: { key: "sys.main", title: "Main", body: "Default text", effective: "default" } };
    }
    return { prompt: { key: "sys.main", title: "Main", body: init?.body?.body ?? "Default text", effective: "user", user: { revision: 2 } } };
  }, { show() {}, text: (e: unknown) => String(e) }));

  const initial: PromptRecordResponse = { prompt: { key: "sys.main", title: "Main", body: "Default text", effective: "default" } };
  mountPrompt(container as unknown as HTMLElement, "sys.main", {
    onSaved: (next, undo) => { cached = { data: next, undo }; },
    say() {},
  }, initial);
  const textarea = container.querySelector("textarea")!;
  assert.ok(textarea.hidden, "open the prompt in reading mode");
  container.querySelector("[data-markdown-toggle]")!.click();
  assert.equal(textarea.hidden, false);
  assert.deepEqual([textarea.selectionStart, textarea.selectionEnd], [0, 0], "start editing at the top of the prompt");
  textarea.value = "Edited prompt";
  container.querySelector(".mw-btn--primary")!.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(cached?.undo, { effective: "default", body: "Default text" });

  // Simulate load() -> draw() remounting the editor with cached data and cached undo.
  mountPrompt(container as unknown as HTMLElement, "sys.main", {
    onSaved: (next, undo) => { cached = { data: next, undo }; },
    say() {},
  }, cached!.data, cached!.undo);
  const undoBtn = container.querySelector("[data-kit-prompt-undo]");
  assert.ok(undoBtn, "undo button must survive remount after save");
  undoBtn!.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(cached?.data.prompt.effective, "default");
  assert.equal(cached?.undo, undefined, "undo state clears after applying undo");

  // 2) Dirty skill workshop & asking intent confirm before leaving/closing; clean exits immediately.
  let confirmAnswer = false;
  let confirmCalls = 0;
  setGlobal("molisWorkPageConfirm", async () => { confirmCalls += 1; return confirmAnswer; });
  const root = doc.createElement("div");
  const view: import("../apps/workbench/src/browser/kit/view.js").View = { query: "", kind: "all", group: "all" };
  const writing = skillWriting({
    root: root as unknown as HTMLElement,
    project: "p1",
    view,
    kit: () => ({ catalog: { packs: [], entries: [] }, byKey: new Map() }) as unknown as import("../apps/workbench/src/browser/kit/common.js").Kit,
    load: async () => {},
    draw() {},
    fail() {},
    say() {},
    show() {},
  });

  // Clean asking exits synchronously with no confirm.
  view.asking = { scope: "project", intent: "   " };
  assert.equal(writing.leaving("pack"), true);
  assert.equal(view.asking, undefined);
  assert.equal(confirmCalls, 0);

  // Dirty asking cancels -> preserved, confirms -> cleared.
  view.asking = { scope: "project", intent: "Summarize weekly notes" };
  const cancelledLeave = writing.leaving("pack");
  assert.equal(await cancelledLeave, false);
  assert.equal(view.asking?.intent, "Summarize weekly notes", "cancelled leave preserves draft intent");
  confirmAnswer = true;
  assert.equal(await writing.leaving("pack"), true);
  assert.equal(view.asking, undefined, "confirmed leave clears draft intent");

  // Dirty workshop sk-close cancels -> preserved, confirms -> cleared.
  view.workshop = {
    scope: "project", kind: "new", opened: blank(), fields: { ...blank(), name: "Draft Skill" },
    replacements: {}, name: "", tab: "edit", side: "try", compare: "how", ask: "", cases: [], caseErrors: {}, errors: {},
  };
  confirmAnswer = false;
  await writing.run("sk-close", undefined, root as unknown as HTMLElement);
  assert.ok(view.workshop, "cancelled sk-close preserves dirty workshop draft");
  confirmAnswer = true;
  await writing.run("sk-close", undefined, root as unknown as HTMLElement);
  assert.equal(view.workshop, undefined, "confirmed sk-close clears workshop draft");

  // 3) skill-delete confirms before removing and re-enables button on cancel.
  const skillEntry = {
    key: "s1",
    kind: "skill",
    name: "My Authored Skill",
    skill: {
      ref: { install_id: "inst-1", skill_id: "skill-1" },
      state: "auto",
      pack: { scope: "project", authored_here: true },
    },
  };
  const requests: string[] = [];
  setGlobal("molisWorkRequest", Object.assign(async (url: string) => {
    requests.push(url);
    if (url.endsWith("/source")) return { scope: "project", name: "My Authored Skill", description: "d", applies_to: "assistant", body: "b" };
    return { remaining: 0 };
  }, { show() {}, text: (e: unknown) => String(e) }));
  const notices: Array<{ text: string; next?: { label: string; attrs: Record<string, unknown> } }> = [];
  const ctx = writingContext({
    root: root as unknown as HTMLElement,
    project: "p1",
    view: { query: "", kind: "all", group: "all", item: "s1" },
    kit: () => ({ catalog: { packs: [], entries: [skillEntry] }, byKey: new Map([["s1", skillEntry]]) }) as unknown as import("../apps/workbench/src/browser/kit/common.js").Kit,
    load: async () => {},
    draw() {},
    fail() {},
    say: (text, _tone, next) => notices.push({ text, next }),
    show() {},
  });
  const actions = skillActions(ctx, editorTyping(ctx));
  const deleteBtn = doc.createElement("button");
  doc.body.append(deleteBtn);
  confirmAnswer = false;
  await actions.start("skill-delete", "s1", deleteBtn as unknown as HTMLElement);
  assert.equal(requests.length, 0, "cancelling skill-delete issues zero requests");
  assert.equal(deleteBtn.disabled, false, "delete button re-enabled after cancel");
  confirmAnswer = true;
  await actions.start("skill-delete", "s1", deleteBtn as unknown as HTMLElement);
  assert.ok(requests.some(u => u.endsWith("/remove")), "confirming skill-delete removes the skill");
  assert.equal(notices.at(-1)?.next?.attrs["data-kit-act"], "au-undelete", "emits au-undelete restore action");
});

test("118-2 saving a switched-off guidance entry can be undone in full, and saving it unchanged offers no undo", async t => {
  for (const { name, changed, receipt, steps } of [
    { name: "changed", changed: true, receipt: "workbench.settings.new-project-guidance-revision-active", steps: [{ action: "edit", kind: "context", content: "旧的" }, { action: "deactivate" }] },
    { name: "unchanged", changed: false, receipt: "workbench.project-guidance.unchanged", steps: null },
  ]) await t.test(name, async st => {
    const { doc, setGlobal } = installFakeDom(st);
    const scope = doc.createElement("div"), editor = doc.createElement("div"), form = doc.createElement("form");
    scope.dataset.routePrefix = "/projects/p1";
    editor.setAttribute("data-guidance-editor", ""); editor.hidden = true;
    form.setAttribute("data-guidance-form", "");
    const marked = (tag: string, attribute: string) => { const el = doc.createElement(tag); el.setAttribute(attribute, ""); return el; };
    const submit = doc.createElement("button"); submit.type = "submit"; submit.setAttribute("type", "submit");
    const fields = Object.fromEntries(["action", "guidance_id", "kind", "content", "reason"].map(field => { const input = doc.createElement("input"); input.setAttribute("name", field); return [field, input]; }));
    form.append(marked("div", "data-guidance-editor-error"), submit, ...Object.values(fields));
    editor.append(marked("h2", "data-guidance-editor-title"), marked("p", "data-guidance-editor-description"), form);
    const data = marked("script", "data-project-guidance-json");
    data.textContent = JSON.stringify({ entries: [], inactive_entries: [{ guidance_id: "g1", kind: "context", content: "旧的", active: false }], proposals: [] });
    const edit = doc.createElement("button"); edit.setAttribute("data-guidance-edit", "g1"); edit.dataset.guidanceEdit = "g1";
    scope.append(editor, data, edit);
    doc.body.append(scope);
    const saved: string[] = [];
    setGlobal("sessionStorage", { getItem: () => null, setItem: (_key: string, value: string) => saved.push(value), removeItem() {} });
    setGlobal("molisWorkRereadSettings", async () => {});
    setGlobal("molisWorkRequest", Object.assign(async () => ({ entry: { guidance_id: "g1", kind: "context", content: "新的", active: true }, changed }), { show() {}, text: (e: unknown) => String(e) }));
    mountGuidance(scope as unknown as Parameters<typeof mountGuidance>[0]);
    edit.click();
    assert.equal(doc.querySelector("[data-guidance-editor-description]")!.textContent, "workbench.project-guidance.edit-restores", "the person is told that saving puts it back in force");
    fields.content!.value = "新的";
    form.dispatchEvent(new FakeEvent("submit", {}));
    await new Promise(resolve => setImmediate(resolve));
    const { text, undo } = JSON.parse(saved[0]!) as { text: string; undo: { path: string; steps: unknown } | null };
    assert.equal(text, receipt);
    assert.deepEqual(undo && undo.steps, steps);
  });
});
