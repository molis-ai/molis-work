// @requires-platform darwin
// All three cases install and run an external package with the real Seatbelt-confined ExtensionHost.
// The macOS security shards collect this file. security-invariants-plugin-install checks refusal off macOS.
import { createPackageProject, openTestHome } from "./fixtures/test-home.js";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { pluginInstallActions } from "@molis-ai/molis-work-app-local-host";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { pluginSubjectKey } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { capability, permissionScopeKey } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { newPublisher, PACKAGE_PLUGIN_ID, signedPackage, withActionNamespace } from "./fixtures/code-package.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { person, ref } from "./fixtures/home-sandbox.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

test("PERM-T07 copies lasting grants only when the person selects the verified predecessor in the install preview", { timeout: 180_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("Plugin replacement");
  const outside = await f.project("Other plugin space");
  const settingsPath = (id: string) => `/projects/${id}/settings/plugins`;
  const trustPath = `/projects/${project.project_id}/api/plugin-trust`;
  const profile = join(f.home, "supersedes-browser");
  await mkdir(profile);
  const browser = await ChromeHarness.start(profile, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.command("Page.enable");
  await page.command("Runtime.enable");
  const navigate = async (id: string) => {
    await Promise.all([browser.event("Page.domContentEventFired"), page.command("Page.navigate", { url: f.origin + settingsPath(id) })]);
    await page.wait(`document.querySelector('[data-plugin-trust-settings]')?.dataset.project === ${JSON.stringify(id)} && document.querySelector('[data-plugin-trust-settings]')?.dataset.pluginTrustBound === "1"`, {describe:"JSON.stringify([location.pathname,document.body.innerText.slice(0,200), document.querySelector('[data-plugin-trust-settings]')?.dataset.pluginTrustBound])"});
  };
  await navigate(project.project_id);

  const publisher = newPublisher();
  const packageOf = (name: string, pluginId: string, namespace: string, predecessor?: string, signer = publisher) =>
    signedPackage(signer, (files, manifest) => {
      withActionNamespace(files, manifest, namespace);
      if (predecessor) manifest.supersedes = predecessor;
    }, { pluginId, name });
  const initial = packageOf("Installed predecessor", PACKAGE_PLUGIN_ID, "fixture.predecessor");
  const unchecked = packageOf("Installed without permission copy", testPluginUuid("supersedes-default-off"), "fixture.skip", PACKAGE_PLUGIN_ID);
  const confirmed = packageOf("Installed with permission copy", testPluginUuid("supersedes-confirmed"), "fixture.confirm", PACKAGE_PLUGIN_ID);
  const rejected = packageOf("Membership write refused", testPluginUuid("supersedes-membership-refused"), "fixture.refused", PACKAGE_PLUGIN_ID);
  const copyRefused = packageOf("Permission copy write refused", testPluginUuid("supersedes-copy-refused"), "fixture.copy-refused", PACKAGE_PLUGIN_ID);
  const stale = packageOf("Predecessor removed after preview", testPluginUuid("supersedes-stale"), "fixture.stale", PACKAGE_PLUGIN_ID);
  const claimed = packageOf("Unrelated publisher", testPluginUuid("supersedes-forged"), "fixture.claim", PACKAGE_PLUGIN_ID, newPublisher());
  const select = async (bundle: PluginPackageBundle) => {
    const file = join(profile, bundle.payload.manifest.plugin_uuid + ".json");
    await writeFile(file, JSON.stringify(bundle));
    const doc = await page.command<{ root: { nodeId: number } }>("DOM.getDocument");
    const input = await page.command<{ nodeId: number }>("DOM.querySelector", { nodeId: doc.root.nodeId, selector: "[data-plugin-trust-pick]" });
    await page.command("DOM.setFileInputFiles", { nodeId: input.nodeId, files: [file] });
    await page.wait("document.querySelector('[data-plugin-trust-preview]')?.hidden === false", { describe: "document.querySelector('[data-plugin-trust-error]')?.innerText" });
  };
  const install = async (bundle: PluginPackageBundle) => {
    await page.click("[data-plugin-trust-preview] .mw-btn--primary");
    await page.wait(`document.querySelector('[data-plugin-trust-list]')?.innerText.includes(${JSON.stringify(bundle.payload.manifest.name)})`,
      { describe: "document.querySelector('[data-plugin-trust-error]')?.innerText" });
    await page.wait("document.querySelector('[data-plugin-trust-preview]')?.hidden === true");
  };
  const cancel = async () => {
    await page.click("[data-plugin-trust-preview] .mw-btn--secondary");
    await page.wait("document.querySelector('[data-plugin-trust-preview]')?.hidden === true");
  };
  const checkbox = "[data-copy-predecessor-grants]";
  const checkState = () => page.evaluate<boolean | null>(`document.querySelector('${checkbox}')?.checked ?? null`);

  await select(initial);
  assert.equal(await checkState(), null);
  await install(initial);

  const service = f.host.permissions!.service;
  const me = person(project.project_id);
  const scope = { kind: "partition", partitionId: project.project_id } as const;
  const otherScope = { kind: "partition", partitionId: outside.project_id } as const;
  const homeScope = { kind: "home" } as const;
  const source = pluginSubjectKey(PACKAGE_PLUGIN_ID);
  const targetOf = (bundle: PluginPackageBundle) => pluginSubjectKey(bundle.payload.manifest.plugin_uuid);
  const editable = capability.action("fixture.grant.edit");
  const denied = capability.action("fixture.grant.denied");
  const expired = capability.action("fixture.grant.once");
  const outsideCapability = capability.action("fixture.grant.outside");
  const provenance = { origin: "explicit_grant", source: "approval_card" } as const;
  await service.recordGrant(me, { ...provenance, scope, subjectKey: source, capability: editable });
  await service.recordGrant(me, { ...provenance, scope, subjectKey: source, capability: denied });
  await service.recordGrant(me, { ...provenance, scope, subjectKey: source, capability: expired, lifespan: "once", call_id: "predecessor-once" });
  await service.recordGrant(me, { ...provenance, scope: otherScope, subjectKey: source, capability: outsideCapability });
  await service.recordGrant(me, { ...provenance, scope: homeScope, subjectKey: source, capability: outsideCapability });
  const existingDeny = await service.recordGrant(me, { ...provenance, scope, subjectKey: targetOf(confirmed), capability: denied, effect: "deny" });
  const grants = async (bundle: PluginPackageBundle) => (await service.listGrants({ subjectKey: targetOf(bundle) })).items;

  await select(unchecked);
  assert.equal(await checkState(), false);
  assert.match(await page.evaluate<string>(`document.querySelector('${checkbox}').closest('label').textContent`), /Installed predecessor/);
  await install(unchecked);
  assert.deepEqual(await grants(unchecked), []);

  await select(confirmed);
  await page.click(checkbox);
  assert.equal(await checkState(), true);
  await cancel();
  assert.deepEqual((await grants(confirmed)).map(row => row.grantId), [existingDeny.grantId]);

  const held = await f.web.post<{ preview_id: string }>(trustPath + "/install/preview", { bundle: confirmed });
  const attemptedCopy = { preview_id: held.preview_id, consent: true, copy_predecessor_grants: true };
  const native = await f.request(trustPath + "/install/confirm", { method: "POST", body: attemptedCopy });
  assert.equal(native.status, 403);
  // Even a direct local action with copied provenance cannot acquire the settings entry's credential.
  await assert.rejects(f.host.actionClient(project.reference).invoke({
    ...me, user_action: { source: "web", conversation_ref: "web:package-install", message_ref: "web:request:forged" },
  }, ref(pluginInstallActions.confirm), attemptedCopy), { code: "actions.forbidden" });

  await select(claimed);
  assert.equal(await checkState(), null, "a different publisher cannot claim the installed predecessor");
  await cancel();

  await navigate(outside.project_id);
  await select(confirmed);
  assert.equal(await checkState(), null, "a predecessor installed in another space cannot supply a copy");
  await cancel();

  await navigate(project.project_id);
  await select(confirmed);
  assert.equal(await checkState(), false);
  await page.click(checkbox);
  await install(confirmed);
  const copied = await grants(confirmed);
  assert.deepEqual(copied.map(row => [permissionScopeKey(row.scope), row.capability, row.effect]).sort(), [
    [`partition:${project.project_id}`, denied, "deny"],
    [`partition:${project.project_id}`, editable, "allow"],
  ]);
  assert.equal(copied.find(row => row.effect === "deny")?.grantId, existingDeny.grantId);
  assert.equal((await grants(initial)).length, 4, "the predecessor keeps both of its project grants and the grants in other scopes");

  await select(rejected);
  await page.click(checkbox);
  const rejectTarget = rejected.payload.manifest.plugin_uuid;
  const db = new DatabaseSync(join(f.home, "projects", "catalog.db"));
  try {
    db.exec(`CREATE TRIGGER refuse_successor_membership BEFORE INSERT ON partition_plugins WHEN NEW.plugin_id = '${rejectTarget}'
      BEGIN SELECT RAISE(ABORT, 'fixture refused successor membership'); END`);
    await page.click("[data-plugin-trust-preview] .mw-btn--primary");
    await page.wait("document.querySelector('[data-plugin-trust-error]')?.hidden === false");
    assert.equal(db.prepare("SELECT 1 FROM partition_plugins WHERE partition_id = ? AND plugin_id = ?").get(project.project_id, rejectTarget), undefined);
    assert.deepEqual(await grants(rejected), [], "a denied membership write cannot leave reusable successor permissions");
  } finally {
    db.exec("DROP TRIGGER IF EXISTS refuse_successor_membership");
    db.close();
  }

  const untranslated = "workbench.package-install-card.predecessor-grants-not-copied";
  const copy = service.copyGrantsFromNow.bind(service);
  const failCopy = t.mock.method(service, "copyGrantsFromNow", (...args: Parameters<typeof copy>) => {
    if (args[2] === copyRefused.payload.manifest.plugin_uuid) throw new Error("fixture refused successor permission copy");
    return copy(...args);
  });
  try {
    await select(copyRefused);
    await page.click(checkbox);
    await page.click("[data-plugin-trust-preview] .mw-btn--primary");
    await page.wait(`[...document.querySelectorAll('[data-settings-toast], [data-toast]')].some(box =>
      box.textContent.includes(globalThis.t.text(${JSON.stringify(untranslated)})))`);
    await page.wait(`document.querySelector('[data-plugin-trust-list]').innerText.includes(${JSON.stringify(copyRefused.payload.manifest.name)})`);
    await page.wait("document.querySelector('[data-plugin-trust-preview]').hidden");
    assert.deepEqual(await grants(copyRefused), [], "a permission write failure leaves the installation and no copied grants");
  } finally {
    failCopy.mock.restore();
  }

  await select(stale);
  await page.click(checkbox);
  const overview = await f.web.get<{ plugins: Array<{ plugin_id: string; uninstall_target?: object }> }>(trustPath + "/overview");
  const original = overview.plugins.find(row => row.plugin_id === PACKAGE_PLUGIN_ID);
  assert.ok(original?.uninstall_target);
  await f.web.post(trustPath + "/installed/uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: true, target: original.uninstall_target });
  await page.click("[data-plugin-trust-preview] .mw-btn--primary");
  await page.wait("document.querySelector('[data-plugin-trust-error]')?.hidden === false");
  assert.deepEqual(await grants(stale), []);
  const after = await f.web.get<typeof overview>(trustPath + "/overview");
  assert.equal(after.plugins.some(row => row.plugin_id === stale.payload.manifest.plugin_uuid), false);
});

test("PERM-T03 SUBJ-02 X-05 install consent persists across uninstall and reinstall never lifts an explicit deny", async t => {
  const f = await openTestHome(t), project = await createPackageProject(f, "Consent");
  const bundle = signedPackage(undefined, (_files, manifest) => ({ ...manifest,
    local_access: { files: true, network: true, reason_text: { literal: "Import local documents and check links" } } }));
  const service = f.host.permissions!.service;
  const rows = async () => (await service.listGrants({ scopeKey: "home", subjectKey: "plugin:" + PACKAGE_PLUGIN_ID,
    capabilityPrefix: "local:" })).items;
  await project.install(bundle);
  const initial = await rows();
  assert.deepEqual(initial.map(row => row.capability).sort(), ["local:files", "local:network"]);
  assert.ok(initial.every(row => row.origin === "action_as_grant" && row.source === "install_consent" && row.effect === "allow"));
  await project.uninstall(PACKAGE_PLUGIN_ID);
  assert.deepEqual(await rows(), initial);
  await service.revoke({ principal: { kind: "human", entry: "workbench" }, project_id: null },
    initial.find(row => row.capability === "local:files")!.grantId);
  const revoked = await rows();
  await project.install(bundle);
  const after = await rows();
  assert.deepEqual(after, revoked, "reinstall must not add a competing allow beside an explicit deny");
  assert.equal(service.homeGrant("plugin:" + PACKAGE_PLUGIN_ID, "local:files")?.effect, "deny");
  assert.equal(after.find(row => row.capability === "local:network")?.grantId, initial.find(row => row.capability === "local:network")!.grantId);
  assert.ok(after.some(row => row.capability === "local:files" && row.effect === "deny"));
});

test("X-05 a removed plugin's retained file and network grants are visible and revocable in the browser", { timeout: 65000 }, async t => {
  const f = await openTestHome(t), project = await createPackageProject(f, "Removed plugin");
  const bundle = signedPackage(undefined, (_files, manifest) => ({ ...manifest,
    local_access: { files: true, network: true, reason_text: { literal: "Read files and check links" } } }));
  await project.install(bundle);
  await project.uninstall(PACKAGE_PLUGIN_ID);
  const grants = async () => (await f.host.permissions!.service.listGrants({
    scopeKey: "home", subjectKey: "plugin:" + PACKAGE_PLUGIN_ID, capabilityPrefix: "local:",
  })).items;
  assert.equal((await grants()).filter(g => g.effect === "allow").length, 2);
  const profile = join(f.home, "removed-plugin-browser");
  await mkdir(profile);
  const browser = await ChromeHarness.start(profile, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page(), detail = "[data-authorization-detail]";
  await page.command("Page.navigate", { url: f.origin + "/settings/authorizations" });
  await page.wait("!!document.querySelector('[data-authorization-owner] option[value=uninstalled-plugin]')");
  await page.evaluate(`(() => {
    document.querySelector('[data-authorization-project]').value = '';
    const select = document.querySelector('[data-authorization-owner]');
    select.value = 'uninstalled-plugin';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  const row = "[data-authorization-list] .authorization-row";
  await page.wait(`!document.querySelector('[data-authorization-list][aria-busy]') && document.querySelectorAll('${row}').length === 1`);
  await page.click(row);
  await page.wait(`['local:files', 'local:network'].every(name => document.querySelector('${detail}')?.textContent.includes(name))`);
  const revoke = detail + " button.mw-btn--danger-outline";
  await page.click(revoke);
  await page.wait(`[...document.querySelectorAll('${revoke}')].some(button => !button.hidden)`);
  await page.click(revoke + ":not([hidden])");
  // The manager retains the just-revoked receipt until reload. Verify both the receipt and the next list query.
  await page.wait(`!document.querySelector('${revoke}') && !!document.querySelector('${detail}')?.textContent.trim()`);
  assert.deepEqual((await grants()).filter(g => g.effect === "allow"), []);
  await page.click("[data-authorization-reload]");
  await page.wait(`!document.querySelector('[data-authorization-list][aria-busy]') && !document.querySelector('${row}')`);
  assert.deepEqual((await grants()).filter(g => g.effect === "allow"), []);
  await project.install(bundle);
  assert.deepEqual((await grants()).filter(g => g.effect === "deny").map(g => g.capability).sort(), ["local:files", "local:network"]);
});
