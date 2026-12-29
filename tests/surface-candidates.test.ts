import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { actionReachesAudience, PERSONAL_SPACE_PROJECT_ID, SEARCH_ENTRIES_INPUT_TYPE, type ActionCallContext, type ActionDefinition, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { surfaceCompositionActions, type SurfaceCandidate } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { ensureSystemAgentService, LOCAL_OWNER_PERMISSIONS, pluginControlActions } from "@molis-ai/molis-work-app-local-host/testing";
import { surfaceCandidates } from "@molis-ai/molis-work-service-surfaces";
import { EXTERNAL_MCP_PERMISSION } from "@molis-ai/molis-work-service-connectors";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { methodBundle, PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { kitHost } from "./fixtures/kit-host.js";
import { MCP_FIXTURE } from "./fixtures/mcp-notes-server.js";

// What a surface can be composed from (62-3; specs/intelligent-surfaces/spec.md §3 principle 4): read from the directories their owners
// already fill, so whatever is installed, connected or enabled is there on the next read, and gone once it is not.

type Candidates = { candidates: SurfaceCandidate[] };
const refOf = (row: SurfaceCandidate) => row.kind === "skill" ? row.skill.skill_id : row.ref;

function view(id: string, action: Partial<ActionDefinition["action"]> = {}, rest: Partial<ActionView> = {}): ActionView {
  return { capability_id: id, operation: "command", provider: { provider_id: "notes", title: "Notes", kind: "plugin" }, availability: { available: true }, ...rest,
    action: { title: `Title of ${id}`, description: `What ${id} does`, kind: "operation", scope: "project", effect: "local_write", audiences: ["user", "agent"], permissions: [], subject_kinds: [],
      input_schema: { type: "object", properties: {} }, ...action } };
}
const skill = (skill_id: string, rest: Partial<SkillCatalogEntry> = {}): SkillCatalogEntry => ({
  ref: { source: { kind: "plugin", plugin_id: "pack" }, skill_id, install_id: "i1" }, name: `Name of ${skill_id}`, description: `How ${skill_id} helps`, applies_to: "assistant", user_invocable: true,
  tools: [], resources: [], connector_categories: [], runs_scripts: false, excerpt: "The opening of its body", pack: { plugin_id: "pack", title: "Pack", publisher_label: "", scope: "project" }, state: "auto",
  settings_revision: 0, availability: { available: true }, ...rest });

test("a candidate is usable now, offered to an AI and open to the person; it says what choosing it means and carries no schema or body", () => {
  assert.deepEqual(surfaceCompositionActions.candidates.action.audiences, ["user"], "62-3: surfaces.candidates remains user-audience only");
  const typed = { input_type: SEARCH_ENTRIES_INPUT_TYPE, effect: "read", kind: "query" } as const;
  const catalogViews = [
    view("notes.add", { subject_kinds: ["note"], input_schema: { type: "object", required: ["text"], properties: { text: { type: "string" } } } }),
    view("notes.find", { effect: "read", kind: "query", input_schema: { type: "object", properties: {}, anyOf: [{ required: ["id"] }, { required: ["title"] }] } }, { operation: "query" }),
    view("notes.send", { effect: "external_send", external: true, execution: { cost: "metered" } }),
    view("mcp.docs.search", { effect: "read", kind: "query" }, { operation: "query" }),
    view("notes.page-form", { audiences: ["user"] }),
    view("notes.round-report", { audiences: ["agent"] }),
    view("notes.locked", {}, { availability: { available: false, code: "actions.forbidden", reason: "Not granted" } }),
    view("notes.search-entries", typed, { operation: "query" }),
    view("notes.typed-command", { input_type: "notes.draft" }),
    view("shelf.items.admit", { input_type: "molis.shelf.admit.v1" }),
    view("personal.quiet.list", { space: "personal", effect: "read", kind: "query" }, { operation: "query" }),
    view("plugin_builder.drafts.create", { scope: "home" }, { provider: { provider_id: "system.plugin-studio", title: "Plugin Studio", kind: "system" } }),
    view("functions.authoring.save", { scope: "home" }, { provider: { provider_id: "system.functions", title: "Judgment rules", kind: "system" } }),
  ];
  const rows = surfaceCandidates(catalogViews, [
    skill("minutes", { when_to_use: "After a meeting" }), skill("named-only", { state: "manual" }),
    skill("turned-off", { state: "off" }), skill("broken", { availability: { available: false, reason: "resource_invalid" } }), skill("background", { user_invocable: false }),
  ], row => row.capability_id.startsWith("mcp."), { project_id: "proj-1" });

  const action = (ref: string, rest: object) => ({ kind: "action", title: `Title of ${ref}`, description: `What ${ref} does`, provider: "Notes", ref, provider_id: "notes", effect: "local_write", subject_kinds: [], needs_input: false, ...rest });
  const method = (skill_id: string, rest: object = {}) => ({ kind: "skill", title: `Name of ${skill_id}`, description: `How ${skill_id} helps`, provider: "Pack", skill: skill(skill_id).ref, applies_to: "assistant", ...rest });
  assert.deepEqual(rows, [
    action("notes.add", { subject_kinds: ["note"], needs_input: true }),
    action("notes.find", { effect: "read", needs_input: true }),
    action("notes.send", { effect: "external_send", consequence: ["external", "cost", "irreversible"] }),
    action("mcp.docs.search", { kind: "mcp_tool", effect: "read" }),
    method("minutes", { when_to_use: "After a meeting" }), method("named-only"),
  ]);

  // In the personal space itself, personal-space actions are kept, while protocol commands and system meta-authoring stay excluded.
  const personalRefs = surfaceCandidates(catalogViews, [], () => false, { project_id: PERSONAL_SPACE_PROJECT_ID }).map(refOf);
  assert.ok(personalRefs.includes("personal.quiet.list"));
  assert.equal(personalRefs.includes("shelf.items.admit"), false);
  assert.equal(personalRefs.includes("plugin_builder.drafts.create"), false);
  assert.equal(personalRefs.includes("functions.authoring.save"), false);
});

test("the list follows the real directories: every usable row is there, and a plugin, a Skill and an MCP server come and go without being named", { timeout: 120_000 }, async t => {
  const h = await kitHost(t), { f } = h;
  const list = async (caller = h.person) => (await h.invoke<Candidates>(surfaceCompositionActions.candidates, {}, caller)).candidates;
  const refs = async () => new Set((await list()).map(refOf));

  // Reconciled with the person's own directory and catalog, so nothing is left out in silence.
  const directory = await h.client.discover(h.person), catalog = await h.invoke<{ skills: SkillCatalogEntry[] }>(skillCatalogActions.list, {});
  const isMetaAuthoring = (row: ActionView) => row.provider.kind === "system" && (row.provider.provider_id === "system.plugin-studio" || row.capability_id.startsWith("functions.authoring."));
  const expected = [
    ...directory.filter(row => row.availability.available && actionReachesAudience(row.action, "agent") && row.action.input_type === undefined && row.action.space !== "personal" && !isMetaAuthoring(row)).map(row => JSON.stringify([row.capability_id, row.provider.provider_id])),
    ...catalog.skills.filter(row => row.availability.available && row.state !== "off").map(row => JSON.stringify(row.ref)),
  ];
  assert.ok(expected.length > 50);
  assert.deepEqual((await list()).map(row => JSON.stringify(row.kind === "skill" ? row.skill : [row.ref, row.provider_id])).sort(), expected.sort());

  // Even when the owner holds full local permissions, protocol commands (shelf.items.admit), personal-space actions, and system meta-authoring stay out of project candidates.
  const fullOwner = { ...h.person, permissions: [...new Set([...h.person.permissions, ...LOCAL_OWNER_PERMISSIONS])] };
  const ownerCandidates = await list(fullOwner);
  assert.equal(ownerCandidates.some(row => row.kind !== "skill" && row.ref === "shelf.items.admit"), false);
  assert.equal(ownerCandidates.some(row => row.kind !== "skill" && row.provider_id === "system.plugin-studio"), false);
  assert.equal(ownerCandidates.some(row => row.kind !== "skill" && row.ref.startsWith("functions.authoring.")), false);
  const fullDir = await h.client.discover(fullOwner);
  const personalIds = new Set(fullDir.filter(row => row.action.space === "personal").map(row => row.capability_id));
  assert.ok(personalIds.size > 0, "directory includes personal-space actions to verify filtering");
  assert.equal(ownerCandidates.some(row => row.kind !== "skill" && personalIds.has(row.ref)), false, "project candidates exclude space='personal' actions");

  // One installed package brings an action and a Skill; nothing here or in the product names it.
  await h.install(methodBundle());
  const added = (await list()).find(row => refOf(row) === PACKAGE_ACTIONS.add);
  assert.deepEqual(added && { kind: added.kind, provider: added.provider }, { kind: "action", provider: "Example notes" });
  const { ref } = (await h.invoke<{ skills: SkillCatalogEntry[] }>(skillCatalogActions.list, {})).skills.find(row => row.pack.plugin_id === PACKAGE_PLUGIN_ID)!;
  const turn = (state: "auto" | "off") => h.invoke(skillCatalogActions.setState, { scope: "project", install_id: ref.install_id, skill_id: ref.skill_id, state });
  await turn("auto");
  assert.equal((await refs()).has(ref.skill_id), true);
  await turn("off");
  assert.equal((await refs()).has(ref.skill_id), false);
  await h.invoke(pluginControlActions.disable, { plugin_id: PACKAGE_PLUGIN_ID });
  assert.equal((await refs()).has(PACKAGE_ACTIONS.add), false);

  await writeFile(join(f.directory, "server.mjs"), MCP_FIXTURE);
  const agents = ensureSystemAgentService(f.host, f.home);
  await agents.ready;
  const mcp = async <Output>(path: string, body: object) => {
    const answer = await f.call<Output>(f.project.project_id, `/api/plugins/${builtinPluginUuid("coding")}/mcp${path}`, body);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body;
  };
  const allowed = { ...h.person, permissions: [...h.person.permissions, EXTERNAL_MCP_PERMISSION] };
  const tools = async (caller: ActionCallContext = allowed) => (await list(caller)).filter(row => row.provider === "Review notes").map(row => ({ kind: row.kind, title: row.title }));
  const { server } = await mcp<{ server: { id: string } }>("", { expected_version: 0, label: "Review notes", enabled: true, connect_timeout_ms: 5000, idle_timeout_ms: 5000, transport: "stdio",
    workspace_id: f.workspaceId, executable: "node", argv: ["server.mjs"] });
  await mcp(`/${server.id}/control`, { action: "connect" });
  assert.deepEqual(await tools(), [{ kind: "mcp_tool", title: "record_review_note" }]);
  assert.deepEqual(await tools(h.person), [], "a caller who may not reach outside servers is not told of their tools");
  await mcp(`/${server.id}/control`, { action: "remove" });
  assert.deepEqual(await tools(), []);
});
