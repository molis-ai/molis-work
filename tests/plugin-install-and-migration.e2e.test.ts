import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
/**
 * Golden E2E (spec.md §6.2 #3, SLIM-07, SLIM-08, S14, S-predecessor-read):
 * End-to-end 1-step plugin install through the real workbench install sheet in Chrome,
 * UUID data & grant retention across uninstall/reinstall, `supersedes` read-only
 * predecessor migration with explicit consent in real ExtensionHost, and C-09/C-10 refusals.
 *
 * Uses file-level Chrome reuse (`sharedGoalChrome`) and zero sleeps >= 500ms.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { PLUGIN_PACKAGE_FILES, type PluginManifest, type PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { capability, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey, type PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { PluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { readOriginalFile, registerOriginalFile, releaseOriginalFile } from "@molis-ai/molis-work-service-materials";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { pluginBindingScope } from "@molis-ai/molis-work-service-connectors/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { LocalHostHttpClient, projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { codeBundle, packageAuthor } from "./fixtures/code-package.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { operate, operationsOf, person } from "./fixtures/home-sandbox.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

// One Chrome process for the entire file; each test still gets its own isolated Home and browser context.
const chrome = sharedGoalChrome();

const SHEET = "[data-install-sheet]";
const WAIT_MS = 30_000;

const PREDECESSOR_UUID = "6f9d2a71-14e2-4b5a-9b83-101010101001" as PluginUuid;
const SUCCESSOR_UUID = "7a4e3b82-25f3-4c6b-8c94-202020202002" as PluginUuid;
const UNRELATED_UUID = "8b5f4c93-36a4-4d7c-9da5-303030303003" as PluginUuid;
const GEN3_UUID = "9c6a5da4-47b5-4e8d-aeb6-404040404004" as PluginUuid;

const NOTES_SCHEMA = "CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, body TEXT NOT NULL)";
const MIGRATED_SCHEMA = "CREATE TABLE IF NOT EXISTS migrated_notes (id TEXT PRIMARY KEY, body TEXT NOT NULL, source_file TEXT NOT NULL)";

function makePredecessorBundle(publisher: ReturnType<typeof packageAuthor>, summary = "Original notebook"): PluginPackageBundle {
  const common = { scope: "project", audiences: ["user", "agent"], permissions: [], subject_kinds: [] } as const;
  return codeBundle(publisher, (files, manifest) => {
    manifest.name = "Ledger Classic";
    manifest.summary = summary;
    manifest.permissions = [
      { permission: "storage:private", reason: "Store notebook entries" },
      { permission: "notes:read", reason: "Read notebook records and exports" },
      { permission: "notes:write", reason: "Write notebook records and exports" },
      { permission: "terminal:run", reason: "Run user checks" },
      { permission: "network:api.example.test", reason: "Fetch external references" },
    ];
    manifest.databases = {
      partition: { version: 1, schema: NOTES_SCHEMA, read_permission: "notes:read", write_permission: "notes:write" },
    };
    manifest.owner_files = {
      entries: [{ name: "exports", kind: "directory" }],
      read_permission: "notes:read",
      write_permission: "notes:write",
    };
    manifest.actions = [
      {
        capability_id: "classic.notes.save", operation: "command",
        action: {
          ...common, permissions: ["notes:write"], local_id: "notes.save", title: "Save note", description: "Save note into partition DB and owner file.",
          kind: "operation", effect: "local_write",
          input_schema: { type: "object", properties: { id: { type: "string" }, body: { type: "string" } }, required: ["id", "body"] },
          output_schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
        },
      },
      {
        capability_id: "classic.notes.read", operation: "query",
        action: {
          ...common, permissions: ["notes:read"], local_id: "notes.read", title: "Read notes", description: "Read saved notes and export file.",
          kind: "query", effect: "read",
          input_schema: { type: "object", properties: {} },
          output_schema: { type: "object", properties: { rows: { type: "array" }, file: { type: ["string", "null"] } }, required: ["rows", "file"] },
        },
      },
    ];
    files[PLUGIN_PACKAGE_FILES.entry] = `
export default {
  start(context) {
    const db = context.services.database;
    const ownerFiles = context.services.ownerFiles;
    return {
      views: [],
      actions: [
        {
          capability_id: "classic.notes.save",
          version: 1,
          async handle(caller, input) {
            await db.transaction(caller.beforeEffect, tx => {
              tx.run("INSERT OR REPLACE INTO notes (id, body) VALUES (?, ?)", [input.id, input.body]);
            });
            await ownerFiles.write(writer => {
              writer.mkdir("exports");
              writer.replaceFileAtomic("exports/latest.txt", new TextEncoder().encode("file:" + input.body));
            });
            return { ok: true };
          },
        },
        {
          capability_id: "classic.notes.read",
          version: 1,
          handle() {
            const rows = db.all("SELECT id, body FROM notes ORDER BY id");
            const raw = ownerFiles.read("exports/latest.txt");
            const file = raw ? new TextDecoder().decode(raw) : null;
            return { rows, file };
          },
        },
      ],
    };
  },
};
`;
  }, { pluginId: PREDECESSOR_UUID });
}

function makeSuccessorBundle(publisher: ReturnType<typeof packageAuthor>, pluginUuid: PluginUuid, supersedes: PluginUuid | undefined, namespace: string, permissions?: PluginManifest["permissions"]): PluginPackageBundle {
  const common = { scope: "project", audiences: ["user", "agent"], permissions: [], subject_kinds: [] } as const;
  return codeBundle(publisher, (files, manifest) => {
    manifest.name = `Ledger Next (${namespace})`;
    manifest.summary = "Successor notebook with read-only migration";
    if (supersedes) manifest.supersedes = supersedes;
    manifest.permissions = permissions ?? [
      { permission: "storage:private", reason: "Store migrated entries" },
      { permission: "notes:read", reason: "Read migrated entries" },
      { permission: "notes:write", reason: "Write migrated entries" },
      { permission: "terminal:run", reason: "Run user checks" },
    ];
    manifest.databases = {
      partition: { version: 1, schema: MIGRATED_SCHEMA, read_permission: "notes:read", write_permission: "notes:write" },
    };
    manifest.actions = [
      {
        capability_id: `${namespace}.migrate`, operation: "command",
        action: {
          ...common, permissions: ["notes:write"], local_id: "migrate", title: "Migrate predecessor", description: "Read predecessor DB and files into own DB.",
          kind: "operation", effect: "local_write",
          input_schema: { type: "object", properties: {} },
          output_schema: { type: "object", properties: { has_predecessor: { type: "boolean" }, migrated: { type: "array" }, file: { type: ["string", "null"] } }, required: ["has_predecessor", "migrated", "file"] },
        },
      },
      {
        capability_id: `${namespace}.probe`, operation: "query",
        action: {
          ...common, permissions: ["notes:read"], local_id: "probe", title: "Probe predecessor", description: "Read predecessor DB and file via held handles.",
          kind: "query", effect: "read",
          input_schema: { type: "object", properties: {} },
          output_schema: { type: "object", properties: { has_predecessor: { type: "boolean" }, count: { type: "number" }, file: { type: ["string", "null"] } }, required: ["has_predecessor", "count", "file"] },
        },
      },
      {
        capability_id: `${namespace}.try_write_predecessor`, operation: "command",
        action: {
          ...common, permissions: ["notes:write"], local_id: "try_write_predecessor", title: "Attempt predecessor write", description: "Verifies C-12 read-only enforcement.",
          kind: "operation", effect: "local_write",
          input_schema: { type: "object", properties: {} },
          output_schema: { type: "object", properties: { blocked: { type: "boolean" }, message: { type: "string" } }, required: ["blocked", "message"] },
        },
      },
      {
        capability_id: `${namespace}.list`, operation: "query",
        action: {
          ...common, permissions: ["notes:read"], local_id: "list", title: "List migrated notes", description: "Read own migrated rows.",
          kind: "query", effect: "read",
          input_schema: { type: "object", properties: {} },
          output_schema: { type: "array" },
        },
      },
    ];
    files[PLUGIN_PACKAGE_FILES.entry] = `
export default {
  start(context) {
    const db = context.services.database;
    const predecessor = context.services.predecessor;
    let heldReader = null;
    const readerOf = () => {
      if (!predecessor) return null;
      if (!heldReader) heldReader = predecessor.database();
      return heldReader;
    };
    return {
      views: [],
      actions: [
        {
          capability_id: ${JSON.stringify(`${namespace}.migrate`)},
          version: 1,
          async handle(caller) {
            if (!predecessor) return { has_predecessor: false, migrated: [], file: null };
            const reader = readerOf();
            const rows = reader ? reader.all("SELECT id, body FROM notes ORDER BY id") : [];
            const raw = predecessor.files?.read("exports/latest.txt") ?? null;
            const file = raw ? new TextDecoder().decode(raw) : null;
            await db.transaction(caller.beforeEffect, tx => {
              for (const row of rows) {
                tx.run("INSERT OR REPLACE INTO migrated_notes (id, body, source_file) VALUES (?, ?, ?)", [String(row.id), String(row.body), file ?? ""]);
              }
            });
            return { has_predecessor: true, migrated: rows, file };
          },
        },
        {
          capability_id: ${JSON.stringify(`${namespace}.probe`)},
          version: 1,
          handle() {
            if (!predecessor) return { has_predecessor: false, count: 0, file: null };
            const reader = readerOf();
            const rows = reader ? reader.all("SELECT id, body FROM notes ORDER BY id") : [];
            const raw = predecessor.files?.read("exports/latest.txt") ?? null;
            return { has_predecessor: true, count: rows.length, file: raw ? new TextDecoder().decode(raw) : null };
          },
        },
        {
          capability_id: ${JSON.stringify(`${namespace}.try_write_predecessor`)},
          version: 1,
          handle() {
            const reader = readerOf();
            if (!reader) return { blocked: true, message: "no-predecessor" };
            try {
              reader.all("DELETE FROM notes");
              return { blocked: false, message: "unexpectedly allowed" };
            } catch (error) {
              return { blocked: true, message: error instanceof Error ? error.message : String(error) };
            }
          },
        },
        {
          capability_id: ${JSON.stringify(`${namespace}.list`)},
          version: 1,
          handle() {
            return db.all("SELECT id, body, source_file FROM migrated_notes ORDER BY id");
          },
        },
      ],
    };
  },
};
`;
  }, { pluginId: pluginUuid });
}

async function openInstallHarness(t: TestContext) {
  const browser = await openGoalBrowser(t, true, undefined, null, undefined, undefined, { chrome });
  if (!browser) return null;
  await browser.setViewport(1440, 960);
  const { projectId, homeDirectory, databasePath } = browser;
  assert.ok(projectId && browser.localHost);
  const web = new LocalHostHttpClient({ origin: browser.origin, controlToken: browser.controlToken });
  await web.post(`/api/settings/projects/${projectId}/plugins`, { plugin_id: builtinPluginUuid("feed"), expected_revision: await projectPluginRevision(web, projectId) });
  browser.observePageClient(builtinPluginUuid("feed"), "window.pageHost = host;");
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("feed"));
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("feed")}` }, browser.sessionId));
  await child.waitFor("Boolean(window.pageHost)", WAIT_MS);

  const ask = async (id: string, bundle: PluginPackageBundle) => {
    await child.evaluate(`(() => {
      const element = document.getElementById(${JSON.stringify(id)}) ?? document.body.appendChild(Object.assign(document.createElement("div"), { id: ${JSON.stringify(id)} }));
      element.style.cssText = "position:fixed;z-index:2147483647;left:24px;top:24px;width:720px";
      window.__installAnswers ??= {};
      window.__installAnswers[${JSON.stringify(id)}] = pageHost.packageInstall(element, { bundle: ${JSON.stringify(bundle)} })
        .then(outcome => JSON.stringify(outcome), error => "refused: " + error.message);
    })()`);
  };
  const answer = (id: string) => child.evaluate<string>(`window.__installAnswers[${JSON.stringify(id)}]`);
  const waitSheetReady = async (stage: string) => {
    await browser.waitFor(
      `document.querySelector(${JSON.stringify(SHEET)})?.dataset.stage === ${JSON.stringify(stage)}`,
      WAIT_MS,
    );
    // Let framed-area's rAF tick observe the new stage height and enter its steady-time guard before polling readiness.
    await browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await browser.waitFor(
      `(() => {
        const sheet = document.querySelector(${JSON.stringify(SHEET)});
        const confirm = sheet?.querySelector('[data-framed-control="confirm"]');
        return sheet?.dataset.stage === ${JSON.stringify(stage)}
          && !sheet.hasAttribute("data-unready")
          && (!confirm || !confirm.hasAttribute("aria-disabled"));
      })()`,
      WAIT_MS,
    );
  };
  const pressControl = async (name: string) => {
    const selector = `${SHEET} [data-framed-control="${name}"]`;
    const point = await browser.evaluate<{ x: number; y: number }>(`(() => {
      const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
    await browser.command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 }, browser.sessionId);
    await browser.command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 }, browser.sessionId);
  };
  const captureShot = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    const folder = reviewEvidenceUrl("plugin-install-and-migration/");
    await mkdir(folder, { recursive: true });
    const shot = await browser.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, browser.sessionId);
    await writeFile(new URL(`${name}.png`, folder), Buffer.from(shot.data, "base64"));
  };
  const overview = () => web.get<{ plugins: PluginInstalledView[] }>(`/projects/${projectId}/api/plugin-trust/overview`);
  const reference = molisWorkHostProjectReference({ projectId, databasePath });
  const actions = browser.localHost.actionClient(reference);
  const baseCaller = person(projectId);
  const caller = { ...baseCaller, permissions: [...(baseCaller.permissions ?? []), "notes:read", "notes:write"] };
  const humanPermCaller: PermissionCaller = { principal: { kind: "human", entry: "workbench" }, project_id: projectId };
  const runAction = async <T>(pluginId: string, localId: string, input: Record<string, unknown> = {}) =>
    operate(actions, caller, await operationsOf(actions, caller, pluginId), localId, input) as Promise<T>;

  return { browser, child, web, projectId, homeDirectory, host: browser.localHost, ask, answer, waitSheetReady, pressControl, captureShot, overview, runAction, humanPermCaller };
}

test("SLIM-03 SLIM-07 SLIM-08 1-step workbench install sheet keeps UUID partition data, lasting grants, original file registrations, and account bindings across uninstall and reinstall", { timeout: 120_000 }, async t => {
  const h = await openInstallHarness(t);
  if (!h) return;
  const publisher = packageAuthor("ledger-studio");
  const firstPackage = makePredecessorBundle(publisher, "Initial release");

  // 1-step install via the real workbench install sheet (no untrusted click, real trusted press).
  await h.ask("install-v1", firstPackage);
  await h.waitSheetReady("review");
  await h.captureShot("install-review");
  await h.browser.evaluate(`document.querySelector('${SHEET} [data-framed-control="confirm"]').click()`);
  await h.browser.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.equal(await h.browser.evaluate(`document.querySelector('${SHEET}')?.dataset.stage`), "review", "untrusted click cannot confirm install");

  await h.pressControl("confirm");
  await h.browser.waitFor(`document.querySelector('${SHEET}')?.dataset.stage === 'done'`, WAIT_MS);
  assert.equal(await h.answer("install-v1"), JSON.stringify({ status: "installed", plugin_id: PREDECESSOR_UUID }));

  // Save real partition SQLite + owner file data in ExtensionHost.
  await h.runAction(PREDECESSOR_UUID, "notes.save", { id: "n1", body: "Kept across reinstall" });
  const before = await h.runAction<{ rows: Array<{ id: string; body: string }>; file: string | null }>(PREDECESSOR_UUID, "notes.read");
  assert.deepEqual(before, { rows: [{ id: "n1", body: "Kept across reinstall" }], file: "file:Kept across reinstall" });

  // Register an original file and bind an installation slot + per-record slot under PREDECESSOR_UUID (SLIM-03).
  const originalPath = join(h.homeDirectory, "kept-original.txt");
  await writeFile(originalPath, "original bytes across reinstall");
  const originalKey = { plugin_id: PREDECESSOR_UUID, install_id: PREDECESSOR_UUID, project_id: h.projectId, record_key: "doc-1" };
  await registerOriginalFile(h.homeDirectory, originalKey, originalPath, async () => {});
  const connection = withConnectorConnections(h.homeDirectory, store => store.createToken({ serviceId: "github", displayName: "GitHub", token: randomUUID() }));
  const installSlotScope = pluginBindingScope({ install_id: PREDECESSOR_UUID });
  const recordSlotScope = pluginBindingScope({ install_id: PREDECESSOR_UUID, project_id: h.projectId, record_key: "rec-1" });
  withConnectorConnections(h.homeDirectory, store => {
    store.bind({ scopeId: installSlotScope, pluginId: PREDECESSOR_UUID, slotId: "account", serviceId: "github", connectionId: connection.connection_id });
    store.bind({ scopeId: recordSlotScope, pluginId: PREDECESSOR_UUID, slotId: "feed", serviceId: "github", connectionId: connection.connection_id });
  });

  // Verify lasting grant recorded in UnifiedPermissionService.
  const perms = h.host.permissions!.service;
  const subjectKey = pluginSubjectKey(PREDECESSOR_UUID);
  const grantsBefore = (await perms.listGrants(person(h.projectId), { subjectKey })).items;
  assert.ok(grantsBefore.some(g => g.capability === capability.service("terminal:run") && g.effect === "allow"), "install records lasting terminal:run grant");

  // Uninstall keeping data: plugin leaves active list, while lasting grants, original files, and account bindings are NEVER cleared (Decision 70 / SLIM-03).
  const installedRow = (await h.overview()).plugins.find(row => row.plugin_id === PREDECESSOR_UUID)!;
  assert.ok(installedRow?.uninstall_target);
  await h.web.post(`/projects/${h.projectId}/api/plugin-trust/installed/uninstall`, {
    plugin_id: PREDECESSOR_UUID, keep_data: true, target: installedRow.uninstall_target,
  });
  assert.equal((await h.overview()).plugins.some(row => row.plugin_id === PREDECESSOR_UUID && row.state !== "uninstalled"), false);
  const grantsAfterUninstall = (await perms.listGrants(person(h.projectId), { subjectKey })).items;
  assert.ok(grantsAfterUninstall.some(g => g.capability === capability.service("terminal:run") && g.effect === "allow"), "Decision 70: uninstall never clears lasting grants");
  assert.equal((await readOriginalFile(h.homeDirectory, originalKey)).toString("utf8"), "original bytes across reinstall", "SLIM-03: uninstall preserves original file registration");
  assert.equal(withConnectorConnections(h.homeDirectory, store => store.binding(installSlotScope, PREDECESSOR_UUID, "account"))?.connection_id, connection.connection_id, "SLIM-03: uninstall preserves installation slot binding");
  assert.equal(withConnectorConnections(h.homeDirectory, store => store.binding(recordSlotScope, PREDECESSOR_UUID, "feed"))?.connection_id, connection.connection_id, "SLIM-03: uninstall preserves per-record binding");

  // Reinstall same UUID (identical or updated content) via install sheet: recovers partition DB, owner files, original file registrations, and account bindings seamlessly.
  await h.ask("reinstall-same-uuid", makePredecessorBundle(publisher, "Reinstalled build"));
  await h.waitSheetReady("review");
  await h.pressControl("confirm");
  await h.browser.waitFor(`document.querySelector('${SHEET}')?.dataset.stage === 'done'`, WAIT_MS);
  assert.equal(await h.answer("reinstall-same-uuid"), JSON.stringify({ status: "installed", plugin_id: PREDECESSOR_UUID }));

  const afterReinstall = await h.runAction<{ rows: Array<{ id: string; body: string }>; file: string | null }>(PREDECESSOR_UUID, "notes.read");
  assert.deepEqual(afterReinstall, before, "same UUID recovers partition DB rows and owner files intact after reinstall");
  assert.equal((await readOriginalFile(h.homeDirectory, originalKey)).toString("utf8"), "original bytes across reinstall", "SLIM-03: reinstall same UUID preserves original file readability");
  assert.equal(withConnectorConnections(h.homeDirectory, store => store.binding(installSlotScope, PREDECESSOR_UUID, "account"))?.connection_id, connection.connection_id, "SLIM-03: reinstall same UUID preserves installation slot binding");
  assert.equal(withConnectorConnections(h.homeDirectory, store => store.binding(recordSlotScope, PREDECESSOR_UUID, "feed"))?.connection_id, connection.connection_id, "SLIM-03: reinstall same UUID preserves per-record binding");

  // Explicit revocation/unbind clears them cleanly.
  await releaseOriginalFile(h.homeDirectory, originalKey, async () => {});
  await assert.rejects(readOriginalFile(h.homeDirectory, originalKey), { code: "material.original.not_registered" });
  withConnectorConnections(h.homeDirectory, store => {
    store.unbind(installSlotScope, PREDECESSOR_UUID, "account");
    store.unbind(recordSlotScope, PREDECESSOR_UUID, "feed");
  });
  assert.equal(withConnectorConnections(h.homeDirectory, store => store.binding(installSlotScope, PREDECESSOR_UUID, "account")), null);
  assert.equal(withConnectorConnections(h.homeDirectory, store => store.binding(recordSlotScope, PREDECESSOR_UUID, "feed")), null);
});

test("S14 S-predecessor-read supersedes migration reads predecessor DB & files read-only via explicit consent and enforces C-09/C-10/C-12", { timeout: 120_000 }, async t => {
  const h = await openInstallHarness(t);
  if (!h) return;
  const publisher = packageAuthor("ledger-studio");
  const trustBase = `/projects/${h.projectId}/api/plugin-trust`;

  // 1. Install predecessor via real workbench install sheet and write real data.
  await h.ask("pred-install", makePredecessorBundle(publisher));
  await h.waitSheetReady("review");
  await h.pressControl("confirm");
  await h.browser.waitFor(`document.querySelector('${SHEET}')?.dataset.stage === 'done'`, WAIT_MS);
  await h.runAction(PREDECESSOR_UUID, "notes.save", { id: "m1", body: "Predecessor fact alpha" });

  // 2. Preview successor declaring `supersedes: PREDECESSOR_UUID`: reports predecessor info & inheritable grants.
  const successorPkg = makeSuccessorBundle(publisher, SUCCESSOR_UUID, PREDECESSOR_UUID, "next");
  const preview = await h.web.post<{
    preview_id: string;
    predecessor?: { plugin_id: string; name: string | null; can_inherit_grants: boolean };
  }>(`${trustBase}/install/preview`, { bundle: successorPkg });
  assert.equal(preview.predecessor?.plugin_id, PREDECESSOR_UUID);
  assert.equal(preview.predecessor?.name, "Ledger Classic");
  assert.equal(preview.predecessor?.can_inherit_grants, true);

  // Confirm successor with explicit opt-in grant inheritance (C-11 intersection: terminal:run copied; undeclared network:* NOT copied).
  await h.web.post(`${trustBase}/install/confirm`, {
    preview_id: preview.preview_id, consent: true, inherit_predecessor_grants: true,
  });
  const perms = h.host.permissions!.service;
  const successorGrants = (await perms.listGrants(person(h.projectId), { subjectKey: pluginSubjectKey(SUCCESSOR_UUID) })).items;
  assert.ok(
    successorGrants.some(g => g.capability === capability.service("terminal:run") && g.effect === "allow"),
    "C-11: declared terminal:run grant is inherited from predecessor",
  );
  assert.equal(
    successorGrants.some(g => g.capability.startsWith("service:network:")),
    false,
    "C-11: undeclared network:* grant from predecessor is never copied to successor",
  );
  assert.ok(
    successorGrants.some(g => g.capability === capability.readPredecessor(PREDECESSOR_UUID) && g.effect === "allow"),
    "S-predecessor-read: direct predecessor read grant is issued explicitly",
  );

  // 3. Verify live ExtensionHost successor reads predecessor DB + owner files read-only and commits into its own DB.
  const migrated = await h.runAction<{ has_predecessor: boolean; migrated: Array<{ id: string; body: string }>; file: string | null }>(SUCCESSOR_UUID, "migrate");
  assert.deepEqual(migrated, {
    has_predecessor: true,
    migrated: [{ id: "m1", body: "Predecessor fact alpha" }],
    file: "file:Predecessor fact alpha",
  });
  const ownRows = await h.runAction<Array<{ id: string; body: string; source_file: string }>>(SUCCESSOR_UUID, "list");
  assert.deepEqual(ownRows, [{ id: "m1", body: "Predecessor fact alpha", source_file: "file:Predecessor fact alpha" }]);

  // 4. C-12 read-only check: writing to predecessor DB is refused, and predecessor backup remains completely untouched.
  const writeAttempt = await h.runAction<{ blocked: boolean; message: string }>(SUCCESSOR_UUID, "try_write_predecessor");
  assert.equal(writeAttempt.blocked, true, `predecessor DB must be read-only: ${writeAttempt.message}`);
  const predecessorStillIntact = await h.runAction<{ rows: Array<{ id: string; body: string }>; file: string | null }>(PREDECESSOR_UUID, "notes.read");
  assert.deepEqual(predecessorStillIntact.rows, [{ id: "m1", body: "Predecessor fact alpha" }]);

  // 5. C-10 check: an unrelated plugin in the same partition does NOT receive services.predecessor (never scope_default).
  const unrelatedPkg = makeSuccessorBundle(publisher, UNRELATED_UUID, undefined, "other");
  await h.ask("unrelated-install", unrelatedPkg);
  await h.waitSheetReady("review");
  await h.pressControl("confirm");
  await h.browser.waitFor(`document.querySelector('${SHEET}')?.dataset.stage === 'done'`, WAIT_MS);
  const unrelatedProbe = await h.runAction<{ has_predecessor: boolean; count: number; file: string | null }>(UNRELATED_UUID, "probe");
  assert.deepEqual(unrelatedProbe, { has_predecessor: false, count: 0, file: null }, "C-10: unrelated plugin never receives predecessor access");

  // 6. C-10 & C-11 check: a 3rd-generation successor superseding SUCCESSOR_UUID gets its own predecessor grant only —
  //    inherit_predecessor_grants NEVER copies `plugin:read-predecessor:<PREDECESSOR_UUID>` across generations.
  const gen3Pkg = makeSuccessorBundle(publisher, GEN3_UUID, SUCCESSOR_UUID, "gen3");
  const gen3Preview = await h.web.post<{ preview_id: string }>(`${trustBase}/install/preview`, { bundle: gen3Pkg });
  await h.web.post(`${trustBase}/install/confirm`, {
    preview_id: gen3Preview.preview_id, consent: true, inherit_predecessor_grants: true,
  });
  const gen3Grants = (await perms.listGrants(person(h.projectId), { subjectKey: pluginSubjectKey(GEN3_UUID) })).items;
  assert.equal(gen3Grants.some(g => g.capability === capability.readPredecessor(PREDECESSOR_UUID)), false, "C-10: predecessor read grant never chains across generations");
  assert.ok(gen3Grants.some(g => g.capability === capability.readPredecessor(SUCCESSOR_UUID) && g.effect === "allow"), "gen3 holds explicit grant for its direct predecessor");

  // 7. C-09 immediate revocation: revoking `plugin:read-predecessor:<PREDECESSOR_UUID>` invalidates already-held handles with zero reads.
  await perms.patchToggle(h.humanPermCaller, {
    scope: { kind: "partition", partitionId: h.projectId },
    subjectKey: pluginSubjectKey(SUCCESSOR_UUID),
    capability: capability.readPredecessor(PREDECESSOR_UUID),
    enabled: false,
  });
  await assert.rejects(
    () => h.runAction(SUCCESSOR_UUID, "probe"),
    { code: "extension_host.call_refused" },
    "C-09: revoking predecessor read grant immediately invalidates held ExtensionHost handles",
  );
});
