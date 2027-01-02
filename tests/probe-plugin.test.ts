// RAC-579 / RAC-792. Run one notes plugin through both distribution paths and compare what the Host exposes.
import assert from "node:assert/strict";
import { appendFileSync, cpSync, writeFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ATTENTION_ENTRIES_TABLE } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { serviceCalls } from "../examples/probe-plugin/src/service.js";
import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { probeActions } from "../examples/probe-plugin/src/actions.js";
import probe from "../examples/probe-plugin/src/index.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { build, buildProbe, prepareProbe, PROBE, root, run } from "./fixtures/probe-repository.js";

type Walk = Record<string, unknown>;
function phase(repository: string, mode: "shipped" | "installed" | "personal", scratch: string, restart?: Walk): Walk {
  const home = path.join(scratch, mode);
  if (!restart) mkdirSync(home);
  const stdout = run(repository, process.execPath, ["--disable-warning=ExperimentalWarning", "tests/fixtures/probe-lifecycle.mjs",
    mode, scratch, ...(restart ? [JSON.stringify(restart)] : [])], home);
  return JSON.parse(stdout.trim().split("\n").at(-1)!);
}

const id = "5e20f0a3-18e4-472d-bdea-d804c0e6c437";
const service = { owner: id, cursor: { source: "notebook", account: true, connection: null, credential: null }, title: "notes",
  document: "/document", mail: "/mail?days=7", page: "Note/more" };
const kept = ["kept probe note"];
const page = "/projects/:project/plugins/" + id;
const unavailable = (reason: string) => ({ code: "plugin.export_unavailable", reason });

// Equality alone cannot tell us if both paths lost the same behaviour.
function checkLifecycle(walk: Walk, manifest: PluginManifest) {
  const installation = { state: "running", stored: ["installed"], listed: ["running"], execution: "sandbox", error: null, digest: true };
  const methods = ["probe-notes"];
  const discovered = manifest.actions!.map(({ capability_id, action }) => [capability_id, action.audiences]).sort();
  const actions = ["probe.account.read", "probe.files.entries", "probe.notes.create", "probe.notes.list", "probe.notes.preview", "probe.notes.remove",
    "probe.notes.share", "probe.search.entries", "probe.settings.read", "probe.settings.write"];
  const expected = {
    enabled: 200, accountRead: { first: { title: "/first" }, second: { title: "/second" } }, service, serviceAgain: service, installation, discovered, stage: "/projects/:project/?openSurface=" + id, views: ["navigator", "stage", "side"],
    side: ["/projects/:project/side/" + id + "/aside", 200], label: "探针笔记",
    style: ["/assets/molis-work-plugin-base.css", 200], query: true,
    // One page path (129-6 ④a): the page, its script and its stylesheet from the package the installation runs, at keyed addresses.
    frame: [page + "?frame=workbench&installation=project", 200, 200], client: [page + "/client.mjs?v=digest&k=key", 200],
    sheet: [page + "/client.css?v=digest&k=key", 200],
    locales: { zh: "探针笔记", en: "Probe notes", ja: "テスト用ノート" },
    settings_listed: { personal: false, project: true, page: 200 },
    settings: [{ source: "provider_default", value: "Notes" }, { source: "personal", value: "Mine" },
      { source: "project", value: "Team" }, { source: "personal", value: "Mine" }],
    create_route: { status: 200, title: "first probe note" }, list_route: ["first probe note"],
    undo: { result: { ok: true }, left: [] }, kept: 200, action: kept, search: { title: kept[0], surface: id },
    deep_link: "/projects/:project/?openPlugin=" + id + "&openItem=:note",
    files: { plugin_id: id, titles: ["kept probe note.txt"] }, event: true, received: true,
    type: "探针笔记", preview: kept[0], notification: true, due: true, methods, prompts: [["read-notes", "enabled"]],
    restart: { notes: kept, same_note: true, methods, actions }, upgrade: { same: true, changed: true, installation },
    disable: 200, disabled: { route: 403, code: "actions.plugin_disabled", actions: [], methods: [], state: "installed", type: null },
    display_off: Object.fromEntries(["zh", "en", "ja"].map(locale => {
      const { messages } = JSON.parse(readFileSync(path.join(root, "examples/probe-plugin/locales", locale + ".json"), "utf8"));
      return [locale, { title: messages["probe.artifact.note"], plugin: messages["probe.name"] }];
    })),
    reenable: 200, reenabled: { notes: kept, state: "running" },
    readOnly: { route: 200, notes: kept, write: 403, code: "plugin.grant_denied" },
    writable: { route: 200, notes: [...kept, "allowed again"] },
    revoked: { start: "plugin.grant_denied", route: 503, actions: [] }, restored: 200,
    before: { route: 403, code: "actions.plugin_disabled", actions: [], methods }, export_enabled: unavailable("not_content_package"), uninstall_offered: true,
    reinstalled: { status: 200, notes: kept, state: "running" }, export: unavailable("not_content_package"),
    uninstalled: { state: "uninstalled", route: 404, code: "actions.missing", actions: [], methods: [] },
  };
  for (const [step, value] of Object.entries(expected)) assert.deepEqual(walk[step], value, step);
  assert.partialDeepStrictEqual(walk.provider, { kind: "plugin", provider_id: id, plugin_id: id, plugin_install_id: id });
  assert.partialDeepStrictEqual(walk.wiring, [{ port: "received", state: "selected", source: { source_plugin_id: id, source_port: "shared" } }]);
  assert.partialDeepStrictEqual(walk.sync, [["notes", true]]);
}

test("RAC-579 RAC-792 the same notes plugin shipped and installed through the resident Host", { timeout: 600_000 }, () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "probe-plugin-"));
  try {
    const { repository, initial } = prepareProbe(scratch);
    const first = phase(repository, "shipped", scratch);

    appendFileSync(path.join(repository, PROBE, "src/manifest.ts"), '\nprobeManifest.name += " (rebuilt)";\n');
    build(repository, PROBE);
    buildProbe(repository, path.join(scratch, "updated.json"));
    const shipped = phase(repository, "shipped", scratch, first);
    const packaged = phase(root, "installed", scratch);
    const installed = phase(root, "installed", scratch, packaged);
    assert.deepEqual(shipped, installed);
    checkLifecycle(shipped, JSON.parse(readFileSync(initial, "utf8")).payload.manifest);

    // A personal-scope probe has no project-only notebook, views or ports. Build the same service with just one action.
    cpSync(path.join(root, "examples/probe-plugin/src/personal.ts"), path.join(repository, PROBE, "src/plugin.ts"));
    writeFileSync(path.join(repository, PROBE, "src/registration.ts"), `
      import { createProbePlugin } from "./plugin.js";
      export const registration = { manifest: createProbePlugin().manifest, create: createProbePlugin,
        package_name: "@molis-ai/molis-work-plugin-probe", factory_export: "createProbePlugin" };
      export const workbench = { contributions: [] };
    `);
    build(repository, PROBE);
    run(repository, process.execPath, ["scripts/build-builtin-plugins.mjs"]);
    const ready = { ready: true };
    assert.deepEqual(phase(repository, "personal", scratch), {
      global: service, personal: ready, project: ready, source: service, off: null, still: ready, sync: service,
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("probe: undo during a share leaves no reminder, selection or notification for the missing note", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(probe.manifest.databases!.partition!.schema);
  const database = {
    get: (sql: string, args: SQLInputValue[]) => db.prepare(sql).get(...args),
    run: (sql: string, args: SQLInputValue[]) => db.prepare(sql).run(...args),
    async transaction<T>(write: (tx: unknown) => T) {
      db.exec("BEGIN");
      try { const result = write(this); db.exec("COMMIT"); return result; }
      catch (error) { db.exec("ROLLBACK"); throw error; }
    },
  };
  const pinning = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const due = new Set<string>(), settled: string[] = [], emitted: string[] = [];
  const version_uuid = crypto.randomUUID();
  const running = await probe.start({
    actor_id: "owner", project_id: "p", install_id: id, provider_id: id, requireGrant() {},
    services: {
      database, background: { keep() {} }, storage: { get: () => null }, events: { publish() {} },
      fixedVersions: { async fix() { pinning.resolve(); await finish.promise; return { version: { version_uuid } }; } },
      outputs: { select() { emitted.push("selection"); return { version_uuid }; } },
      notifications: {
        async send() { emitted.push("notification"); return { outcome: "new" }; },
        async settle({ id }: { id: string }) { settled.push(id); },
      },
      due: { register: ({ entry_key }: { entry_key: string }) => due.add(entry_key), cancel: (key: string) => due.delete(key) },
    },
  } as unknown as PluginStartContext);
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: "owner", project_id: "p", principal: { kind: "human", entry: "workbench" }, audience: "user",
      permissions: probe.manifest.permissions!.map(permission => permission.permission) },
    plugins: [{ id, actions: probe.manifest.actions!.map(action => ({ ...action, availability: { available: true },
      provider: { kind: "plugin", provider_id: id, title: probe.manifest.name } })),
      invoke: (ref, input, caller) => running.actions!.find(a => a.capability_id === ref.capability_id)!.handle(caller as ActionExecutionContext, input) }],
  });
  const created = await boundActions.invoke(probeActions.create, { title: "Draft" });
  const note = { id: created.note.id };
  const sharing = boundActions.invoke(probeActions.share, note);
  await Promise.race([pinning.promise, sharing.then(() => assert.fail("share finished before fixing its version"))]);
  try {
    await boundActions.invoke(probeActions.remove, { ...note, creation_token: created.creation_token });
  } finally { finish.resolve(); }
  await assert.rejects(sharing, { code: "actions.not_found" });
  assert.deepEqual(emitted, []);
  assert.deepEqual(settled, [note.id]);
  assert.equal(due.size, 0);
  assert.equal(db.prepare("SELECT 1 FROM " + ATTENTION_ENTRIES_TABLE).get(), undefined);
});

test("probe imports keep the original title and never file service errors as notes or mail", async () => {
  const { documents, recent_mail } = serviceCalls(probe.manifest);
  const url = "https://probe.example.org/note", title = "1.  予算__见积", content = "Two  spaces\nline two";
  const reply = (status: number, body: string): ConnectorCallControl => ({
    signal: new AbortController().signal, current() {}, async beforeEffect() {},
    account: { async request() { return { status, body, authenticated: true, headers: {} }; }, async describe() { return { bound: true }; } },
  });
  const read = (control: ConnectorCallControl) => documents!["probe-document"]!.read({ url }, control);
  const mail = (control: ConnectorCallControl) => recent_mail!["probe-mail"]!.read({ days: 7 }, control);
  for (const operation of [read, mail]) {
    for (const [status, code] of [[401, "probe.needs_auth"], [403, "probe.denied"], [429, "probe.rate_limited"], [503, "probe.provider"]] as const) {
      await assert.rejects(operation(reply(status, "error page")), { code });
    }
  }
  await assert.rejects(read(reply(200, "bad response")), { code: "probe.provider" });
  const result = await read(reply(200, JSON.stringify({ title, content })));
  assert.deepEqual([result.title, result.content, result.source_url], [title, content, url]);
});
