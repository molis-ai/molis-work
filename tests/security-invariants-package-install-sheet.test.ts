import { agentPrompt, declarationsOf } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { PluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { connectionsProbe } from "./fixtures/connections-runtime.js";
import { partitionInstallation, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { sandboxTimeout } from "./fixtures/home-sandbox.js";
import { SHEET_KEY_VALUE as KEY_VALUE, SHEET_PLUGIN_ID as ID, sheetPackage } from "./fixtures/install-sheet.js";
import { packageAuthor, codeBundle } from "./fixtures/code-package.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { contentBundle } from "./fixtures/content-package.js";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";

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
  const state = async () => { const { plugins } = await overview(); return JSON.stringify(plugins.map(row => [row.plugin_id, row.state, row.permissions.map(item => item.permission)])); };
  return { f, project, other, prefix, open, sheet, overview, state, owner, second };
}

async function refusedWith(response: Response, status: number, code: string) {
  const text = await response.text();
  assert.equal(response.status, status, text);
  const refusal = JSON.parse(text);
  assert.equal(refusal.code, code, text);
  if (code === "host.package_install.preview_unknown") {
    assert.equal(refusal.text_key, "workbench.plugin-page.error.preview-expired");
    assert.equal(refusal.details.install_phase, "install");
  }
}

interface View { preview_id: string; plugin_id: string; replacing: boolean; runtime_scope: string; replacing_author?: string; publisher: { label: string };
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
  assert.deepEqual([view.plugin_id, view.replacing, view.replacing_author, view.runtime_scope], [ID, false, undefined, "project"]);
  // Decision 70: no signatures and no trust tiers; the sheet names the author the Manifest declares, as display text only.
  assert.deepEqual(view.publisher, { label: "Example" });
  // Install means grant: the sheet lists every permission the package asks for, with no switch; agreeing allows them all.
  // The rows are the package's own Manifest permissions (batch 113 X-2a); the platform's words for each are the workbench's (X-3).
  assert.deepEqual(view.permissions.map(row => [row.permission, row.fresh]), [["storage:private", false], ["network:api.example.test", false]]);
  for (const row of view.permissions) assert.deepEqual(Object.keys(row).sort(), ["fresh", "permission", "reason"], `${row.permission} carries no switch`);
  assert.equal("secrets" in view, false, "the sheet never asks for a key: keys are typed only in the connection card (S-57)");
  assert.equal("agent_prompts" in view, false, "a package without an Agent lists no role instructions");
  // Batch 113 X-3 review item 5: what a package's Agent prompts tell the AI is on this sheet as on the settings page's, by title and opening.
  const withRole = codeBundle(packageAuthor(), (files, manifest) => {
    files["prompts/reviewer.md"] = "Check each claim against the source.";
    return { ...manifest, prompts: declarationsOf([agentPrompt("reviewer", "", { title: { literal: "Reviewer" } })]), agent: { roles: [{ role_id: "reviewer", name: "Reviewer", prompts: ["reviewer"] }] } };
  }, { pluginId: ID });
  const roles = await previewed(await c.sheet(page, { operation: "preview", bundle: withRole }));
  assert.deepEqual(roles.agent_prompts, [{ prompt_id: "reviewer", title: "Reviewer", excerpt: "Check each claim against the source.", body: "Check each claim against the source." }]);
});

test("S-package-install-sheet both sheets say what else agreeing brings: the Skills and which run code, what it needs that is not here, and the plugins turned on with it", sandboxTimeout, async t => {
  const c = await sheetHome(t), page = await c.open(), git = builtinPluginUuid("git"), project_id = c.project.project_id;
  const catalog = c.f.host.ensureWebCatalog(c.f.home, openMolisWorkProjectCatalog), members = () => catalog.withCatalog({ homeDirectory: c.f.home }, opened => opened.enabledPartitionPlugins(project_id));
  const inSettings = async (bundle: unknown) => {
    const response = await c.f.request(c.prefix + "/api/plugin-trust/install/preview", { method: "POST", body: { bundle } });
    assert.equal(response.status, 200, await response.clone().text());
    return await response.json() as { turns_on?: string[]; requires?: unknown };
  };
  type Brings = View & { skills?: Array<{ skill_id: string; runs_scripts: boolean }>; requires?: Array<{ capability_id: string }>; turns_on?: string[] };
  const skills = await previewed(await c.sheet(page, { operation: "preview", bundle: contentBundle(packageAuthor(), { skills: [{ id: "tidy", resources: { "scripts/tidy.py": "print(1)" } }, { id: "notes" }],
    requires: [{ capability_id: "absent.read", optional: true, reason: "Read the board" }] }) })) as Brings;
  assert.deepEqual(skills.skills?.map(skill => [skill.skill_id, skill.runs_scripts]).sort(), [["notes", false], ["tidy", true]]);
  assert.deepEqual(skills.requires, [{ capability_id: "absent.read", reason: "Read the board" }]);
  assert.equal("turns_on" in skills, false);

  assert.ok(!(await members()).includes(git));
  const companion = codeBundle(packageAuthor(), (_files, manifest) => ({ ...manifest, dependencies: [{ plugin_uuid: git, enable_with: true, reason: "Keep versions" }] }), { pluginId: ID });
  const view = await previewed(await c.sheet(page, { operation: "preview", bundle: companion })) as Brings;
  assert.equal(view.turns_on?.length, 1);
  assert.deepEqual((await inSettings(companion)).turns_on, view.turns_on);
  // What Git offers comes with it, so neither sheet also asks for it.
  const reading = codeBundle(packageAuthor(), (_files, manifest) => ({ ...manifest, dependencies: [{ plugin_uuid: git, enable_with: true, reason: "Keep versions" }],
    requires: [{ capability_id: "git.pulls.here", optional: true, reason: "Read the repository" }] }), { pluginId: ID });
  const covered = await previewed(await c.sheet(page, { operation: "preview", bundle: reading })) as Brings, both = [covered, await inSettings(reading)];
  assert.deepEqual(both.map(sheet => [sheet.turns_on?.length, sheet.requires]), [[1, undefined], [1, undefined]]);
  // What was said is what happens.
  const confirmed = await c.sheet(page, { operation: "confirm", preview_id: view.preview_id });
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  assert.ok((await members()).includes(git));
});

test("S-closed-permissions the sheet marks what the person took back from this plugin, and agreeing on it turns exactly that on", sandboxTimeout, async t => {
  const c = await sheetHome(t), page = await c.open(), service = c.f.host.permissions!.service, capability = "service:vcs:run", subjectKey = `plugin:${ID}`;
  const withGit = codeBundle(packageAuthor(), (_files, manifest) => { (manifest.permissions as unknown as object[]).push({ permission: "vcs:run", reason: "Read the repository" }); }, { pluginId: ID });
  const deny = (partitionId: string) => service.patchToggleSync({ principal: { kind: "human", entry: "workbench" }, project_id: partitionId },
    { scope: { kind: "partition", partitionId }, subjectKey, capability, enabled: false });
  const held = (partitionId: string) => service.listGrantsSync({ subjectKey, capabilityPrefix: capability }).filter(row => row.scope.kind === "partition" && row.scope.partitionId === partitionId).map(row => row.effect);
  type Marked = View & { closed_permissions?: Array<{ permission: string; scopes: string[] }> };
  deny(c.project.project_id);
  const view = await previewed(await c.sheet(page, { operation: "preview", bundle: withGit })) as Marked;
  assert.deepEqual(view.closed_permissions?.map(row => [row.permission, row.scopes]), [["vcs:run", ["project"]]]);
  // The page cannot ask for it: the only fields are the sheet's own.
  await refusedWith(await c.sheet(page, { operation: "confirm", preview_id: view.preview_id, reopen_permissions: true }), 400, "actions.input_invalid");
  const confirmed = await c.sheet(page, { operation: "confirm", preview_id: view.preview_id });
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  assert.deepEqual(held(c.project.project_id), ["allow"]);
});

// Confirming installs and starts the package, and a code package runs only where the ExtensionHost starts: macOS (`extension_host.unsupported_platform` elsewhere).
test("S-package-install-sheet PBU-47-2 a used preview is not confirmed twice", sandboxTimeout, async t => {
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

test("S-package-install-sheet PBU-47-4 the person's one consent installs with every permission the package asks for; an upgrade keeps them all", sandboxTimeout, async t => {
  const c = await sheetHome(t), publisher = packageAuthor();
  const page = await c.open();
  const view = await previewed(await c.sheet(page, { operation: "preview", bundle: sheetPackage(publisher) }));
  const confirmed = await c.sheet(page, { operation: "confirm", preview_id: view.preview_id });
  const text = await confirmed.text();
  assert.equal(confirmed.status, 200, text);
  // What the page may hear is the plugin; where it opens (`open_surface`) is for the shell's own 「打开」.
  const { open_surface: _open, ...done } = JSON.parse(text) as Record<string, unknown>;
  assert.deepEqual(done, { plugin_id: ID });
  const granted = async () => [...(await partitionInstallation(c.f.host, c.project, ID)).install.grants].sort();
  assert.deepEqual(await granted(), ["network:api.example.test", "storage:private"]);

  // The replacement asks for nothing new. Its sheet lists the same permissions; upgrading keeps every one.
  const next = await previewed(await c.sheet(page, { operation: "preview", bundle: sheetPackage(packageAuthor("Calendar Studio"), "1.1.0") }));
  assert.deepEqual([next.replacing, next.replacing_author, next.publisher.label], [true, "Example", "Calendar Studio"]);
  assert.deepEqual(next.permissions.map(row => [row.permission, row.fresh]), [["storage:private", false], ["network:api.example.test", false]]);
  const upgraded = await c.sheet(page, { operation: "confirm", preview_id: next.preview_id });
  assert.equal(upgraded.status, 200, await upgraded.clone().text());
  const { open_surface: _again, ...moved } = await upgraded.json() as Record<string, unknown>;
  assert.deepEqual(moved, { plugin_id: ID });
  assert.deepEqual(await granted(), ["network:api.example.test", "storage:private"]);
});

test("BL-b47 ④ multi-Home concurrent generation of >64 install preview sheets isolates per-Home FIFO quotas without cross-Home eviction", { timeout: 120_000 }, async t => {
  const homeA = await sheetHome(t);
  const homeB = await sheetHome(t);
  const pageA = await homeA.open();
  const pageB = await homeB.open();
  // A declarative Skill pack (`entrypoints: []`) goes through the exact same `/api/host/plugin-page-install` preview + confirm path
  // without spawning an ExtensionHost worker, so confirmation succeeds on every OS and sandbox environment.
  const skillPack = codeBundle(packageAuthor(), (files, manifest) => {
    for (const key of Object.keys(files)) delete files[key];
    files["skills/proofread/SKILL.md"] = "逐条核对可验证的事实。";
    const { actions: _actions, ...rest } = manifest;
    return {
      ...rest,
      entrypoints: [],
      permissions: [],
      methods: [{
        skill_id: "proofread",
        name: "校对",
        summary: "逐项核对事实",
        tools: [],
        description: "用户要校对时使用。",
        applies_to: "assistant",
        body: "skills/proofread/SKILL.md",
      }],
    };
  }, { pluginId: ID });

  // Home A opens 1 preview sheet before Home B floods >64 previews.
  const firstHomeA = await previewed(await homeA.sheet(pageA, { operation: "preview", bundle: skillPack }));

  // Home B concurrently/burst generates 70 (> 64 MAX_SHEETS) preview sheets.
  // A sheet is registered when its preview settles, so concurrent ones register in completion order. The seven that set the eviction
  // boundary (0..5 evicted, 6 kept) are registered one after another; the remaining 63 still arrive concurrently in bursts of 10.
  const homeBPreviews: View[] = [];
  for (let i = 0; i < 7; i++) homeBPreviews.push(await previewed(await homeB.sheet(pageB, { operation: "preview", bundle: skillPack })));
  while (homeBPreviews.length < 70) {
    const chunk = await Promise.all(
      Array.from({ length: Math.min(10, 70 - homeBPreviews.length) }, () => homeB.sheet(pageB, { operation: "preview", bundle: skillPack }).then(previewed)),
    );
    homeBPreviews.push(...chunk);
  }
  assert.equal(homeBPreviews.length, 70);

  // Cross-Home confirmation is always rejected without consuming Home A's preview.
  await refusedWith(
    await homeB.sheet(pageB, { operation: "confirm", preview_id: firstHomeA.preview_id }),
    404,
    "host.package_install.preview_unknown",
  );

  // Home B's own 64-entry FIFO evicted its oldest 6 previews (0..5) at the sheet route before reaching the install provider.
  for (let i = 0; i < 6; i++) {
    await refusedWith(
      await homeB.sheet(pageB, { operation: "confirm", preview_id: homeBPreviews[i]!.preview_id }),
      404,
      "host.package_install.preview_unknown",
    );
  }
  // Entry 6 (the 64th newest in Home B) is still held by Home B's 64-entry sheet FIFO (passes `host.package_install` and reaches `plugin.preview_unknown`).
  const sixtyFourth = await homeB.sheet(pageB, { operation: "confirm", preview_id: homeBPreviews[6]!.preview_id });
  assert.notEqual((await sixtyFourth.json() as { code?: string }).code, "host.package_install.preview_unknown");

  // Home A's preview was NOT evicted by Home B's 70 previews and confirms cleanly with 200 OK on Home A's page.
  const confirmedA = await homeA.sheet(pageA, { operation: "confirm", preview_id: firstHomeA.preview_id });
  assert.equal(confirmedA.status, 200, await confirmedA.clone().text());

  // Home B's latest preview also confirms cleanly with 200 OK in Home B.
  const confirmedB = await homeB.sheet(pageB, { operation: "confirm", preview_id: homeBPreviews[69]!.preview_id });
  assert.equal(confirmedB.status, 200, await confirmedB.clone().text());
});
