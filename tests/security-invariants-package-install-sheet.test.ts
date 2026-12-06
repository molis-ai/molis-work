import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { PluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { pluginInstallActions } from "@molis-ai/molis-work-app-local-host";
import { connectionsProbe } from "./fixtures/connections-runtime.js";
import { partitionInstallation, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { mac, person } from "./fixtures/home-sandbox.js";
import { SHEET_KEY_VALUE as KEY_VALUE, SHEET_PLUGIN_ID as ID, retainedSheetNotes, sheetPackage } from "./fixtures/install-sheet.js";
import { packageAuthor, signedPackage } from "./fixtures/code-package.js";

// S-package-install-sheet (docs/system/security-invariants/S-package-install-sheet.md), the Host's half of the in-place install sheet
// (specs/plugin-builder-upgrade/spec.md §7.0, batch 47): a plugin page hands the trusted shell a package, and the shell previews and
// installs it through `POST /api/host/plugin-page-install` with the outer document's page header. The provider checks the UUID and package digest as for any installation; the page decides nothing. Every refusal below asserts that nothing was installed.

const PATH = "/api/host/plugin-page-install";
async function sheetHome(t: TestContext) {
  const owner = connectionsProbe("sheetowner"), second = connectionsProbe("sheetsecond");
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [owner.definition, second.definition] } });
  // Test fixtures run in every partition beside the built-ins (batch 109-3): a project has them without adding them.
  const project = await f.project("Install sheet"), other = await f.project("Install sheet elsewhere");
  const prefix = `/projects/${project.project_id}`;
  const open = async (plugin_id = owner.id, at = prefix) => {
    const opened = await f.request(at + "/api/host/plugin-pages", { method: "POST", body: { plugin_id } });
    assert.equal(opened.status, 200, await opened.clone().text());
    return (await opened.json() as { page_id: string }).page_id;
  };
  const sheet = (page_id: string, body: unknown, headers: Record<string, string> = { "x-molis-context-page": page_id }, at = prefix) =>
    f.request(at + PATH, { method: "POST", headers, body });
  const overview = async () => {
    const response = await f.request(prefix + "/api/plugin-trust/overview");
    assert.equal(response.status, 200, await response.clone().text());
    return await response.json() as { plugins: PluginInstalledView[] };
  };
  /** Everything a sheet could write: the project's installations with their grants. */
  const state = async () => { const { plugins } = await overview(); return JSON.stringify(plugins.map(row => [row.plugin_id, row.version, row.state, row.permissions.map(item => item.permission)])); };
  return { f, project, other, prefix, open, sheet, overview, state, owner, second };
}

async function refusedWith(response: Response, status: number, code: string) {
  const text = await response.text();
  assert.equal(response.status, status, text);
  assert.equal((JSON.parse(text) as { code?: string }).code, code, text);
}

interface View { kept_data_incompatible: boolean; preview_id: string; plugin_id: string; version: string; from_version: string | null; runtime_scope: string; replacing_author?: string; publisher: { label: string };
  permissions: Array<{ permission: string; reason: string; fresh: boolean }>; network: string[]; agent_prompts?: Array<{ prompt_id: string; title: string; excerpt: string; change?: string }> }
const previewed = async (response: Response): Promise<View> => { const text = await response.text(); assert.equal(response.status, 200, text); return JSON.parse(text) as View; };

test("S-package-install-sheet PBU-47-1 only the outer document's page header reaches the sheet route, in the page's own project, with exactly the fields an operation takes", { timeout: 120_000 }, async t => {
  const c = await sheetHome(t), page = await c.open(), bundle = sheetPackage();
  const before = await c.state();
  // The child's fetch bridge carries `x-molis-plugin-page` and drops the outer header; neither it, nor both, nor none reach the route.
  const refused: Array<Record<string, string>> = [{}, { "x-molis-plugin-page": page }, { "x-molis-context-page": page, "x-molis-plugin-page": page }];
  for (const headers of refused) {
    assert.equal((await c.sheet(page, { operation: "preview", bundle }, headers)).status, 403, JSON.stringify(headers));
  }
  // The page's project only: the same page from another project's path is refused.
  assert.equal((await c.sheet(page, { operation: "preview", bundle }, undefined, `/projects/${c.other.project_id}`)).status, 403);
  for (const body of [{}, { operation: "install", bundle }, { operation: "preview" }, { operation: "preview", bundle: "text" }, { operation: "preview", bundle, extra: 1 },
    { operation: "confirm" }, { operation: "confirm", preview_id: "x", discard_kept_data: "true" }, { operation: "confirm", preview_id: "x", extra: 1 }, { operation: "confirm", preview_id: "x", consent: true }]) {
    await refusedWith(await c.sheet(page, body), 400, "actions.input_invalid");
  }
  // A package that is not what it says it is stops at the preview, as it does at the settings door.
  const altered = structuredClone(bundle); altered.payload.manifest.name = "Another name";
  assert.equal((await c.sheet(page, { operation: "preview", bundle: altered })).status >= 400, true);
  assert.equal(await c.state(), before, "nothing was installed");
});

test("S-package-install-sheet PBU-47-2 the sheet shows the package requests and its listed author", { timeout: 120_000 }, async t => {
  const c = await sheetHome(t), page = await c.open();
  const view = await previewed(await c.sheet(page, { operation: "preview", bundle: sheetPackage() }));
  assert.deepEqual([view.plugin_id, view.version, view.from_version, view.replacing_author, view.runtime_scope], [ID, "1.0.0", null, undefined, "project"]);
  // Decision 70: no signatures and no trust tiers; the sheet names the author the Manifest declares, as display text only.
  assert.deepEqual(view.publisher, { label: "Example" });
  // Install means grant: the sheet lists every permission the package asks for, with no switch; agreeing allows them all.
  // The rows are the package's own Manifest permissions (batch 113 X-2a); the platform's words for each are the workbench's (X-3).
  assert.deepEqual(view.permissions.map(row => [row.permission, row.fresh]), [["storage:private", false], ["network:api.example.test", false]]);
  for (const row of view.permissions) assert.deepEqual(Object.keys(row).sort(), ["fresh", "permission", "reason"], `${row.permission} carries no switch`);
  assert.equal("secrets" in view, false, "the sheet never asks for a key: keys are typed only in the connection card (S-57)");
  assert.equal("agent_prompts" in view, false, "a package without an Agent lists no role instructions");
  // Batch 113 X-3 review item 5: what a package's Agent prompts tell the AI is on this sheet as on the settings page's, by title and opening.
  const withRole = signedPackage(newPublisher(), (files, manifest) => {
    files["prompts/reviewer.md"] = "Check each claim against the source.";
    return { ...manifest, agent: { roles: [{ role_id: "reviewer", version: 1, name: "Reviewer", prompts: ["reviewer"] }], prompts: [{ prompt_id: "reviewer", version: 1 }] } };
  }, { pluginId: ID });
  const roles = await previewed(await c.sheet(page, { operation: "preview", bundle: withRole }));
  assert.deepEqual(roles.agent_prompts, [{ prompt_id: "reviewer", title: "Reviewer", excerpt: "Check each claim against the source." }]);
});

// Confirming installs and starts the package, and a code package runs only where the ExtensionHost starts: macOS (`extension_host.unsupported_platform` elsewhere).
test("S-package-install-sheet PBU-47-2 a used preview is not confirmed twice", mac, async t => {
  const c = await sheetHome(t), page = await c.open();
  const view = await previewed(await c.sheet(page, { operation: "preview", bundle: sheetPackage() }));
  const confirmed = await c.sheet(page, { operation: "confirm", preview_id: view.preview_id });
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  // The preview is used up by the confirmation: the same confirmation again finds nothing.
  await refusedWith(await c.sheet(page, { operation: "confirm", preview_id: view.preview_id }), 404, "host.package_install.preview_unknown");
});

test("S-package-install-sheet PBU-47-3 a preview is confirmed only by the page whose sheet showed it, with only what it offered", { timeout: 120_000 }, async t => {
  const c = await sheetHome(t), publisher = packageAuthor();
  const page = await c.open(), elsewhere = await c.open(c.second.id), before = await c.state();
  const first = await previewed(await c.sheet(page, { operation: "preview", bundle: sheetPackage(publisher) }));
  assert.deepEqual(first.publisher, { label: "Example" });
  // Another page of the same project cannot press the first page's confirmation.
  await refusedWith(await c.sheet(elsewhere, { operation: "confirm", preview_id: first.preview_id }), 404, "host.package_install.preview_unknown");
  // The sheet takes no key (keys are typed only in the connection card, S-57): a confirmation carrying one, of any shape, is refused
  // before anything is asked of the install provider.
  for (const secrets of [[{ name: "other-key", header: "Authorization", value: KEY_VALUE }], [{ name: "calendar-key", value: KEY_VALUE }], "calendar-key"]) {
    const view = await previewed(await c.sheet(page, { operation: "preview", bundle: sheetPackage(publisher) }));
    await refusedWith(await c.sheet(page, { operation: "confirm", preview_id: view.preview_id, secrets }), 400, "actions.input_invalid");
  }
  // A confirmation that names switches (the retired `optional` field) is refused before anything is asked of the install provider.
  for (const optional of [["model:invoke"], ["network:api.example.test"]]) {
    const view = await previewed(await c.sheet(page, { operation: "preview", bundle: sheetPackage(publisher) }));
    await refusedWith(await c.sheet(page, { operation: "confirm", preview_id: view.preview_id, optional }), 400, "actions.input_invalid");
  }
  assert.equal(await c.state(), before, "nothing was installed");
});

test("S-package-install-sheet PBU-47-4 the person's one consent installs with every permission the package asks for; an upgrade keeps them all", mac, async t => {
  const c = await sheetHome(t), publisher = packageAuthor();
  const page = await c.open();
  const view = await previewed(await c.sheet(page, { operation: "preview", bundle: sheetPackage(publisher) }));
  const confirmed = await c.sheet(page, { operation: "confirm", preview_id: view.preview_id });
  const text = await confirmed.text();
  assert.equal(confirmed.status, 200, text);
  // What the page may hear is the plugin and its version; where it opens (`open_surface`) is for the shell's own 「打开」.
  const { open_surface: _open, ...done } = JSON.parse(text) as Record<string, unknown>;
  assert.deepEqual(done, { plugin_id: ID, version: "1.0.0" });
  const granted = async () => [...(await partitionInstallation(c.f.host, c.project, ID)).install.grants].sort();
  assert.deepEqual(await granted(), ["network:api.example.test", "storage:private"]);

  // The next version asks for nothing new. Its sheet lists the same permissions; upgrading keeps every one.
  const next = await previewed(await c.sheet(page, { operation: "preview", bundle: sheetPackage(packageAuthor("Calendar Studio"), "1.1.0") }));
  assert.deepEqual([next.version, next.from_version, next.replacing_author, next.publisher.label], ["1.1.0", "1.0.0", "Example", "Calendar Studio"]);
  assert.deepEqual(next.permissions.map(row => [row.permission, row.fresh]), [["storage:private", false], ["network:api.example.test", false]]);
  const upgraded = await c.sheet(page, { operation: "confirm", preview_id: next.preview_id });
  assert.equal(upgraded.status, 200, await upgraded.clone().text());
  const { open_surface: _again, ...moved } = await upgraded.json() as Record<string, unknown>;
  assert.deepEqual(moved, { plugin_id: ID, version: "1.1.0" });
  assert.deepEqual(await granted(), ["network:api.example.test", "storage:private"]);
  assert.equal((await c.overview()).plugins.find(row => row.plugin_id === ID)!.version, "1.1.0");
});

test("B47-K1 B47-K2 only the person can discard the retained generation shown by their preview", mac, async t => {
  const c = await sheetHome(t), page = await c.open(), { f, project } = c;
  const rig = await retainedSheetNotes(f.host, project.reference, new LocalHostHttpClient({ origin: f.origin, controlToken: f.token }));
  const old = await rig.uninstallKeepingNote();
  const preview = () => c.sheet(page, { operation: "preview", bundle: old.next }).then(previewed);
  const confirm = (view: View, choice: object) => c.sheet(page, { operation: "confirm", preview_id: view.preview_id, ...choice });
  for (const choice of [{}, { discard_kept_data: false }]) {
    const shown = await preview();
    assert.equal(shown.kept_data_incompatible, true);
    await refusedWith(await confirm(shown, choice), 400, "plugin.kept_data_incompatible");
    assert.deepEqual(await old.saved(), old.before);
  }
  const shown = await preview(), client = f.host.actionClient(project.reference);
  const caller = person(project.project_id);
  for (const denied of [caller, { ...caller, audience: "agent" as const }, { ...caller, user_action: undefined }]) {
    await assert.rejects(client.invoke(denied, pluginInstallActions.confirm,
      { preview_id: shown.preview_id, consent: true, discard_kept_data: true }), (error: { code?: string }) => error.code === "actions.forbidden" || error.code === "actions.audience_denied");
    assert.deepEqual(await old.saved(), old.before);
  }
  const stale = await preview();
  const ok = await confirm(shown, { discard_kept_data: true });
  assert.equal(ok.status, 200, await ok.text());
  assert.deepEqual(await rig.notes("notes.list"), []);
  const replacement = await rig.uninstallKeepingNote();
  await refusedWith(await confirm(stale, { discard_kept_data: true }), 404, "plugin.preview_unknown");
  assert.deepEqual(await replacement.saved(), replacement.before);
});
