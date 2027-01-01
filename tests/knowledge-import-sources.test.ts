import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { buildSync } from "esbuild";
import type { ArtifactDocumentSourceOffer } from "@molis-ai/molis-work-module-artifacts";
import { pageText } from "./fixtures/page-text.js";

interface SourcesResponse {
  sources: Record<string, boolean>;
  offered: ArtifactDocumentSourceOffer[];
  connections: Array<{ connection_id: string; service_id: string; display_name: string; state: string }>;
}

class FakeOption {
  constructor(public text: string, public value: string) {}
}

class FakeElement {
  textContent = "";
  title = "";
  value = "";
  hidden = false;
  disabled = false;
  checked = false;
  open = false;
  className = "";
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: Array<FakeElement | FakeOption> = [];
  private listeners = new Map<string, Array<(event: unknown) => void>>();
  private bySelector = new Map<string, FakeElement>();
  private listBySelector = new Map<string, FakeElement[]>();

  constructor(public readonly tagName = "DIV") {}

  addEventListener(type: string, fn: (event: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  dispatch(type: string, event: unknown = {}) {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
  click() { this.dispatch("click"); }
  showModal() { this.open = true; }
  close() { this.open = false; }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  removeAttribute(name: string) { this.attrs.delete(name); }
  replaceChildren(...nodes: Array<FakeElement | FakeOption>) {
    this.children = [...nodes];
    if (this.tagName === "SELECT") {
      const first = nodes.find((node): node is FakeOption => node instanceof FakeOption);
      this.value = first ? first.value : "";
    }
  }
  append(...nodes: Array<FakeElement | FakeOption | string>) {
    for (const node of nodes) {
      if (typeof node === "string") this.textContent += node;
      else this.children.push(node);
    }
  }
  register(selector: string, node: FakeElement) {
    this.bySelector.set(selector, node);
  }
  registerAll(selector: string, nodes: FakeElement[]) {
    this.listBySelector.set(selector, nodes);
  }
  querySelector(selector: string): FakeElement | null {
    if (selector === "input[name=kind]:checked") {
      return (this.listBySelector.get("input[name=kind]") ?? []).find(input => input.checked) ?? null;
    }
    const direct = this.bySelector.get(selector);
    if (direct) return direct;
    if (selector.includes("data-knowledge-import-retry")) {
      return this.children.find((node): node is FakeElement => node instanceof FakeElement && "knowledgeImportRetry" in node.dataset) ?? null;
    }
    return null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    return this.listBySelector.get(selector) ?? [];
  }
}

const BUNDLED_IMPORT = buildSync({
  entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/knowledge/picker.ts", import.meta.url))],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "knowledgeImport",
  platform: "browser",
}).outputFiles[0]!.text;

async function flush() {
  for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));
}

test("BL-1003 knowledge import UI surfaces missing-reader and grant-denied problems and refreshes after mid-session import refusal", async () => {
  const enText = pageText("en");
  const root = new FakeElement("SECTION");
  const dialog = new FakeElement("DIALOG");
  const status = new FakeElement("P");
  const pickedList = new FakeElement("UL");
  const submit = new FakeElement("BUTTON");
  const cancel = new FakeElement("BUTTON");
  const headerClose = new FakeElement("BUTTON");
  const localPane = new FakeElement("DIV");
  const onlinePane = new FakeElement("DIV");
  const sourcePicker = new FakeElement("SELECT");
  const connectionSelect = new FakeElement("SELECT");
  const connectionNote = new FakeElement("P");
  const urlInput = new FakeElement("INPUT");
  const dropZone = new FakeElement("DIV");
  const pickInput = new FakeElement("INPUT");
  const folderInput = new FakeElement("INPUT");
  const openButton = new FakeElement("BUTTON");
  const refreshButton = new FakeElement("BUTTON");
  let refreshedSidePanel = 0;
  refreshButton.addEventListener("click", () => { refreshedSidePanel += 1; });

  const kindFiles = new FakeElement("INPUT");
  kindFiles.value = "files";
  kindFiles.checked = true;
  const kindOnline = new FakeElement("INPUT");
  kindOnline.value = "online";
  kindOnline.checked = false;

  dialog.register("[data-knowledge-import-status]", status);
  dialog.register("[data-knowledge-import-picked]", pickedList);
  dialog.register("[data-knowledge-import-submit]", submit);
  dialog.register("footer [data-knowledge-import-close]", cancel);
  dialog.register("[data-knowledge-import-local]", localPane);
  dialog.register("[data-knowledge-import-online]", onlinePane);
  dialog.register("[data-knowledge-import-source]", sourcePicker);
  dialog.register("[data-knowledge-import-connection]", connectionSelect);
  dialog.register("[data-knowledge-import-connection-note]", connectionNote);
  dialog.register("[data-knowledge-import-url]", urlInput);
  dialog.register("[data-knowledge-import-drop]", dropZone);
  dialog.register("[data-knowledge-import-pick]", pickInput);
  dialog.register("[data-knowledge-import-folder]", folderInput);
  dialog.registerAll("input[name=kind]", [kindFiles, kindOnline]);
  dialog.registerAll("header [data-knowledge-import-close]", [headerClose]);

  root.register("[data-knowledge-import-dialog]", dialog);
  root.register("[data-knowledge-import-open]", openButton);
  root.register("[data-side-files-action=refresh]", refreshButton);

  let currentSources: SourcesResponse = {
    sources: { notion: true, "missing-reader": false, "grant-denied": false, feishu: false, "acme-docs": true },
    offered: [
      { source: "notion", service_id: "notion", plugin_id: "00000000-0000-4000-8000-000000000001", label_ref: { owner: "workbench", key: "Notion" } },
      {
        source: "missing-reader",
        service_id: "missing-svc",
        plugin_id: "00000000-0000-4000-8000-000000000002",
        label_ref: { owner: "workbench", key: "Missing Reader" },
        // Provide a non-English reason alongside text_key to verify the workbench UI renders from text_key in its active locale.
        problem: { code: "artifacts.document.driver_unavailable", text_key: "common.error.unavailable", reason: "当前服务暂不可用" },
      },
      {
        source: "grant-denied",
        service_id: "grant-svc",
        plugin_id: "00000000-0000-4000-8000-000000000003",
        label_ref: { owner: "workbench", key: "Revoked Grant" },
        problem: { code: "plugin.grant_denied", text_key: "common.error.forbidden", reason: "当前无权限执行此操作" },
      },
      { source: "feishu", service_id: "feishu", plugin_id: "00000000-0000-4000-8000-000000000004", label_ref: { owner: "workbench", key: "Feishu" } },
      { source: "acme-docs", service_id: "acme-svc", plugin_id: "00000000-0000-4000-8000-000000000005", label_ref: { owner: "workbench", key: "Acme Docs" } },
    ],
    connections: [
      { connection_id: "conn-notion", service_id: "notion", display_name: "Notion Workspace", state: "connected" },
      // Even if a connection row exists for missing-reader or grant-denied, UI must refuse to enable it when offer.problem is set.
      { connection_id: "conn-missing", service_id: "missing-svc", display_name: "Missing Acct", state: "connected" },
      { connection_id: "conn-grant", service_id: "grant-svc", display_name: "Grant Acct", state: "connected" },
      { connection_id: "conn-personal", service_id: "acme-svc", display_name: "Personal", state: "connected" },
      { connection_id: "conn-acme", service_id: "acme-svc", display_name: "Acme Account", state: "connected" },
    ],
  };

  let sourcesFetches = 0;
  let nextImportError: Error | null = null;
  const importRequests: Array<Record<string, unknown>> = [];

  const fakeRequest = Object.assign(
    async (url: string, init?: { body?: Record<string, unknown> }) => {
      if (url.endsWith("/import/sources")) {
        sourcesFetches += 1;
        return currentSources;
      }
      if (url.endsWith("/import")) {
        importRequests.push(init?.body ?? {});
        if (nextImportError) throw nextImportError;
        return { title: "Imported Online Doc", warnings: [], reused: false };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
    {
      text(error: unknown, fallback = "Failed") {
        return error instanceof Error ? error.message : fallback;
      },
    },
  );

  const documentMock = {
    body: { dataset: { routePrefix: "/projects/proj-1" } },
    createElement: (tag: string) => new FakeElement(tag.toUpperCase()),
    createDocumentFragment: () => new FakeElement("FRAGMENT"),
  };
  const windowMock = {};
  const fakeGlobal = {
    t: { text: enText },
    say: { text: (ref: { key: string }) => ref.key },
    Option: FakeOption,
    document: documentMock,
    window: windowMock,
    molisWorkRequest: fakeRequest,
  };

  const factory = new Function(
    "globalThis", "document", "window", "Option", "molisWorkRequest",
    `${BUNDLED_IMPORT}\nreturn knowledgeImport.bindKnowledgeImport;`,
  );
  const bindKnowledgeImport = factory(fakeGlobal, documentMock, windowMock, FakeOption, fakeRequest) as (node: unknown) => void;
  bindKnowledgeImport(root);

  // Open dialog and switch to online document import.
  openButton.click();
  kindFiles.checked = false;
  kindOnline.checked = true;
  kindOnline.dispatch("change");
  await flush();

  // 1. Default selected built-in Notion source is connected and ready.
  assert.equal(sourcePicker.value, "notion");
  assert.equal(connectionSelect.disabled, false);
  assert.equal(connectionSelect.value, "conn-notion");
  assert.equal(connectionNote.textContent, enText("workbench.import.document-read-account-needs-read-access"));
  assert.equal(submit.disabled, false);

  for (const [source, message] of [
    ["missing-reader", "common.error.unavailable"],
    ["grant-denied", "common.error.forbidden"],
    ["feishu", "workbench.import.document-tool-not-connected-yet-connect-capabilities-connections"],
  ] as const) {
    sourcePicker.value = source;
    sourcePicker.dispatch("change");
    await flush();
    assert.equal(connectionSelect.disabled, true, source);
    assert.deepEqual(connectionSelect.children, [], source);
    assert.equal(connectionNote.textContent, enText(message), source);
    assert.equal(submit.disabled, true, source);
  }

  // Refresh after a failed import keeps the chosen account, even if the service lists a different one first.
  sourcePicker.value = "acme-docs";
  sourcePicker.dispatch("change");
  await flush();
  assert.equal(submit.disabled, true, "multiple accounts need a choice");
  const chosen = { source: "acme-docs", url: "https://acme.example.test/doc-1", connection_id: "conn-acme" };
  urlInput.value = chosen.url;
  connectionSelect.value = chosen.connection_id;
  connectionSelect.dispatch("change");
  assert.equal(submit.disabled, false);
  nextImportError = new Error("Document not yet available");
  submit.click();
  await flush();
  assert.equal(connectionSelect.value, chosen.connection_id);
  currentSources = { ...currentSources, connections: currentSources.connections.filter(row => row.connection_id !== chosen.connection_id) };
  submit.click();
  await flush();
  assert.equal(submit.disabled, true, "cannot switch to the remaining account on retry");

  // A new explicit choice can be used, but service unavailability still prevents further attempts.
  connectionSelect.value = "conn-personal";
  connectionSelect.dispatch("change");
  assert.equal(submit.disabled, false);
  const fetchesBeforeSubmit = sourcesFetches;
  nextImportError = new Error("This document source driver is currently unavailable.");
  currentSources = {
    ...currentSources,
    sources: { ...currentSources.sources, "acme-docs": false },
    offered: currentSources.offered.map(offer =>
      offer.source === "acme-docs"
        ? { ...offer, problem: { code: "artifacts.document.driver_unavailable", text_key: "common.error.unavailable", reason: "当前服务暂不可用" } }
        : offer,
    ),
  };

  submit.click();
  await flush();

  assert.deepEqual(importRequests, [chosen, chosen, { ...chosen, connection_id: "conn-personal" }]);
  assert.equal(status.textContent, "This document source driver is currently unavailable.", "error message stays visible after refusal");
  assert.equal(sourcesFetches, fetchesBeforeSubmit + 1, "import refusal refreshes live source availability");
  assert.equal(connectionNote.textContent, enText("common.error.unavailable"), "note immediately reflects refreshed unavailability reason in active locale");
  assert.equal(connectionSelect.disabled, true);
  assert.equal(submit.disabled, true, "submit stays disabled after mid-session unavailability");
  assert.equal(refreshedSidePanel, 3);

  // A replacement provider with the same source name is a new choice.
  currentSources = { ...currentSources, offered: currentSources.offered.map(row => ({ ...row, plugin_id: "00000000-0000-4000-8000-000000000006" })) };
  headerClose.click(); openButton.click();
  await flush();
  assert.equal(sourcePicker.value, "");
  assert.equal(connectionNote.textContent, "", "other providers can still be chosen");
  assert.equal(urlInput.value, chosen.url);
  assert.equal(submit.disabled, true);
});

test("P2-11 knowledge import offers retry when /import/sources fails and disables controls while online import is in flight", async () => {
  const enText = pageText("en");
  const root = new FakeElement("SECTION");
  const dialog = new FakeElement("DIALOG");
  const status = new FakeElement("P");
  const pickedList = new FakeElement("UL");
  const submit = new FakeElement("BUTTON");
  const cancel = new FakeElement("BUTTON");
  const headerClose = new FakeElement("BUTTON");
  const localPane = new FakeElement("DIV");
  const onlinePane = new FakeElement("DIV");
  const sourcePicker = new FakeElement("SELECT");
  const connectionSelect = new FakeElement("SELECT");
  const connectionNote = new FakeElement("P");
  const urlInput = new FakeElement("INPUT");
  const dropZone = new FakeElement("DIV");
  const pickInput = new FakeElement("INPUT");
  const folderInput = new FakeElement("INPUT");
  const openButton = new FakeElement("BUTTON");
  const refreshButton = new FakeElement("BUTTON");
  const kindFiles = new FakeElement("INPUT");
  kindFiles.value = "files";
  kindFiles.checked = true;
  const kindOnline = new FakeElement("INPUT");
  kindOnline.value = "online";
  kindOnline.checked = false;

  dialog.register("[data-knowledge-import-status]", status);
  dialog.register("[data-knowledge-import-picked]", pickedList);
  dialog.register("[data-knowledge-import-submit]", submit);
  dialog.register("footer [data-knowledge-import-close]", cancel);
  dialog.register("[data-knowledge-import-local]", localPane);
  dialog.register("[data-knowledge-import-online]", onlinePane);
  dialog.register("[data-knowledge-import-source]", sourcePicker);
  dialog.register("[data-knowledge-import-connection]", connectionSelect);
  dialog.register("[data-knowledge-import-connection-note]", connectionNote);
  dialog.register("[data-knowledge-import-url]", urlInput);
  dialog.register("[data-knowledge-import-drop]", dropZone);
  dialog.register("[data-knowledge-import-pick]", pickInput);
  dialog.register("[data-knowledge-import-folder]", folderInput);
  dialog.registerAll("input[name=kind]", [kindFiles, kindOnline]);
  dialog.registerAll("header [data-knowledge-import-close]", [headerClose]);
  root.register("[data-knowledge-import-dialog]", dialog);
  root.register("[data-knowledge-import-open]", openButton);
  root.register("[data-side-files-action=refresh]", refreshButton);

  let failSources = true;
  const importGate = Promise.withResolvers<{ title: string; warnings: string[]; reused: boolean }>();
  const sourcesPayload: SourcesResponse = {
    sources: { notion: true },
    offered: [{ source: "notion", service_id: "notion", plugin_id: "00000000-0000-4000-8000-000000000001", label_ref: { owner: "workbench", key: "Notion" } }],
    connections: [{ connection_id: "conn-notion", service_id: "notion", display_name: "Notion", state: "connected" }],
  };

  const fakeRequest = Object.assign(
    async (url: string) => {
      if (url.endsWith("/import/sources")) {
        if (failSources) throw new Error("sources unavailable");
        return sourcesPayload;
      }
      if (url.endsWith("/import")) return importGate.promise;
      throw new Error(`Unexpected URL: ${url}`);
    },
    { text: (error: unknown, fallback = "Failed") => error instanceof Error ? error.message : fallback },
  );

  const documentMock = {
    body: { dataset: { routePrefix: "/projects/proj-1" } },
    createElement: (tag: string) => new FakeElement(tag.toUpperCase()),
    createDocumentFragment: () => new FakeElement("FRAGMENT"),
  };
  const fakeGlobal = { t: { text: enText }, say: { text: (ref: { key: string }) => ref.key }, Option: FakeOption, document: documentMock, window: {}, molisWorkRequest: fakeRequest };
  const factory = new Function("globalThis", "document", "window", "Option", "molisWorkRequest", `${BUNDLED_IMPORT}\nreturn knowledgeImport.bindKnowledgeImport;`);
  const bindKnowledgeImport = factory(fakeGlobal, documentMock, {}, FakeOption, fakeRequest) as (node: unknown) => void;
  bindKnowledgeImport(root);

  openButton.click();
  kindFiles.checked = false;
  kindOnline.checked = true;
  kindOnline.dispatch("change");
  await flush();

  // Failure renders a working Retry button.
  assert.equal(sourcePicker.disabled, true);
  assert.equal(connectionSelect.disabled, true);
  assert.equal(submit.disabled, true);
  const retryButton = connectionNote.querySelector("[data-knowledge-import-retry]");
  assert.ok(retryButton, "failed /import/sources renders a retry button");
  assert.equal(retryButton.textContent, enText("common.control.retry"));

  failSources = false;
  retryButton.click();
  await flush();
  assert.equal(sourcePicker.disabled, false);
  assert.equal(connectionSelect.disabled, false);
  assert.equal(submit.disabled, false);

  // While importOnline is active, form inputs are disabled and restored when done.
  urlInput.value = "https://notion.so/page-1";
  submit.click();
  assert.equal(sourcePicker.disabled, true);
  assert.equal(connectionSelect.disabled, true);
  assert.equal(urlInput.disabled, true);
  assert.equal(kindFiles.disabled, true);
  assert.equal(kindOnline.disabled, true);
  assert.equal(submit.disabled, true);

  importGate.resolve({ title: "Loaded Doc", warnings: [], reused: false });
  await flush();
  assert.equal(sourcePicker.disabled, false);
  assert.equal(connectionSelect.disabled, false);
  assert.equal(urlInput.disabled, false);
  assert.equal(kindFiles.disabled, false);
  assert.equal(kindOnline.disabled, false);
  assert.equal(submit.disabled, false);
});
