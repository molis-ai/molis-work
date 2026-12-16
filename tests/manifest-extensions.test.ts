import { browserExport } from "./fixtures/workbench-browser-module.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { bundlePluginProject } from "@molis-ai/molis-work-plugin-cli";
import { buildDraft } from "@molis-ai/molis-work-plugin-studio";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { IMPORTED_DOCUMENT_SCHEMA_VERSION, IMPORTED_DOCUMENT_TYPE } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { DOM_EVENTS, PAGE_STATE_OWNERS } from "@molis-ai/molis-work-contracts/platform/dom-events";
import { PLUGIN_MARKET_CATEGORIES, PLUGIN_PACKAGE_FILES, type PluginManifest, type PluginPackageBundle, type PluginPackagePayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import { OBSERVATION_PROVIDER_ID, observationActions, type ObservationCoverageGetOutput } from "@molis-ai/molis-work-contracts/services/observation";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import {
  createActionDefinition,
  isSafePackagedSvgPath,
  manifestSvgIconPaths,
  parsePluginManifest,
  renderPluginIconImg,
  sanitizeSvgDataUri,
  sanitizeSvgIcon,
  svgIconToDataUri,
} from "@molis-ai/molis-work-plugin-sdk";
import {
  WORKBENCH_TEXT_OWNER,
  installTextForTest,
  parseLocalePack,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import { projectDirectoryWords, type PluginDirectoryEntry } from "@molis-ai/molis-work-ui-host";
import { readCodePackage, runningPluginDirectory } from "@molis-ai/molis-work-app-local-host";
import {
  artifactBrowserUiContribution,
  clientPluginDirectory,
  dispatchFileHandler,
  manifestSettingsViews,
  matchFileHandlers,
  renderHomePluginPage,
  renderPluginRail,
  renderSideFiles,
  sanitizePluginDirectory,
} from "@molis-ai/molis-work-app-workbench";
import { codeBundle, NOTES_CLIENT, packageAuthor, withActionNamespace } from "./fixtures/code-package.js";

const PLUGIN_WORKBENCH_FACTORY_SCRIPT = browserExport("shell/plugin-workbench", "createPluginWorkbench");
const TAB_WORKSPACE_FACTORY_SCRIPT = browserExport("shell/tab-workspace", "createTabWorkspace");
const SIDE_FILES_FACTORY_SCRIPT = browserExport("side-tools/files/entry", "mountFiles");

import { sandboxTimeout } from "./fixtures/home-sandbox.js";
import { openTestHome } from "./fixtures/test-home.js";

const PLUGIN_UUID = "9a4b7c1d-2e3f-4a5b-8c6d-1e2f3a4b5c6d";
const SECOND_UUID = "2b5c8d9e-3f4a-4b6c-9d7e-2f3a4b5c6d7e";

const CLEAN_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><g transform="translate(1 1)"><path d="M3 12 L21 12" stroke="#1a2b3c" stroke-width="2" stroke-linecap="round" fill="none"/><circle cx="12" cy="12" r="4" fill="currentColor"/></g></svg>`;

function makeAction(capability_id: string, operation: "query" | "command" = "command") {
  return createActionDefinition(capability_id, operation === "query" ? "query" : "local_write", {
    audiences: ["user"],
    permissions: [],
    subject_kinds: [],
    title: capability_id,
    description: `Action ${capability_id}`,
    input_schema: { type: "object", properties: {} },
    output_schema: { type: "object", properties: {} },
  });
}

function makeManifest(overrides: Partial<PluginManifest> = {}): PluginManifest {
  return {
    plugin_uuid: PLUGIN_UUID,
    name: "Spreadsheet Lab",
    publisher: { publisher_id: "test-publisher" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: {
      contributions: [`${PLUGIN_UUID}.main`],
      views: [{ view_id: "main", slot: "stage", title: "Spreadsheet" }],
    },
    ...overrides,
  };
}

function makeCodePayload(manifest: PluginManifest, extraFiles: Record<string, string> = {}): PluginPackagePayload {
  const files: Record<string, string> = {
    [PLUGIN_PACKAGE_FILES.manifest]: JSON.stringify(manifest),
    [PLUGIN_PACKAGE_FILES.entry]: "export default {};\n",
    ...extraFiles,
  };
  return {
    manifest,
    files: Object.entries(files).map(([path, content]) => ({
      path,
      content_base64: Buffer.from(content, "utf8").toString("base64"),
    })),
  };
}

function expectDeclarationRefusal(fn: () => unknown, detailPattern: RegExp): void {
  assert.throws(fn, (error: unknown) =>
    error instanceof ActionError
    && error.code === "plugin.declaration_invalid"
    && detailPattern.test(JSON.stringify({ message: error.message, details: error.details })),
  );
}

test("UPP-04 the runtime and page directories carry each declared market category without inferring one from the plugin name", () => {
  for (const category of [...PLUGIN_MARKET_CATEGORIES, undefined]) {
    const manifest = parsePluginManifest(makeManifest(category ? { market: { category } } : {}));
    const running = runningPluginDirectory({
      enabledPluginIds: () => [manifest.plugin_uuid],
      state: () => ({ status: "running" }),
      manifest: () => manifest,
    });
    const [entry] = sanitizePluginDirectory(running);
    assert.ok(entry);
    assert.deepEqual(entry.market, category ? { category } : undefined);
    const client = clientPluginDirectory([entry]).find(item => item.id === manifest.plugin_uuid);
    assert.ok(client);
    assert.deepEqual(client.market, entry.market);
  }
});

test("UPP-04 an untrusted directory can supply only a known market category and cannot hide the plugin with an invalid one", () => {
  const entry = { plugin_id: PLUGIN_UUID, ...projectDirectoryWords(makeManifest()) };
  const market = { category: "data" as const, label: "publisher label" };
  const [known] = sanitizePluginDirectory([{ ...entry, market }]);
  assert.deepEqual(known?.market, { category: "data" });
  const [unknown] = sanitizePluginDirectory([{ ...entry, market: { category: "unknown" as never } }]);
  assert.equal(unknown?.plugin_id, PLUGIN_UUID);
  assert.equal(unknown?.market, undefined);
});

// ============================================================================
// 1. file_handlers (S07)
// ============================================================================

test("S07 file_handlers: validates valid declarations with Postel unknown-key tolerance and rejects invalid declarations", () => {
  const validManifest = makeManifest({
    actions: [makeAction("csv.import"), makeAction("csv.export")],
    file_handlers: [
      {
        extensions: [".csv", ".tsv"],
        mime_types: ["text/csv", "text/*"],
        preview_view: "main",
        import_action: "csv.import",
        export_action: "csv.export",
        ...({ future_priority_hint: 42 } as Record<string, unknown>),
      },
    ],
  });
  const parsed = parsePluginManifest(validManifest);
  assert.equal(parsed.file_handlers?.length, 1);

  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({ file_handlers: [{ extensions: ["csv"], preview_view: "main" }] })),
    /无效扩展名/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({ file_handlers: [{ extensions: [".CSV"], preview_view: "main" }] })),
    /无效扩展名/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({ file_handlers: [{ mime_types: ["not-a-mime"], preview_view: "main" }] })),
    /无效 MIME/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({ file_handlers: [{ preview_view: "main" }] })),
    /至少需要声明 extensions 或 mime_types/,
  );
  for (const handler of [
    { extensions: [".csv"] },
    { extensions: [".csv"], extract_action: "missing.reader" },
    { extensions: [".csv"], extract_action: "csv.import", skip_directories: ["../outside"] },
  ]) {
    assert.throws(() => parsePluginManifest({ ...validManifest, file_handlers: [handler] }), { code: "plugin.declaration_invalid" });
  }
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({ file_handlers: [{ extensions: [".csv"], preview_view: "missing-view" }] })),
    /未在 ui\.views 中声明/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({ file_handlers: [{ extensions: [".csv"], import_action: "missing.action" }] })),
    /未在 actions 中声明/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({ file_handlers: [{ extensions: [".csv"], export_action: "missing.export" }] })),
    /未在 actions 中声明/,
  );
});

test("S07 file_handlers: projects through directory and dispatches preview_view, import_action, and export_action", async () => {
  const manifestA = makeManifest({
    actions: [makeAction("csv.import"), makeAction("csv.export")],
    file_handlers: [
      {
        extensions: [".csv"],
        mime_types: ["text/csv"],
        preview_view: "main",
        import_action: "csv.import",
        export_action: "csv.export",
        ...({ unknown_extra: true } as Record<string, unknown>),
      },
    ],
  });
  const manifestB = makeManifest({
    plugin_uuid: SECOND_UUID,
    name: "Media Viewer",
    ui: {
      contributions: [`${SECOND_UUID}.gallery`],
      views: [{ view_id: "gallery", slot: "stage", title: "Gallery" }],
    },
    file_handlers: [{ mime_types: ["image/*"], preview_view: "gallery" }],
  });

  const running = runningPluginDirectory({
    enabledPluginIds: () => [PLUGIN_UUID, SECOND_UUID],
    state: () => ({ status: "running" }),
    manifest: (id) => (id === PLUGIN_UUID ? manifestA : manifestB),
  });
  assert.equal(running.length, 2);
  assert.deepEqual(running[0]?.file_handlers, [{
    extensions: [".csv"],
    mime_types: ["text/csv"],
    preview_view: "main",
    import_action: "csv.import",
    export_action: "csv.export",
  }]);

  const sanitized = sanitizePluginDirectory(running);
  const clientDir = clientPluginDirectory(sanitized);

  const csvMatches = matchFileHandlers(clientDir, { name: "Report.CSV", mime_type: "text/csv; charset=utf-8" });
  assert.equal(csvMatches.length, 1);
  assert.equal(csvMatches[0]?.surface_id, PLUGIN_UUID);
  assert.deepEqual(csvMatches[0]?.matched_by, ["extension", "mime_type"]);

  const imgMatches = matchFileHandlers(sanitized, { path: "/tmp/photo.webp", mime_type: "image/webp" }, "preview");
  assert.equal(imgMatches.length, 1);
  assert.equal(imgMatches[0]?.surface_id, SECOND_UUID);
  assert.equal(imgMatches[0]?.handler.preview_view, "gallery");
  assert.equal(matchFileHandlers(sanitized, { path: "/tmp/photo.webp", mime_type: "image/webp" }, "import").length, 0);

  const openedViews: Array<{ surfaceId: string; viewId: string; name?: string }> = [];
  const invokedActions: Array<{ pluginUuid: string; capabilityId: string; input: Record<string, unknown> }> = [];
  const ports = {
    openView(surfaceId: string, viewId: string, file: { name?: string }) {
      openedViews.push({ surfaceId, viewId, name: file.name });
    },
    async invokeAction(pluginUuid: string, capabilityId: string, input: Record<string, unknown>) {
      invokedActions.push({ pluginUuid, capabilityId, input });
      return { ok: true, capabilityId };
    },
  };

  const previewResult = await dispatchFileHandler(csvMatches[0]!, { name: "Report.CSV" }, ports);
  assert.equal(previewResult.dispatched, "preview_view");
  assert.deepEqual(openedViews, [{ surfaceId: PLUGIN_UUID, viewId: "main", name: "Report.CSV" }]);

  const importResult = await dispatchFileHandler(csvMatches[0]!, { name: "Report.CSV", content_base64: "YSxiCg==" }, ports, "import");
  assert.equal(importResult.dispatched, "import_action");
  assert.deepEqual(importResult.result, { ok: true, capabilityId: "csv.import" });

  const exportResult = await dispatchFileHandler(csvMatches[0]!, { name: "out.csv" }, ports, "export");
  assert.equal(exportResult.dispatched, "export_action");
  assert.deepEqual(exportResult.result, { ok: true, capabilityId: "csv.export" });
  assert.equal(invokedActions.length, 2);

  await assert.rejects(
    () => dispatchFileHandler(imgMatches[0]!, { name: "photo.webp" }, ports, "import"),
    /does not declare import_action/,
  );
});

test("S07 file_handlers (host-03): side-panel-files click, artifact preview open, and tab drop dispatch preview_view and import_action for external plugins", async () => {
  const FOO_UUID = "c3d4e5f6-1111-4222-8333-444455556666";
  const BAR_UUID = "d4e5f6a7-2222-4333-8444-555566667777";
  const fooManifest = makeManifest({
    plugin_uuid: FOO_UUID,
    name: "Foo Studio",
    actions: [makeAction("foo.import"), makeAction("foo.export")],
    ui: {
      contributions: [`${FOO_UUID}.main`],
      views: [
        { view_id: "main", slot: "stage", title: "Foo Studio" },
        { view_id: "foo-preview", slot: "stage", title: "Foo Preview" },
      ],
    },
    file_handlers: [{
      extensions: [".foo"],
      mime_types: ["application/x-foo"],
      preview_view: "foo-preview",
      import_action: "foo.import",
      export_action: "foo.export",
    }],
  });
  const barManifest = makeManifest({
    plugin_uuid: BAR_UUID,
    name: "Bar Importer",
    actions: [makeAction("bar.import")],
    ui: {
      contributions: [`${BAR_UUID}.main`],
      views: [{ view_id: "main", slot: "stage", title: "Bar Importer" }],
    },
    file_handlers: [{
      extensions: [".bar"],
      import_action: "bar.import",
    }],
  });
  const running = runningPluginDirectory({
    enabledPluginIds: () => [FOO_UUID, BAR_UUID],
    state: () => ({ status: "running" }),
    manifest: id => (id === FOO_UUID ? fooManifest : barManifest),
  });
  const clientDir = clientPluginDirectory(sanitizePluginDirectory(running));

  const workbenchPack = parseLocalePack(
    readFileSync(new URL("../apps/workbench/resources/locales/en.json", import.meta.url), "utf8"),
    { owner: WORKBENCH_TEXT_OWNER },
  );
  assert.equal(workbenchPack.ok, true);
  const enMessages = workbenchPack.ok ? workbenchPack.value.messages : {};
  const formatText = (key: string, params?: Record<string, unknown>): string => {
    const raw = enMessages[key];
    let text = typeof raw === "string" ? raw : key;
    if (params) {
      for (const [k, v] of Object.entries(params)) text = text.replaceAll(`{${k}}`, String(v));
    }
    return text;
  };

  // Minimal DOM implementation executing the exact shipped browser client factories.
  const VOID_TAGS = new Set(["input", "img", "br", "hr", "meta", "link"]);
  const decodeAttr = (value: string) => value.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
  const kebab = (name: string) => name.replace(/[A-Z]/gu, c => `-${c.toLowerCase()}`);

  class MiniEvent {
    readonly type: string;
    readonly detail: unknown;
    readonly bubbles: boolean;
    readonly cancelable: boolean;
    defaultPrevented = false;
    target: MiniEl | null = null;
    currentTarget: unknown = null;
    dataTransfer: unknown;
    button = 0;
    metaKey = false;
    ctrlKey = false;
    shiftKey = false;
    altKey = false;
    constructor(type: string, init: Record<string, unknown> = {}) {
      this.type = type;
      this.detail = init.detail;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.dataTransfer = init.dataTransfer;
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() {}
  }

  class MiniClassList {
    private readonly set = new Set<string>();
    constructor(private readonly owner: MiniEl) {}
    syncFrom(value: string) {
      this.set.clear();
      for (const token of value.split(/\s+/u).filter(Boolean)) this.set.add(token);
    }
    private write() { this.owner._attrs.set("class", [...this.set].join(" ")); }
    add(...tokens: string[]) { for (const t of tokens) if (t) this.set.add(t); this.write(); }
    remove(...tokens: string[]) { for (const t of tokens) this.set.delete(t); this.write(); }
    toggle(token: string, force?: boolean) {
      const on = force === undefined ? !this.set.has(token) : force;
      if (on) this.set.add(token); else this.set.delete(token);
      this.write();
      return on;
    }
    contains(token: string) { return this.set.has(token); }
  }

  class MiniEl {
    readonly nodeType = 1;
    readonly tagName: string;
    readonly _attrs = new Map<string, string>();
    readonly children: MiniEl[] = [];
    parentElement: MiniEl | null = null;
    private _text = "";
    private _hidden = false;
    scrollTop = 0;
    clientWidth = 900;
    value = "";
    disabled = false;
    type = "";
    role = "";
    lang = "en";
    readonly style = {
      cssText: "",
      _props: new Map<string, string>(),
      setProperty(k: string, v: string) { this._props.set(k, v); },
      removeProperty(k: string) { this._props.delete(k); },
      getPropertyValue(k: string) { return this._props.get(k) ?? ""; },
    };
    readonly classList: MiniClassList;
    private readonly listeners = new Map<string, Array<(e: MiniEvent) => void>>();
    readonly dataset: Record<string, string | undefined>;
    content?: MiniEl;

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
      this.classList = new MiniClassList(this);
      this.dataset = new Proxy({} as Record<string, string | undefined>, {
        get: (_, prop) => typeof prop === "string" ? this._attrs.get(`data-${kebab(prop)}`) : undefined,
        set: (_, prop, val) => {
          if (typeof prop === "string") {
            if (val === undefined) this._attrs.delete(`data-${kebab(prop)}`);
            else this._attrs.set(`data-${kebab(prop)}`, String(val));
          }
          return true;
        },
        deleteProperty: (_, prop) => {
          if (typeof prop === "string") this._attrs.delete(`data-${kebab(prop)}`);
          return true;
        },
        has: (_, prop) => typeof prop === "string" && this._attrs.has(`data-${kebab(prop)}`),
      });
      if (this.tagName === "TEMPLATE") this.content = new MiniEl("#fragment");
    }

    get isConnected() { return true; }
    get childNodes() { return this.children; }
    get hidden() { return this._hidden || this._attrs.has("hidden"); }
    set hidden(v: boolean) {
      this._hidden = Boolean(v);
      if (this._hidden) this._attrs.set("hidden", ""); else this._attrs.delete("hidden");
    }
    get className() { return this._attrs.get("class") ?? ""; }
    set className(v: string) { this.classList.syncFrom(v); this._attrs.set("class", v); }
    get id() { return this._attrs.get("id") ?? ""; }
    set id(v: string) { this._attrs.set("id", v); }
    get textContent(): string {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(child => child.textContent).join("");
    }
    set textContent(v: string) {
      this.children.length = 0;
      this._text = String(v ?? "");
    }
    get innerHTML(): string { return this._text; }
    set innerHTML(html: string) {
      const target = this.tagName === "TEMPLATE" && this.content ? this.content : this;
      target.children.length = 0;
      target._text = "";
      parseHtmlInto(target, String(html ?? ""));
    }
    get offsetWidth() { return 800; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 }; }
    getClientRects() { return [this.getBoundingClientRect()]; }
    focus() {}
    scrollIntoView() {}
    setAttribute(name: string, value: string) {
      const lower = name.toLowerCase();
      this._attrs.set(lower, String(value));
      if (lower === "class") this.classList.syncFrom(String(value));
      if (lower === "hidden") this._hidden = true;
    }
    getAttribute(name: string) { return this._attrs.get(name.toLowerCase()) ?? null; }
    hasAttribute(name: string) { return this._attrs.has(name.toLowerCase()); }
    removeAttribute(name: string) {
      const lower = name.toLowerCase();
      this._attrs.delete(lower);
      if (lower === "hidden") this._hidden = false;
    }
    toggleAttribute(name: string, force?: boolean) {
      const on = force === undefined ? !this.hasAttribute(name) : force;
      if (on) this.setAttribute(name, ""); else this.removeAttribute(name);
      return on;
    }
    append(...nodes: Array<MiniEl | string>) {
      for (const node of nodes) {
        if (typeof node === "string") { this._text += node; continue; }
        if (node.tagName === "#FRAGMENT") { this.append(...[...node.children]); continue; }
        if (node.parentElement) node.parentElement.removeChild(node);
        node.parentElement = this;
        this.children.push(node);
      }
    }
    prepend(...nodes: Array<MiniEl | string>) {
      for (const node of [...nodes].reverse()) {
        if (typeof node === "string") { this._text = node + this._text; continue; }
        if (node.tagName === "#FRAGMENT") { this.prepend(...[...node.children]); continue; }
        if (node.parentElement) node.parentElement.removeChild(node);
        node.parentElement = this;
        this.children.unshift(node);
      }
    }
    removeChild(child: MiniEl) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      if (child.parentElement === this) child.parentElement = null;
    }
    remove() { this.parentElement?.removeChild(this); }
    replaceChildren(...nodes: Array<MiniEl | string>) {
      for (const child of this.children) child.parentElement = null;
      this.children.length = 0;
      this._text = "";
      this.append(...nodes);
    }
    after(...nodes: MiniEl[]) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      for (const [offset, node] of nodes.entries()) {
        node.parentElement = this.parentElement;
        this.parentElement.children.splice(idx + 1 + offset, 0, node);
      }
    }
    before(...nodes: MiniEl[]) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      for (const [offset, node] of nodes.entries()) {
        node.parentElement = this.parentElement;
        this.parentElement.children.splice(idx + offset, 0, node);
      }
    }
    cloneNode(deep = false): MiniEl {
      const copy = new MiniEl(this.tagName.toLowerCase());
      for (const [k, v] of this._attrs) copy.setAttribute(k, v);
      copy._text = this._text;
      if (deep) for (const child of this.children) copy.append(child.cloneNode(true));
      return copy;
    }
    addEventListener(type: string, fn: (e: MiniEvent) => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    removeEventListener(type: string, fn: (e: MiniEvent) => void) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatchEvent(event: MiniEvent): boolean {
      if (!event.target) event.target = this;
      let node: MiniEl | null = this;
      while (node) {
        event.currentTarget = node;
        for (const fn of [...(node.listeners.get(event.type) ?? [])]) fn(event);
        if (!event.bubbles) break;
        node = node.parentElement;
      }
      return !event.defaultPrevented;
    }
    matches(selector: string): boolean {
      return selector.split(",").map(s => s.trim()).filter(Boolean).some(part => matchesCompound(this, part));
    }
    closest(selector: string): MiniEl | null {
      let node: MiniEl | null = this;
      while (node) {
        if (node.matches(selector)) return node;
        node = node.parentElement;
      }
      return null;
    }
    querySelectorAll(selector: string): MiniEl[] {
      const out: MiniEl[] = [];
      const selectors = selector.split(",").map(s => s.trim()).filter(Boolean);
      const walk = (node: MiniEl) => {
        for (const child of node.children) {
          if (selectors.some(sel => matchesSelectorChain(child, sel, this))) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector: string): MiniEl | null {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  function matchesSimple(el: MiniEl, simple: string): boolean {
    let rest = simple.trim();
    if (!rest) return false;
    const notMatch = /:not\(([^)]+)\)/gu;
    let m: RegExpExecArray | null;
    while ((m = notMatch.exec(rest)) !== null) {
      if (matchesSimple(el, m[1]!)) return false;
    }
    rest = rest.replace(/:not\([^)]+\)/gu, "");
    const tagMatch = /^([a-zA-Z0-9_-]+)/u.exec(rest);
    if (tagMatch) {
      if (el.tagName !== tagMatch[1]!.toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    const idMatch = /#([a-zA-Z0-9_-]+)/gu;
    while ((m = idMatch.exec(rest)) !== null) {
      if (el.id !== m[1]) return false;
    }
    const classMatch = /\.([a-zA-Z0-9_-]+)/gu;
    while ((m = classMatch.exec(rest)) !== null) {
      if (!el.classList.contains(m[1]!)) return false;
    }
    const attrMatch = /\[([^\]=]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/gu;
    while ((m = attrMatch.exec(rest)) !== null) {
      const attrName = m[1]!.trim().toLowerCase();
      if (!el.hasAttribute(attrName)) return false;
      const expected = m[2] ?? m[3] ?? m[4];
      if (expected !== undefined && el.getAttribute(attrName) !== expected.replace(/\\(.)/gu, "$1")) return false;
    }
    return true;
  }

  function matchesCompound(el: MiniEl, selector: string): boolean {
    return matchesSelectorChain(el, selector, null);
  }

  function matchesSelectorChain(el: MiniEl, selector: string, scope: MiniEl | null): boolean {
    const clean = selector.trim();
    if (clean.startsWith(":scope >")) {
      const rest = clean.slice(":scope >".length).trim();
      return el.parentElement === scope && matchesSimple(el, rest);
    }
    const tokens = clean.split(/\s+/u).filter(Boolean);
    let idx = tokens.length - 1;
    let cur: MiniEl | null = el;
    if (!cur || !matchesSimple(cur, tokens[idx]!)) return false;
    idx -= 1;
    while (idx >= 0) {
      if (tokens[idx] === ">") {
        idx -= 1;
        cur = cur?.parentElement ?? null;
        if (!cur || !matchesSimple(cur, tokens[idx]!)) return false;
        idx -= 1;
        continue;
      }
      let found: MiniEl | null = cur?.parentElement ?? null;
      while (found && !matchesSimple(found, tokens[idx]!)) found = found.parentElement;
      if (!found) return false;
      cur = found;
      idx -= 1;
    }
    return true;
  }

  function parseHtmlInto(root: MiniEl, html: string): void {
    const stack: MiniEl[] = [root];
    const tokenRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>|([^<]+)/gu;
    let match: RegExpExecArray | null;
    while ((match = tokenRe.exec(html)) !== null) {
      const [, closing, tagRaw, attrsRaw, text] = match;
      const parent = stack.at(-1)!;
      if (text !== undefined) {
        if (text) parent.append(decodeAttr(text));
        continue;
      }
      const tag = tagRaw!.toLowerCase();
      if (closing) {
        for (let i = stack.length - 1; i >= 1; i -= 1) {
          if (stack[i]!.tagName === tag.toUpperCase()) { stack.length = i; break; }
        }
        continue;
      }
      const el = new MiniEl(tag);
      const attrRe = /([a-zA-Z0-9_:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s"'>/]+)))?/gu;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(attrsRaw ?? "")) !== null) {
        const name = am[1]!;
        const val = am[2] ?? am[3] ?? am[4] ?? "";
        el.setAttribute(name, decodeAttr(val));
      }
      parent.append(el);
      if (!VOID_TAGS.has(tag) && !(attrsRaw ?? "").trim().endsWith("/")) stack.push(el);
    }
  }

  // Construct DOM document containing tab workspace, external plugin surfaces, side-panel-files, and artifact stage.
  const docRoot = new MiniEl("html");
  docRoot.dataset.uiLanguageTag = "en";
  const body = new MiniEl("body");
  docRoot.append(body);

  const dirScript = new MiniEl("script");
  dirScript.setAttribute("type", "application/json");
  dirScript.setAttribute("data-plugin-directory", "");
  dirScript.textContent = JSON.stringify(clientDir);
  body.append(dirScript);

  const titlesScript = new MiniEl("script");
  titlesScript.setAttribute("type", "application/json");
  titlesScript.id = "workbench-plugin-titles";
  titlesScript.textContent = JSON.stringify({ [FOO_UUID]: "Foo Studio", [BAR_UUID]: "Bar Importer" });
  body.append(titlesScript);

  const tabWorkspaceEl = new MiniEl("div");
  tabWorkspaceEl.setAttribute("data-tab-workspace", "");
  const panesEl = new MiniEl("div");
  panesEl.setAttribute("data-tab-panes", "");
  const exclusiveEl = new MiniEl("div");
  exclusiveEl.setAttribute("data-tab-exclusive", "");
  const poolEl = new MiniEl("div");
  poolEl.setAttribute("data-surface-pool", "");
  tabWorkspaceEl.append(panesEl, exclusiveEl, poolEl);
  body.append(tabWorkspaceEl);

  const selectedEvents: Array<{ surface: string; detail: Record<string, unknown> }> = [];
  for (const [uuid, pageId] of [[FOO_UUID, "page-foo-1"], [BAR_UUID, "page-bar-1"]] as const) {
    const surfaceEl = new MiniEl("section");
    surfaceEl.setAttribute("data-work-surface", uuid);
    surfaceEl.setAttribute("data-plugin-page", pageId);
    surfaceEl.addEventListener("molis-work:select-item", event => {
      selectedEvents.push({ surface: uuid, detail: (event.detail ?? {}) as Record<string, unknown> });
    });
    poolEl.append(surfaceEl);
  }

  // Mount real renderSideFiles HTML.
  const restoreSideText = installTextForTest({ packs: [workbenchPack.ok ? workbenchPack.value : (() => { throw new Error("unreachable"); })()], locale: "en" });
  let sideHtml = "";
  let artifactDetailHtml = "";
  try {
    sideHtml = renderSideFiles({ readText: formatText as never, icon: () => "", escapeHtml: v => String(v ?? "") });
    artifactDetailHtml = artifactBrowserUiContribution.render({
      contribution_id: artifactBrowserUiContribution.descriptor.contribution_id,
      surface: "detail",
      model: {
        routePrefix: "/projects/p1",
        view: {
          versions: [],
          requested: null,
          compatibility: null,
          selected: {
            project_id: "p1",
            artifact_id: "art-foo-1",
            version_uuid: "52cfa146-b9c5-49d7-b2f4-771327f218b7",
            version: 1,
            artifact_type_id: IMPORTED_DOCUMENT_TYPE,
            schema_version: IMPORTED_DOCUMENT_SCHEMA_VERSION,
            producer_plugin_id: "system.artifacts",
            producer_binding_signature: "builtin",
            owner_actor_id: "person",
            origin: { kind: "imported", file_name: "diagram.foo" },
            title: "diagram.foo",
            media_type: "application/x-foo",
            trace: [],
            scope: "personal",
            availability: "available",
            unavailable_reason: null,
            lifecycle_state: "active",
            content_kind: "inline",
            payload: {
              content: "diagram content",
              original_file: { filename: "diagram.foo", mime: "application/x-foo" },
            },
            content_ref: null,
            content_digest: "sha256:fixture",
            size_bytes: 15,
            metadata: {},
            supersedes_version: null,
            created_by: "person",
            created_at: "2026-12-08T00:00:00.000Z",
            archived_at: null,
            archived_by: null,
          },
        },
        primitives: {
          escape: v => v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;"),
          text: formatText,
          formatDate: v => v,
        },
      },
    });
  } finally {
    restoreSideText();
  }
  assert.ok(artifactDetailHtml.includes('data-artifact-file-name="diagram.foo"'), "artifact detail exposes file name for file_handlers");
  assert.ok(artifactDetailHtml.includes('data-artifact-file-mime="application/x-foo"'), "artifact detail exposes MIME for file_handlers");
  assert.ok(artifactDetailHtml.includes("data-artifact-file-handlers"), "artifact detail renders file handler action slot");

  const sideWrap = new MiniEl("div");
  sideWrap.innerHTML = sideHtml;
  body.append(sideWrap);

  const marketEl = new MiniEl("section");
  marketEl.setAttribute("data-work-surface", "market");
  marketEl.innerHTML = `<select data-market-project></select><button data-market-project-trigger></button><div data-market-project-popover><span data-market-project-label></span><div data-market-project-options></div><span data-market-project-check></span></div><input data-market-search><div class="plugin-market-body"><div data-market-installed><div data-market-installed-row></div></div><div data-market-catalog></div><div data-market-empty hidden></div></div><p data-market-status></p><button data-market-retry hidden></button><div data-market-events-root><span data-market-events-count></span><div data-market-events-list></div></div>`;
  poolEl.append(marketEl);

  const artifactShell = new MiniEl("section");
  artifactShell.setAttribute("data-artifact-stage-shell", "");
  const artifactDir = new MiniEl("div");
  artifactDir.setAttribute("data-artifact-directory", "");
  const artifactWorkspace = new MiniEl("div");
  const artifactDetail = new MiniEl("div");
  artifactDetail.setAttribute("data-artifact-detail", "");
  artifactWorkspace.append(artifactDetail);
  artifactShell.append(artifactDir, artifactWorkspace);
  body.append(artifactShell);

  const documentListeners = new Map<string, Array<(e: MiniEvent) => void>>();
  const openFileEvents: Array<Record<string, unknown>> = [];
  const doc = {
    documentElement: docRoot,
    body,
    activeElement: body,
    querySelector: (sel: string) => docRoot.querySelector(sel),
    querySelectorAll: (sel: string) => docRoot.querySelectorAll(sel),
    createElement: (tag: string) => new MiniEl(tag),
    createDocumentFragment: () => new MiniEl("#fragment"),
    createTextNode: (text: string) => String(text ?? ""),
    addEventListener(type: string, fn: (e: MiniEvent) => void) {
      const list = documentListeners.get(type) ?? [];
      list.push(fn);
      documentListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (e: MiniEvent) => void) {
      const list = documentListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(event: MiniEvent) {
      if (event.type === "molis-work:open-file") openFileEvents.push((event.detail ?? {}) as Record<string, unknown>);
      for (const fn of [...(documentListeners.get(event.type) ?? [])]) fn(event);
      return !event.defaultPrevented;
    },
  };
  // Bubble DOM clicks/drops up to `document` listeners (matching real browsers).
  const origDispatch = MiniEl.prototype.dispatchEvent;
  MiniEl.prototype.dispatchEvent = function (this: MiniEl, event: MiniEvent): boolean {
    const ok = origDispatch.call(this, event);
    if (event.bubbles) doc.dispatchEvent(event);
    return ok;
  };

  const actionRequests: Array<{ url: string; body: unknown; headers: Record<string, string> }> = [];
  const storage = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, String(v)); },
    removeItem: (k: string) => { storage.delete(k); },
  };
  const molisWorkRequest = Object.assign(
    async (url: string, opts: { body?: unknown; headers?: Record<string, string>; as?: string } = {}) => {
      if (url.includes("/api/host/plugin-page-actions")) {
        actionRequests.push({ url, body: opts.body, headers: opts.headers ?? {} });
        return { ok: true, invoked: (opts.body as { reference?: { capability_id?: string } })?.reference?.capability_id };
      }
      if (url.includes("/api/side/files/sources")) {
        return {
          sources: [{
            id: "src-files",
            plugin_id: "system.files",
            title: "Files",
            state: "ready",
            kinds: [{ kind: "file" }],
            page: {
              entries: [{
                title: "diagram.foo",
                folder: ["designs"],
                size: 128,
                media_type: "application/x-foo",
                subject: { kind: "file", id: "file-foo-1" },
                open: null,
              }],
              next_cursor: null,
            },
          }],
        };
      }
      if (url.includes("/api/side/files/content")) {
        return { content: { title: "diagram.foo", media_type: "application/x-foo", encoding: "base64", data: Buffer.from("side-foo-bytes").toString("base64") } };
      }
      if (url.includes("/api/knowledge/states")) return { model_ready: true, states: [] };
      if (url.includes("/api/knowledge/card")) return { card: null };
      if (url.includes("/api/assistant/related")) return { works: [] };
      if (url.includes("/api/plugins/runtime/updates")) return { updates: [] };
      if (url.includes("/artifacts/versions/52cfa146-b9c5-49d7-b2f4-771327f218b7")) {
        return `<div data-artifact-directory></div><div data-artifact-detail data-artifact-fragment-language="en">${artifactDetailHtml}</div>`;
      }
      return {};
    },
    { show: () => {} },
  );

  const fetchedUrls: string[] = [];
  const sandbox: Record<string, unknown> = {
    document: doc,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; },
    innerWidth: 1280,
    innerHeight: 800,
    location: { href: "http://127.0.0.1:4100/projects/p1/", pathname: "/projects/p1/", origin: "http://127.0.0.1:4100", search: "", hash: "" },
    navigator: { platform: "MacIntel", userAgent: "" },
    history: { state: null, replaceState() {}, pushState() {} },
    HTMLElement: MiniEl,
    Element: MiniEl,
    Node: MiniEl,
    crypto: globalThis.crypto,
    localStorage: mockStorage,
    sessionStorage: mockStorage,
    CSS: { escape: (s: string) => s },
    CustomEvent: MiniEvent,
    Event: MiniEvent,
    ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
    setTimeout,
    clearTimeout,
    queueMicrotask,
    btoa: (str: string) => Buffer.from(str, "binary").toString("base64"),
    URL,
    URLSearchParams,
    AbortController,
    Uint8Array,
    encodeURIComponent,
    decodeURIComponent,
    fetch: async (url: string) => {
      fetchedUrls.push(url);
      const raw = Buffer.from("artifact-foo-bytes");
      return { ok: true, arrayBuffer: async () => raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) };
    },
    molisWorkRequest,
    t: { text: formatText },
    __name: (value: unknown) => value,
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  const ctx = vm.createContext(sandbox);

  // 1. Mount real TAB_WORKSPACE_FACTORY_SCRIPT (owns `molis-work:open-file`, `dispatchFileHandler`, and tab drop).
  const tabWorkspaceFactory = vm.runInContext(`(${TAB_WORKSPACE_FACTORY_SCRIPT})`, ctx) as (host: Record<string, unknown>) => Record<string, unknown>;
  const toasts: Array<{ msg: string; error: boolean }> = [];
  const tabWorkspace = tabWorkspaceFactory({
    showToast(msg: string, error = false) { toasts.push({ msg, error }); },
    translate: formatText,
    getSurface: () => "home",
    setWorkSurface() {},
    setDirectory() {},
    setWorkspaceMode() {},
    setMobileView() {},
    getProjectId: () => "p1",
    route: (p: string) => `/projects/p1${p}`,
    prepareSurface: async () => {},
  });
  assert.ok(sandbox.molisFileHandlers, "tab-workspace exposes globalThis.molisFileHandlers");

  // 2. Mount real SIDE_FILES_FACTORY_SCRIPT.
  const sideFilesFactory = vm.runInContext(`(${SIDE_FILES_FACTORY_SCRIPT})`, ctx) as (host: Record<string, unknown>) => void;
  sideFilesFactory({
    readText: formatText,
    route: (p: string) => `/projects/p1${p}`,
    kit: {
      renderFilePreview: () => "",
      materialsReader: () => ({ close() {}, open: async () => false, say() {} }),
    },
    openRecord() {},
  });

  // 3. Mount real PLUGIN_WORKBENCH_FACTORY_SCRIPT (owns artifact preview file handler rendering & clicks).
  const pluginWorkbenchFactory = vm.runInContext(`(${PLUGIN_WORKBENCH_FACTORY_SCRIPT})`, ctx) as (host: Record<string, unknown>) => Record<string, unknown>;
  pluginWorkbenchFactory({
    mountPluginClient() {},
    membership: { sync() {}, apply() {} },
    route: (p: string) => `/projects/p1${p}`,
    translate: formatText,
    projectId: "p1",
    setSurface() {},
    openTabItem() {},
    saveUiState() {},
    setMobileView() {},
    openPlugin: (plugin: string, view?: string) => (tabWorkspace.openPlugin as (p: string, v?: string) => void)(plugin, view),
  });

  const flush = () => new Promise<void>(resolve => setTimeout(resolve, 20));

  try {
    // --- Scenario A: File sidebar (`side-panel-files.ts`) previews in place without hijacking main workspace; explicit buttons dispatch preview_view & import_action ---
    doc.dispatchEvent(new MiniEvent("molis:side-shown", { detail: { tab: "files" } }));
    await flush();
    const fooRow = sideWrap.querySelector('[data-side-file][data-id="file-foo-1"]');
    assert.ok(fooRow, "side-panel-files rendered diagram.foo row");
    fooRow.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    await flush();

    const fileSelections = () => selectedEvents.filter(event => event.detail.file !== undefined);

    assert.equal(openFileEvents.length, 0, "clicking .foo in side panel previews in place without silently hijacking the main workspace");
    assert.equal(fileSelections().length, 0, "external plugin surface is not opened until the person clicks the explicit handler button");
    const sidePreviewBtn = sideWrap.querySelector('[data-side-files-handler][data-handler-mode="preview"]');
    assert.ok(sidePreviewBtn, "side-panel-files renders explicit Open in Foo Studio preview handler button");
    assert.equal(sidePreviewBtn.textContent, "Open in Foo Studio");
    sidePreviewBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    await flush();

    assert.equal(openFileEvents.length, 1, "clicking explicit preview button in side panel dispatches molis-work:open-file");
    assert.equal(openFileEvents[0]?.mode, "preview");
    assert.equal(openFileEvents[0]?.surfaceId, FOO_UUID);
    assert.equal((openFileEvents[0]?.file as { name?: string })?.name, "diagram.foo");
    assert.deepEqual(toasts, [], "no unexpected error toasts during file-handler dispatch");
    assert.equal(fileSelections().length, 1, "external plugin surface received preview_view selection with file");
    assert.equal(fileSelections()[0]?.surface, FOO_UUID);
    assert.equal(fileSelections()[0]?.detail.view, "foo-preview");
    assert.equal((fileSelections()[0]?.detail.file as { name?: string })?.name, "diagram.foo");

    const sideImportBtn = sideWrap.querySelector('[data-side-files-handler][data-handler-mode="import"]');
    assert.ok(sideImportBtn, "side-panel-files renders import_action button for matching external plugin");
    assert.equal(sideImportBtn.textContent, "Import with Foo Studio");
    sideImportBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    await flush();
    assert.equal(actionRequests.length, 1, "clicking side-panel import button invokes foo.import");
    assert.equal(actionRequests[0]?.headers["x-molis-plugin-page"], "page-foo-1");
    assert.equal((actionRequests[0]?.body as { reference: { capability_id: string } }).reference.capability_id, "foo.import");
    assert.equal((actionRequests[0]?.body as { input: { content_base64?: string } }).input.content_base64, Buffer.from("side-foo-bytes").toString("base64"));

    // --- Scenario B: Artifact preview (`browser-ui.ts` + `plugin-workbench.ts`) opens preview_view, import_action & export_action ---
    artifactShell.dispatchEvent(new MiniEvent("molis-work:select-item", { detail: { itemId: "/artifacts/versions/52cfa146-b9c5-49d7-b2f4-771327f218b7" } }));
    await flush();
    const artPreviewBtn = artifactDetail.querySelector('[data-artifact-file-open][data-handler-mode="preview"]');
    const artImportBtn = artifactDetail.querySelector('[data-artifact-file-open][data-handler-mode="import"]');
    const artExportBtn = artifactDetail.querySelector('[data-artifact-file-open][data-handler-mode="export"]');
    assert.ok(artPreviewBtn, "artifact preview renders Open in Foo Studio button");
    assert.equal(artPreviewBtn.textContent, "Open in Foo Studio");
    assert.ok(artImportBtn, "artifact preview renders Import with Foo Studio button");
    assert.ok(artExportBtn, "artifact preview renders Export with Foo Studio button");
    assert.equal(artExportBtn.textContent, "Export with Foo Studio");

    artPreviewBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    await flush();
    assert.equal(fileSelections().length, 2, "clicking artifact preview handler opens Foo Studio foo-preview");
    assert.equal(fileSelections()[1]?.surface, FOO_UUID);
    assert.equal(fileSelections()[1]?.detail.view, "foo-preview");
    assert.equal((fileSelections()[1]?.detail.file as { mime_type?: string })?.mime_type, "application/x-foo");

    artImportBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    await flush();
    assert.ok(fetchedUrls.includes("/projects/p1/api/artifacts/versions/52cfa146-b9c5-49d7-b2f4-771327f218b7/file"), "artifact import fetches original file bytes");
    assert.equal(actionRequests.length, 2, "clicking artifact import button invokes foo.import");
    assert.equal((actionRequests[1]?.body as { input: { content_base64?: string } }).input.content_base64, Buffer.from("artifact-foo-bytes").toString("base64"));

    artExportBtn.dispatchEvent(new MiniEvent("click", { bubbles: true }));
    await flush();
    assert.equal(actionRequests.length, 3, "clicking artifact export button invokes foo.export");
    assert.equal((actionRequests[2]?.body as { reference: { capability_id: string } }).reference.capability_id, "foo.export");

    // --- Scenario C: Tab workspace drop (`tab-workspace.ts`) dispatches preview_view and import_action ---
    const dragOver = new MiniEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: { types: ["Files"], dropEffect: "none" } });
    panesEl.dispatchEvent(dragOver);
    assert.equal(dragOver.defaultPrevented, true, "tab workspace accepts OS file dragover");

    const dropFoo = new MiniEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: {
        types: ["Files"],
        files: [{ name: "dropped.foo", type: "application/x-foo", size: 9 }],
      },
    });
    panesEl.dispatchEvent(dropFoo);
    await flush();
    assert.equal(dropFoo.defaultPrevented, true);
    assert.equal(fileSelections().length, 3, "dropping .foo on tab workspace opens Foo Studio foo-preview");
    assert.equal(fileSelections()[2]?.surface, FOO_UUID);
    assert.equal(fileSelections()[2]?.detail.view, "foo-preview");
    assert.equal((fileSelections()[2]?.detail.file as { name?: string })?.name, "dropped.foo");

    const barBytes = Buffer.from("bar-data");
    const dropBar = new MiniEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: {
        types: ["Files"],
        files: [{
          name: "payload.bar",
          type: "application/octet-stream",
          size: barBytes.length,
          arrayBuffer: async () => barBytes.buffer.slice(barBytes.byteOffset, barBytes.byteOffset + barBytes.byteLength),
        }],
      },
    });
    panesEl.dispatchEvent(dropBar);
    await flush();
    assert.equal(actionRequests.length, 4, "dropping import-only .bar invokes bar.import via dispatchFileHandler");
    assert.equal(actionRequests[3]?.headers["x-molis-plugin-page"], "page-bar-1");
    assert.equal((actionRequests[3]?.body as { reference: { capability_id: string } }).reference.capability_id, "bar.import");
    assert.equal((actionRequests[3]?.body as { input: { content_base64?: string } }).input.content_base64, barBytes.toString("base64"));

    // Dropping an unmatched file does not dispatch any file handler.
    const eventsBeforeUnknown = openFileEvents.length;
    panesEl.dispatchEvent(new MiniEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: { types: ["Files"], files: [{ name: "notes.unknown", type: "", size: 4 }] },
    }));
    await flush();
    assert.equal(openFileEvents.length, eventsBeforeUnknown, "unmatched file drop dispatches no handler");
  } finally {
    MiniEl.prototype.dispatchEvent = origDispatch;
  }
});

// ============================================================================
// 2. ui.icon sanitized packaged SVG (S11 + strict C-03 & C-05)
// ============================================================================

test("C-03 isSafePackagedSvgPath: accepts clean package-relative .svg paths and rejects traversal/schemes/dotfiles", () => {
  assert.equal(isSafePackagedSvgPath("icon.svg"), true);
  assert.equal(isSafePackagedSvgPath("assets/icons/my_plugin-icon.v2.svg"), true);

  const badPaths = [
    "",
    ".svg",
    "icon.png",
    "icon.svg.txt",
    "../icon.svg",
    "assets/../../etc/passwd.svg",
    "./icon.svg",
    "/etc/icon.svg",
    "~/icon.svg",
    "C:/icon.svg",
    "assets\\icon.svg",
    ".hidden.svg",
    "assets/.secret/icon.svg",
    "assets//icon.svg",
    "icon.svg?v=1",
    "icon.svg#frag",
    "https://evil.example/icon.svg",
    "data:image/svg+xml,<svg/>",
    "assets/icon\u0000.svg",
    "assets/icon with space.svg",
  ];
  for (const candidate of badPaths) {
    assert.equal(isSafePackagedSvgPath(candidate), false, `expected ${JSON.stringify(candidate)} to be rejected`);
  }
});

test("C-05 packaged SVG paint resolves gradients in the same image, including forward references and inheritance", () => {
  const svg = `<svg viewBox="0 0 24 24">
    <path d="M0 0H24V24Z" fill="url(#glow)" stroke="url(#edge)"/>
    <defs>
      <radialGradient id="glow" href="#edge" cx="50%" cy="50%" r="60%" fx=".4" fy=".5" fr="0" gradientTransform="rotate(45)"/>
      <linearGradient id="edge" x1="0" y1="-1" x2="24" y2="24" gradientUnits="userSpaceOnUse" spreadMethod="reflect">
        <stop offset="0" stop-color="#fc0"/>
        <stop offset="100%" stop-color="rgb(10.5%,20%,50%)" stop-opacity=".25"/>
      </linearGradient>
    </defs>
  </svg>`;
  const uri = svgIconToDataUri(svg);
  assert.ok(uri);
  assert.equal(sanitizeSvgDataUri(uri), uri);
  const clean = decodeURIComponent(uri);
  for (const part of ['fill="url(#glow)"', 'stroke="url(#edge)"', '<defs>', '<radialGradient id="glow"', 'href="#edge"',
    'cx="50%"', 'r="60%"', 'gradientTransform="rotate(45)"', '<linearGradient id="edge"', 'gradientUnits="userSpaceOnUse"',
    'spreadMethod="reflect"', 'offset="100%"', 'stop-color="rgb(10.5%,20%,50%)"', 'stop-opacity=".25"']) {
    assert.ok(clean.includes(part), part);
  }
  assert.ok(renderPluginIconImg(uri).includes(`src="${uri}"`));
});

test("C-05 SVG references cannot leave the file or name missing, hidden or non-gradient targets", () => {
  for (const target of ["https://example.org/a.svg#paint", "//example.org/a.svg#paint", "other.svg#paint",
    "data:image/svg+xml,evil#paint", "javascript:alert(1)", "&#x64;ata:text/plain,red", "#missing", "#hidden", "#shape",
    "#paint) url(https://example.org/other", "#paint%20", "#paint&#10;other"]) {
    const clean = sanitizeSvgIcon(`<svg>
      <foreignObject><linearGradient id="hidden"/></foreignObject>
      <linearGradient id="paint" href="${target}" onload="evil()" style="fill:url(https://example.org/other)">
        <stop offset=".5" stop-color="url(#paint)"/>
      </linearGradient>
      <rect id="shape" width="20" height="20" fill="url(${target})" stroke="url(${target})" href="#paint"/>
    </svg>`);
    assert.ok(clean?.includes("<rect"), target);
    assert.doesNotMatch(clean, /href=|url\(|onload=|style=|foreignObject|stop-color=/iu, target);
  }
  assert.equal(sanitizeSvgIcon('<svg><defs><path d="M0 0"/></defs></svg>'), null);
  assert.equal(sanitizeSvgIcon('<svg><linearGradient id="g"/><radialGradient id="g"/><circle r="4" fill="url(#g)"/></svg>'), null);
});

test("C-05 SVG sanitizer: preserves pure geometric icons and unconditionally neutralizes adversarial XSS payloads", () => {
  const clean = sanitizeSvgIcon(CLEAN_SVG);
  assert.ok(clean);
  assert.ok(clean.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(clean.includes('<path d="M3 12 L21 12"'));
  assert.ok(clean.includes('<circle cx="12" cy="12" r="4" fill="currentColor"/>'));

  const dataUri = svgIconToDataUri(CLEAN_SVG);
  assert.ok(dataUri?.startsWith("data:image/svg+xml;charset=utf-8,"));
  assert.equal(sanitizeSvgDataUri(dataUri), dataUri);

  const imgHtml = renderPluginIconImg(dataUri!);
  assert.ok(imgHtml.startsWith('<img class="mw-plugin-svg-icon" src="data:image/svg+xml;charset=utf-8,'));
  assert.equal(imgHtml.includes("<svg"), false, "rendered icon must NEVER be inline SVG DOM");

  // Mixed payloads: dangerous constructs MUST be stripped while safe geometric shape survives cleanly
  const mixedPayloads = [
    `<svg onload="alert(1)" onclick="evil()" viewBox="0 0 24 24"><script>alert(1)</script><circle cx="12" cy="12" r="8" onmouseover="evil()"/></svg>`,
    `<svg viewBox="0 0 24 24"><foreignObject width="24" height="24"><body xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script><rect x="0" y="0" width="10" height="10"/></body></foreignObject><rect x="2" y="2" width="20" height="20"/></svg>`,
    `<svg viewBox="0 0 24 24"><iframe src="https://evil.example"></iframe><object data="javascript:alert(1)"></object><embed src="evil.swf"/><use href="https://evil.example/a.svg#x"/><use xlink:href="data:image/svg+xml,<svg/>"/><line x1="0" y1="0" x2="24" y2="24" stroke="black"/></svg>`,
    `<svg viewBox="0 0 24 24"><style>@import url("https://evil.example/a.css"); path { fill: url(javascript:alert(1)); }</style><a href="javascript:alert(1)" xlink:href="javascript:alert(2)"><path d="M0 0"/></a><polygon points="0,0 10,0 5,10" style="background:url(javascript:alert(1))" fill="url(#evil)" stroke="&#x6a;avascript:alert(1)"/></svg>`,
    `<svg viewBox="0 0 24 24"><animate attributeName="href" values="javascript:alert(1)" onbegin="alert(1)"/><set attributeName="onmouseover" to="alert(1)"/><polyline points="1,1 5,5 9,1" fill="none" stroke="java\tscript:alert(1)"/></svg>`,
  ];
  for (const raw of mixedPayloads) {
    const out = sanitizeSvgIcon(raw);
    assert.ok(out, `expected geometric fallback to remain after stripping attacks in: ${raw}`);
    assert.equal(/script|foreignobject|iframe|object|embed|use|style|animate|set|href|xlink|javascript:|data:|url\(|@import|on[a-z]+\s*=/iu.test(out), false,
      `sanitized output still contained unsafe token: ${out}`);
  }

  // Payloads that MUST fail closed (`null`)
  const hardRejectPayloads = [
    `<svg><script>const decoy = "<rect x='0' y='0' width='10' height='10'/>"; alert(1);</script></svg>`,
    `<svg><foreignObject><script>const x = "</foreignObject><circle cx='5' cy='5' r='5'/>";</script></foreignObject></svg>`,
    `<!DOCTYPE svg [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]><svg><path d="M0 0"/></svg>`,
    `<?xml-stylesheet type="text/xsl" href="https://evil.example/x.xsl"?><svg><path d="M0 0"/></svg>`,
    `<svg><![CDATA[<script>alert(1)</script>]]><path d="M0 0"/></svg>`,
    `<svg><path d="M0 0"/>`, // unclosed tag
    `<svg><path d="M0 0"/></svg><path d="M1 1"/>`, // second root
    `<svg><script>alert(1)</script></svg>`, // no geometric shape
    `<svg>${"<g>".repeat(20)}<rect x="0" y="0" width="1" height="1"/>${"</g>".repeat(20)}</svg>`, // depth > 16
    `<svg>${"<rect x='0' y='0' width='1' height='1'/>".repeat(600)}</svg>`, // elements > 512
    `not svg at all`,
  ];
  for (const raw of hardRejectPayloads) {
    assert.equal(sanitizeSvgIcon(raw), null, `expected hard reject for payload: ${raw.slice(0, 80)}`);
  }

  // Defense-in-depth URI re-sanitization rejects tampered data URIs and non-SVG schemes
  assert.equal(sanitizeSvgDataUri("javascript:alert(1)"), null);
  assert.equal(sanitizeSvgDataUri("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(sanitizeSvgDataUri(`data:image/svg+xml;charset=utf-8,${encodeURIComponent("<svg><script>alert(1)</script></svg>")}`), null);
  assert.equal(renderPluginIconImg(`data:image/svg+xml;charset=utf-8,${encodeURIComponent("<svg><script>alert(1)</script></svg>")}`), "");
});

test("S11 ui.icon packaged SVG: readCodePackage sanitizes on load, rejects missing/unsafe SVGs, and workbench renders ONLY <img>", () => {
  const svgManifest = makeManifest({
    ui: {
      icon: { svg_path: "assets/plugin-icon.svg", ...({ future_theme_hint: "mono" } as Record<string, unknown>) },
      contributions: [`${PLUGIN_UUID}.main`],
      views: [{ view_id: "main", slot: "navigator", title: "Custom Icon App" }],
    },
  });
  assert.deepEqual(manifestSvgIconPaths(svgManifest), ["assets/plugin-icon.svg"]);

  const maliciousSvg = `<svg onload="alert(1)" viewBox="0 0 24 24"><script>alert(1)</script><circle cx="12" cy="12" r="9" fill="#336699"/></svg>`;
  const pkg = readCodePackage(makeCodePayload(svgManifest, { "assets/plugin-icon.svg": maliciousSvg }));
  const uri = pkg.iconDataUris?.["assets/plugin-icon.svg"];
  assert.ok(uri && uri.startsWith("data:image/svg+xml;charset=utf-8,"));
  assert.equal(decodeURIComponent(uri).includes("script"), false);
  assert.equal(decodeURIComponent(uri).includes("onload"), false);

  // Missing SVG file is refused with plugin.declaration_invalid
  expectDeclarationRefusal(
    () => readCodePackage(makeCodePayload(svgManifest)),
    /assets\/plugin-icon\.svg/,
  );

  // Script-only / XXE SVG file is refused with plugin.declaration_invalid
  expectDeclarationRefusal(
    () => readCodePackage(makeCodePayload(svgManifest, {
      "assets/plugin-icon.svg": `<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg><rect x="0" y="0" width="10" height="10"/></svg>`,
    })),
    /C-05/,
  );

  // Traversal svg_path is refused at manifest validation (C-03)
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({ ui: { icon: { svg_path: "../escape.svg" }, contributions: [] } })),
    /C-03/,
  );

  // Directory projection + workbench rail rendering uses ONLY <img>, never inline SVG DOM
  const projected = projectDirectoryWords(pkg.manifest, undefined, pkg.iconDataUris);
  assert.equal(projected.ui.icon_svg_data_uri, uri);

  const dirEntry: PluginDirectoryEntry = { plugin_id: PLUGIN_UUID, ...projected };
  const sanitized = sanitizePluginDirectory([dirEntry]);
  const clientDir = clientPluginDirectory(sanitized);
  const clientEntry = clientDir.find(item => item.id === PLUGIN_UUID);
  assert.equal(clientEntry?.icon_svg_data_uri, uri);

  const workbenchPack = parseLocalePack(
    readFileSync(new URL("../apps/workbench/resources/locales/en.json", import.meta.url), "utf8"),
    { owner: WORKBENCH_TEXT_OWNER },
  );
  assert.equal(workbenchPack.ok, true);
  const restoreText = installTextForTest({ packs: [workbenchPack.ok ? workbenchPack.value : (() => { throw new Error("unreachable"); })()], locale: "en" });
  const railHtml = (() => {
    try {
      return renderPluginRail(
        { readText: v => v, escapeHtml: v => String(v), icon: name => `<svg data-sprite="${name}"></svg>` },
        [PLUGIN_UUID],
        sanitized,
      );
    } finally {
      restoreText();
    }
  })();
  assert.ok(railHtml.includes('<img class="mw-plugin-svg-icon" src="data:image/svg+xml;charset=utf-8,'), "rail must render packaged SVG via <img>");
  assert.equal(railHtml.includes("<script"), false);
  assert.equal(railHtml.includes("onload="), false);
});

// ============================================================================
// 3. toolbar_actions on ui.views[] (S11)
// ============================================================================

test("S11 toolbar_actions: validates string & TextRef labels, icons, action_id/event, and projects into client directory", () => {
  const manifest = makeManifest({
    actions: [makeAction("sheet.export")],
    ui: {
      contributions: [`${PLUGIN_UUID}.main`],
      locales: { default: "en", available: ["en"], text_prefix: "sheet" },
      views: [{
        view_id: "main",
        slot: "stage",
        title: "Sheet",
        toolbar_actions: [
          {
            id: "export-csv",
            label_text: { key: "sheet.toolbar.export" },
            icon: "download",
            action_id: "sheet.export",
            ...({ future_shortcut: "Mod+E" } as Record<string, unknown>),
          },
          {
            id: "toggle-grid",
            label_text: "Toggle Grid",
            icon: { svg_path: "assets/grid.svg" },
            event: "sheet:toggle-grid",
          },
        ],
      }],
    },
  });
  const parsed = parsePluginManifest(manifest);
  assert.equal(parsed.ui.views?.[0]?.toolbar_actions?.length, 2);
  assert.deepEqual(manifestSvgIconPaths(parsed), ["assets/grid.svg"]);

  const gridUri = svgIconToDataUri(CLEAN_SVG)!;
  const projected = projectDirectoryWords(
    parsed,
    (ref, original) => (ref.key === "sheet.toolbar.export" ? "Export CSV" : original),
    { "assets/grid.svg": gridUri },
  );
  const actions = projected.ui.views[0]?.toolbar_actions;
  assert.deepEqual(actions, [
    { id: "export-csv", label_text: "Export CSV", icon: "download", action_id: "sheet.export" },
    { id: "toggle-grid", label_text: "Toggle Grid", icon_svg_data_uri: gridUri, event: "sheet:toggle-grid" },
  ]);

  const entry: PluginDirectoryEntry = { plugin_id: PLUGIN_UUID, ...projected };
  const clientDir = clientPluginDirectory(sanitizePluginDirectory([entry]));
  const clientEntry = clientDir.find(item => item.id === PLUGIN_UUID);
  assert.deepEqual(clientEntry?.view_toolbar_actions?.main, actions);

  // Validation refusals
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      ui: {
        contributions: [`${PLUGIN_UUID}.main`],
        views: [{
          view_id: "main", slot: "stage", title: "Sheet",
          toolbar_actions: [{ id: "dup", label_text: "A", event: "e1" }, { id: "dup", label_text: "B", event: "e2" }],
        }],
      },
    })),
    /重复/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      ui: {
        contributions: [`${PLUGIN_UUID}.main`],
        views: [{ view_id: "main", slot: "stage", title: "Sheet", toolbar_actions: [{ id: "noop", label_text: "Noop" }] }],
      },
    })),
    /action_id 或 event/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      ui: {
        contributions: [`${PLUGIN_UUID}.main`],
        views: [{ view_id: "main", slot: "stage", title: "Sheet", toolbar_actions: [{ id: "bad", label_text: "Bad", action_id: "undeclared.action" }] }],
      },
    })),
    /未在 actions 中声明/,
  );
});

// ============================================================================
// 4. Home plugin page TextRef toolbar resolution & DOM event registry
// ============================================================================

test("S11 home-plugin-page resolves TextRef toolbar_actions via locale.readText and DOM_EVENTS registers new cross-module events", () => {
  const registeredNames = new Set<string>(DOM_EVENTS.map(event => event.name));
  assert.equal(registeredNames.has("molis-work:open-file"), true);
  assert.equal(registeredNames.has("molis:toolbar-action"), true);
  const refreshArtifactPane = DOM_EVENTS.find(event => event.name === "molis-work:refresh-artifact-pane");
  assert.ok(refreshArtifactPane, "molis-work:refresh-artifact-pane must be registered in DOM_EVENTS");
  assert.equal(refreshArtifactPane.kind, "request");
  assert.equal(refreshArtifactPane.owner, "tab-workspace");
  assert.equal(refreshArtifactPane.on, "element");
  assert.equal("bubbles" in refreshArtifactPane && refreshArtifactPane.bubbles, true);
  assert.equal(refreshArtifactPane.detail, "none");
  assert.ok(
    PAGE_STATE_OWNERS["tab-workspace"].files.includes("apps/workbench/src/browser/shell/pane-clones.ts"),
    "tab-workspace owner must list pane-clones.ts which handles molis-work:refresh-artifact-pane",
  );

  const workbenchPack = parseLocalePack(
    readFileSync(new URL("../apps/workbench/resources/locales/en.json", import.meta.url), "utf8"),
    { owner: WORKBENCH_TEXT_OWNER },
  );
  assert.equal(workbenchPack.ok, true);
  const restoreText = installTextForTest({ packs: [workbenchPack.ok ? workbenchPack.value : (() => { throw new Error("unreachable"); })()], locale: "en" });
  try {
    const html = renderHomePluginPage(
      {
        manifest: {
          plugin_uuid: PLUGIN_UUID,
          name: "Spreadsheet Lab",
          ui: {
            views: [{
              view_id: "main",
              slot: "stage",
              title: "Spreadsheet",
              toolbar_actions: [
                { id: "export-btn", label_text: { key: "sheet.toolbar.export" }, icon: "download", event: "sheet:export" },
                { id: "literal-btn", label_text: { literal: "Literal Label" }, event: "sheet:literal" },
              ],
            }],
          },
        },
      },
      "<div data-work-surface='main'></div>",
      null,
      "test-token",
      {
        htmlLang: () => "en",
        readText: ((key: string) => (key === "sheet.toolbar.export" ? "Export Sheet" : key)) as Parameters<typeof renderHomePluginPage>[4]["readText"],
      },
    );
    assert.ok(html.includes('"label_text":"Export Sheet"'), "TextRef key must be resolved via locale.readText");
    assert.ok(html.includes('"label_text":"Literal Label"'));
  } finally {
    restoreText();
  }
});

test("A3 + P0-07: CLI bundlePluginProject and Studio buildDraft both package declared SVG icons and agent skills cleanly", async t => {
  const dir = await mkdtemp(join(tmpdir(), "molis-1132-svg-pack-"));
  const out = join(dir, "studio-out");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const srcDir = join(dir, "plugin");
  await mkdir(join(srcDir, "src"), { recursive: true });
  await mkdir(join(srcDir, "assets"), { recursive: true });
  await mkdir(join(srcDir, "skills/helper"), { recursive: true });
  await mkdir(join(srcDir, "prompts"), { recursive: true });
  await writeFile(join(srcDir, "assets/icon.svg"), CLEAN_SVG, "utf8");
  await writeFile(join(srcDir, "assets/btn.svg"), CLEAN_SVG, "utf8");
  await writeFile(join(srcDir, "prompts/role.md"), "You are a helpful plugin agent.\n", "utf8");
  await writeFile(join(srcDir, "skills/helper/SKILL.md"), "---\nname: helper\ndescription: Helper skill\n---\nHelp cleanly.\n", "utf8");
  await writeFile(join(srcDir, "src/index.ts"), `export default { actions: {}, views: [] };\n`, "utf8");
  const manifest = makeManifest({
    name: "SVG Pack Test",
    prompts: [{ prompt_id: "role", kind: "agent", class: "editable", reply_language: "follow", title: { literal: "Role" } }],
    agent: {
      roles: [{ role_id: "role", name: "Role", workspace: "none" }],
      skills: [{
        skill_id: "helper",
        name: "Helper",
        summary: "Help",
        description: "Helper skill",
        body: "skills/helper/SKILL.md",
        tools: ["read"],
      }],
    },
    ui: {
      contributions: [`${PLUGIN_UUID}.main`],
      icon: { svg_path: "assets/icon.svg" },
      views: [{
        view_id: "main",
        slot: "stage",
        title: "Main",
        icon: { svg_path: "assets/icon.svg" },
        toolbar_actions: [{ id: "act", label_text: "Act", icon: { svg_path: "assets/btn.svg" }, event: "act" }],
      }],
    },
  });
  await writeFile(join(srcDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

  // 1. CLI bundlePluginProject packs SVG icons + agent.skills and passes readCodePackage end-to-end.
  const cliBundle = await bundlePluginProject(srcDir);
  const cliPaths = new Set(cliBundle.payload.files.map(file => file.path));
  assert.ok(cliPaths.has("assets/icon.svg"), "CLI packs ui.icon svg_path");
  assert.ok(cliPaths.has("assets/btn.svg"), "CLI packs toolbar_actions svg_path");
  assert.ok(cliPaths.has("skills/helper/SKILL.md"), "CLI packs agent.skills body");
  const parsed = readCodePackage(cliBundle.payload);
  assert.ok(parsed.iconDataUris?.["assets/icon.svg"]?.startsWith("data:image/svg+xml;charset=utf-8,"));
  assert.ok(parsed.iconDataUris?.["assets/btn.svg"]?.startsWith("data:image/svg+xml;charset=utf-8,"));
  assert.equal(parsed.agentSkillBodies?.length, 1);
  assert.equal(parsed.agentSkillBodies?.[0]?.entry_id, "helper");
  assert.ok(parsed.agentSkillBodies?.[0]?.body.includes("Help cleanly."));

  // 2. Studio buildDraft also copies declared SVG icons into its build outputs.
  const studioResult = await buildDraft({ root: srcDir, out });
  assert.equal(studioResult.ok, true, JSON.stringify(studioResult.errors));
  assert.ok(studioResult.outputs.includes("assets/icon.svg"), "Studio copies ui.icon svg_path");
  assert.ok(studioResult.outputs.includes("assets/btn.svg"), "Studio copies toolbar_actions svg_path");
  assert.ok(studioResult.outputs.includes("skills/helper/SKILL.md"), "Studio copies skills tree");
});

// ============================================================================
// 5. Runtime Manifest observation.coverage & settings views (host-02, ai-03)
// ============================================================================

test("ai-03 observation.coverage: parsePluginManifest accepts valid declarations with Postel tolerance and refuses spoofed/invalid entries", () => {
  const valid = makeManifest({
    observation: {
      coverage: [
        {
          fact: `${PLUGIN_UUID}.sync_step`,
          entries: ["plugin"],
          state: "complete",
          record_kind: "flow",
          ...({ future_bucket: "v2" } as Record<string, unknown>),
        },
        {
          fact: `${PLUGIN_UUID}.raw_body`,
          entries: ["plugin", "workbench"],
          state: "by_rule",
          reason: "content_not_kept",
        },
      ],
      ...({ future_hint: true } as Record<string, unknown>),
    },
  });
  const parsed = parsePluginManifest(valid);
  assert.equal(parsed.observation?.coverage?.length, 2);

  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      observation: { coverage: [{ fact: "action.call", entries: ["plugin"], state: "complete" }] },
    })),
    /前缀/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      observation: { coverage: [{ fact: `${SECOND_UUID}.spoof`, entries: ["plugin"], state: "complete" }] },
    })),
    /前缀/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      observation: {
        coverage: [
          { fact: `${PLUGIN_UUID}.dup`, entries: ["plugin"], state: "complete" },
          { fact: `${PLUGIN_UUID}.dup`, entries: ["plugin"], state: "complete" },
        ],
      },
    })),
    /重复/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      observation: { coverage: [{ fact: `${PLUGIN_UUID}.no_entries`, entries: [], state: "complete" }] },
    })),
    /非空数组/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      observation: { coverage: [{ fact: `${PLUGIN_UUID}.bad_reason`, entries: ["plugin"], state: "complete", reason: "unexpected" }] },
    })),
    /complete/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      observation: { coverage: [{ fact: `${PLUGIN_UUID}.missing_reason`, entries: ["plugin"], state: "by_rule" }] },
    })),
    /reason/,
  );
  expectDeclarationRefusal(
    () => parsePluginManifest(makeManifest({
      observation: { coverage: [{ fact: `${PLUGIN_UUID}.bad_kind`, entries: ["plugin"], state: "complete", record_kind: "invalid" as "flow" }] },
    })),
    /record_kind/,
  );
});

test("host-02 manifestSettingsViews: derives settings nav descriptors from runtime Manifest ui.views[slot=settings]", () => {
  const snapshotAction = createActionDefinition("lab.settings.snapshot", "query", {
    audiences: ["user"],
    permissions: [],
    subject_kinds: [],
    title: "Read settings snapshot",
    description: "Read current settings snapshot",
    input_schema: { type: "object", properties: {} },
    output_schema: { type: "object", properties: {} },
  });
  const manifest = makeManifest({
    actions: [snapshotAction],
    ui: {
      contributions: [`${PLUGIN_UUID}.settings`],
      views: [{
        view_id: "settings",
        slot: "settings",
        title: "Lab Preferences",
        icon: "sparkles",
        order: 95,
        settings_data: { action: "lab.settings.snapshot" },
        settings_address: { query: ["tab"], hash: ["#general"] },
      }],
    },
  });
  const views = manifestSettingsViews(manifest);
  assert.equal(views.length, 1);
  assert.equal(views[0]?.section_id, PLUGIN_UUID);
  assert.equal(views[0]?.contribution_id, `${PLUGIN_UUID}.settings`);
  assert.equal(views[0]?.label, "Lab Preferences");
  assert.equal(views[0]?.icon, "sparkles");
  assert.equal(views[0]?.order, 95);
  assert.equal(views[0]?.settings_data_action?.capability_id, "lab.settings.snapshot");
  assert.deepEqual(views[0]?.address, { query: "tab", hash: "#general" });
});

test("host-02 & ai-03: externally installed plugins dynamically surface slot=settings views in settings nav/page and register manifest.observation.coverage at runtime", sandboxTimeout, async t => {
  const home = await openTestHome(t);
  const projectOne = await home.createProject("External Settings One");
  const projectTwo = await home.createProject("External Settings Two");

  const installIn = async (projectId: string, bundle: PluginPackageBundle) => {
    const base = `/projects/${encodeURIComponent(projectId)}/api/plugin-trust`;
    const preview = await home.web.post<{ preview_id: string }>(`${base}/install/preview`, { bundle });
    await home.web.post(`${base}/install/confirm`, { preview_id: preview.preview_id, consent: true });
    return base;
  };

  // External package #1: declarative `slot: "settings"` view + `settings_data` query + `observation.coverage` (flow)
  const settingsContributionId = `${PLUGIN_UUID}.settings`;
  const snapshotActionId = "extlab.settings.snapshot";
  const obsFact = `${PLUGIN_UUID}.sync_step`;
  const declarativeBundle = codeBundle(packageAuthor(), (files, manifest) => {
    withActionNamespace(files, manifest, "extlab.notes");
    manifest.actions = [
      ...(manifest.actions ?? []),
      createActionDefinition(snapshotActionId, "query", {
        audiences: ["user"],
        permissions: [],
        subject_kinds: [],
        title: "Snapshot",
        description: "Return live settings snapshot",
        input_schema: { type: "object", properties: {} },
        output_schema: { type: "object", properties: { mode: { type: "string" }, badge: { type: "string" } } },
      }),
    ];
    manifest.ui = {
      ...manifest.ui,
      contributions: [settingsContributionId],
      views: [{
        view_id: "settings",
        slot: "settings",
        title: "External Lab Settings",
        icon: "sparkles",
        order: 120,
        settings_data: { action: snapshotActionId },
        settings_address: { query: ["tab"], hash: ["#general"] },
      }],
    };
    manifest.observation = {
      coverage: [{ fact: obsFact, entries: ["plugin"], state: "complete", record_kind: "flow" }],
    };
    const descriptor = {
      contribution_id: settingsContributionId,
      kind: "settings-page",
      label: "External Lab Settings",
      surfaces: [{ surface_id: "settings", target_slot_id: "workbench.settings", format: "declarative-html" }],
      slots: [],
    };
    files[PLUGIN_PACKAGE_FILES.entry] = `
export default {
  start() {
    return {
      views: [{
        descriptor: ${JSON.stringify(descriptor)},
        render: ({ model }) => '<section data-ext-settings="1" data-mode="' + String(model?.data?.mode ?? "") + '"><h1>' + String(model?.data?.badge ?? "") + '</h1></section>',
      }],
      actions: [
        { capability_id: "extlab.notes.list", version: 1, handle: () => [] },
        { capability_id: "extlab.notes.add", version: 1, handle: () => true },
        { capability_id: ${JSON.stringify(snapshotActionId)}, version: 1, handle: () => ({ mode: "strict", badge: "external-live-ok" }) },
      ],
    };
  },
};
`;
  }, { pluginId: PLUGIN_UUID, name: "External Lab" });

  // External package #2: packaged `client.mjs` with `slot: "settings"` (empty declarative render)
  const clientSettingsContributionId = `${SECOND_UUID}.settings`;
  const clientBundle = codeBundle(packageAuthor(), (files, manifest) => {
    withActionNamespace(files, manifest, "extclient.notes");
    manifest.ui = {
      ...manifest.ui,
      contributions: [clientSettingsContributionId],
      views: [{ view_id: "settings", slot: "settings", title: "Client Lab Settings", icon: "tune" }],
    };
    const descriptor = {
      contribution_id: clientSettingsContributionId,
      kind: "settings-page",
      label: "Client Lab Settings",
      surfaces: [{ surface_id: "settings", target_slot_id: "workbench.settings", format: "declarative-html" }],
      slots: [],
    };
    files[PLUGIN_PACKAGE_FILES.entry] = files[PLUGIN_PACKAGE_FILES.entry]!.replace(
      "views: []",
      `views: [{ descriptor: ${JSON.stringify(descriptor)}, render: () => "" }]`,
    );
    files[PLUGIN_PACKAGE_FILES.client] = NOTES_CLIENT.replaceAll("fixture.notes.", "extclient.notes.");
  }, { pluginId: SECOND_UUID, name: "Client Lab" });

  const baseOne = await installIn(projectOne.project_id, declarativeBundle);
  await installIn(projectOne.project_id, clientBundle);

  // 1. Settings navigation lists BOTH externally installed slot="settings" plugins for projectOne
  const navRes = await fetch(`${home.origin}/settings/appearance?project=${encodeURIComponent(projectOne.project_id)}`);
  assert.equal(navRes.status, 200);
  const navHtml = await navRes.text();
  assert.ok(navHtml.includes(`/settings/${PLUGIN_UUID}?project=${encodeURIComponent(projectOne.project_id)}`), "declarative external settings view appears in settings navigation");
  assert.ok(navHtml.includes("External Lab Settings"), "settings navigation renders external view title");
  assert.ok(navHtml.includes(`/settings/${SECOND_UUID}?project=${encodeURIComponent(projectOne.project_id)}`), "client.mjs external settings view appears in settings navigation");
  assert.ok(navHtml.includes("Client Lab Settings"));

  // 2. Opening `/settings/<uuid>?project=<projectOne>` renders live declarative settings view + `settings_data` inside an opaque srcdoc frame
  const pageRes = await fetch(`${home.origin}/settings/${PLUGIN_UUID}?project=${encodeURIComponent(projectOne.project_id)}`);
  assert.equal(pageRes.status, 200);
  const pageHtml = await pageRes.text();
  assert.match(pageHtml, /data-plugin-slot="workbench\.settings"/, "external settings view mounts in workbench.settings slot");
  assert.match(pageHtml, /\/assets\/molis-work-plugin-frame\.js/, "standalone settings loads plugin frame bridge");
  const docMatch = /<script type="application\/json" data-plugin-document>([\s\S]*?)<\/script>/u.exec(pageHtml);
  assert.ok(docMatch?.[1], "settings frame carries inert JSON payload");
  const framedDoc = JSON.parse(docMatch[1]) as string;
  assert.match(framedDoc, /data-ext-settings="1"/);
  assert.match(framedDoc, /data-mode="strict"/);
  assert.match(framedDoc, /external-live-ok/);

  // 2b. Opening a live workbench.settings page grant for the external plugin succeeds via POST /api/host/plugin-pages
  const settingsGrant = await home.web.post<{ page_id?: string; storage_scope?: string }>(
    `/projects/${encodeURIComponent(projectOne.project_id)}/api/host/plugin-pages`,
    {
      plugin_id: PLUGIN_UUID,
      mount: { contribution_id: settingsContributionId, surface: "settings", target_slot_id: "workbench.settings" },
    },
  );
  assert.ok(settingsGrant.page_id, "external plugin settings frame obtains a live workbench.settings page grant");
  assert.ok(settingsGrant.storage_scope);

  // 3. Opening client.mjs-backed external settings view mounts with `data-installed-plugin` + `data-plugin-page-source`
  const clientPageRes = await fetch(`${home.origin}/settings/${SECOND_UUID}?project=${encodeURIComponent(projectOne.project_id)}`);
  assert.equal(clientPageRes.status, 200);
  const clientPageHtml = await clientPageRes.text();
  assert.match(clientPageHtml, /data-plugin-slot="workbench\.settings"/);
  assert.ok(clientPageHtml.includes(`data-installed-plugin="${SECOND_UUID}"`), "client.mjs settings frame exposes installed owner");
  assert.ok(clientPageHtml.includes(`data-plugin-page-source="/projects/${encodeURIComponent(projectOne.project_id)}/plugins/${SECOND_UUID}?frame=workbench`), "client.mjs settings frame exposes projection page source");

  // 4. Project workbench settings drawer also lists externally installed slot="settings" views
  const workbenchRes = await fetch(`${home.origin}/projects/${encodeURIComponent(projectOne.project_id)}/`);
  assert.equal(workbenchRes.status, 200);
  const workbenchHtml = await workbenchRes.text();
  assert.ok(workbenchHtml.includes(`data-settings-section="${PLUGIN_UUID}"`), "in-workbench settings drawer includes external settings view");

  // 5. S-94 cross-project isolation: projectTwo does NOT list or open projectOne's external plugin settings
  const navTwoRes = await fetch(`${home.origin}/settings/appearance?project=${encodeURIComponent(projectTwo.project_id)}`);
  assert.equal(navTwoRes.status, 200);
  assert.equal((await navTwoRes.text()).includes(PLUGIN_UUID), false, "projectTwo settings nav does not leak projectOne's external plugin");
  const pageTwoRes = await fetch(`${home.origin}/settings/${PLUGIN_UUID}?project=${encodeURIComponent(projectTwo.project_id)}`);
  assert.equal(pageTwoRes.status, 404, "projectTwo cannot open projectOne's external settings view");

  // 6. Dynamic runtime observation.coverage: `observation.coverage.get` includes external plugin's flow fact + built-ins' manifest facts with zero restart
  const personCaller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    project_id: null,
    permissions: [],
  };
  const readCoverage = async () => await home.host.homeActionClient().invoke(
    personCaller,
    { capability_id: observationActions.coverageGet.capability_id, provider_id: OBSERVATION_PROVIDER_ID },
    { use: "lookback" },
  ) as ObservationCoverageGetOutput;

  const beforeUninstall = await readCoverage();
  const extCoverage = beforeUninstall.entries.find(entry => entry.fact === obsFact);
  assert.ok(extCoverage, "externally installed plugin's manifest.observation.coverage dynamically enters observation.coverage.get");
  assert.equal(extCoverage.owner, `plugin:${PLUGIN_UUID}`);
  assert.equal(extCoverage.state, "complete");
  assert.equal(extCoverage.kind, "flow", "record_kind: flow classifies external plugin facts as flow");
  assert.equal(extCoverage.scope_group, "flow");
  assert.ok(beforeUninstall.entries.some(entry => entry.fact.endsWith(".task_turn") && entry.owner.startsWith("plugin:")), "Schedule coverage remains active from manifest");
  assert.ok(beforeUninstall.entries.some(entry => entry.fact.endsWith(".step") && entry.kind === "flow"), "Workflows flow coverage remains active from manifest");

  // Uninstalling the external plugin dynamically removes its coverage entry without restarting the Host
  const overview = await home.web.get<{ plugins: ProjectPluginInstalledView[] }>(`${baseOne}/overview`);
  const installedRow = overview.plugins.find(item => item.plugin_id === PLUGIN_UUID);
  assert.ok(installedRow?.uninstall_target);
  await home.web.post(`${baseOne}/installed/uninstall`, { plugin_id: PLUGIN_UUID, keep_data: false, target: installedRow.uninstall_target });
  const afterUninstall = await readCoverage();
  assert.equal(afterUninstall.entries.some(entry => entry.fact === obsFact), false, "uninstalled external plugin's observation coverage is dynamically dropped");
});
