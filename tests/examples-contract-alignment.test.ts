// Regression tests for PR-58 (P1-84, P2-96): examples/plugin-sample, examples/personal-sync-plugin, examples/probe-plugin.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import { transformSync } from "esbuild";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ActionError, type ActionCallContext, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginManifest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { assertPluginLocales, formatMessage, installTextForTest, pluginTextOwner, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createPersonalNotesSample } from "../examples/personal-sync-plugin/plugin.js";
import probePlugin from "../examples/probe-plugin/src/index.js";

const SAMPLE_DIR = new URL("../examples/plugin-sample/", import.meta.url);
const SYNC_DIR = new URL("../examples/personal-sync-plugin/", import.meta.url);
const PROBE_DIR = new URL("../examples/probe-plugin/", import.meta.url);
const FIXED_UUID = "11111111-2222-4333-8444-555555555555";

function loadPack(dir: URL, locale: string) {
  return JSON.parse(readFileSync(new URL(`locales/${locale}.json`, dir), "utf8"));
}

async function flush() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

function createSampleHostContext(manifest: PluginManifest, options?: {
  onBeforeEffect?: (count: number) => void | Promise<void>;
}) {
  const kv = new Map<string, string>();
  const fixed = new Map<string, { version_uuid: string; ordinal: number; json: unknown }>();
  let beforeEffectCalls = 0;
  let lastVersion: { version_uuid: string; ordinal: number } | undefined;
  const service = new ActionService(undefined, {
    beforeEffect: async () => {
      beforeEffectCalls += 1;
      await options?.onBeforeEffect?.(beforeEffectCalls);
    },
  });
  const storage = {
    get: (key: string) => kv.get(key) ?? null,
    set: (key: string, value: string) => { kv.set(key, value); },
    delete: (key: string) => kv.delete(key),
  };
  const fixedVersions = {
    fix: async ({ content }: { content: { json: unknown } }) => {
      const ordinal = fixed.size + 1;
      const version = { version_uuid: FIXED_UUID, ordinal };
      fixed.set(FIXED_UUID, { ...version, json: content.json });
      lastVersion = version;
      return { version, created: true };
    },
    get: (uuid: string) => fixed.get(uuid) ?? null,
    latest: () => new Map(lastVersion ? [["sample", lastVersion]] : []),
    readJson: async (uuid: string) => fixed.get(uuid)?.json ?? null,
  };
  const context = {
    actor_id: "person-1",
    project_id: "proj-1",
    install_id: manifest.plugin_uuid,
    provider_id: manifest.plugin_uuid,
    requireGrant: () => undefined,
    services: {
      storage,
      fixedVersions,
      actions: {
        discoverOne: async (ref: { capability_id: string; provider_id?: string }) => ({
          capability_id: ref.capability_id,
          provider: {
            kind: "plugin" as const,
            provider_id: manifest.plugin_uuid,
            plugin_id: manifest.plugin_uuid,
            plugin_install_id: manifest.plugin_uuid,
            title: manifest.name,
          },
          availability: { available: true as const },
        }),
        availability: () => ({ available: true as const }),
        invoke: () => { throw new Error("unexpected invoke"); },
      },
    },
  } as unknown as PluginStartContext;
  return {
    kv,
    service,
    context,
    getBeforeEffectCalls: () => beforeEffectCalls,
    caller: {
      actor_id: "person-1",
      project_id: "proj-1",
      audience: "user",
      principal: { kind: "human", entry: "workbench" },
      permissions: manifest.permissions?.map(entry => entry.permission) ?? [],
    } satisfies ActionCallContext,
  };
}

test("P1-84: plugin-sample manifest uses version_uuid, localizes all actions, and has English descriptions", () => {
  const manifest = parsePluginManifest(JSON.parse(readFileSync(new URL("manifest.json", SAMPLE_DIR), "utf8")));
  assertPluginLocales(manifest, path => readFileSync(new URL(path, SAMPLE_DIR), "utf8"));

  const bind = manifest.actions!.find(entry => entry.capability_id === "com.example.notes.attach.bind")!;
  const pinOneOf = (((bind.action.input_schema as Record<string, unknown>).properties as Record<string, Record<string, unknown>>)
    .material_ref.properties as Record<string, Record<string, unknown>>).pin.oneOf as Array<Record<string, unknown>>;
  assert.equal(pinOneOf.length, 3);
  for (const branch of pinOneOf.slice(1)) {
    const versionSchema = (branch.properties as Record<string, Record<string, unknown>>).version;
    assert.deepEqual(versionSchema.required, ["version_uuid"]);
    assert.equal("artifact_id" in (versionSchema.properties as Record<string, unknown>), false);
    assert.equal("version" in (versionSchema.properties as Record<string, unknown>), false);
  }
  for (const entry of manifest.actions!) {
    assert.equal(/[\u4e00-\u9fff]/u.test(entry.action.title), false, entry.capability_id);
    assert.equal(/[\u4e00-\u9fff]/u.test(entry.action.description), false, entry.capability_id);
    assert.ok(entry.action.title_text && "key" in entry.action.title_text && entry.action.title_text.key, `${entry.capability_id} missing title_text`);
    assert.ok(entry.action.description_text && "key" in entry.action.description_text && entry.action.description_text.key, `${entry.capability_id} missing description_text`);
  }
});

test("P1-84: ActionService accepts version_uuid and rejects retired artifact_id/version in attach.bind", async t => {
  const sample = (await import(new URL("index.mjs", SAMPLE_DIR).href)).default as PluginDefinition;
  const owner = pluginTextOwner(sample.manifest);
  t.after(installTextForTest({ locale: "en", packs: [loadPack(SAMPLE_DIR, "en")], owners: [owner] }));
  const host = createSampleHostContext(sample.manifest);
  const contribution = await sample.start(host.context);
  const dispose = host.service.registerProvider({
    provider: {
      kind: "plugin",
      provider_id: sample.manifest.plugin_uuid,
      plugin_id: sample.manifest.plugin_uuid,
      plugin_install_id: sample.manifest.plugin_uuid,
      title: sample.manifest.name,
    },
    definitions: sample.manifest.actions!,
    handlers: contribution.actions!,
  });
  try {
    const created = await host.service.invoke(host.caller, { capability_id: "com.example.notes.notes.create" }, {}) as { note: { id: string } };
    const doc = { kind: "page", id: "doc-1" };
    const target = { kind: "sample_note", id: created.note.id };
    const bound = await host.service.invoke(host.caller, { capability_id: "com.example.notes.attach.bind" }, {
      subject: doc,
      target,
      mode: "fixed",
      material_ref: { subject: doc, pin: { mode: "fixed", version: { version_uuid: FIXED_UUID } } },
    });
    assert.deepEqual(bound, { targets: [target] });
    await assert.rejects(
      host.service.invoke(host.caller, { capability_id: "com.example.notes.attach.bind" }, {
        subject: doc,
        target,
        mode: "fixed",
        material_ref: { subject: doc, pin: { mode: "fixed", version: { artifact_id: "legacy-1", version: 1 } } },
      }),
      { code: "actions.input_invalid" },
    );
  } finally {
    dispose();
  }
});

test("P1-84: plugin-sample publishResult fences storage.set with beforeEffect, localizes summary/review, and honors settings.read keys", async t => {
  const sample = (await import(new URL("index.mjs", SAMPLE_DIR).href)).default as PluginDefinition;
  const owner = pluginTextOwner(sample.manifest);
  const restoreEn = installTextForTest({ locale: "en", packs: [loadPack(SAMPLE_DIR, "en")], owners: [owner] });
  t.after(restoreEn);

  const abortedHost = createSampleHostContext(sample.manifest, {
    onBeforeEffect: count => {
      if (count === 2) throw Object.assign(new Error("Cancelled after fix"), { name: "AbortError" });
    },
  });
  const abortedContribution = await sample.start(abortedHost.context);
  const abortedDispose = abortedHost.service.registerProvider({
    provider: {
      kind: "plugin",
      provider_id: sample.manifest.plugin_uuid,
      plugin_id: sample.manifest.plugin_uuid,
      plugin_install_id: sample.manifest.plugin_uuid,
      title: sample.manifest.name,
    },
    definitions: sample.manifest.actions!,
    handlers: abortedContribution.actions!,
  });
  try {
    await assert.rejects(
      abortedHost.service.invoke(abortedHost.caller, { capability_id: "com.example.notes.results.publish" }, {}),
      { name: "AbortError" },
    );
    assert.equal(abortedHost.getBeforeEffectCalls(), 2, "beforeEffect runs again right before storage.set");
    assert.equal(abortedHost.kv.get("saved-result"), undefined, "cancelled publish must not update the count or version");
    const again = await abortedHost.service.invoke(abortedHost.caller, { capability_id: "com.example.notes.results.publish" }, {}) as { payload: { sequence: number } };
    assert.equal(again.payload.sequence, 1, "a rejected save neither consumes the number nor blocks the next save");
  } finally {
    abortedDispose();
  }

  const okHost = createSampleHostContext(sample.manifest);
  const okContribution = await sample.start(okHost.context);
  const okDispose = okHost.service.registerProvider({
    provider: {
      kind: "plugin",
      provider_id: sample.manifest.plugin_uuid,
      plugin_id: sample.manifest.plugin_uuid,
      plugin_install_id: sample.manifest.plugin_uuid,
      title: sample.manifest.name,
    },
    definitions: sample.manifest.actions!,
    handlers: okContribution.actions!,
  });
  try {
    await okHost.service.invoke(okHost.caller, { capability_id: "com.example.notes.notes.create" }, {});
    const publish = () => okHost.service.invoke(okHost.caller, { capability_id: "com.example.notes.results.publish" }, {}) as Promise<{ payload: { sequence: number } }>;
    const saved = await Promise.all([publish(), publish()]);
    assert.deepEqual(saved.map(result => result.payload.sequence).sort(), [1, 2]);
    const committed = JSON.parse(okHost.kv.get("saved-result")!);
    assert.deepEqual(committed, { count: 2, version_uuid: FIXED_UUID, title: loadPack(SAMPLE_DIR, "en").messages["notes.result.title"] });
    const reviewOne = await okHost.service.invoke(okHost.caller, { capability_id: "com.example.notes.notes.clear.review" }, { request_id: "r1" }) as { request: { summary: string } };
    const messages = loadPack(SAMPLE_DIR, "en").messages;
    const clearing = (count: number) => formatMessage(messages["notes.clear.summary"], textArgs({ count }), "en");
    assert.equal(reviewOne.request.summary, clearing(1));

    await okHost.service.invoke(okHost.caller, { capability_id: "com.example.notes.notes.create" }, {});
    const reviewTwo = await okHost.service.invoke(okHost.caller, { capability_id: "com.example.notes.notes.clear.review" }, { request_id: "r2" }) as { request: { summary: string } };
    assert.equal(reviewTwo.request.summary, clearing(2));
    assert.notEqual(reviewOne.request.summary, reviewTwo.request.summary);

    const summary = await okHost.service.invoke(okHost.caller, { capability_id: "com.example.notes.resume.summary" }, { focus: { kind: "sample_note", id: "note-2" } }) as {
      title: string; focus: { subject: { id: string }; status_label: string }; next: Array<{ subject: { id: string } }>;
    };
    assert.equal(summary.title, "Local Plugin Sample");
    assert.equal(summary.focus.subject.id, "note-1", "dead input.focus is ignored");
    assert.equal(summary.focus.status_label, messages["notes.status.unattached"]);
    assert.deepEqual(summary.next.map(item => item.subject.id), ["note-2"]);

    assert.deepEqual(await okHost.service.invoke(okHost.caller, { capability_id: "com.example.notes.settings.read" }, { keys: [] }), { values: [] });
    const greeting = await okHost.service.invoke(okHost.caller, { capability_id: "com.example.notes.settings.read" }, { keys: ["greeting"] }) as { values: Array<{ key: string }> };
    assert.deepEqual(greeting.values.map(entry => entry.key), ["greeting"]);
    await assert.rejects(
      okHost.service.invoke(okHost.caller, { capability_id: "com.example.notes.settings.read" }, { keys: ["unknown"] }),
      { code: "notes.setting_invalid" },
    );

    const bound = await okContribution.sources!["sample-results"]!({ source_id: "example", connection_id: null, credential_ref: null, has_account: false, config: {} });
    const control = { signal: new AbortController().signal, current() {}, async beforeEffect() {} };
    restoreEn();
    const noPage = installTextForTest({ locale: null, packs: [loadPack(SAMPLE_DIR, "en")], owners: [owner] });
    try {
      assert.equal((await bound.connector_driver.health(control)).ok, true);
      const poll = await bound.connector_driver.poll({ cursor: null }, control);
      assert.ok(poll.ok);
      assert.equal(poll.cursor_after, 2);
      assert.equal(poll.events[0]?.payload.title, committed.title);
    } finally { noPage(); }
  } finally {
    okDispose();
  }
});

test("P1-84: plugin-sample client isolates checklist processed keys per plugin and project and races invokeAction with signal", async t => {
  const { default: mount } = await import(new URL("client.mjs", SAMPLE_DIR).href);
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", SAMPLE_DIR), "utf8")) as PluginManifest;
  const owner = pluginTextOwner(manifest);
  t.after(installTextForTest({ locale: "en", packs: [loadPack(SAMPLE_DIR, "en")], owners: [owner] }));

  const store = new Map<string, string>();
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
  const prevReq = (globalThis as { molisWorkRequest?: unknown }).molisWorkRequest;
  t.after(() => {
    (globalThis as { document?: unknown }).document = prevDoc;
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
    (globalThis as { molisWorkRequest?: unknown }).molisWorkRequest = prevReq;
  });

  interface FakeElement {
    tagName: string;
    style: Record<string, string>;
    dataset: Record<string, string>;
    textContent: string;
    innerHTML: string;
    hidden: boolean;
    checked: boolean;
    type: string;
    name: string;
    value: string;
    children: FakeElement[];
    onchange: (() => void) | null;
    readonly childElementCount: number;
    setAttribute(name: string, value: string): void;
    hasAttribute(name: string): boolean;
    toggleAttribute(name: string, force?: boolean): boolean;
    append(...nodes: unknown[]): void;
    replaceChildren(...nodes: unknown[]): void;
    querySelector(selector: string): FakeElement | null;
    querySelectorAll(): FakeElement[];
  }
  function makeElement(tag: string): FakeElement {
    const attrs = new Map<string, string>();
    const children: FakeElement[] = [];
    const el: FakeElement = {
      tagName: tag.toUpperCase(),
      style: {},
      dataset: {} as Record<string, string>,
      textContent: "",
      innerHTML: "",
      hidden: false,
      checked: false,
      type: "",
      name: "",
      value: "",
      children,
      onchange: null as (() => void) | null,
      get childElementCount() { return children.length; },
      setAttribute(name: string, value: string) { attrs.set(name, value); },
      hasAttribute(name: string) { return attrs.has(name); },
      toggleAttribute(name: string, force?: boolean) {
        if (force === undefined) force = !attrs.has(name);
        if (force) attrs.set(name, ""); else attrs.delete(name);
        return force;
      },
      append(...nodes: unknown[]) {
        for (const node of nodes) if (node && typeof node === "object") children.push(node as FakeElement);
      },
      replaceChildren(...nodes: unknown[]) {
        children.length = 0;
        el.append(...nodes);
      },
      querySelector(selector: string) {
        if (selector === "[data-pending]") return filterEl;
        if (selector === "input:focus") return null;
        if (selector === "li:not([hidden])") return children.find(child => !child.hidden) ?? null;
        return null;
      },
      querySelectorAll() { return []; },
    };
    return el;
  }
  const filterEl = makeElement("input");
  (globalThis as { document?: unknown }).document = { createElement: (tag: string) => makeElement(tag) };
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  };
  (globalThis as { molisWorkRequest?: unknown }).molisWorkRequest = { show: () => undefined };

  async function mountChecklist(projectId: string, invokeAction: () => Promise<unknown>) {
    const root = makeElement("div");
    let startVisible!: (signal: AbortSignal) => (() => void) | void;
    let refreshHandler!: (event: { signal: AbortSignal }) => void | Promise<void>;
    const controller = new AbortController();
    mount({
      pluginId: manifest.plugin_uuid,
      projectId: () => projectId,
      placeKey: `side:${manifest.plugin_uuid}/checklist`,
      root,
      mount: { surface: "checklist" },
      scope: {
        alive: true,
        signal: controller.signal,
        own() {},
        assertCurrent(signal?: AbortSignal) {
          if (signal?.aborted || controller.signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
        },
        whenVisible(fn: typeof startVisible) { startVisible = fn; },
      },
      onRefresh(fn: typeof refreshHandler) { refreshHandler = fn; return () => undefined; },
      invokeAction,
    });
    startVisible(controller.signal);
    await flush();
    return { root, refreshHandler };
  }

  const pageA = await mountChecklist("proj-a", async () => ({ items: [{ id: "note-1", title: "Note A" }], next_cursor: null }));
  const inputA = pageA.root.children[0]!.children[0]!.children[0]!.children[0]!;
  inputA.checked = true;
  inputA.onchange?.();
  assert.equal(store.get(`processed:${manifest.plugin_uuid}:proj-a:note-1`), "1");

  const pageB = await mountChecklist("proj-b", async () => ({ items: [{ id: "note-1", title: "Note B" }], next_cursor: null }));
  const inputB = pageB.root.children[0]!.children[0]!.children[0]!.children[0]!;
  assert.equal(inputB.checked, false, "proj-b must not inherit proj-a's processed flag for the same note id");

  // Aborting a refresh signal stops waiting even while invokeAction remains unsettled.
  const hanging = Promise.withResolvers<unknown>();
  const pageC = await mountChecklist("proj-c", () => hanging.promise);
  const refreshAbort = new AbortController();
  const refreshDone = pageC.refreshHandler({ signal: refreshAbort.signal });
  refreshAbort.abort();
  await refreshDone;
  hanging.resolve({ items: [{ id: "stale", title: "Stale" }], next_cursor: null });
  await flush();
  assert.equal(pageC.root.children[0]!.children.length, 0, "aborted refresh must not overwrite list with stale reply");
});

test("P2-96: personal-sync-plugin is tri-lingual with English metadata and chunked canonical base64 validation", () => {
  const sample = createPersonalNotesSample();
  const manifest = parsePluginManifest(sample.definition.manifest);
  assertPluginLocales(manifest, path => readFileSync(new URL(path, SYNC_DIR), "utf8"));
  assert.equal(/[\u4e00-\u9fff]/u.test(JSON.stringify({ name: manifest.name, actions: manifest.actions, permissions: manifest.permissions, sync: manifest.sync })), false);

  const storage = new Map<string, string>();
  const context = {
    actor_id: "owner",
    project_id: null,
    install_id: manifest.plugin_uuid,
    provider_id: manifest.plugin_uuid,
    sync: { spaceId: "personal:owner", assertActive: () => undefined },
    requireGrant: () => undefined,
    services: {
      storage: {
        get: (key: string) => storage.get(key) ?? null,
        set: (key: string, value: string) => { storage.set(key, value); },
        delete: (key: string) => storage.delete(key),
        compareAndSet: (key: string, expected: string | null, next: string | null) => {
          const current = storage.get(key) ?? null;
          if (current !== expected) return false;
          if (next === null) storage.delete(key); else storage.set(key, next);
          return true;
        },
      },
    },
  } as unknown as PluginStartContext;

  return sample.definition.start(context).then(() => {
    const validLarge = Buffer.alloc(60_000, 0xab).toString("base64");
    assert.ok(validLarge.length > 65_536, "exercise multi-chunk base64 validation");
    sample.edit("large", { text: "ok", attachment: validLarge });
    assert.equal(sample.read().notes.large?.attachment?.length, validLarge.length);
    for (const bad of ["", "AQ=A", "AB==", "AA==AA==", "not!base64"]) {
      assert.throws(() => sample.edit("bad", { text: "x", attachment: bad }), { code: "sample_notes.invalid" }, JSON.stringify(bad));
    }
  });
});

test("P2-96: probe-plugin uses distinct locale keys, English methods, safe route validation, and catches initial side-view failure", async () => {
  const manifest = parsePluginManifest(probePlugin.manifest);
  assertPluginLocales(manifest, path => readFileSync(new URL(path, PROBE_DIR), "utf8"));
  for (const action of manifest.actions!) {
    const titleKey = action.action.title_text && "key" in action.action.title_text ? action.action.title_text.key : undefined;
    const descKey = action.action.description_text && "key" in action.action.description_text ? action.action.description_text.key : undefined;
    assert.notEqual(titleKey, descKey, action.capability_id);
  }
  for (const permission of manifest.permissions!) {
    assert.ok(permission.reason_text && "key" in permission.reason_text && permission.reason_text.key, permission.permission);
  }
  for (const method of probePlugin.methods!) {
    assert.equal(/[\u4e00-\u9fff]/u.test(JSON.stringify(method)), false, method.skill_id);
  }

  // POST /notes route rejects invalid non-object / non-string-title body without unsafe crash.
  const started = await probePlugin.start({
    actor_id: "person-1",
    project_id: "proj-1",
    install_id: manifest.plugin_uuid,
    provider_id: manifest.plugin_uuid,
    requireGrant: () => undefined,
    services: {
      database: { all: () => [], get: () => null, transaction: async (fn: (tx: unknown) => unknown) => fn({ run() {} }) },
      storage: { get: () => null, set() {}, delete: () => false },
      background: { keep() {} },
      events: { publish() {} },
      outputs: { select: () => ({ version_uuid: FIXED_UUID }) },
      fixedVersions: { fix: async () => ({ version: { version_uuid: FIXED_UUID, ordinal: 1 } }), readJson: async () => ({}) },
      notifications: { send: async () => ({ notification_id: "notice-1", outcome: "new" }), settle: async () => {} },
      due: { list: () => ({ items: [] }), register() {} },
      actions: { invoke: async () => { throw new Error("should not invoke action for invalid route body"); } },
    },
  } as unknown as PluginStartContext);
  const createRoute = started.routes!.find(route => route.route_id === "probe.notes.create")!;
  for (const body of [null, "bad", { title: 42 }]) {
    const reply = await createRoute.handle({ actor_id: "person-1", query: {}, body, execution: {} as ActionExecutionContext } as unknown as Parameters<typeof createRoute.handle>[0]);
    assert.equal(reply.status, 400);
    assert.equal((reply.body as { code?: string }).code, "actions.input_invalid");
  }

  // Initial side-view load() failure renders via molisWorkRequest.show with retry and zero unhandledRejection.
  const showCalls: Array<{ error: unknown; retry?: () => void }> = [];
  const makeNode = (tag: string) => {
    const el = {
      tagName: tag.toUpperCase(),
      textContent: "",
      className: "",
      hidden: false,
      ariaBusy: null as string | null,
      style: {},
      setAttribute() {},
      addEventListener() {},
      append() {},
      replaceChildren() {},
    };
    return el;
  };
  const readError = new ActionError("actions.unavailable", "Side load failed", { text_key: "common.error.unavailable" });
  const context = createContext({
    document: { createElement: (tag: string) => makeNode(tag) },
    t: Object.assign((key: string) => key, { text: (key: string) => key }),
    molisWorkRequest: { show: (_el: unknown, error: unknown, _fallback: unknown, steps?: { retry?: () => void }) => { showCalls.push({ error, retry: steps?.retry }); } },
  });
  const source = readFileSync(new URL("src/client.ts", PROBE_DIR), "utf8");
  const { code } = transformSync(source, { loader: "ts", format: "cjs", platform: "browser" });
  const showNotes = runInContext(`(() => { const module = { exports: {} };\n${code}\nreturn module.exports.default; })()`, context) as (host: unknown) => Promise<void>;

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    await showNotes({
      root: makeNode("div"),
      scope: { alive: true, signal: new AbortController().signal },
      pluginId: manifest.plugin_uuid,
      mount: { surface: "aside" },
      messages: { send() {} },
      view: { initial: { data: { notes: [] } }, readData: async () => ({ data: { notes: [] } }) },
      invokeAction: async () => { throw readError; },
    });
    await flush();
    assert.deepEqual(unhandled, []);
    assert.equal(showCalls.length, 1);
    assert.equal(showCalls[0]!.error, readError);
    assert.equal(typeof showCalls[0]!.retry, "function");
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});
