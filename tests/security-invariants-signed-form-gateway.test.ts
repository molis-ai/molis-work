// @requires-platform darwin
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { pluginInstallActions, pluginInstallRecords } from "@molis-ai/molis-work-app-local-host";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { SqlitePluginPrivateStorage } from "@molis-ai/molis-work-plugin-runtime";
import { deferred, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { person, ref } from "./fixtures/home-sandbox.js";
import { PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID, newPublisher, signedPackage } from "./fixtures/code-package.js";

const mac = { skip: process.platform !== "darwin", timeout: 90_000 };
const holdAction = { capability_id: "fixture.signed_form_wait", version: 1 };
const unconsumed = { capability_id: "fixture.signed_form_unconsumed", version: 1 };
const add = { capability_id: PACKAGE_ACTIONS.add, version: 1 }, list = { capability_id: PACKAGE_ACTIONS.list, version: 1 };

/** The fixture's notes, whose `add` first calls a dependency the test holds, so a refusal can land between the call and its write. */
const HOLDING_CODE = `const LIST = ${JSON.stringify(PACKAGE_ACTIONS.list)}, ADD = ${JSON.stringify(PACKAGE_ACTIONS.add)};
export default {
  start(context) {
    const { storage, actions } = context.services;
    const read = () => JSON.parse(storage.get("notes") ?? "[]");
    return { kind: "app", views: [{ descriptor: { contribution_id: ${JSON.stringify(PACKAGE_PLUGIN_ID + ".notes")}, kind: "embedded", label: "Notes",
      surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }], slots: [] }, render: () => "<section>Notes</section>" }], actions: [
      { capability_id: LIST, version: 1, handle: () => read() },
      { capability_id: ADD, version: 1, handle: async (_caller, input) => {
        if (input.text === "unconsumed") await actions.invoke(${JSON.stringify(unconsumed)}, null);
        await actions.invoke(${JSON.stringify(holdAction)}, null);
        const notes = read();
        notes.push({ id: String(notes.length + 1), text: input.text });
        storage.set("notes", JSON.stringify(notes));
        return true;
      } },
    ] };
  },
};\n`;

// Batch 109-3: a signed package is installed in a partition and runs there (a Manifest asking for the Home is refused at the preview, S-84),
// so the page is always a project installation's. X-2a: the page calls the code package's own Manifest actions through the page gateway.
async function signedPage(t: TestContext) {
  const f = await serveHomeRuntime(t), project = await f.project("Original signed page"), other = await f.project("Other project");
  const prefix = "/projects/" + project.project_id;
  const endpoint = "/api/host/plugin-page-actions", rawPath = "/api/plugins/" + PACKAGE_PLUGIN_ID + "/call";
  let hold: { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> } | undefined;
  let unconsumedCalls = 0;
  const registerWait = (target: "project" | "home", provider_id: string) => {
    const owner = target === "project" ? project.reference : undefined;
    const action = { title: "Wait before save", description: "Hold the real plugin action before its storage effect", scope: target,
      kind: "query" as const, effect: "read" as const, execution: { cost: "none" as const }, audiences: ["plugin" as const],
      permissions: [], subject_kinds: [], input_schema: { type: "null" }, output_schema: { type: "null" } };
    return f.host.actionRegistry(owner).registerProvider({
      provider: { provider_id, title: "Wait before save", kind: "system", project_id: owner?.project_id },
      definitions: [holdAction, unconsumed].map(reference => ({ ...reference, operation: "query" as const, action })),
      handlers: [{ ...holdAction, async handle() {
        const waiting = hold;
        if (waiting) { waiting.entered.resolve(); await waiting.release.promise; }
        return null;
      } }, { ...unconsumed, handle() { unconsumedCalls++; return null; } }],
    });
  };
  const provider = "system.signed_form_wait";
  let withdraw = registerWait("project", provider);
  t.after(() => withdraw());
  const bundle = signedPackage(newPublisher(), (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = HOLDING_CODE;
    // Its page is its stage: the Manifest declares the stage view the code draws.
    return { ...manifest, capabilities: { ...manifest.capabilities },
      ui: { ...manifest.ui, contributions: [`${manifest.plugin_uuid}.notes`], views: [{ view_id: "notes", slot: "stage", title: "Notes" }] } as typeof manifest.ui };
  });
  const client = f.host.actionClient(project.reference), caller = person(project.project_id);
  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string; runtime_scope: string };
  assert.equal(preview.runtime_scope, "project");
  const installed = await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  assert.ok(installed);
  const { records, storage } = await f.host.withProject(project.reference, runtime => ({
    records: pluginInstallRecords(runtime.store.db), storage: new SqlitePluginPrivateStorage(runtime.store.db),
  }));
  const installation = () => records.list().find(item => item.plugin_id === PACKAGE_PLUGIN_ID);
  const record = installation();
  assert.ok(record?.install_id);
  // Install means grant: the one consent above granted every declared permission.
  assert.ok(record.grants.includes("storage:private"));
  assert.equal(record.state, "running");
  const open = async (at = prefix) => {
    const response = await f.request(at + "/plugins/" + PACKAGE_PLUGIN_ID + "?frame=workbench");
    const html = await response.text();
    assert.equal(response.status, 200, html.slice(0, 200));
    const pageId = /"page_id":"([^"]+)"/u.exec(html)?.[1];
    assert.ok(pageId, "the ordinary third-party id opened its own installed frame");
    return { "x-molis-plugin-page": pageId };
  };
  const post = (path: string, body: unknown, headers?: Record<string, string>) => f.request(path, { method: "POST", body, headers });
  const submission = (text: string) => ({ reference: add, input: { text } });
  const read = async (headers: Record<string, string>, at = prefix) => {
    const answer = await post(at + endpoint, { reference: list, input: {} }, headers);
    assert.equal(answer.status, 200, await answer.clone().text());
    return answer.json();
  };
  return { ...f, project, other, prefix, endpoint, rawPath, open, post, submission, read, records, record, client, caller,
    storedValues: () => storage.snapshotInstallationData(record.install_id),
    unconsumedCalls: () => unconsumedCalls,
    replaceWait(target: "project" | "home", newProvider = provider) {
      withdraw();
      withdraw = registerWait(target, newProvider);
      return async () => {
        withdraw();
        withdraw = registerWait("project", provider);
        await f.host.withProject(project.reference, () => undefined);
      };
    },
    async atWrite(pending: () => Promise<Response>, refuse: () => void | Promise<void>) {
      const gate = { entered: deferred(), release: deferred() }; hold = gate;
      const response = pending();
      try {
        await Promise.race([gate.entered.promise, response.then(async early => assert.fail("the call finished before the plugin's held dependency: " + await early.clone().text()))]);
        await refuse();
      } finally { hold = undefined; gate.release.resolve(); }
      return response;
    },
  };
}

async function refusal(response: Response, status: number, code: string) {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  assert.equal(body.code, code);
}

test("S-47 SCS-11 QEA-138 an installed plugin page calls its own action through the page gateway and refuses raw routes and forged identities", mac, async t => {
  const f = await signedPage(t), page = await f.open();
  const post = (path: string, body: unknown, headers = page) => f.post(f.prefix + path, body, headers);
  assert.deepEqual(await f.read(page), [], "opening the installed page does not write");
  await refusal(await post(f.rawPath, { operation: "notes.add", input: { text: "raw" } }), 403, "actions.forbidden");
  await refusal(await f.post(f.prefix + f.endpoint, f.submission("without page")), 403, "actions.forbidden");
  const forgedProof = await post(f.endpoint, f.submission("forged browser proof"), { ...page, "x-molis-work-page-session": "forged" });
  assert.equal(forgedProof.status, 403, await forgedProof.text());
  await refusal(await post(f.endpoint, { ...f.submission("forged"), provider_id: "plugin:other", project_id: f.other.project_id, install_id: f.record.install_id }), 400, "actions.input_invalid");
  await refusal(await post(f.endpoint, { reference: { ...add, provider_id: "plugin:other" }, input: { text: "other provider" } }), 403, "actions.forbidden");
  await refusal(await f.post("/projects/" + f.other.project_id + f.endpoint, f.submission("other project"), page), 403, "actions.forbidden");
  assert.deepEqual(await f.read(page), [], "raw, forged and cross-project requests write nothing");
  const closed = await f.request(f.prefix + "/api/host/plugin-pages/" + page["x-molis-plugin-page"], { method: "DELETE" });
  assert.equal(closed.status, 200);
  await refusal(await post(f.endpoint, f.submission("closed")), 403, "actions.forbidden");

  const fresh = await f.open();
  assert.deepEqual(await f.read(fresh), [], "closing without submitting writes nothing");
  // PW-4: what the page's plugin reaches is the Host's permission service's to answer for that plugin, not a Manifest list (decision 70 removed
  // `capabilities.consumes`). The person denies it this one action in this project: refused before the handler, though it is in the same catalog.
  await f.host.permissions!.service.recordGrant({ principal: { kind: "human", entry: "workbench" }, project_id: f.project.project_id },
    { scope: { kind: "partition", partitionId: f.project.project_id }, subjectKey: `plugin:${PACKAGE_PLUGIN_ID}`, capability: capability.action(unconsumed.capability_id),
      origin: "explicit_grant", effect: "deny" });
  const denied = await post(f.endpoint, f.submission("unconsumed"), fresh);
  assert.equal(denied.ok, false, await denied.text());
  assert.equal(f.unconsumedCalls(), 0, "PW-4 an action the person denied this plugin is not reached, though it is in the same catalog");
  assert.deepEqual(await f.read(fresh), [], "the refused dependency writes no notes");
  const saved = await post(f.endpoint, f.submission("once"), fresh);
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.equal(await saved.json(), true);
  const rows = [{ id: "1", text: "once" }];
  assert.deepEqual(await f.read(fresh), rows, "one submit writes one row");
  assert.deepEqual(f.storedValues().map(row => [row.item_key, row.item_value]), [["notes", JSON.stringify(rows)]],
    "the installation snapshot sees the real plugin write");
  const caller = { ...f.caller, permissions: ["storage:private"] };
  assert.equal(await f.client.invoke(caller, add, { text: "directory" }), true, "the action's own catalog entry accepts what the raw path refused");
  assert.deepEqual(await f.read(fresh), [...rows, { id: "2", text: "directory" }]);
});

test("S-47 SCS-11 QEA-138 an installed plugin page refuses same-version digest replacement and late writes", mac, async t => {
  const f = await signedPage(t), page = await f.open();
  const replaced = { ...f.record, manifest_digest: "0".repeat(64) };
  assert.notEqual(replaced.manifest_digest, f.record.manifest_digest);
  const call = (text: string) => f.post(f.prefix + f.endpoint, f.submission(text), page);
  // Inject the changed digest through the owning repository. Keep the original live activation and version
  // so an install-id or version-only check cannot explain the page refusal.
  f.records.save(replaced);
  try { await refusal(await call("stale before submit"), 403, "actions.forbidden"); }
  finally { f.records.save(f.record); }
  try {
    const late = await f.atWrite(() => call("stale before write"), () => f.records.save(replaced));
    assert.equal(late.ok, false, await late.text());
  } finally { f.records.save(f.record); }
  const fresh = await f.open();
  assert.deepEqual(await f.read(fresh), [], "neither the stale submit nor the already-running plugin writes");
  const beforeReplacement = f.storedValues();
  for (const [target, provider, changed] of [
    ["project", "system.signed_form_replacement", "provider"],
    ["home", undefined, "scope"],
  ] as const) {
    let restoreProvider: (() => Promise<void>) | undefined;
    try {
      const response = await f.atWrite(() => call("late after " + changed + " change"), () => { restoreProvider = f.replaceWait(target, provider); });
      assert.equal(response.ok, false, await response.text());
    } finally { await restoreProvider?.(); }
    assert.deepEqual(f.storedValues(), beforeReplacement, "a different " + changed + " cannot finish the original write");
    assert.deepEqual(await f.read(fresh), [], "the original page can read after the restored provider is published");
  }
  try {
    const revoked = await f.atWrite(() => call("late after private storage withdrawal"), () => {
      f.records.save({ ...f.record, grants: f.record.grants.filter(grant => grant !== "storage:private") });
    });
    assert.equal(revoked.ok, false, await revoked.text());
  } finally { f.records.save(f.record); }
  assert.deepEqual(await f.read(fresh), [], "withdrawing the storage grant leaves no note");
  const late = await f.atWrite(() => f.post(f.prefix + f.endpoint, f.submission("late after close"), fresh), async () => {
    const closed = await f.request(f.prefix + "/api/host/plugin-pages/" + fresh["x-molis-plugin-page"], { method: "DELETE" });
    assert.equal(closed.status, 200);
  });
  assert.equal(late.ok, false, await late.text());
  assert.deepEqual(await f.read(await f.open()), [], "a page closed during its command leaves no storage effect");
});
