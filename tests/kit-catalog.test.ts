import { bodiesOf, declarationsOf, instructionPrompt } from "./fixtures/agent-prompts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { CHARACTER_PLUGIN_ID } from "@molis-ai/molis-work-contracts/modules/characters";
import type { ActionCallContext, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { KIT_REPORT_INPUT_TYPE, KIT_REPORT_OUTPUT_TYPE, type KitEntry, type KitReport, type KitReportedEntry } from "@molis-ai/molis-work-contracts/platform/kit-report";
import { PLUGIN_INSTALL_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/plugin";
import { CONNECTOR_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/connector-host";
import {
  KIT_AGENT_DEFINITIONS_PROVIDER_ID, KIT_AGENT_MCP_PROVIDER_ID, KIT_AGENT_TOOLS_PROVIDER_ID, KIT_MCP_ACCESS_PROVIDER_ID,
  kitCatalogActions, type KitCatalog, type PluginPackageExport,
} from "@molis-ai/molis-work-contracts/services/kit";
import type { PromptOverridesFile } from "@molis-ai/molis-work-contracts/services/prompts";
import { SKILLS_PROVIDER_ID, skillCatalogActions, type SkillBodyReadResult, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import {
  gatherKit, homeAgentDefinitions, molisWorkHostProjectReference, pluginAgentRegistration, pluginControlActions,
  pluginInstallActions, pluginPackageExport, PluginPackageStore, promptOverrideActions, readHomePluginInstallations,
} from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { AGENT_TOOLS, SURFACE_TOOLS } from "@molis-ai/molis-work-service-agent-host";
import { promptHash } from "@molis-ai/molis-work-service-prompts";
import { charactersActions } from "@molis-ai/molis-work-module-characters";
import { PLUGIN_STUDIO_AGENT, PLUGIN_STUDIO_AGENT_OWNER } from "@molis-ai/molis-work-plugin-studio";
import { workbenchDisplayReader, workbenchPlatformText } from "../apps/local-host/dist/ui-text-provider.js";
import { CONTENT_PLUGIN_ID, MEETING_NOTES, contentBundle } from "./fixtures/content-package.js";
import { kitHost } from "./fixtures/kit-host.js";
import { packageAuthor } from "./fixtures/code-package.js";

// The AI kit (specs/archive/capability-pack/contract-design.md §4, §7): `kit.catalog.list@1` over a real Host, real owners and a real content
// package; packs are gathered on every call from the owners' reports, nothing is stored.

const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const SCHEDULE = "4bf2ba62-9fbf-4992-afb8-a439d8224336";
const TODO = "e09bb1cc-e709-492a-a1f8-b27ed89514c8";

const packOf = (kit: KitCatalog, pluginId: string) => kit.packs.find(pack => pack.source?.plugin_id === pluginId)!;
const entry = (kit: KitCatalog, key: string) => kit.entries.find(row => row.key === key)!;
const entriesOf = (kit: KitCatalog, keys: readonly string[]) => keys.map(key => entry(kit, key));

test("XD-01 CPK-01 CPK-02 CPK-13: plugin packs, Molis Work's own and your characters; each with roles and their prompts, Skills and tools, stamped by owner", { timeout: 120_000 }, async t => {
  const h = await kitHost(t);
  await h.install();
  const { character } = await h.invoke<{ character: { character_id: string } }>(charactersActions.create, { title: "核对者", instructions: "核对事实", host_tools: null });
  const kit = await h.kit();
  assert.deepEqual(kit.issues, []);
  assert.ok(kit.packs.some(pack => pack.pack_id === "system:builtin") && kit.packs.some(pack => pack.pack_id === "system:characters"));
  // Molis Work's own pack: the personal assistant with its prompts, and every Agent tool once.
  const builtin = kit.packs.find(pack => pack.pack_id === "system:builtin")!;
  const assistant = kit.entries.find(row => row.kind === "role" && row.ref.kind === "assistant")!;
  assert.equal(assistant.pack, "system:builtin");
  const assistantRow = builtin.roles.find(row => row.role === assistant.key)!;
  assert.ok(assistantRow.prompts.length > 0, "the assistant's own prompts hang under it");
  assert.deepEqual(entriesOf(kit, builtin.tools).map(tool => tool.kind === "tool" && tool.ref.tool).sort(), [...AGENT_TOOLS.map(tool => tool.name), ...SURFACE_TOOLS].sort());
  assert.ok(entriesOf(kit, builtin.tools).every(tool => tool.pack === "system:builtin" && tool.usage.kind === "not_counted"));
  // Surface runtime tools are included in system:builtin with accurate write flags.
  for (const name of SURFACE_TOOLS) {
    const surfaceTool = entriesOf(kit, builtin.tools).find(row => row.kind === "tool" && row.ref.tool === name);
    assert.ok(surfaceTool && surfaceTool.kind === "tool", `expected ${name} in system:builtin`);
    assert.equal(surfaceTool.tool.origin, "runtime");
    assert.equal(surfaceTool.tool.writes, name === "surface-act");
  }
  // Built-in Plugin Studio roles report their declared host_tools accurately (never zeroed to []).
  for (const declared of PLUGIN_STUDIO_AGENT.roles) {
    const studioRole = kit.entries.find(row => row.kind === "role" && row.ref.kind === "plugin" && row.ref.owner_id === PLUGIN_STUDIO_AGENT_OWNER && row.ref.role_id === declared.role_id);
    assert.ok(studioRole && studioRole.kind === "role", `expected built-in Studio role ${declared.role_id}`);
    assert.equal(studioRole.pack, "system:builtin");
    assert.ok((declared.host_tools?.length ?? 0) > 0, `${declared.role_id} declares host_tools`);
    assert.deepEqual(studioRole.role.host_tools, [...(declared.host_tools ?? [])]);
    assert.deepEqual(studioRole.declares.tools, [...(declared.host_tools ?? [])]);
  }
  const qaRole = kit.entries.find(row => row.kind === "role" && row.ref.kind === "plugin" && row.ref.owner_id === PLUGIN_STUDIO_AGENT_OWNER && row.ref.role_id === "qa");
  assert.ok(qaRole && qaRole.kind === "role");
  assert.equal(qaRole.role.host_tools.includes("write") || qaRole.role.host_tools.includes("edit-file"), false, "QA reports read-only file tools");
  // Coding's pack: its roles, each with the prompts it names, and the tools its roles name; stamped from its install record.
  const coding = packOf(kit, CODING);
  assert.equal(coding.kind, "plugin");
  assert.ok(coding.roles.length > 0);
  for (const row of coding.roles) {
    const role = entry(kit, row.role);
    if (role.kind !== "role" || role.ref.kind !== "plugin") continue;
    const roleId = role.ref.role_id;
    assert.equal(role.source.kind === "plugin" && role.source.install_id, coding.source!.install_id);
    for (const key of row.prompts) {
      const prompt = entry(kit, key);
      assert.ok(prompt.kind === "prompt" && (prompt.prompt.roles.length === 0 || prompt.prompt.roles.some(ref => ref.kind === "plugin" && ref.role_id === roleId)));
    }
  }
  // The personal assistant's row refers to Molis Work's own pack: its tools are not Coding's.
  const named = new Set(coding.roles.flatMap(row => { const role = entry(kit, row.role); return role.kind === "role" && role.pack === coding.pack_id ? role.role.host_tools : []; }));
  assert.deepEqual(entriesOf(kit, coding.tools).map(tool => tool.kind === "tool" ? tool.ref.tool : "").sort(), [...named].filter(name => AGENT_TOOLS.some(tool => tool.name === name)).sort());
  // The content package's pack: its Skill entries are the catalog's own, field by field (CPK-01), with the same ref and pack version (CPK-02).
  const content = packOf(kit, CONTENT_PLUGIN_ID);
  assert.equal("trust" in content.source!, false);
  assert.equal(content.export.package, true);
  assert.ok(content.skills.length > 0);
  assert.ok(entriesOf(kit, content.skills).every(skill => skill.export === "package"));
  assert.equal(coding.export.package, false);
  const { skills } = await h.invoke<{ skills: SkillCatalogEntry[] }>(skillCatalogActions.list, {});
  const fromCatalog = skills.filter(skill => skill.pack.plugin_id === CONTENT_PLUGIN_ID);
  assert.deepEqual(entriesOf(kit, content.skills).map(row => row.kind === "skill" && row.skill), fromCatalog);
  assert.ok(entriesOf(kit, content.skills).every(row => row.source.kind === "plugin" && row.source.install_id === fromCatalog[0]!.ref.install_id && row.reporter.provider_id === "system.skills"));
  assert.ok(kit.entries.some(row => row.kind === "role" && row.ref.kind === "personal" && row.ref.character_id === character.character_id));
  for (const row of kit.entries) {
    if (row.source.kind === "character" || row.kind === "role") assert.equal(row.version, undefined, "a role or Character always refers to its current content");
    else if (row.kind === "skill" || row.kind === "prompt") assert.equal(row.version?.label ?? "", "", "a Skill or a prompt is versionless and always refers to its latest content");
    else assert.ok(row.version?.label, "each versioned entry names its version");
  }
});

test("CPK-02: the installation selects the current package and its save time", { timeout: 120_000 }, async t => {
  const h = await kitHost(t), publisher = packageAuthor();
  await h.install(contentBundle(publisher));
  // Only the package selected by the installation record is retained after replacement.
  await h.install(contentBundle(publisher, { skills: [{ ...MEETING_NOTES, version: 2, body: "# 会议纪要 v2\n\n按模板整理。\n" }] }));
  const store = new PluginPackageStore(h.f.home), retained = store.releasesOf(CONTENT_PLUGIN_ID);
  assert.deepEqual(retained.map(pkg => pluginManifestDigest(pkg.manifest)), [pluginManifestDigest(store.load(CONTENT_PLUGIN_ID).packaged.manifest)], "only the installed package remains");
  assert.equal(retained.length, 1);
  assert.equal(store.record(CONTENT_PLUGIN_ID)?.package_digest, store.load(CONTENT_PLUGIN_ID).digest, "the installation record points to the current package digest");
  assert.match(retained[0]?.agentBodies?.find(skill => skill.entry_id === MEETING_NOTES.id)?.body ?? "", /会议纪要 v2/u, "the replaced package is the one retained");
  assert.match(store.load(CONTENT_PLUGIN_ID).publishedAt, /^\d{4}-\d{2}-\d{2}T/u, "the installed bytes have a save time");
  assert.deepEqual(store.releasesOf("82769f95-2838-4355-b026-709991ea6622"), [], "an uninstalled plugin keeps nothing");
});

test("CPK-03 CPK-14: a pack has no switch; its state is read from its plugin and what it holds", { timeout: 120_000 }, async t => {
  const h = await kitHost(t);
  await h.install();
  const before = packOf(await h.kit(), CONTENT_PLUGIN_ID);
  assert.ok(["active", "attention"].includes(before.state.kind));
  assert.equal(Object.keys(before).some(key => /^(?:enabled|switch|on|active)$/u.test(key)), false, "no switch field on a pack");
  await h.invoke(pluginControlActions.disable, { plugin_id: CONTENT_PLUGIN_ID });
  assert.deepEqual(packOf(await h.kit(), CONTENT_PLUGIN_ID).state, { kind: "disabled" });
  // Taken off at the project settings door, naming the row's installation (S-94, BL-915).
  const rows = await h.invoke<{ plugins: Array<{ plugin_id: string; uninstall_target?: unknown }> }>(pluginInstallActions.installed, {});
  const target = rows.plugins.find(row => row.plugin_id === CONTENT_PLUGIN_ID)!.uninstall_target;
  const removed = await h.f.call(h.f.project.project_id, "/api/plugin-trust/installed/uninstall", { plugin_id: CONTENT_PLUGIN_ID, keep_data: true, target });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  const gone = await h.kit(), header = packOf(gone, CONTENT_PLUGIN_ID);
  assert.deepEqual(header.state, { kind: "uninstalled" });
  assert.equal(header.name, before.name, "named as it was installed, from its kept package, not by its UUID");
  assert.notEqual(header.name, CONTENT_PLUGIN_ID);
  assert.deepEqual([header.roles, header.skills, header.mcp, header.tools], [[], [], [], []], "only the header is left");
  assert.equal(gone.entries.some((row: KitEntry) => row.pack === header.pack_id), false);
});

test("kit tools have localized labels and descriptions without changing the reference, effects or permissions", { timeout: 120_000 }, async t => {
  const h = await kitHost(t);
  const tools = async (locale: "zh" | "en" | "ja") => {
    const catalog = await h.kit({ ...h.person, locale });
    return new Map(catalog.entries.flatMap(entry => entry.kind === "tool" ? [[entry.ref.tool, entry] as const] : []));
  };
  const zh = await tools("zh"), en = await tools("en"), ja = await tools("ja");
  for (const tool of AGENT_TOOLS) {
    const rows = [zh, en, ja].map(entries => entries.get(tool.name)!);
    for (const row of rows) {
      assert.equal(row.key, rows[0]!.key, tool.name);
      assert.equal(row.tool.writes, tool.writes);
      assert.equal(row.tool.origin, tool.origin);
      assert.deepEqual(row.declares, rows[0]!.declares);
      assert.ok(row.name.trim() && row.name !== tool.name && row.description.trim(), tool.name);
    }
    assert.equal(new Set(rows.map(row => row.name)).size, 3, tool.name);
    assert.equal(new Set(rows.map(row => row.description)).size, 3, tool.name);
  }
});

test("ROLE-15: personal and project role links use the reader's language without translating the person's title", { timeout: 120_000 }, async t => {
  const h = await kitHost(t);
  const title = "校对 · Proofreader 🌱";
  const { character } = await h.invoke<{ character: { character_id: string } }>(charactersActions.create, { title, instructions: "核对事实", host_tools: null });
  await h.invoke(charactersActions.memberAdd, { character_id: character.character_id });
  const labels = new Set<string>();
  for (const locale of ["zh", "en", "ja"] as const) {
    const { entries } = await h.kit({ ...h.person, locale });
    const roles = entries.filter(row => row.source.kind === "character" && row.name === title);
    assert.deepEqual(roles.map(row => row.scope).sort(), ["home", "project"]);
    const label = workbenchDisplayReader(locale).text({ owner: workbenchPlatformText.owner, key: "workbench.settings-sections.characters" });
    labels.add(label);
    for (const role of roles) {
      assert.equal(role.description, "");
      assert.deepEqual(role.manage, { href: "/settings/characters", label });
    }
  }
  assert.equal(labels.size, 3, "each language has its own name for the Characters settings page");
});

// Three languages: where a prompt is used, each platform source's own name, and system reporter titles come in the reader's language.
test("an English reader sees where each prompt is used and each platform source's name in English", { timeout: 120_000 }, async t => {
  const h = await kitHost(t);
  await h.invoke(charactersActions.create, { title: "核对者", instructions: "核对事实", host_tools: null });
  const kit = await h.kit({ ...h.person, locale: "en" });
  const prompts = kit.entries.filter(row => row.kind === "prompt");
  // A person's own role and a plugin's are managed at one place, named once in the reader's language.
  const roleLinks = kit.entries.filter(row => row.kind === "role" && row.manage?.href === "/settings/characters");
  assert.ok(roleLinks.some(row => row.pack === "system:characters") && roleLinks.some(row => row.pack !== "system:characters"), "both kinds of role link to Characters");
  assert.equal(new Set(roleLinks.map(row => row.manage!.label)).size, 1, "one name for the place");
  assert.doesNotMatch(roleLinks[0]!.manage!.label, /\p{Script=Han}/u);
  assert.ok(prompts.some(row => row.where.includes("Coding commit message")), "a plugin's place, in its own words");
  assert.ok(prompts.some(row => row.source.kind === "system" && row.source.title === "External AI sessions" && row.where.includes("“Organize sessions” in External AI sessions")),
    "a platform source's name and place");
  assert.equal(prompts.some(row => row.ref.owner_id === "system.shelf"), false, "what a Shelf recipe does is changed in Settings > Shelf, not here");
  assert.ok(prompts.filter(row => row.reporter.provider_id === "system.agent-definitions").every(row => row.reporter.title === "Prompts and roles"),
    "system reporter title translates via provider.title_text in English");
  assert.equal(prompts.some(row => row.where.some(place => /[一-鿿]/u.test(place))), false, "no place left in Chinese");

  const jaKit = await h.kit({ ...h.person, locale: "ja" });
  const jaPrompts = jaKit.entries.filter(row => row.kind === "prompt");
  assert.ok(jaPrompts.some(row => row.where.includes("Coding のコミットメッセージ")), "a plugin's place, in its own words, in Japanese");
  assert.ok(jaPrompts.filter(row => row.reporter.provider_id === "system.agent-definitions").every(row => row.reporter.title === "プロンプトとロール"),
    "system reporter title translates via provider.title_text in Japanese");
});

test("CPK-03: the global kit shows the personal partition's enabled packs and names their prompts from the installation", { timeout: 120_000 }, async t => {
  const h = await kitHost(t);
  const named = packOf(await h.kit(), SCHEDULE).name;
  const home = { ...h.person, project_id: null };
  const readHomeKit = () => runWithLocale("zh", () => h.f.host.homeActionClient().invoke(home, { capability_id: kitCatalogActions.list.capability_id }, {})) as Promise<KitCatalog>;
  const kit = await readHomeKit();
  const header = packOf(kit, SCHEDULE);
  assert.equal(header.name, named, "named as in the project, not by its UUID");
  // The default member's durable Home row is only "installed". Its enabled state belongs to the personal partition.
  assert.equal(readHomePluginInstallations(h.f.home, { installId: header.source!.install_id })[0]?.state, "installed", "reading the kit preserves the Home lifecycle");
  assert.deepEqual(header.state, { kind: "active" }, "enabled in personal space: active at Home, not disabled");
  assert.equal(packOf(kit, CODING), undefined, "project-only built-in plugin must not leak into Home as disabled");

  // A project-only package installed in f.project also must not leak into Home as disabled.
  await h.install();
  assert.equal(packOf(await readHomeKit(), CONTENT_PLUGIN_ID), undefined, "project-only package must not leak into Home");

  // Generic across storage modes: enabling a `databases.partition` plugin (`todo`) in both f.project (so its install row exists) and
  // personal space makes it active at Home too; removing a plugin from personal space removes it from Home.
  type PartitionPlugins = { projects: Array<{ project_id: string; revision: string }> };
  const revisionOf = async (projectId: string) => (await h.f.web.get<PartitionPlugins>("/api/settings/project-plugins")).projects.find(row => row.project_id === projectId)!.revision;
  await h.f.web.post(`/api/settings/projects/${encodeURIComponent(h.f.project.project_id)}/plugins`, { plugin_id: builtinPluginUuid("todo"), expected_revision: await revisionOf(h.f.project.project_id) });
  await h.kit();
  await h.f.web.post("/api/settings/projects/personal/plugins", { plugin_id: builtinPluginUuid("todo"), expected_revision: await revisionOf("personal") });
  const withTodo = await readHomeKit();
  const todoPack = packOf(withTodo, TODO);
  assert.deepEqual(todoPack?.state, { kind: "active" }, "a databases.partition built-in enabled in personal space is active at Home");
  const todoPrompts = withTodo.entries.filter(row => row.kind === "prompt" && row.source.kind === "plugin" && row.source.plugin_id === TODO);
  const sources = todoPrompts.map(row => row.source.kind === "plugin" ? row.source.title : "");
  assert.ok(sources.length > 0, "its prompts are listed");
  assert.equal(sources.includes(TODO), false, "no source titled by its UUID");
  assert.ok(todoPrompts.every(row => row.availability.available), "enabled personal-space plugin prompts are available at Home");
  const homeActions = h.f.host.homeActionClient();
  const { skills } = await homeActions.invoke(home, skillCatalogActions.list, {}) as { skills: SkillCatalogEntry[] };
  const todoSkills = skills.filter(skill => skill.pack.plugin_id === TODO);
  assert.deepEqual(todoSkills.map(skill => skill.ref.skill_id).sort(), ["todo-advance", "todo-find-work", "todo-organize"]);
  assert.ok(todoSkills.every(skill => skill.availability.available), "the personal catalog lists every enabled method");
  assert.deepEqual(new Set(entriesOf(withTodo, todoPack.skills).map(row => row.kind === "skill" && row.skill)), new Set(todoSkills));
  const refs = todoSkills.map(skill => skill.ref);
  const { results } = await homeActions.invoke(home, skillCatalogActions.readBodies, { refs }) as { results: SkillBodyReadResult[] };
  assert.deepEqual(results, refs.map(ref => ({ ref, ok: false, reason: "plugin_disabled" })), "displaying a partition member does not activate its ordinary methods in the Home runtime");
  const personal = await runWithLocale("zh", () => h.f.host.homeActionClient().invoke(home, pluginInstallActions.homeInstalled, {})) as { plugins: Array<{ plugin_id: string }> };
  const members = personal.plugins.map(plugin => plugin.plugin_id);
  assert.ok(members.includes(TODO) && members.includes(SCHEDULE), "the personal plugin list includes members of both storage types");
  assert.ok(!members.includes(CODING) && !members.includes(CONTENT_PLUGIN_ID), "the personal plugin list excludes project-only members");

  // The same installed package, added to the personal partition by UUID, now offers its declared Skill there.
  await h.f.web.post("/api/settings/projects/personal/plugins", { plugin_id: CONTENT_PLUGIN_ID, expected_revision: await revisionOf("personal") });
  const withPackage = await readHomeKit();
  assert.deepEqual(packOf(withPackage, CONTENT_PLUGIN_ID)?.state, { kind: "active" });
  assert.ok(withPackage.entries.some(row => row.kind === "skill" && row.skill.pack.plugin_id === CONTENT_PLUGIN_ID && row.availability.available));

  await h.f.web.delete("/api/settings/projects/personal/plugins", { plugin_id: builtinPluginUuid("schedule"), expected_revision: await revisionOf("personal") });
  assert.equal(packOf(await readHomeKit(), SCHEDULE), undefined, "removing a plugin from personal space removes it from Home AI kits");
  await h.f.web.post("/api/settings/projects/personal/plugins", { plugin_id: builtinPluginUuid("schedule"), expected_revision: await revisionOf("personal") });
  assert.deepEqual(packOf(await readHomeKit(), SCHEDULE)?.state, { kind: "active" }, "re-enabling it in personal space makes it active at Home again");
});

test("CPK-03: in project scope, project A does not see a package installed only in project B, while a personal Skill pack stays visible in both", { timeout: 120_000 }, async t => {
  const h = await kitHost(t);
  const otherRef = molisWorkHostProjectReference({ databasePath: h.f.other.database_path, projectId: h.f.other.project_id });
  const otherClient = h.f.host.actionClient(otherRef);
  const otherPerson: ActionCallContext = { ...h.person, project_id: h.f.other.project_id };
  const otherInvoke = <Output = unknown>(definition: { capability_id: string }, input: unknown) =>
    runWithLocale("zh", () => otherClient.invoke(otherPerson, { capability_id: definition.capability_id }, input)) as Promise<Output>;

  // Install a project-scoped package only in project B (`h.f.other`).
  const projectPreview = await otherInvoke<{ preview_id: string }>(pluginInstallActions.preview, { bundle: contentBundle(packageAuthor()) });
  await otherInvoke(pluginInstallActions.confirm, { preview_id: projectPreview.preview_id, consent: true });

  const otherKit = await otherInvoke<KitCatalog>(kitCatalogActions.list, {});
  assert.ok(packOf(otherKit, CONTENT_PLUGIN_ID), "project B sees the package installed in project B");
  assert.ok(otherKit.entries.some(row => row.source.kind === "plugin" && row.source.plugin_id === CONTENT_PLUGIN_ID), "project B lists its entries");

  const projectAKit = await h.kit();
  assert.equal(packOf(projectAKit, CONTENT_PLUGIN_ID), undefined, "project A must not see a package installed only in project B");
  assert.equal(projectAKit.entries.some(row => row.source.kind === "plugin" && row.source.plugin_id === CONTENT_PLUGIN_ID), false, "project A must not leak entries from project B's package");

  // A personal Skill pack (`scope: "home"`) confirmed from project B stays visible in every project.
  const PERSONAL_PACK_ID = "884fd18d-8ea6-41e0-a481-49b57b410149";
  const personalPreview = await otherInvoke<{ preview_id: string }>(pluginInstallActions.preview, {
    bundle: contentBundle(packageAuthor(), { pluginId: PERSONAL_PACK_ID, scope: "home" }),
  });
  await otherInvoke(pluginInstallActions.confirm, { preview_id: personalPreview.preview_id, consent: true });
  assert.ok(packOf(await h.kit(), PERSONAL_PACK_ID), "project A sees a personal Skill pack confirmed from project B");
});

test("CPK-04: prompts count their recent uses with the rows kept per key; tools are never counted; characters say their last run", { timeout: 120_000 }, async t => {
  const h = await kitHost(t);
  const kit = await h.kit();
  for (const row of kit.entries) {
    if (row.kind === "prompt") assert.ok(row.usage.kind === "none" || row.usage.kind === "recent" && "rows_per_key" in row.usage.kept && row.usage.kept.rows_per_key === 200, row.key);
    if (row.kind === "tool") assert.equal(row.usage.kind, "not_counted", row.key);
    if (row.kind === "role" && row.source.kind === "character") assert.ok(["last_only", "none"].includes(row.usage.kind), row.key);
  }
});

test("CPK-13: an instruction naming a role its owner does not declare refuses the owner's registration", () => {
  const instruction = instructionPrompt("brief", "写一份简报。", { role_id: "ghost" });
  assert.throws(() => pluginAgentRegistration({ manifest: { prompts: declarationsOf([instruction]), plugin_uuid: "27490d71-e2f2-4c02-9c6f-4f725cd65e98" }, prompt_bodies: bodiesOf([instruction]) } as never,
    { kind: "plugin", plugin_id: "27490d71-e2f2-4c02-9c6f-4f725cd65e98", title: "Brief" } as never),
  (error: { code?: string; details?: Record<string, unknown> }) => error.code === "prompts.instruction_role_unknown" && error.details?.role_id === "ghost");
});

test("CPK-14: a Skill whose requirement is not met puts its pack in attention pointing at it; a tool two packs' roles name is one entry in both", { timeout: 120_000 }, async t => {
  const h = await kitHost(t);
  await h.install(contentBundle(packageAuthor(), { requires: [{ capability_id: "nowhere.connection", optional: false, reason: "需要一个连接" }] }));
  const kit = await h.kit(), content = packOf(kit, CONTENT_PLUGIN_ID);
  assert.equal(content.state.kind, "attention");
  assert.deepEqual(content.state.kind === "attention" && content.state.items.map(item => item.entry), content.skills);
  const coding = packOf(kit, CODING), shared = coding.tools.find(key => kit.packs.find(pack => pack.pack_id === "system:builtin")!.tools.includes(key))!;
  const tool = entry(kit, shared);
  assert.equal(kit.entries.filter(row => row.key === shared).length, 1);
  assert.ok(tool.kind === "tool" && tool.in_packs?.includes("system:builtin") && tool.in_packs.includes(coding.pack_id));
});

test("F-horiz-runtime-35 gatherKit strips traversal manage.href, propagates caller AbortError, and counts 65+ unavailable roles in pack state", async () => {
  const PLUGIN_ID = "462aa182-3b62-4e01-95f1-db606a3e6083";
  const PLUGIN_SOURCE = { kind: "plugin", plugin_id: PLUGIN_ID, title: "Guard", install_id: "i-guard", publisher_label: "Guard" } as const;
  const SYSTEM_WORDS = {
    "system:builtin": { name: "Molis Work 自带", description: "内置能力" },
    "system:characters": { name: "你的角色", description: "角色" },
  } as const;
  const NONE = { tools: [], permissions: [], connector_categories: [] };
  const makeView = (provider_id: string, plugin?: { plugin_id: string; install_id: string }): ActionView => ({
    capability_id: `${provider_id}.kit.report`, 
    provider: plugin
      ? { provider_id, title: provider_id, kind: "plugin", plugin_id: plugin.plugin_id, plugin_install_id: plugin.install_id }
      : { provider_id, title: provider_id, kind: "system" },
    action: { input_type: KIT_REPORT_INPUT_TYPE, output_type: KIT_REPORT_OUTPUT_TYPE },
    availability: { available: true },
  }) as never;
  const makePrompt = (entry_id: string, href: string, extra: Record<string, unknown> = {}): KitReportedEntry => ({
    kind: "prompt", entry_id, name: entry_id, description: "", version: { label: "1" }, declares: NONE,
    scope: "project", where: [], availability: { available: true }, usage: { kind: "none" }, export: "none",
    manage: { href, label: "管理" }, ref: { owner_id: PLUGIN_ID, prompt_id: entry_id },
    prompt: { use: "agent", edited: false, roles: [] }, ...extra,
  }) as KitReportedEntry;

  // 1. Path traversal / backslash / encoded-dot manage links are stripped for both plugin and host reporters.
  const views = [
    makeView("plugin-install"),
    makeView("plugin.reporter", { plugin_id: PLUGIN_ID, install_id: "i-guard" }),
    makeView("system.agent-definitions"),
  ];
  const reports: Record<string, KitReport> = {
    "plugin-install": { entries: [], packs: [{ source: PLUGIN_SOURCE, description: "", status: "enabled" }] },
    "plugin.reporter": { entries: [
      makePrompt("ok-root", `/plugins/${PLUGIN_ID}`),
      makePrompt("ok-sub", `/plugins/${PLUGIN_ID}/tabs/prompts?v=1#top`),
      makePrompt("escape-settings", `/plugins/${PLUGIN_ID}/../../settings/security`),
      makePrompt("escape-other", `/plugins/${PLUGIN_ID}/../4195638c-0ef3-4d89-9f95-e97baad5e8c8`),
      makePrompt("escape-pct", `/plugins/${PLUGIN_ID}/%2e%2e/other`),
      makePrompt("escape-pct-upper", `/plugins/${PLUGIN_ID}/%2E%2E/settings`),
      makePrompt("escape-backslash", `/plugins/${PLUGIN_ID}\\..\\other`),
      makePrompt("escape-ctrl", `/plugins/${PLUGIN_ID}/ok\n`),
    ] },
    "system.agent-definitions": { entries: [
      makePrompt("sys-ok", "/settings/prompts", { source: { kind: "system", module: "agent-host", title: "Molis" }, pack: "system:builtin" }),
      makePrompt("sys-proj-ok", "/projects/p1/settings/plugins", { source: { kind: "system", module: "agent-host", title: "Molis" }, pack: "system:builtin" }),
      makePrompt("sys-escape-dot", "/settings/../../plugins/evil", { source: { kind: "system", module: "agent-host", title: "Molis" }, pack: "system:builtin" }),
      makePrompt("sys-escape-pct", "/settings/%2e%2e/plugins/evil", { source: { kind: "system", module: "agent-host", title: "Molis" }, pack: "system:builtin" }),
      makePrompt("sys-escape-bs", "/settings\\..\\plugins/evil", { source: { kind: "system", module: "agent-host", title: "Molis" }, pack: "system:builtin" }),
    ] },
  };
  const caller: ActionCallContext = { actor_id: "web-user", project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  const gathered = await gatherKit(caller, {
    discover: async () => views,
    invoke: async (_ctx: ActionCallContext, ref: { provider_id?: string }) => reports[ref.provider_id!],
  } as never, SYSTEM_WORDS);
  const manageByName = Object.fromEntries(gathered.entries.map(row => [row.name, row.manage?.href ?? null]));
  assert.deepEqual(manageByName, {
    "ok-root": `/plugins/${PLUGIN_ID}`,
    "ok-sub": `/plugins/${PLUGIN_ID}/tabs/prompts?v=1#top`,
    "escape-settings": null,
    "escape-other": null,
    "escape-pct": null,
    "escape-pct-upper": null,
    "escape-backslash": null,
    "escape-ctrl": null,
    "sys-ok": "/settings/prompts",
    "sys-proj-ok": "/projects/p1/settings/plugins",
    "sys-escape-dot": null,
    "sys-escape-pct": null,
    "sys-escape-bs": null,
  });

  // 2. Caller signal abort propagates AbortError directly instead of turning into actions.timeout issues.
  const abort = new AbortController();
  const started = Promise.withResolvers<void>();
  const abortedCall = gatherKit({ ...caller, signal: abort.signal }, {
    discover: async () => [makeView("system.skills")],
    invoke: async () => { started.resolve(); return await new Promise(() => {}); },
  } as never, SYSTEM_WORDS);
  await started.promise;
  abort.abort();
  await assert.rejects(abortedCall, (error: unknown) => error instanceof Error && error.name === "AbortError");

  // Every reported role appears in the pack, including the 65th role that needs attention.
  const manyRoles: KitReportedEntry[] = Array.from({ length: 65 }, (_, index) => ({
    kind: "role", entry_id: `role-${index}`, name: `Role ${index}`, description: "",
    declares: NONE, scope: "project", where: [], usage: { kind: "none" }, export: "none",
    availability: index === 64 ? { available: false, reason: "第 65 个角色不可用" } : { available: true },
    ref: { kind: "plugin", owner_id: PLUGIN_ID, role_id: `r${index}` },
    role: { subagent: false, host_tools: [] },
  })) as KitReportedEntry[];
  const large = await gatherKit(caller, {
    discover: async () => [makeView("plugin-install"), makeView("plugin.reporter", { plugin_id: PLUGIN_ID, install_id: "i-guard" })],
    invoke: async (_ctx: ActionCallContext, ref: { provider_id?: string }) => ref.provider_id === "plugin-install"
      ? { entries: [], packs: [{ source: PLUGIN_SOURCE, description: "", status: "enabled" }] }
      : { entries: manyRoles },
  } as never, SYSTEM_WORDS);
  const guardPack = large.packs.find(pack => pack.pack_id === "plugin:i-guard")!;
  assert.deepEqual(guardPack.roles.map(row => row.role), manyRoles.map(entry => `plugin.reporter/${entry.entry_id}`));
  assert.equal(guardPack.state.kind, "attention");
  assert.ok(guardPack.state.kind === "attention" && guardPack.state.items.some(item => item.entry === "plugin.reporter/role-64"));
});

test("B-12 gatherKit lists only the reporters, each read anew: a grant taken back or a plugin turned off shows on the very next gather", async () => {
  const PLUGIN_ID = "6f0f3c55-1d8e-4b8a-9a43-0c3f1b1f6a21";
  const SOURCE = { kind: "plugin", plugin_id: PLUGIN_ID, title: "Notes", install_id: "i-notes", publisher_label: "Notes" } as const;
  const WORDS = { "system:builtin": { name: "Molis Work 自带", description: "内置能力" }, "system:characters": { name: "你的角色", description: "角色" } } as const;
  const reporterView = (provider_id: string, available: boolean, plugin?: boolean): ActionView => ({
    capability_id: `${provider_id}.kit.report`, 
    provider: plugin
      ? { provider_id, title: provider_id, kind: "plugin", plugin_id: PLUGIN_ID, plugin_install_id: "i-notes" }
      : { provider_id, title: provider_id, kind: "system" },
    action: { input_type: KIT_REPORT_INPUT_TYPE, output_type: KIT_REPORT_OUTPUT_TYPE },
    availability: available ? { available: true } : { available: false, code: "actions.forbidden", text_key: "common.error.forbidden", reason: "Grant revoked" },
  }) as never;
  const prompt = {
    kind: "prompt", entry_id: "brief", name: "brief", description: "", version: { label: "1" },
    declares: { tools: [], permissions: [], connector_categories: [] }, scope: "project", where: [], availability: { available: true },
    usage: { kind: "none" }, export: "none", ref: { owner_id: PLUGIN_ID, prompt_id: "brief" }, prompt: { use: "agent", edited: false, roles: [] },
  } as unknown as KitReportedEntry;
  // What the Host holds right now: whether the plugin's reporter is there (enabled) and may answer (granted).
  const now = { enabled: true, granted: true };
  const asked: string[] = [];
  const client = {
    discover: async () => assert.fail("the kit lists its reporters, not the whole directory"),
    discoverMatching: (_context: ActionCallContext, select: (definition: never) => boolean) => [
      reporterView("plugin-install", true),
      ...now.enabled ? [reporterView("notes.reporter", now.granted, true)] : [],
      { ...reporterView("notes.other", true), action: { input_type: "notes.query", output_type: "notes.answer" } } as ActionView,
    ].filter(view => select({ action: view.action } as never)),
    invoke: async (_context: ActionCallContext, ref: { provider_id?: string }) => {
      asked.push(ref.provider_id!);
      return ref.provider_id === "plugin-install" ? { entries: [], packs: [{ source: SOURCE, description: "", status: "enabled" }] } : { entries: [prompt] };
    },
  };
  const caller: ActionCallContext = { actor_id: "web-user", project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  const names = (catalog: KitCatalog) => catalog.entries.map(entry => entry.name);

  assert.deepEqual(names(await gatherKit(caller, client as never, WORDS)), ["brief"]);
  assert.deepEqual(asked.sort(), ["notes.reporter", "plugin-install"], "only the reporters are asked; another action is never listed or called");

  now.granted = false; asked.length = 0;
  const revoked = await gatherKit(caller, client as never, WORDS);
  assert.deepEqual(names(revoked), [], "a grant taken back shows at the next gather");
  assert.deepEqual(asked, ["plugin-install"], "the reporter whose grant was taken back is not called");
  assert.deepEqual(revoked.issues.map(issue => [issue.provider_id, issue.message]), [["notes.reporter", "actions.forbidden"]]);

  now.granted = true; now.enabled = false;
  const disabled = await gatherKit(caller, client as never, WORDS);
  assert.deepEqual([names(disabled), disabled.issues], [[], []], "a plugin turned off leaves nothing behind at the next gather");
});

const rejectsCode = (code: string) => (error: unknown) => (error as { code?: string }).code === code;

// 「导出这个包」 (specs/archive/capability-pack/contract-design.md §4.9, CPK-06): a content package exactly as kept, installed again elsewhere with the
// same UUID and package contents; the person's prompt edits out to a file and back row by row.
test("a blank row refuses the whole import at preview and leaves only the earlier valid file to confirm", async t => {
  const h = await kitHost(t), { prompts } = homeAgentDefinitions(h.f.home);
  const db = new DatabaseSync(join(h.f.home, "home", "home.db"), { readOnly: true });
  t.after(() => db.close());
  const owner_id = "system:knowledge", key = `${owner_id}/knowledge.locate`;
  const row = (prompt_id: string, body: string) => ({ owner_id, prompt_id, title: "Prompt", base_hash: prompts.defaultHash(`${owner_id}/${prompt_id}`), body });
  const preview = (...overrides: PromptOverridesFile["overrides"]) =>
    h.invoke<{ preview_id: string; rows: Array<{ row_id: string }> }>(promptOverrideActions.preview,
      { file: { format: "molis.prompt-overrides", format_version: 1, exported_at: new Date().toISOString(), overrides } });
  const exact = " \n\t\uFEFFKeep these spaces.\u3000\n ";
  const held = await preview(row("knowledge.locate", exact));
  const snapshot = () => ["prompt_edits", "prompt_edit_history", "personal_prompt_edits_replica_changes",
    "personal_prompt_edits_replica_outbox"].map(table => db.prepare(`SELECT * FROM ${table}`).all());
  const before = snapshot();
  for (const blank of ["", "  ", "\n", "\t", "\uFEFF", "\u3000", " \n\t\uFEFF\u3000"]) {
    await assert.rejects(preview(row("knowledge.organize", "Also skipped"), row("knowledge.locate", blank)), rejectsCode("actions.input_invalid"));
    assert.deepEqual(snapshot(), before);
  }
  const done = await h.invoke<{ applied: unknown[] }>(promptOverrideActions.confirm, { preview_id: held.preview_id, row_ids: [held.rows[0]!.row_id] });
  assert.deepEqual(done.applied, [{ key, revision: 1 }]);
  assert.equal(prompts.edit(key)!.body, exact);
  assert.equal(db.prepare("SELECT body FROM prompt_edit_history WHERE key = ?").get(key)!.body, exact);
});

test("CPK-06: a content package exports as kept and installs in another Home with the same UUID and package contents; a code package, preinstalled or not, is not exported", { timeout: 180_000 }, async t => {
  const a = await kitHost(t), b = await kitHost(t), publisher = packageAuthor(), bundle = contentBundle(publisher);
  await a.install(bundle);
  const packs = (await a.kit()).packs, content = packs.find(pack => pack.source?.plugin_id === CONTENT_PLUGIN_ID)!;
  assert.equal(content.export.package, true);
  const file = await a.invoke<PluginPackageExport>(pluginPackageExport, { install_id: content.source!.install_id });
  assert.deepEqual(JSON.parse(file.content), bundle, "the bundle as installed");
  const installed = await b.install(JSON.parse(file.content));
  assert.equal(installed.plugin_id, file.plugin_id);
  const coding = packs.find(pack => pack.source?.plugin_id === CODING)!;
  assert.equal(coding.export.package, false);
  // 129-6 ⑤a: the same answer as for any code package.
  await assert.rejects(a.invoke(pluginPackageExport, { install_id: coding.source!.install_id }), {
    code: "plugin.export_unavailable", text_key: "workbench.plugin-package.error.content-only", details: { reason: "not_content_package" },
  });
});

test("CPK-06: prompt edits go out to a file and back row by row; a file written against another default comes back marked", { timeout: 120_000 }, async t => {
  const h = await kitHost(t);
  const empty = await h.invoke<PromptOverridesFile>(promptOverrideActions.export, {});
  assert.deepEqual(empty.overrides, [], "nothing edited yet");
  const prompt = (await h.kit()).entries.find(row => row.kind === "prompt")!;
  if (prompt.kind !== "prompt") throw new Error("no prompt");
  const key = `${prompt.ref.owner_id}/${prompt.ref.prompt_id}`;
  const fileOf = (base_hash: string, body: string): PromptOverridesFile => ({ format: "molis.prompt-overrides", format_version: 1, exported_at: new Date().toISOString(),
    overrides: [{ ...prompt.ref, title: "文件里的标题", base_hash, body }] });
  type Preview = { preview_id: string; rows: Array<{ row_id: string; status: string; title: string; diff: { rows: unknown[] } }> };
  const stale = await h.invoke<Preview>(promptOverrideActions.preview, { file: fileOf(promptHash("另一份默认"), "改过的正文") });
  assert.equal(stale.rows[0]!.status, "default_changed");
  assert.notEqual(stale.rows[0]!.title, "文件里的标题", "the register's title, not the file's");
  const body = "改过的正文\n" + "📗".repeat(20_001) + "末尾";
  const fresh = await h.invoke<Preview>(promptOverrideActions.preview, { file: fileOf(homeAgentDefinitions(h.f.home).prompts.view(key).default_hash, body) });
  assert.equal(fresh.rows[0]!.status, "applicable");
  assert.ok(fresh.rows[0]!.diff.rows.length > 0);
  // No clock on a preview: the person's newer preview takes the place of the earlier one, so only one is held each.
  await assert.rejects(h.invoke(promptOverrideActions.confirm, { preview_id: stale.preview_id, row_ids: [stale.rows[0]!.row_id] }), rejectsCode("prompts.overrides_preview_unknown"));
  const done = await h.invoke<{ applied: Array<{ key: string; revision: number }> }>(promptOverrideActions.confirm, { preview_id: fresh.preview_id, row_ids: [fresh.rows[0]!.row_id] });
  assert.deepEqual(done.applied.map(row => row.key), [`${prompt.ref.owner_id}/${prompt.ref.prompt_id}`]);
  const out = await h.invoke<PromptOverridesFile>(promptOverrideActions.export, {});
  assert.deepEqual(out.overrides.map(row => [row.owner_id, row.prompt_id, row.body]), [[prompt.ref.owner_id, prompt.ref.prompt_id, body]]);
  const again = await h.invoke<Preview>(promptOverrideActions.preview, { file: out });
  assert.equal(again.rows[0]!.status, "same");

  const first = { ...out.overrides[0]!, body: "先核实原资料" }, second = { ...first, body: "请检查日期" };
  const choices = await h.invoke<Preview>(promptOverrideActions.preview, { file: { ...out, overrides: [first, first, second] } });
  assert.equal(choices.rows.length, 3, "the preview includes every row, including repeats");
  await assert.rejects(h.invoke(promptOverrideActions.confirm, { preview_id: choices.preview_id, row_ids: choices.rows.map(row => row.row_id) }), rejectsCode("actions.input_invalid"));
  const selected = await h.invoke<{ applied: Array<{ key: string; revision: number }> }>(promptOverrideActions.confirm, { preview_id: choices.preview_id, row_ids: [choices.rows[0]!.row_id, choices.rows[1]!.row_id] });
  assert.deepEqual(selected.applied, [{ key: done.applied[0]!.key, revision: done.applied[0]!.revision + 1 }]);
  const exported = await h.invoke<PromptOverridesFile>(promptOverrideActions.export, {});
  assert.deepEqual(exported.overrides.map(row => row.body), [first.body]);
});

test("CPK-09 CPK-10 gatherKit recognizes only the contract system reporter ids (no aliases) and admits scenes solely from the skills service", async () => {
  const expectedProviders = [
    SKILLS_PROVIDER_ID,
    KIT_AGENT_DEFINITIONS_PROVIDER_ID,
    KIT_AGENT_TOOLS_PROVIDER_ID,
    CHARACTER_PLUGIN_ID,
    KIT_AGENT_MCP_PROVIDER_ID,
    CONNECTOR_PROVIDER_ID,
    KIT_MCP_ACCESS_PROVIDER_ID,
    PLUGIN_INSTALL_PROVIDER_ID,
  ];
  assert.equal(new Set(expectedProviders).size, expectedProviders.length, "one contract provider id per system reporter, no aliases");
  assert.equal(CONNECTOR_PROVIDER_ID, "system.connectors");
  assert.equal(PLUGIN_INSTALL_PROVIDER_ID, "plugin-install");

  const WORDS = { "system:builtin": { name: "Molis Work 自带", description: "内置能力" }, "system:characters": { name: "你的角色", description: "角色" } } as const;
  const caller: ActionCallContext = { actor_id: "web-user", project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  const makeSystemView = (provider_id: string): ActionView => ({
    capability_id: `${provider_id}.kit.report`,
    provider: { provider_id, title: provider_id, kind: "system" },
    action: { input_type: KIT_REPORT_INPUT_TYPE, output_type: KIT_REPORT_OUTPUT_TYPE },
    availability: { available: true },
  }) as never;

  // 1. Every contract system reporter is recognized and called; an alias or unlisted system provider is ignored and never called.
  const aliases = ["system.connectors.alias", "plugin.install.alias", "system.skills.alias"];
  const called: string[] = [];
  const scene = { scene: "editing", name: "Editing", scope: "project" as const };
  const gathered = await gatherKit(caller, {
    discover: async () => [...expectedProviders, ...aliases].map(makeSystemView),
    invoke: async (_ctx: ActionCallContext, ref: { provider_id?: string }): Promise<KitReport> => {
      called.push(ref.provider_id!);
      if (ref.provider_id === SKILLS_PROVIDER_ID) return { entries: [], scenes: [scene] };
      return { entries: [] };
    },
  } as never, WORDS);
  assert.deepEqual([...called].sort(), [...expectedProviders].sort(), "every contract system reporter is invoked and aliases are never invoked");
  assert.deepEqual(gathered.issues, []);
  assert.deepEqual(gathered.scenes, [scene]);

  // 2. Only SKILLS_PROVIDER_ID may report scenes; every other system reporter is refused by gatherKit.
  for (const other of expectedProviders.filter(id => id !== SKILLS_PROVIDER_ID)) {
    const attempt = await gatherKit(caller, {
      discover: async () => [makeSystemView(other)],
      invoke: async (): Promise<KitReport> => ({ entries: [], scenes: [scene] }),
    } as never, WORDS);
    assert.equal(attempt.scenes, undefined, `${other} must not populate scenes`);
    assert.deepEqual(attempt.issues.map(issue => [issue.provider_id, issue.message]), [[other, "Only the skill service can report scenes"]]);
  }

  // 3. Only PLUGIN_INSTALL_PROVIDER_ID may report pack headers; every other system reporter is refused.
  const packHeader = { source: { kind: "plugin" as const, plugin_id: CONTENT_PLUGIN_ID, title: "Pack", install_id: "i-pack", publisher_label: "Pack" }, description: "", status: "enabled" as const };
  for (const other of expectedProviders.filter(id => id !== PLUGIN_INSTALL_PROVIDER_ID)) {
    const attempt = await gatherKit(caller, {
      discover: async () => [makeSystemView(other)],
      invoke: async (): Promise<KitReport> => ({ entries: [], packs: [packHeader] }),
    } as never, WORDS);
    assert.equal(attempt.packs.some(pack => pack.pack_id === "plugin:i-pack"), false, `${other} must not report pack headers`);
    assert.deepEqual(attempt.issues.map(issue => [issue.provider_id, issue.message]), [[other, "Only the installer can report pack headers"]]);
  }
});
