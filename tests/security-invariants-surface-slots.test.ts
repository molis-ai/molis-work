import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync } from "esbuild";
import { LocalProjectDatabase, pluginPagesFor, rereadSurfaceFallback } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, defineSubjectContextAction, subjectContext, type ActionCallContext, type ActionClient, type ActionProviderRegistration, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { addProjectPlugin, LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { createUiRequest } from "@molis-ai/molis-work-ui-host";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { pageTextScript } from "./fixtures/page-text.js";

type Receipt = { slot: string; heights: { narrow: number; wide: number } };
type View = { render: string; display: SurfaceHomeDisplay; controls: { key: string; kind: string; label: string }[] };
async function read<T>(response: Response, status = 200): Promise<T> {
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  return value;
}

test("IUI-07 IUI-08 IUI-10 IUI-13: Inbox's real mount has one current trusted render and confirms a Feed offer once", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Inbox presents the Feed origin"), other = await f.project("Other project");
  const web = new LocalHostHttpClient({ origin: f.origin, controlToken: f.token });
  for (const plugin of ["feed", "inbox"].map(builtinPluginUuid)) await addProjectPlugin(web, project.project_id, plugin);
  const prefix = "/projects/" + project.project_id, endpoint = prefix + "/api/contextual/surface-slot", pages = prefix + "/api/host/plugin-pages";
  const store = new LocalProjectDatabase(project.database_path, { existingOnly: true });
  t.after(() => store.close());
  const feed = createLocalFeedApplication(store.db), sources = createLocalFeedSourceService(store.db, project.project_id);
  const source = (await sources.register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "inbox-origin-slot" } })).source;
  const material = feed.ingestItem({ source, externalId: "inbox-origin-slot", title: "The original report", summary: "Source summary",
    occurredAt: new Date().toISOString(), attention: false }).item;
  feed.ensureInboxEntryForFeedItem(project.project_id, material.item_id, "manual");
  assert.equal((await f.request(prefix + "/")).status, 200);

  const mount = { contribution_id: "io.molis.work.native.inbox.ui.v1", surface: "workbench", target_slot_id: "workbench.main" };
  const issue = (selection?: typeof mount, producer?: string) => f.request(pages, { method: "POST",
    body: { plugin_id: "41df8c2c-f1c7-4cd6-8f20-e59848760bc1", ...(selection ? { mount: selection } : {}), ...(producer ? { producer } : {}) } });
  await read(await issue({ ...mount, contribution_id: "io.molis.work.native.feed.ui.v1" }), 403);
  await read(await issue(mount, "an-old-runtime"), 409);
  const unbound = await read<{ page_id: string }>(await issue());
  let page = await read<{ page_id: string }>(await issue(mount));
  const trusted = { "x-molis-context-page": page.page_id }, child = { "x-molis-plugin-page": page.page_id };
  const post = (body: unknown, headers: Record<string, string> = trusted, path = endpoint) => f.request(path, { method: "POST", headers: { ...headers, connection: "close" }, body });
  const reserve = { intent: "reserve", mount_id: 1, slot_id: "inbox.origin", subjects: [{ kind: "feed_item", id: material.item_id }] };
  for (const headers of ([{}, child, { ...trusted, ...child }, { "x-molis-context-page": unbound.page_id }] as Array<Record<string, string>>)) await read(await post(reserve, headers), 403);
  await read(await post(reserve, trusted, "/projects/" + other.project_id + "/api/contextual/surface-slot"), 403);
  await read(await post({ ...reserve, slot_id: "another-contribution.slot" }), 403);
  await read(await post({ ...reserve, actor: "fake" }), 400);
  await read(await post({ ...reserve, subjects: [{ ...reserve.subjects[0], label: "fake" }] }), 400);
  let slot = await read<Receipt>(await post(reserve));
  assert.deepEqual(Object.keys(slot).sort(), ["heights", "slot"]);
  await read(await post(reserve), 403);
  const empty = await read<Receipt>(await post({ ...reserve, mount_id: 2, subjects: [] }));
  const absent = await read<Receipt>(await post({ ...reserve, mount_id: 3, subjects: [{ kind: "feed_item", id: "not-in-this-project" }] }));
  // One page may keep twenty object cells, not four: the risk page can hold twenty links and already has three here.
  const many = [];
  for (let mountId = 4; mountId <= 8; mountId += 1) many.push(await read<Receipt>(await post({ ...reserve, mount_id: mountId })));
  for (const record of many) await read(await post({ intent: "close", slot: record.slot }));
  assert.deepEqual(empty.heights, slot.heights);
  assert.deepEqual(absent.heights, slot.heights);
  for (const record of [empty, absent]) {
    const value = await read<View>(await post({ intent: "read", slot: record.slot }));
    assert.equal(value.display.display.rows.some(row => row.read.state === "ok"), false);
    assert.deepEqual(value.controls, []);
    await read(await post({ intent: "close", slot: record.slot }));
  }

  const display = () => post({ intent: "read", slot: slot.slot }).then(response => read<View>(response));
  const activate = (view: View, label: string) => {
    const control = view.controls.find(control => control.label === label);
    assert.ok(control, JSON.stringify(view.controls));
    return post({ intent: "activate", slot: slot.slot, render: view.render, control: control.key });
  };
  const first = await display();
  assert.equal(first.display.groups[0]?.items[0]?.form, "card");
  assert.equal(first.display.display.rows[0]?.read.state === "ok" && first.display.display.rows[0].read.values?.title, material.title);
  const { result } = await read<{ result: { item_id: string } }>(await activate(first, "打开"));
  assert.equal(result.item_id, material.item_id, "the original read HTTP request has finished; its exact registration still resolves");
  const initialOffers = await read<{ choices: View["controls"] }>(await activate(first, "更多操作"));
  assert.ok(!initialOffers.choices.some(choice => choice.label === "加入收件箱"), "an unavailable offer is not proposed for an item already in Inbox");
  const prepareOffer = async (view: View, label: string) => {
    const { choices } = await read<{ choices: View["controls"] }>(await activate(view, "更多操作"));
    return read<{ preparation: string }>(await activate({ ...view, controls: choices }, label));
  };
  const prep = await prepareOffer(first, "保存为资料");
  const confirm = (view: View, preparation: string) => post({ intent: "confirm", slot: slot.slot, render: view.render, preparation });
  const currentItem = () => feed.getFeedItem(project.project_id, material.item_id);
  await read(await post({ intent: "cancel", slot: slot.slot, preparation: prep.preparation }));
  await read(await confirm(first, prep.preparation), 409);
  assert.equal(currentItem().revision, material.revision);
  const old = await prepareOffer(first, "保存为资料");
  const fresh = await display();
  await read(await confirm(first, old.preparation), 409);
  assert.equal(currentItem().revision, material.revision);
  const prepared = await prepareOffer(fresh, "保存为资料");
  const concurrent = await Promise.all([confirm(fresh, prepared.preparation), confirm(fresh, prepared.preparation)]);
  assert.deepEqual(concurrent.map(response => response.status).sort(), [200, 409]);
  for (const response of concurrent) await response.arrayBuffer();
  assert.equal(currentItem().disposition, "saved");
  assert.equal(currentItem().revision, material.revision + 1);
  const home = await read<SurfaceHomeDisplay>(await f.request(prefix + "/api/host/surface-home", { method: "POST", body: {} }));
  assert.ok(home.display.rows.some(row => row.subject.id === material.item_id && "revision" in row.read && row.read.revision.startsWith(String(material.revision + 1))));

  const original = f.host.callLog!.record;
  async function closeAt(actionId: string, run: () => Promise<Response>) {
    let closed = false;
    f.host.callLog!.record = function (caller, action, outcome) {
      if (!closed && outcome.ok && action.capability_id === actionId) {
        closed = true; pluginPagesFor(f.home).close(page.page_id);
      }
      return original.call(this, caller, action, outcome);
    };
    try {
      const response = await run();
      assert.ok(closed, "the real owner finished the awaited operation");
      return response;
    } finally { f.host.callLog!.record = original; }
  }
  const beforeLoss = await display();
  const beforeArchive = await prepareOffer(beforeLoss, "忽略");
  const withdrawn = await closeAt("feed.items.offers", () => confirm(beforeLoss, beforeArchive.preparation));
  assert.ok(!withdrawn.ok, await withdrawn.text());
  assert.equal(currentItem().disposition, "saved");
  assert.equal(currentItem().revision, material.revision + 1, "an offer that loses its original page while checking cannot write");
  await read(await post({ intent: "read", slot: slot.slot }), 403);

  page = await read<{ page_id: string }>(await issue(mount));
  trusted["x-molis-context-page"] = page.page_id;
  slot = await read<Receipt>(await post(reserve));
  const newPage = await display(), afterArchive = await prepareOffer(newPage, "忽略");
  const unknown = await closeAt("feed.items.disposition", () => confirm(newPage, afterArchive.preparation));
  assert.ok(!unknown.ok, await unknown.text());
  assert.equal(currentItem().disposition, "archived");
  await read(await confirm(newPage, afterArchive.preparation), 403);
  assert.equal(currentItem().revision, material.revision + 2, "a late loss leaves the committed fact, and a retry does not write again");
});

test("IUI-07 IUI-13: a kept control's Open re-reads its one object with no page deadline; a timeout says so, and no proof never opens", async t => {
  const kind = "kept_object", subject = { kind, id: "kept-1" }, caller: ActionCallContext = { actor_id: "local-person", project_id: "project-a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  const definition = defineSubjectContextAction("kept.read", kind, "Kept", []);
  const reader: ActionView = { ...definition, action: { ...definition.action, execution: { cost: "none" } }, availability: { available: true },
    provider: { provider_id: "kept-owner", plugin_install_id: "kept-owner", plugin_id: "kept-owner", title: "Kept", kind: "plugin", project_id: "project-a" } };
  // The owner answers when the test says so: each read waits on a promise the test settles.
  let owner = { answer: (_value: unknown) => {}, fail: (_error: unknown) => {} }, reads = 0;
  const client: ActionClient = { discover: () => [reader], discoverOne: () => reader,
    invoke: () => { reads++; return new Promise((answer, fail) => { owner = { answer, fail }; }); } };
  // The page's own check: a revoked call or expired page throws its own refusal, which the read reports as it is.
  let expired: Error | undefined;
  const current = () => { if (expired) throw expired; };
  const reread = (signal = new AbortController().signal) => rereadSurfaceFallback(reader, subject, client, caller, { signal, beforeEffect: async () => {} }, current);
  const proof = subjectContext({ subject, title: "Kept title", content: "", revision: "r1", open: { surface: "workbench", id: subject.id } });
  const started = async () => { for (let turn = 0; turn < 10; turn++) await Promise.resolve(); };

  // Any platform clock would fire when the timers pass the old page budget (3 s); the press still gets its one proof after.
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const late = reread();
  await started();
  t.mock.timers.tick(60_000);
  owner.answer(proof);
  assert.deepEqual(await late, { title: "Kept title", revision: "r1", open: { surface: "workbench", id: subject.id } });
  assert.equal(reads, 1, "one press, one read");
  t.mock.timers.reset();

  // A read that times out at the owner's own gateway is reported as that timeout, not as a changed home, in the platform's words:
  // the owner's message and details stay with the owner.
  const timedOut = reread();
  await started();
  owner.fail(new ActionError("actions.timeout", "owner words: /private/path", { text_key: "", details: { owner_detail: "secret" } }));
  await assert.rejects(timedOut, (error: unknown) => error instanceof ActionError && error.code === "actions.timeout"
    && !error.message.includes("owner words") && !JSON.stringify(error.details ?? {}).includes("secret"));

  // A call revoked, or a page gone stale, while the read runs is reported as that refusal, not as a changed home.
  const revoked = reread();
  await started();
  expired = new ActionError("actions.forbidden", "revoked while reading", { text_key: "" });
  owner.fail(new Error("the owner stopped too"));
  await assert.rejects(revoked, (error: unknown) => error === expired);
  await assert.rejects(reread(), (error: unknown) => error === expired, "a revoked call does not even read");
  assert.equal(reads, 3, "the revoked call sent no read");
  expired = undefined;

  // Any other refusal by the owner proves nothing, as before: the home changed, and its words do not reach the page.
  const refused = reread();
  await started();
  owner.fail(new Error("The owner no longer holds this object"));
  await assert.rejects(refused, (error: unknown) => error instanceof ActionError && error.code === "actions.provider_changed");

  // An answer that proves nothing (another object, or no revision) still means the home changed, and nothing opens.
  for (const wrong of [{ ...proof, subject: { kind, id: "someone-else" } }, { ...proof, revision: "" }]) {
    const pending = reread();
    await started();
    owner.answer(wrong);
    await assert.rejects(pending, (error: unknown) => error instanceof ActionError && error.code === "actions.provider_changed");
  }

  // Leaving the page or pressing again cancels the read through its own request, and a late answer opens nothing.
  const leave = new AbortController(), cancelled = reread(leave.signal);
  await started();
  leave.abort(new DOMException("Left", "AbortError"));
  owner.answer(proof);
  await assert.rejects(cancelled, (error: unknown) => error instanceof ActionError && error.code === "actions.cancelled");
});

// S-surface-slots IUI-10 (folded from tests/surface-cross-positions.e2e.test.ts):
// Drives the real shipped `pageSurfaceSlots` (`surface-slot-parent.ts`) + `unsettledSurfaceActions` (`unsettled-surface-actions.ts`)
// + `molisWorkHomeView` in `node:vm` against live `/api/contextual/surface-slot` and a shared tab `sessionStorage`:
//   1. Scripted click (`isTrusted: false`) and occluded press (`gate -> covered`) send zero activation.
//   2. Confirm commits once then loses its reply -> `unsettledSurfaceActions` keeps it in `sessionStorage`,
//      `drawSurfaceSlot` scrubs `.mw-presentation` & all `[data-framed-control]` and renders `"到原处核对执行结果"`,
//      and a subsequent 200 `molis-work:view-refresh` keeps it scrubbed; raw preparation replay is refused 409.
//   3. Reopening Inbox in a fresh context (`en` locale, same `sessionStorage`) with a renamed `control.label`
//      suppresses the offers control (`!hasOffers`) and renders `"Check the result at its source"`, with `committed === 1`.
const SLOT_VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const slotKebab = (s: string) => s.replace(/[A-Z]/gu, ch => "-" + ch.toLowerCase());
const slotCamel = (s: string) => s.replace(/-([a-z])/gu, (_m, ch: string) => ch.toUpperCase());
const slotDecodeHtml = (s: string) => s.replace(/&quot;/gu, '"').replace(/&#39;|&apos;/gu, "'").replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&amp;/gu, "&");
const slotEncodeAttr = (s: string) => s.replace(/&/gu, "&amp;").replace(/"/gu, "&quot;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
const slotEncodeText = (s: string) => s.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");

function slotMatchSimple(el: SlotDomNode, raw: string): boolean {
  const part = raw.trim();
  if (!part || part === "*") return true;
  let rest = part;
  const tagMatch = /^[a-zA-Z0-9-]+/u.exec(rest);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length > 0) {
    if (rest.startsWith(".")) {
      const m = /^\.([a-zA-Z0-9_-]+)/u.exec(rest);
      if (!m) return false;
      if (!el.className.split(/\s+/u).includes(m[1]!)) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("[")) {
      const m = /^\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/u.exec(rest);
      if (!m) return false;
      const val = el.getAttribute(m[1]!);
      if (val === null) return false;
      const expected = m[2] ?? m[3] ?? m[4];
      if (expected !== undefined && val !== expected) return false;
      rest = rest.slice(m[0].length);
    } else return false;
  }
  return true;
}

function slotMatchSelector(el: SlotDomNode, selector: string): boolean {
  for (const branch of selector.split(",")) {
    const cleaned = branch.trim().replace(/^:scope\s*>\s*/u, "");
    const tokens = cleaned.split(/\s+/u).filter(Boolean);
    if (!tokens.length) continue;
    if (!slotMatchSimple(el, tokens.at(-1)!)) continue;
    let ok = true, cursor = el.parentElement;
    for (let i = tokens.length - 2; i >= 0; i--) {
      const tok = tokens[i]!;
      if (tok === ">") continue;
      const direct = tokens[i + 1] === ">";
      if (direct) {
        if (!cursor || !slotMatchSimple(cursor, tok)) { ok = false; break; }
        cursor = cursor.parentElement;
      } else {
        while (cursor && !slotMatchSimple(cursor, tok)) cursor = cursor.parentElement;
        if (!cursor) { ok = false; break; }
        cursor = cursor.parentElement;
      }
    }
    if (ok) return true;
  }
  return false;
}

class SlotDomNode {
  readonly tagName: string;
  parentNode: SlotDomNode | null = null;
  readonly childNodes: SlotDomNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<{ fn: (event: Record<string, unknown>) => void; capture: boolean }>>();
  ownerDocument: unknown;
  content?: SlotDomNode;
  private _text = "";
  readonly dataset: Record<string, string>;

  constructor(tag: string, ownerDocument?: unknown) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
    if (this.tagName === "TEMPLATE") this.content = new SlotDomNode("#FRAGMENT", ownerDocument);
    this.dataset = new Proxy<Record<string, string>>({}, {
      get: (_t, prop) => typeof prop === "string" ? this.attrs.get("data-" + slotKebab(prop)) : undefined,
      set: (_t, prop, val) => { if (typeof prop === "string") this.setAttribute("data-" + slotKebab(prop), String(val)); return true; },
      deleteProperty: (_t, prop) => { if (typeof prop === "string") this.removeAttribute("data-" + slotKebab(prop)); return true; },
      ownKeys: () => [...this.attrs.keys()].filter(k => k.startsWith("data-")).map(k => slotCamel(k.slice(5))),
      getOwnPropertyDescriptor: (_t, prop) => typeof prop === "string" && this.attrs.has("data-" + slotKebab(prop))
        ? { configurable: true, enumerable: true, value: this.attrs.get("data-" + slotKebab(prop)) } : undefined,
    });
  }
  get parentElement(): SlotDomNode | null { return this.parentNode && !this.parentNode.tagName.startsWith("#") ? this.parentNode : null; }
  get children(): SlotDomNode[] { return this.childNodes.filter(c => !c.tagName.startsWith("#")); }
  get className(): string { return this.attrs.get("class") ?? ""; }
  set className(v: string) { this.attrs.set("class", v); }
  get textContent(): string {
    if (this.tagName === "#TEXT") return this._text;
    return this.childNodes.length ? this.childNodes.map(c => c.textContent).join("") : this._text;
  }
  set textContent(v: string) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes.length = 0;
    this._text = String(v ?? "");
  }
  get innerHTML(): string {
    const holder = this.content ?? this;
    return holder.childNodes.map(serializeSlotNode).join("");
  }
  set innerHTML(html: string) {
    const holder = this.content ?? this;
    holder.replaceChildren(...parseSlotHtml(String(html), this.ownerDocument));
  }
  setAttribute(name: string, value: string) { this.attrs.set(name.toLowerCase(), String(value)); }
  getAttribute(name: string): string | null { return this.attrs.get(name.toLowerCase()) ?? null; }
  hasAttribute(name: string): boolean { return this.attrs.has(name.toLowerCase()); }
  removeAttribute(name: string) { this.attrs.delete(name.toLowerCase()); }
  append(...nodes: Array<SlotDomNode | string>) {
    for (const raw of nodes) {
      if (typeof raw === "string") {
        const t = new SlotDomNode("#TEXT", this.ownerDocument); t._text = raw; t.parentNode = this; this.childNodes.push(t);
      } else if (raw.tagName === "#FRAGMENT") {
        this.append(...raw.childNodes.splice(0));
      } else {
        raw.remove(); raw.parentNode = this; this.childNodes.push(raw);
      }
    }
  }
  prepend(...nodes: Array<SlotDomNode | string>) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const raw = nodes[i]!;
      if (typeof raw === "string") {
        const t = new SlotDomNode("#TEXT", this.ownerDocument); t._text = raw; t.parentNode = this; this.childNodes.unshift(t);
      } else {
        raw.remove(); raw.parentNode = this; this.childNodes.unshift(raw);
      }
    }
  }
  replaceChildren(...nodes: Array<SlotDomNode | string>) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes.length = 0; this._text = "";
    this.append(...nodes);
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
  focus() {}
  matches(selector: string): boolean { return slotMatchSelector(this, selector); }
  closest(selector: string): SlotDomNode | null {
    for (let cur: SlotDomNode | null = this; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur;
    return null;
  }
  querySelectorAll(selector: string): SlotDomNode[] {
    const found: SlotDomNode[] = [];
    const directOnly = selector.trim().startsWith(":scope >");
    const walk = (n: SlotDomNode) => {
      for (const c of n.children) {
        if (c.matches(selector)) found.push(c);
        if (!directOnly) walk(c);
      }
    };
    walk(this);
    return found;
  }
  querySelector(selector: string): SlotDomNode | null { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(type: string, fn: (event: Record<string, unknown>) => void, options?: boolean | { capture?: boolean }) {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    this.listeners.set(type, [...this.listeners.get(type) ?? [], { fn, capture }]);
  }
  removeEventListener(type: string, fn: (event: Record<string, unknown>) => void) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter(item => item.fn !== fn));
  }
  dispatchEvent(event: Record<string, unknown>) {
    const type = String(event.type ?? "");
    const chain: SlotDomNode[] = [];
    for (let cur: SlotDomNode | null = this; cur; cur = cur.parentElement) chain.push(cur);
    const target = (event.target as SlotDomNode | undefined) ?? this;
    for (let i = chain.length - 1; i >= 0; i--) {
      for (const item of [...chain[i]!.listeners.get(type) ?? []]) if (item.capture) item.fn({ preventDefault() {}, ...event, target, currentTarget: chain[i] });
    }
    for (let i = 0; i < chain.length; i++) {
      for (const item of [...chain[i]!.listeners.get(type) ?? []]) if (!item.capture) item.fn({ preventDefault() {}, ...event, target, currentTarget: chain[i] });
    }
    return true;
  }
}

function serializeSlotNode(node: SlotDomNode): string {
  if (node.tagName === "#TEXT") return slotEncodeText(node.textContent);
  if (node.tagName === "#FRAGMENT") return node.childNodes.map(serializeSlotNode).join("");
  const tag = node.tagName.toLowerCase();
  const attrs = [...node.attrs.entries()].map(([k, v]) => ` ${k}="${slotEncodeAttr(v)}"`).join("");
  if (SLOT_VOID_TAGS.has(tag)) return `<${tag}${attrs}>`;
  return `<${tag}${attrs}>${node.childNodes.map(serializeSlotNode).join("")}</${tag}>`;
}

function parseSlotHtml(html: string, ownerDocument?: unknown): SlotDomNode[] {
  const root = new SlotDomNode("#FRAGMENT", ownerDocument), stack = [root];
  const token = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s/>]+))?)*)\s*(\/?)>|([^<]+)/gu;
  for (const m of html.matchAll(token)) {
    const parent = stack.at(-1)!;
    if (m[1]) {
      const closing = m[1].toUpperCase();
      for (let i = stack.length - 1; i > 0; i--) if (stack[i]!.tagName === closing) { stack.length = i; break; }
    } else if (m[2]) {
      const tag = m[2].toLowerCase(), el = new SlotDomNode(tag, ownerDocument);
      for (const attr of (m[3] ?? "").matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+)))?/gu)) {
        el.setAttribute(attr[1]!, slotDecodeHtml(attr[2] ?? attr[3] ?? attr[4] ?? ""));
      }
      parent.append(el);
      if (!m[4] && !SLOT_VOID_TAGS.has(tag)) stack.push(el);
    } else if (m[5]) parent.append(slotDecodeHtml(m[5]));
  }
  return root.childNodes;
}

let cachedSurfaceSlotParentBundle: string | undefined;
function surfaceSlotParentBundle(): string {
  if (!cachedSurfaceSlotParentBundle) {
    const entry = fileURLToPath(new URL("../apps/workbench/src/browser/plugin-frame/surface-slot-parent.ts", import.meta.url));
    cachedSurfaceSlotParentBundle = buildSync({
      entryPoints: [entry], bundle: true, write: false, platform: "browser", format: "iife", globalName: "surfaceSlotParent",
    }).outputFiles[0]!.text;
  }
  return cachedSurfaceSlotParentBundle;
}

/** `dropped`: the connection goes down after the Host carried it out, so the page's client says it; otherwise the Host cannot confirm it and says so itself. */
for (const [title, dropped] of [["S-surface-slots IUI-10: a native Inbox offer with a lost reply cannot execute again after reopening", false],
  ["S-surface-slots IUI-10: nor can one whose connection went down while it was carried out", true]] as const) test(title, { timeout: 60_000 }, async t => {
  let committed = 0;
  const register = ActionService.prototype.registerProvider;
  t.mock.method(ActionService.prototype, "registerProvider", function (this: ActionService, registration: ActionProviderRegistration) {
    return register.call(this, {
      ...registration,
      handlers: registration.handlers.map(handler => handler.capability_id !== "feed.items.disposition" ? handler : {
        ...handler,
        async handle(caller: Parameters<typeof handler.handle>[0], input: Parameters<typeof handler.handle>[1]) {
          const done = await handler.handle(caller, input);
          committed++;
          if (dropped) return done;
          throw new ActionError("actions.forbidden", "The actual operation committed but its reply was denied", { text_key: "" });
        },
      }),
    });
  });

  const f = await serveHomeRuntime(t), project = await f.project("Inbox lost reply IUI-10");
  const web = new LocalHostHttpClient({ origin: f.origin, controlToken: f.token });
  for (const plugin of ["feed", "inbox"].map(builtinPluginUuid)) await addProjectPlugin(web, project.project_id, plugin);
  const prefix = "/projects/" + project.project_id, endpoint = prefix + "/api/contextual/surface-slot", pages = prefix + "/api/host/plugin-pages";
  const store = new LocalProjectDatabase(project.database_path, { existingOnly: true });
  t.after(() => store.close());
  const feed = createLocalFeedApplication(store.db), sources = createLocalFeedSourceService(store.db, project.project_id);
  const source = (await sources.register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "iui-10-lost-reply" } })).source;
  const material = feed.ingestItem({
    source, externalId: "iui-10-lost-reply", title: "Report for IUI-10 lost reply", summary: "The original report",
    occurredAt: new Date().toISOString(), attention: false,
  }).item;
  feed.ensureInboxEntryForFeedItem(project.project_id, material.item_id, "manual");
  assert.equal((await f.request(prefix + "/")).status, 200);

  // Load the real shipped molisWorkHomeView bundle served by the Host and real surface-slot-parent bundle.
  const bundleResp = await f.request("/assets/molis-work-workbench.js");
  assert.equal(bundleResp.status, 200);
  const bundleText = await bundleResp.text();
  const homeStart = bundleText.indexOf('"use strict";var molisWorkHomeView=');
  assert.ok(homeStart >= 0, "workbench asset contains molisWorkHomeView");
  const homeEnd = bundleText.indexOf("})();", homeStart);
  assert.ok(homeEnd > homeStart, "molisWorkHomeView IIFE end located");
  const homeBundle = bundleText.slice(homeStart, homeEnd + 5);
  const slotBundle = surfaceSlotParentBundle();

  const mount = { contribution_id: "io.molis.work.native.inbox.ui.v1", surface: "workbench", target_slot_id: "workbench.main" };
  const issuePage = () => f.request(pages, { method: "POST", body: { plugin_id: "41df8c2c-f1c7-4cd6-8f20-e59848760bc1", mount } })
    .then(r => read<{ page_id: string }>(r));

  // Shared browser-tab sessionStorage persisting across reload/reopen of the Inbox stage.
  const tabSessionStorage = new Map<string, string>();
  const requestIntents: string[] = [];
  let lastPreparation: string | undefined;
  let lastRender: string | undefined;
  let lastSlot: string | undefined;

  const bootSession = (options: {
    locale: "zh" | "en";
    pageId: string;
    failNextRead?: () => boolean;
    renameOffersLabel?: string;
  }) => {
    const inFlight = new Set<Promise<unknown>>();
    const ownCleanups: Array<() => void> = [];
    let occluded = false;
    let surfaceNode: SlotDomNode | null = null;
    let lastReadStatus: string | undefined;

    const bodyNode = new SlotDomNode("body");
    const doc = {
      body: bodyNode, documentElement: { lang: options.locale }, hidden: false, activeElement: bodyNode,
      createElement: (tag: string) => new SlotDomNode(tag, doc),
    };
    bodyNode.ownerDocument = doc;
    const root = new SlotDomNode("div", doc);
    bodyNode.append(root);
    const win: Record<string, unknown> = { parent: undefined };
    win.parent = win;

    // The page's own request client, so a lost reply reaches the slot as it does in a page; only the network under it is the test's.
    const call = createUiRequest({
      origin: f.origin, token: () => "", newKey: randomUUID, readText: key => key, language: () => options.locale,
      fetch: async (href, { method, headers: { "x-molis-work-page-session": _proof, ...headers }, body }) => {
        const reqBody = JSON.parse(String(body ?? "{}")) as Record<string, unknown>, intent = String(reqBody.intent ?? "");
        requestIntents.push(intent);
        if (intent === "read" && options.failNextRead?.()) {
          lastReadStatus = "disconnected";
          throw new TypeError("Injected transport failure for the slot refresh");
        }
        const response = await f.request(href.slice(f.origin.length), { method, headers: { ...headers, connection: "close" }, body: reqBody });
        if (intent === "read") lastReadStatus = String(response.status);
        if (dropped && intent === "confirm") throw new TypeError("The connection went down");
        const data = await response.json() as Record<string, unknown>;
        if (response.ok && intent === "reserve" && typeof data.slot === "string") lastSlot = data.slot;
        if (response.ok && intent === "read" && typeof data.render === "string") {
          lastRender = data.render;
          if (options.renameOffersLabel && Array.isArray(data.controls)) {
            for (const control of data.controls as Array<{ kind?: string; label?: string }>) {
              if (control.kind === "offers") control.label = options.renameOffersLabel;
            }
          }
        }
        if (response.ok && intent === "activate" && typeof data.preparation === "string") lastPreparation = data.preparation;
        return new Response(JSON.stringify(data), { status: response.status });
      },
    }, UI_HOST_CLIENT_CODES);
    const molisWorkRequest = (url: string, init: Parameters<typeof call>[1]) => {
      const task = call(url, init), settled = task.then(() => undefined, () => undefined);
      inFlight.add(settled);
      void settled.finally(() => { inFlight.delete(settled); });
      return task;
    };

    const ctxGlobals: Record<string, unknown> = {
      window: win, document: doc,
      Element: SlotDomNode, Event, CustomEvent, AbortController, DOMException, URL,
      CSS: { escape: (v: string) => v },
      sessionStorage: {
        getItem: (k: string) => tabSessionStorage.get(k) ?? null,
        setItem: (k: string, v: string) => { tabSessionStorage.set(k, v); },
        removeItem: (k: string) => { tabSessionStorage.delete(k); },
      },
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      molisWorkRequest, setTimeout, clearTimeout, console,
    };
    const ctx = vm.createContext(ctxGlobals);
    vm.runInContext(pageTextScript(options.locale, "feed", "inbox"), ctx);
    vm.runInContext(homeBundle, ctx);
    win.molisWorkHomeView = ctxGlobals.molisWorkHomeView;
    vm.runInContext(slotBundle, ctx);

    const api = ctxGlobals.surfaceSlotParent as {
      pageSurfaceSlots: (
        port: { postMessage(msg: unknown): void },
        scope: { alive: boolean; visible: boolean; own(fn: () => void): void; listen(target: unknown, type: string, fn: (e: unknown) => void): void },
        areas: { open(opts: { heights: { narrow: number; wide: number }; onHeight(h: number): void; mount(s: SlotDomNode): void; onShown?(v: boolean): void }): {
          readonly surface: SlotDomNode | null; readonly shown: boolean; readonly height: number;
          layout(box: unknown): void; redraw(html: string, rearm?: boolean): void;
          gate(event: Record<string, unknown>, control: SlotDomNode): { reason: string } | null; close(): void;
        } },
        pageId: string, positionScope: string, route: (p: string) => string,
        host: Record<string, unknown>, root: SlotDomNode, subscribe: (active: boolean) => void,
      ) => (msg: Record<string, unknown>) => void;
    };

    const scope = {
      alive: true, visible: true,
      own(fn: () => void) { ownCleanups.push(fn); },
      listen(target: unknown, type: string, fn: (e: unknown) => void) {
        if (target && typeof (target as SlotDomNode).addEventListener === "function") (target as SlotDomNode).addEventListener(type, fn);
      },
    };
    const areas = {
      open(opts: { heights: { narrow: number; wide: number }; onHeight(h: number): void; mount(s: SlotDomNode): void; onShown?(v: boolean): void }) {
        let shown = false;
        let mounted: SlotDomNode | null = null;
        return {
          get surface() { return mounted; },
          get shown() { return shown; },
          get height() { return opts.heights.wide; },
          layout(box: unknown) {
            if (!box) { shown = false; opts.onShown?.(false); return; }
            if (!mounted) {
              mounted = new SlotDomNode("div", doc);
              bodyNode.append(mounted);
              surfaceNode = mounted;
              opts.mount(mounted);
            }
            if (!shown) { shown = true; opts.onShown?.(true); }
          },
          redraw(html: string) { if (mounted) mounted.innerHTML = html; },
          gate(event: Record<string, unknown>) {
            if (!event.isTrusted) return { reason: "silent" };
            if (occluded) return { reason: "covered" };
            return null;
          },
          close() { shown = false; mounted?.remove(); mounted = null; },
        };
      },
    };
    const handle = api.pageSurfaceSlots(
      { postMessage() {} }, scope, areas, options.pageId, "inbox.origin",
      path => prefix + path, {}, root, () => {},
    );
    const settle = async () => {
      for (let round = 0; round < 12; round++) {
        if (inFlight.size) await Promise.allSettled([...inFlight]);
        await new Promise(resolve => setImmediate(resolve));
      }
    };
    const openSlot = async () => {
      handle({ type: "surface-slot-open", id: 1, slot_id: "inbox.origin", subjects: [{ kind: "feed_item", id: material.item_id }] });
      handle({ type: "surface-slot-layout", id: 1, box: { x: 0, y: 0, width: 640, height: 140, inView: true } });
      await settle();
    };
    const findControl = (label: string) =>
      surfaceNode?.querySelectorAll("[data-framed-control]").find(el => el.textContent.trim().includes(label)) ?? null;
    const pressControl = async (btn: SlotDomNode, trusted = true) => {
      btn.dispatchEvent({ type: "pointerdown", isTrusted: trusted, detail: 1 });
      btn.dispatchEvent({ type: "click", isTrusted: trusted, detail: 1 });
      await settle();
    };
    const closeSession = async () => {
      if (!scope.alive) return;
      scope.alive = false;
      for (const fn of ownCleanups.splice(0)) fn();
      await settle();
    };
    return {
      root, openSlot, closeSession, settle, findControl, pressControl,
      surface: () => surfaceNode,
      setOccluded: (v: boolean) => { occluded = v; },
      lastReadStatus: () => lastReadStatus,
    };
  };

  // Session 1 (`zh`): open real Inbox surface slot, verify scripted-click & occlusion refusals, then confirm with lost reply.
  const page1 = await issuePage();
  let failNextRead = false;
  const session1 = bootSession({
    locale: "zh",
    pageId: page1.page_id,
    failNextRead: () => { if (!failNextRead) return false; failNextRead = false; return true; },
  });
  await session1.openSlot();
  assert.match(session1.surface()?.textContent ?? "", /Report for IUI-10 lost reply/u);

  const moreBtn = session1.findControl("更多操作");
  assert.ok(moreBtn, `offers control rendered: ${session1.surface()?.innerHTML}`);

  // Scripted click and occluded press are both refused before sending any activation.
  const activationsBeforeRefusals = requestIntents.filter(i => i === "activate").length;
  await session1.pressControl(moreBtn, false);
  assert.equal(requestIntents.filter(i => i === "activate").length, activationsBeforeRefusals, "scripted click sends zero activation");
  session1.setOccluded(true);
  await session1.pressControl(moreBtn, true);
  session1.setOccluded(false);
  assert.equal(requestIntents.filter(i => i === "activate").length, activationsBeforeRefusals, "occluded click sends zero activation");

  // Trusted clicks: 更多操作 -> 保存为资料 -> confirm (commits once, reply lost, automatic refresh fails transport).
  await session1.pressControl(moreBtn, true);
  const saveBtn = session1.findControl("保存为资料");
  assert.ok(saveBtn, `choices rendered: ${session1.surface()?.innerHTML}`);
  await session1.pressControl(saveBtn, true);
  const confirmBtn = session1.surface()?.querySelector('[data-framed-control="confirm"]');
  assert.ok(confirmBtn, `confirmation step rendered: ${session1.surface()?.innerHTML}`);

  failNextRead = true;
  await session1.pressControl(confirmBtn, true);
  assert.equal(session1.lastReadStatus(), "disconnected", "post-confirm refresh experienced transport failure");
  assert.equal(session1.surface()?.querySelector('[role="status"]')?.textContent, "到原处核对执行结果");
  assert.equal(session1.surface()?.querySelector(".mw-presentation"), null, "scrubbed slot removes presentation body");
  assert.equal(session1.surface()?.querySelector("[data-framed-control]"), null, "scrubbed slot removes all controls");
  assert.ok(tabSessionStorage.size >= 1, "unsettledSurfaceActions persisted unsettled command in sessionStorage");
  assert.deepEqual([feed.getFeedItem(project.project_id, material.item_id).disposition, feed.getFeedItem(project.project_id, material.item_id).revision],
    ["saved", material.revision + 1]);
  assert.equal(committed, 1);

  // A subsequent 200 view-refresh on the same slot stays scrubbed under `unknown`.
  feed.setDisposition(project.project_id, material.item_id, "archived");
  session1.root.dispatchEvent({ type: "molis-work:view-refresh", detail: { trigger: "invalidated" } });
  await session1.settle();
  assert.equal(session1.lastReadStatus(), "200");
  assert.equal(session1.surface()?.querySelector('[role="status"]')?.textContent, "到原处核对执行结果");
  assert.equal(session1.surface()?.querySelector("[data-framed-control]"), null);

  // Raw preparation replay at HTTP is also refused 409 and never re-commits.
  assert.ok(lastSlot && lastRender && lastPreparation);
  await read(await f.request(endpoint, {
    method: "POST",
    headers: { "x-molis-context-page": page1.page_id, connection: "close" },
    body: { intent: "confirm", slot: lastSlot, render: lastRender, preparation: lastPreparation },
  }), 409);
  assert.equal(committed, 1);

  // Session 2 (`en` locale, fresh vm context, same tab `sessionStorage`, renamed offers label):
  // `unsettledSurfaceActions` suppresses the renamed offers control and renders `"Check the result at its source"`.
  const restored = feed.restoreToFeed(project.project_id, material.item_id);
  const page2 = await issuePage();
  const session2 = bootSession({
    locale: "en",
    pageId: page2.page_id,
    renameOffersLabel: "Renamed original offer group",
  });
  await session2.openSlot();
  assert.ok(session2.surface()?.querySelector(".mw-presentation--card"), "reopened slot still renders the readable card");
  assert.match(session2.surface()?.textContent ?? "", /Check the result at its source/u);
  assert.equal(session2.findControl("Renamed original offer group"), null, "renamed offers control is suppressed by unsettledSurfaceActions");
  assert.equal(requestIntents.filter(i => i === "confirm").length, 1, "only the single original confirm was ever posted");
  assert.equal(feed.getFeedItem(project.project_id, material.item_id).revision, restored.revision);
  assert.equal(committed, 1);
  await session2.closeSession();
  await session1.closeSession();
});
