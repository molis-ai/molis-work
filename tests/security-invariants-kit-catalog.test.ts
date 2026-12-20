import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { ActionCallContext, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { defineKitReportAction, KIT_REPORT_INPUT_TYPE, KIT_REPORT_OUTPUT_TYPE, type KitReport, type KitReportedEntry } from "@molis-ai/molis-work-contracts/platform/kit-report";
import type { PromptOverridesFile } from "@molis-ai/molis-work-contracts/services/prompts";
import type { KitCatalog, PluginPackageExport } from "@molis-ai/molis-work-contracts/services/kit";
import { agentMcpKitEntries, homeAgentDefinitions, molisWorkHostProjectReference, pluginPackageExport, promptOverrideActions } from "@molis-ai/molis-work-app-local-host";
import { gatherKit } from "@molis-ai/molis-work-service-kit";
import { CONTENT_PLUGIN_ID, contentBundle } from "./fixtures/content-package.js";
import { homeProbe } from "./fixtures/home-runtime.js";
import { servePartition } from "./fixtures/partition-plugin-fixture-b.js";
import { kitHost } from "./fixtures/kit-host.js";
import { packageAuthor } from "./fixtures/code-package.js";

// S-kit-catalog (specs/capability-pack/contract-design.md §4.11): the AI kit is the person's own; owners' reports are checked and stamped
// by the gatherer, never believed; listing it connects nothing; export and bringing prompt edits back are the person's, through guarded doors.

const FAKE = defineKitReportAction("fake.kit.report", "假上报者", []);
const NONE = { tools: [], permissions: [], connector_categories: [] };
const rejects = (code: string) => (error: unknown) => (error as { code?: string }).code === code;

/** A prompt entry a plugin's reporter might send, claiming whatever the case needs. */
const prompt = (entry_id: string, extra: Partial<KitReportedEntry> & Record<string, unknown> = {}): KitReportedEntry => ({ kind: "prompt", entry_id, name: entry_id, description: "",
  version: { label: "1" }, declares: NONE, scope: "project", where: [], availability: { available: true }, usage: { kind: "none" }, export: "none",
  ref: { owner_id: CONTENT_PLUGIN_ID, prompt_id: entry_id }, prompt: { use: "agent", edited: false, roles: [] }, ...extra } as KitReportedEntry);

/** The content package installed, and a reporter registered as that installation's own (as the Plugin Runtime registers a plugin's actions). */
async function withPluginReporter(t: TestContext, answer: () => unknown, audiences?: readonly string[]) {
  const h = await kitHost(t);
  await h.install();
  const installId = (await h.kit()).packs.find(pack => pack.source?.plugin_id === CONTENT_PLUGIN_ID)!.source!.install_id;
  const reference = molisWorkHostProjectReference({ databasePath: h.f.project.database_path, projectId: h.f.project.project_id });
  const definition = audiences ? { ...FAKE, action: { ...FAKE.action, audiences } } as typeof FAKE : FAKE;
  let calls = 0;
  h.f.host.actionRegistry(reference).registerProvider({ provider: { provider_id: "54e4910b-ad2c-40f7-bd41-ea87351c2ca3", title: "假上报者", kind: "plugin", plugin_id: CONTENT_PLUGIN_ID,
    plugin_install_id: installId, project_id: h.f.project.project_id }, definitions: [definition],
    handlers: [{ capability_id: definition.capability_id, handle: async () => { calls++; return answer(); } }] });
  return { h, installId, calls: () => calls };
}
const fakeIssues = (kit: KitCatalog) => kit.issues.filter(row => row.provider_id === "54e4910b-ad2c-40f7-bd41-ea87351c2ca3");
const fakeEntries = (kit: KitCatalog) => kit.entries.filter(row => row.reporter.provider_id === "54e4910b-ad2c-40f7-bd41-ea87351c2ca3");

test("S-kit-catalog 1: an Agent, a plugin and an MCP client cannot list the kit", { timeout: 120_000 }, async t => {
  const h = await kitHost(t);
  for (const audience of ["agent", "plugin", "mcp"] as const) {
    await assert.rejects(h.kit({ ...h.person, audience }), rejects(audience === "plugin" ? "host.plugin_caller_invalid" : "actions.forbidden"), audience);
  }
});

test("S-kit-catalog 2: a reporter the person cannot see is not called", { timeout: 120_000 }, async t => {
  const { h, calls } = await withPluginReporter(t, () => ({ entries: [] }), ["plugin"]);
  await h.kit();
  assert.equal(calls(), 0);
});

test("S-kit-catalog 3: an answer with a body is dropped whole and listed among the issues", { timeout: 120_000 }, async t => {
  const { h } = await withPluginReporter(t, () => ({ entries: [prompt("p1"), { ...prompt("p2"), body: "提示词正文" }] }));
  const kit = await h.kit();
  assert.deepEqual(fakeEntries(kit), []);
  assert.equal(fakeIssues(kit).length, 1);
});

test("S-kit-catalog 4 CPK-12: a plugin's entry claiming the system or Molis Work's pack is stamped as its own installation", { timeout: 120_000 }, async t => {
  const { h, installId } = await withPluginReporter(t, () => ({ entries: [prompt("p1", { source: { kind: "system", module: "agent-host", title: "Molis Work" }, pack: "system:builtin" })] }));
  const kit = await h.kit(), [entry] = fakeEntries(kit);
  assert.equal(entry!.pack, `plugin:${installId}`);
  assert.deepEqual([entry!.source.kind, entry!.source.kind === "plugin" && entry!.source.install_id], ["plugin", installId]);
});

test("S-kit-catalog 5: a plugin cannot report a Skill, a tool or a pack header; the tool stays the Agent Host's one", { timeout: 120_000 }, async t => {
  const tool = { ...prompt("run-command"), kind: "tool", ref: { tool: "run-command" }, tool: { origin: "runtime", writes: true } };
  const { h, installId } = await withPluginReporter(t, () => ({ entries: [tool], packs: [{ source: { kind: "plugin", plugin_id: CONTENT_PLUGIN_ID, title: "x", version: "1", install_id: installId, publisher_label: "x" }, description: "", status: "enabled" }] }));
  const kit = await h.kit();
  assert.deepEqual(fakeEntries(kit), []);
  assert.ok(fakeIssues(kit).length >= 1);
  assert.equal(kit.entries.filter(row => row.kind === "tool" && row.ref.tool === "run-command").length <= 1, true);
  assert.ok(kit.entries.filter(row => row.kind === "tool").every(row => row.reporter.provider_id === "system.agent-tools"));
});

test("S-kit-catalog 6: a plugin's prompt hung under another plugin's role is dropped", { timeout: 120_000 }, async t => {
  const { h } = await withPluginReporter(t, () => ({ entries: [prompt("p1", { prompt: { use: "agent", edited: false, roles: [{ kind: "plugin", owner_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", role_id: "coder" }] } })] }));
  const kit = await h.kit();
  assert.deepEqual(fakeEntries(kit), []);
  assert.equal(fakeIssues(kit).length, 1);
});

test("S-kit-catalog 8: a plugin's 「去处」 into another plugin, the Host's settings or elsewhere is taken off", { timeout: 120_000 }, async t => {
  const { h } = await withPluginReporter(t, () => ({ entries: [
    prompt("own", { manage: { href: `/plugins/${CONTENT_PLUGIN_ID}?tab=prompts`, label: "x" } }),
    prompt("other", { manage: { href: "/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8", label: "x" } }),
    prompt("host", { manage: { href: "/settings/prompts", label: "x" } }),
  ] }));
  const kit = await h.kit(), manage = Object.fromEntries(fakeEntries(kit).map(row => [row.name, row.manage?.href ?? null]));
  assert.deepEqual(manage, { own: `/plugins/${CONTENT_PLUGIN_ID}?tab=prompts`, other: null, host: null });
});

test("S-kit-catalog 13: a plugin reporter that does not answer leaves its own pack unknown with the issue; the others are as they were", { timeout: 120_000 }, async t => {
  const { h, installId } = await withPluginReporter(t, () => Promise.reject(new Error("reporter unavailable")));
  const kit = await h.kit();
  const pack = kit.packs.find(row => row.pack_id === `plugin:${installId}`)!;
  assert.equal(pack.state.kind, "unknown");
  assert.equal(pack.state.kind === "unknown" && pack.state.issues.some(index => kit.issues[index]!.provider_id === "54e4910b-ad2c-40f7-bd41-ea87351c2ca3"), true);
  assert.notEqual(kit.packs.find(row => row.pack_id === "system:builtin")!.state.kind, "unknown");

  // D8: a slow healthy reporter taking past the former 5s wall-clock limit is not cut off and reports normally.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const slowArmed = Promise.withResolvers<void>();
  const slowViews = [view("plugin-install"), { ...view("54e4910b-ad2c-40f7-bd41-ea87351c2ca3"),
    provider: { provider_id: "54e4910b-ad2c-40f7-bd41-ea87351c2ca3", title: "慢上报者", kind: "plugin", plugin_id: PLUGIN_SOURCE.plugin_id, plugin_install_id: PLUGIN_SOURCE.install_id } } as ActionView];
  const { version: _v, prompt: _p, ...roleBase } = prompt("slow-ok") as Extract<KitReportedEntry, { kind: "prompt" }>;
  const slowRole = { ...roleBase, kind: "role", ref: { kind: "plugin", owner_id: PLUGIN_SOURCE.plugin_id, role_id: "slow-role" }, role: { subagent: false, host_tools: [] } } as unknown as KitReportedEntry;
  const slowClient = {
    discover: async () => slowViews,
    invoke: async (_caller: ActionCallContext, ref: { provider_id?: string }) => {
      if (ref.provider_id === "plugin-install") return { entries: [], packs: [{ source: PLUGIN_SOURCE, description: "", status: "enabled" }] };
      await new Promise<void>(resolve => { setTimeout(resolve, 10_000); slowArmed.resolve(); });
      return { entries: [slowRole] };
    },
  } as never;
  const pendingSlow = gatherKit({ actor_id: "web-user", project_id: "p", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, slowClient, {
    "system:builtin": { name: "Molis Work 自带", description: "内置" },
    "system:characters": { name: "你的角色", description: "角色" },
  });
  await slowArmed.promise;
  t.mock.timers.tick(10_000);
  const slowKit = await pendingSlow;
  assert.deepEqual(slowKit.issues, []);
  assert.equal(slowKit.entries.some(entry => entry.name === "slow-ok"), true);
});

// The gatherer alone, over a directory of named system providers, so each one may be made to overstep (§4.11 #7).
const PLUGIN_SOURCE = { kind: "plugin", plugin_id: "da9ed3d0-5705-43d6-9da9-23e0def9df67", title: "One", install_id: "i1", publisher_label: "One" } as const;
const view = (provider_id: string): ActionView => ({ capability_id: `${provider_id}.kit.report`, provider: { provider_id, title: provider_id, kind: "system" },
  action: { input_type: KIT_REPORT_INPUT_TYPE, output_type: KIT_REPORT_OUTPUT_TYPE }, availability: { available: true } }) as never;
async function gather(answers: Record<string, KitReport>): Promise<KitCatalog> {
  const all: Record<string, KitReport> = { "plugin-install": { entries: [], packs: [{ source: PLUGIN_SOURCE, description: "", status: "enabled" }] }, ...answers };
  const client = { discover: async () => Object.keys(all).map(view), invoke: async (_caller: ActionCallContext, ref: { provider_id?: string }) => all[ref.provider_id!] } as never;
  return gatherKit({ actor_id: "web-user", project_id: "p", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, client, {
    "system:builtin": { name: "Molis Work 自带", description: "个人助理、系统自带的 AI 指令说明、内置工具以及对外开放的接入项。" },
    "system:characters": { name: "你的角色", description: "你自己创建的角色，以及为它选配的可用工具。" },
  });
}

test("S-kit-catalog 7: a named system provider that gives a source or pack outside its row, or a pack no header has, is dropped and listed", async () => {
  const skill = (pack: string, source: KitReportedEntry["source"] = PLUGIN_SOURCE) => ({ ...prompt("s"), kind: "skill", skill: {}, source, pack }) as never;
  const role = (pack: string, source: KitReportedEntry["source"] = PLUGIN_SOURCE) => ({ ...prompt("r"), kind: "role", ref: { kind: "plugin", owner_id: "da9ed3d0-5705-43d6-9da9-23e0def9df67", role_id: "r" }, role: { subagent: false, host_tools: [] }, source, pack }) as never;
  const mcp = (pack: string) => ({ ...prompt("m"), kind: "mcp", ref: { part: "server", owner: "project", server_id: "m", configuration_version: 1 }, mcp: {}, source: { kind: "mcp_server", owner: "project", server_id: "m", label: "m" }, pack }) as never;
  const cases: Array<[string, KitReportedEntry]> = [
    ["system.skills", skill("plugin:missing")], ["system.skills", skill("plugin:i1", { ...PLUGIN_SOURCE, plugin_id: "f64208a8-629a-4b23-84e8-8ac6d9331bfc" })],
    ["system.skills", skill("plugin:i1", { kind: "runtime", package: "x", version: "1" })],
    ["system.agent-definitions", role("plugin:missing")], ["system.agent-definitions", role("plugin:i1", { ...PLUGIN_SOURCE, plugin_id: "f64208a8-629a-4b23-84e8-8ac6d9331bfc" })],
    ["system.agent-mcp", mcp("plugin:missing")], ["system.connectors", mcp("plugin:missing")],
    ["system.agent-tools", { ...prompt("t"), kind: "tool", source: { kind: "outbound", title: "x" }, pack: "system:builtin" } as never],
    ["system.mcp-access", mcp("system:characters")],
  ];
  for (const [provider, entry] of cases) {
    const kit = await gather({ [provider]: { entries: [entry] } });
    assert.deepEqual(kit.entries, [], `${provider} ${entry.pack}`);
    assert.equal(kit.issues.filter(row => row.provider_id === provider).length, 1, `${provider} ${entry.pack}`);
  }
});

test("S-kit-catalog 9: listing the project's MCP reads the library's safe view and never connects, lists, controls or calls", async () => {
  const counted: string[] = [];
  const never = (name: string) => async () => { counted.push(name); throw new Error(`${name} must not run`); };
  const library = { catalog: async () => [{ owner: { project_id: "p", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8" }, server: { id: "srv", version: 2, label: "Docs", enabled: true, transport: "http", timeout_ms: 1000,
    credential: "none", health: "connected", tools: [{ server: "srv", tool: "search", version: "1", configuration_version: 2, server_label: "Docs", description: "找文档" }], resources: [] } }],
  list: never("list"), save: never("save"), control: never("control"), validate: never("validate"), validateSources: never("validateSources"), tools: never("tools"), call: never("call"),
  live: () => true } as never;
  const installations = async () => [{ record: { plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i9" }, manifest: { plugin_uuid: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", name: "Coding", ui: {} }, scope: "project", readLocalePacks: () => null }] as never;
  const report = await agentMcpKitEntries(library, installations, { actor_id: "web-user", project_id: "p", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] });
  assert.deepEqual(report.entries.map(entry => [entry.kind === "mcp" && entry.ref.part, entry.pack]), [["server", "plugin:i9"], ["tool", "plugin:i9"]]);
  assert.equal(report.entries[1]?.description, "找文档");
  assert.deepEqual(counted, []);
});

test("S-kit-catalog 9: listing the kit in a real Host makes no network request", { timeout: 120_000 }, async t => {
  const h = await kitHost(t), original = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => { fetched++; return original(...args); }) as typeof fetch;
  try { await h.kit(); } finally { globalThis.fetch = original; }
  assert.equal(fetched, 0);
});

test("S-kit-catalog 10: an Agent cannot export a package or move prompt edits; a confirmation needs the person's own act", { timeout: 120_000 }, async t => {
  const h = await kitHost(t), agent = { ...h.person, audience: "agent" as const };
  const file: PromptOverridesFile = { format: "molis.prompt-overrides", format_version: 1, exported_at: new Date().toISOString(), overrides: [] };
  await assert.rejects(h.invoke(pluginPackageExport, { install_id: "any" }, agent), rejects("actions.forbidden"));
  await assert.rejects(h.invoke(promptOverrideActions.export, {}, agent), rejects("actions.forbidden"));
  await assert.rejects(h.invoke(promptOverrideActions.preview, { file }, agent), rejects("actions.forbidden"));
  await assert.rejects(h.invoke(promptOverrideActions.confirm, { preview_id: "x", row_ids: ["y"] }, agent), rejects("actions.forbidden"));
  const { preview_id } = await h.invoke<{ preview_id: string }>(promptOverrideActions.preview, { file });
  const { user_action: _drop, ...noAct } = h.person;
  await assert.rejects(h.invoke(promptOverrideActions.confirm, { preview_id, row_ids: ["y"] }, noAct), rejects("actions.forbidden"));
});

test("S-kit-catalog 10: a plugin's page cannot reach the kit page's routes", { timeout: 60_000 }, async t => {
  // The plugin runs in a project's partition (batch 109-3: no Home runtime runs an ordinary plugin), and its page is opened in that project.
  const a = homeProbe("kitexport", undefined, "project");
  const f = await servePartition(t, [a.definition], {}, "Kit page");
  await f.grant(a);
  const opened = await f.request("/api/host/plugin-pages", { method: "POST", body: { plugin_id: a.id } });
  assert.equal(opened.status, 200, await opened.clone().text());
  const { page_id } = await opened.json() as { page_id: string };
  for (const path of ["/api/kit/list", "/api/kit/package-export", "/api/kit/prompt-overrides/export", "/projects/personal/api/kit/package-export", "/projects/personal/api/kit/prompt-overrides/preview",
    `${f.prefix}/api/kit/package-export`, `${f.prefix}/api/kit/prompt-overrides/preview`]) {
    const response = await f.homeRequest(path, { method: "POST", body: {}, headers: { "x-molis-plugin-page": page_id } });
    assert.equal(response.status, 403, `${path}: ${await response.text()}`);
  }
});

test("S-kit-catalog 11: a third party's content package exports exactly as kept, with its own signer", { timeout: 120_000 }, async t => {
  const h = await kitHost(t), publisher = packageAuthor(), bundle = contentBundle(publisher);
  await h.install(bundle);
  const installId = (await h.kit()).packs.find(pack => pack.source?.plugin_id === CONTENT_PLUGIN_ID)!.source!.install_id;
  const file = await h.invoke<PluginPackageExport>(pluginPackageExport, { install_id: installId });
  assert.equal(JSON.parse(file.content).payload.manifest.plugin_uuid, file.plugin_id);
  assert.deepEqual(JSON.parse(file.content), bundle);
});

test("S-kit-catalog 12: a prompt edits preview is the maker's, in their project, once; a row that changes nothing is not applied; a long file is previewed whole", { timeout: 120_000 }, async t => {
  const h = await kitHost(t);
  const target = (await h.kit()).entries.find(entry => entry.kind === "prompt")!;
  if (target.kind !== "prompt") throw new Error("no prompt");
  const fileOf = (rows: number, base_hash = "0".repeat(64), body = "改过"): PromptOverridesFile => ({ format: "molis.prompt-overrides", format_version: 1, exported_at: new Date().toISOString(),
    overrides: Array.from({ length: rows }, () => ({ ...target.ref, title: "x", base_hash, body })) });
  type Preview = { preview_id: string; rows: Array<{ row_id: string; status: string }> };
  const now = homeAgentDefinitions(h.f.home).prompts.view(`${target.ref.owner_id}/${target.ref.prompt_id}`);
  const stale = await h.invoke<Preview>(promptOverrideActions.preview, { file: fileOf(1, now.default_hash, now.body) });
  assert.equal(stale.rows[0]!.status, "same");
  await assert.rejects(h.invoke(promptOverrideActions.confirm, { preview_id: stale.preview_id, row_ids: [stale.rows[0]!.row_id] }), rejects("prompts.overrides_row_not_applicable"));
  const fresh = await h.invoke<Preview>(promptOverrideActions.preview, { file: fileOf(1, now.default_hash) });
  const confirm = (caller: ActionCallContext) => h.invoke(promptOverrideActions.confirm, { preview_id: fresh.preview_id, row_ids: [fresh.rows[0]!.row_id] }, caller);
  await assert.rejects(confirm({ ...h.person, actor_id: "someone-else" }), rejects("prompts.overrides_preview_unknown"));
  await assert.rejects(confirm({ ...h.person, project_id: h.f.other.project_id }), error => rejects("prompts.overrides_preview_unknown")(error) || rejects("actions.scope_mismatch")(error));
  // A newer preview takes the place only of the same person's earlier one in the same project: someone else's preview here,
  // or this person's preview in another project, leaves this one held.
  await h.invoke(promptOverrideActions.preview, { file: fileOf(1, now.default_hash) }, { ...h.person, actor_id: "someone-else" });
  const otherProject = h.f.host.actionClient(molisWorkHostProjectReference({ databasePath: h.f.other.database_path, projectId: h.f.other.project_id }));
  await otherProject.invoke({ ...h.person, project_id: h.f.other.project_id }, { capability_id: promptOverrideActions.preview.capability_id },
    { file: fileOf(1, now.default_hash) });
  await confirm(h.person);
  await assert.rejects(confirm(h.person), rejects("prompts.overrides_preview_unknown"), "used once");
  // No row count is set on a file (decision 88 D8): every row is previewed, and a row's own title comes back whole.
  const many = fileOf(260), missing = { ...many.overrides[0]!, prompt_id: "not-registered-here", title: "标".repeat(300) };
  const whole = await h.invoke<{ rows: Array<{ title: string; status: string }> }>(promptOverrideActions.preview, { file: { ...many, overrides: [...many.overrides, missing] } });
  assert.equal(whole.rows.length, many.overrides.length + 1);
  assert.equal(whole.rows.at(-1)?.title, missing.title);
  assert.equal(whole.rows.at(-1)?.status, "prompt_missing");
});

test("S-content-package: installing a content package changes no prompt's effective body or edit record", { timeout: 120_000 }, async t => {
  const h = await kitHost(t);
  const before = await h.invoke<PromptOverridesFile>(promptOverrideActions.export, {});
  const bodies = async () => (await h.kit()).entries.filter(entry => entry.kind === "prompt").map(entry => [entry.key, entry.kind === "prompt" && entry.prompt.edited, entry.version.label]);
  const was = await bodies();
  await h.install();
  assert.deepEqual((await h.invoke<PromptOverridesFile>(promptOverrideActions.export, {})).overrides, before.overrides);
  assert.deepEqual((await bodies()).filter(row => was.some(old => old[0] === row[0])), was);
});

test("S-kit-catalog BL-skill-settings-installed-plugin-scenes: only system.skills may report kit scenes; plugin and other system reporters are ignored and logged", { timeout: 120_000 }, async t => {
  const { h } = await withPluginReporter(t, () => ({ entries: [], scenes: [{ scene: "spoofed-plugin", name: "Spoofed" }] }));
  const live = await h.kit();
  assert.equal(live.scenes?.some(row => row.scene === "spoofed-plugin"), false, "a plugin reporter cannot inject scenes");
  assert.equal(fakeIssues(live).length, 1);

  const gathered = await gather({
    "system.agent-tools": { entries: [], scenes: [{ scene: "spoofed-system", name: "Spoofed System" }] },
    "system.skills": { entries: [], scenes: [{ scene: "coding", name: "Coding", scope: "home" }, { scene: "field-notes", name: "Field Notes", scope: "project" }] },
  });
  assert.deepEqual(gathered.scenes, [{ scene: "coding", name: "Coding", scope: "home" }, { scene: "field-notes", name: "Field Notes", scope: "project" }]);
  assert.equal(gathered.issues.some(row => row.provider_id === "system.agent-tools"), true);
});
