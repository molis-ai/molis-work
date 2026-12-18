// RAC-579 / RAC-792. Run one notes plugin through both distribution paths and compare what the Host exposes.
import assert from "node:assert/strict";
import { appendFileSync, cpSync, writeFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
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
const assets = "/assets/molis-work-plugins/";
const page = "/projects/:project/plugins/" + id;
const unavailable = (reason: string) => ({ code: "plugin.export_unavailable", reason });

// Each entry names the step that removes it. A changed, new or resolved difference fails the same comparison.
const KNOWN_DIFFERENCES = {
  // 129-6 ② — before this project adds it, both probes are refused here alike (403 `actions.plugin_disabled`); the installed one, already
  // installed in another project, is a running owner there, so the Agent register's test view (`homeAgentDefinitions().methods()`, unused in
  // production; reads go through the skill catalog, which checks the installation) lists its method. Removed by ⑤a (one package host).
  before: { shipped: { route: 403, code: "actions.plugin_disabled", actions: [], methods: [] },
    installed: { route: 403, code: "actions.plugin_disabled", actions: [], methods: ["probe-notes"] } },
  // 129-6 owns the different locations of built assets and installation-pinned packages.
  frame: { shipped: null, installed: [page + "?frame=workbench&installation=project", 200, 200] },
  client: { shipped: [assets + id + ".js", 200], installed: [page + "/client.mjs?v=digest&k=key", 200] },
  // Re-enabling a shipped registration after uninstall leaves it uninstalled. Only content packages can be exported.
  export_enabled: { shipped: unavailable("host_build"), installed: unavailable("not_content_package") }, // 4.x
  reinstalled: { shipped: { status: 404, code: "actions.missing", state: "uninstalled" },
    installed: { status: 200, notes: kept, state: "running" } }, // 4.x
  export: { shipped: unavailable("package_missing"), installed: unavailable("not_content_package") }, // 4.x
};

function differences(shipped: Walk, installed: Walk) {
  const steps = new Set([...Object.keys(shipped), ...Object.keys(installed)]);
  return Object.fromEntries([...steps].filter(step => !isDeepStrictEqual(shipped[step], installed[step]))
    .map(step => [step, { shipped: shipped[step], installed: installed[step] }]));
}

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
    display_off: { title: "探针笔记", plugin: "Probe notes" },
    reenable: 200, reenabled: { notes: kept, state: "running" },
    readOnly: { route: 200, notes: kept, write: 400, code: "plugin.grant_denied" },
    writable: { route: 200, notes: [...kept, "allowed again"] },
    revoked: { start: "plugin.grant_denied", route: 503, actions: [] }, restored: 200,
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
    assert.deepEqual(differences(shipped, installed), KNOWN_DIFFERENCES);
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
