import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";
import { EXACT, typeErrors } from "./contract-types.js";
import { MCP_TOOLS, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { materialsActions, type MaterialsCaptureResult } from "@molis-ai/molis-work-contracts/platform/project-materials";
import * as contract from "@molis-ai/molis-work-plugin-goals/contract";
import * as goals from "@molis-ai/molis-work-plugin-goals";
import { goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { GoalEventFacts } from "@molis-ai/molis-work-plugin-goals/module";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { catalogPorts, catalogProject } from "./fixtures/catalog-host.js";
import { initializeBoard } from "./fixtures/goals-board.js";

// PG-111 for Goals and BL-781 (T-112): Goals' contracts belong to Goals, and the event facts API no longer carries the
// state and intent calls that the facade only forwarded.

const FACTS_API = ["configure", "intent", "isEventStateOwner", "listEvents", "listLatestEvents", "listLatestReports",
  "listLatestTimeline", "readConfig", "readEvent", "readIntentSourceKind", "readObservedEventCursor", "readRequirementLinks", "report",
  "runImmediate", "state"];
const STATE_API = ["adoptOwner", "applyConcern", "citeDecision", "readProgressReceipt", "readWorkState", "readWorkStatus", "recordNote", "recordProgress",
  "recordTrustedDecision", "requestDecision", "resumeWork", "setAgreement", "submitClosure"];
const INTENT_API = ["recordArtifacts", "remember", "replay"];

test("RAC-1772: the event facts API holds facts, and the state and intent calls are reached through state and intent", () => {
  const union = (names: readonly string[]) => names.map(name => JSON.stringify(name)).join(" | ");
  assert.deepEqual(typeErrors("goals-contract-types", `
    import type { GoalEventFactsApi, GoalEventStateApi, GoalEventIntentApi } from "@molis-ai/molis-work-plugin-goals/contract";
    import type { GoalEventFacts } from "@molis-ai/molis-work-plugin-goals/module";
    ${EXACT}
    export const facts: Exact<keyof GoalEventFactsApi, ${union(FACTS_API)}> = true;
    export const state: Exact<keyof GoalEventStateApi, ${union(STATE_API)}> = true;
    export const intent: Exact<keyof GoalEventIntentApi, ${union(INTENT_API)}> = true;
    export const reached: Exact<GoalEventFactsApi["state"], GoalEventStateApi> = true;
    export const reachedIntent: Exact<GoalEventFactsApi["intent"], GoalEventIntentApi> = true;
    // The facade's public members are the contract types, not its concrete GoalEventState and GoalEventIntent.
    export const facadeState: Exact<GoalEventFacts["state"], GoalEventStateApi> = true;
    export const facadeIntent: Exact<GoalEventFacts["intent"], GoalEventIntentApi> = true;
    export const implemented: GoalEventFactsApi = null as unknown as GoalEventFacts;
  `), []);
  // The facade carries only what it composes; the 15 calls it used to forward are gone from it.
  const facade = Object.getOwnPropertyNames(GoalEventFacts.prototype).filter(name => name !== "constructor").sort();
  assert.deepEqual(facade, [...FACTS_API.filter(name => name !== "state" && name !== "intent"), "readCompletionContext"].sort());
});

const source = (file: string) => readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), "utf8");

// RAC-1770: the contract lives in the Goals plugin, with the runtime values it had; the platform contracts' three subpaths are gone.
// Batch 44 (contract-design §9) took the project guidance's schemas out with the guidance, which the platform keeps.
// Batch 06 (materials-ui-contract §1) added the receipt kind of a version the platform's materials service fixed and its locator.
// Batch 44-3 moved requirement judgments/evidence to the platform and updated Goals' decision-request schemas.
// BL-goals-contract-forwards: the SDK's `array`/`nullable` builders are not republished under Goals' name; Goals' own `object` stays.
const CONTRACT_RUNTIME_EXPORTS = ["GOALS_TREE_INTAKE", "GOALS_TREE_SUBMIT_RESULT",
  "GOAL_MATERIAL_SNAPSHOT_SOURCE", "GOAL_PLUGIN_OBJECT_SOURCE", "agreement", "artifactSource", "binding", "boardSnapshotSchema", "boolean", "change",
  "citedSubjects", "closure", "concern", "count", "decision", "decisionRequest", "effect", "enumeration", "eventType", "goalAcceptanceCriterionSchema",
  "goalAction", "goalAgreementMissingParts", "goalArchiveResultSchema", "goalConfigSchema", "goalContractSchema", "goalDecisionMethods",
  "goalDecompositionReviewSchema", "goalDecompositionReviewStatuses", "goalDirectoryItemSchema", "goalEntryActions", "goalEventAcknowledgementCategories",
  "goalEventAcknowledgementTreatments", "goalEventClosureKinds", "goalEventConcernActions", "goalEventConcernStatuses", "goalEventDecisionEffectKinds",
  "goalEventDecisionPurposes", "goalEventDecisionRequestStatuses", "goalEventFieldFormats", "goalEventHeadingCodes",
  "goalEventPageSchema", "goalEventReopenCauses", "goalEventSchema",
  "goalEventSemanticFamilies", "goalEventSystemOperations", "goalEventTrustedAuthoritySources", "goalEventTypeSourceKinds",
  "goalEventWorkStatuses", "goalHistoryItemSchema", "goalHistoryPageSchema", "goalIntentSourceKinds", "goalMaterialSnapshotRef", "goalPluginActions", "goalPluginObjectRef", "goalPolicyBindingSchema",
  "goalPolicySchema", "goalProgressResultSchema", "goalRecordSchema", "goalRelationEndpoints", "goalRelationSchema", "goalRelationTypes", "goalReportEventSchema",
  "goalStateSchema", "goalTimelineSchema", "goalTrashResultSchema", "identifier",
  "object", "option", "parseGoalMaterialSnapshotRef", "parseGoalPluginObjectRef", "planningGraphIssueSchema", "planningImpactSchema",
  "progress",
  "reason", "recordedDecisionMethod", "recordedReviewStatus", "scope", "text", "treeCheckInputSchema", "treeCheckResultSchema",
  "treeDecideInputSchema", "treeDecisionResultSchema", "treeItemDecisionSchema", "treeItemInputSchema", "treeNarrativeSchema", "treeProposalSchema",
  "treeReadInputSchema", "treeReadResultSchema", "treeSubmitInputSchema", "treeSubmitResultSchema"];
const PLUGIN_ACTIONS = { list: ["goals.list", "query"], contract: ["goals.contract.read", "query"], state: ["goals.state.read", "query"],
  progress: ["goals.progress.record", "command"], receipt: ["goals.progress.receipt", "query"] };
const ENTRY_ACTIONS = { fragmentSplit: ["goals.fragment.split", "command"], initialize: ["goals.board.initialize", "command"], treeSubmit: ["goals.tree.submit", "command"], treeRead: ["goals.tree.read", "query"],
  treeCheck: ["goals.tree.check", "command"], treeDecide: ["goals.tree.decide", "command"], treeReview: ["goals.tree.review", "query"],
  active: ["goals.active.set", "command"], snapshot: ["goals.snapshot.read", "query"], decide: ["goals.decisions.record", "command"],
  eventReview: ["goals.decisions.review", "query"],
  create: ["goals.create", "command"], directoryItem: ["goals.directory.read", "query"],
  inputsReviewSource: ["goals.inputs.review_source", "query"], inputsReviewChange: ["goals.inputs.review_change", "command"] };

test("RAC-1770: the Goals plugin's ./contract exports the contract with its settled values", async () => {
  assert.deepEqual(Object.keys(contract).sort(), CONTRACT_RUNTIME_EXPORTS);
  const idOf = (table: Record<string, { capability_id: string; operation: string }>) =>
    Object.fromEntries(Object.entries(table).map(([name, entry]) => [name, [entry.capability_id, entry.operation]]));
  assert.deepEqual(idOf(contract.goalPluginActions), PLUGIN_ACTIONS);
  assert.deepEqual(idOf(contract.goalEntryActions), ENTRY_ACTIONS);
  assert.deepEqual([contract.goalEventWorkStatuses, contract.goalIntentSourceKinds, contract.goalRelationTypes], [["open", "completed", "cancelled"],
    ["web", "onboarding", "runtime", "tree"], ["part_of", "depends_on", "conflicts_with", "mitigates", "extends", "replaces", "corrects", "invalidates", "migrates_from"]]);
  const published = (file: string) => (JSON.parse(source(file)) as { exports: Record<string, unknown> }).exports;
  assert.ok("./contract" in published("plugins/native/goals/package.json"));
});

// RAC-1773: what the entries, Coding and Feed call is what Goals registers, and the MCP tools say what the action directory says.
/** `const <name> = { key: { capability_id } | call("id", "operation") }` read from a source file. */
function referencesIn(file: string, name: string): Record<string, [string, string?]> {
  const found: Record<string, [string, string?]> = {};
  const sourceFile = ts.createSourceFile(file, source(file), ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && node.initializer) {
      let initializer: ts.Expression = node.initializer;
      while (ts.isAsExpression(initializer)) initializer = initializer.expression;
      assert.ok(ts.isObjectLiteralExpression(initializer), `${name} is an object literal`);
      for (const member of initializer.properties) {
        assert.ok(ts.isPropertyAssignment(member) && ts.isIdentifier(member.name), `${name}: a named entry`);
        const value = member.initializer;
        if (ts.isObjectLiteralExpression(value)) {
          const field = (key: string) => (value.properties.find(item => ts.isPropertyAssignment(item) && ts.isIdentifier(item.name) && item.name.text === key) as ts.PropertyAssignment).initializer;
          found[member.name.text] = [(field("capability_id") as ts.StringLiteral).text];
        } else {
          assert.ok(ts.isCallExpression(value), `${name}.${member.name.text}`);
          const [id, operation] = value.arguments;
          found[member.name.text] = [(id as ts.StringLiteral).text, (operation as ts.StringLiteral).text];
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  assert.ok(Object.keys(found).length > 0, `${file} declares ${name}`);
  return found;
}
interface RegisteredAction { capability_id: string; operation: string;
  action: { kind: string; effect?: string; scope: string; permissions: readonly string[]; description: string; input_schema: { properties: Record<string, unknown>; required?: string[] } } }
const registered = (table: "goalEntryActions" | "goalPluginActions", key: string): RegisteredAction => (contract[table] as unknown as Record<string, RegisteredAction>)[key]!;

test("RAC-1773 PEQ-15: the MCP, Feed and Coding tables hold the ids, versions and kinds of the actions Goals registers, and the management tools name none", () => {
  // MCP (44B): no plugin declares management tools; the platform names no Goals action and publishes only its review and connection tools.
  // Coding: the five plugin actions, with the kind, scope and the one permission its Manifest declares for them.
  const coding = referencesIn("plugins/native/coding/src/goals-actions.ts", "GOALS_ACTIONS");
  assert.deepEqual(Object.keys(coding).sort(), Object.keys(PLUGIN_ACTIONS).sort());
  // The handle names a query, or a command by its effect (W1-d): the same shape Goals registers.
  for (const [name, [id, shape]] of Object.entries(coding)) {
    const real = registered("goalPluginActions", name);
    assert.deepEqual([id, shape], [real.capability_id, real.operation === "query" ? "query" : real.action.effect], `Coding ${name}`);
    assert.deepEqual([real.action.kind, real.action.scope, [...real.action.permissions]], [shape === "query" ? "query" : "operation", "project", [shape === "query" ? "goals:read" : "goals:write"]], `Coding ${name}: the handle's kind and permission`);
  }
  // The management tools: the names and order of the platform tools and the business fields of the review read.
  assert.deepEqual(MCP_TOOLS.map(tool => tool.name), ["molis_work_v1_review_request", "molis_work_v1_context_resolve",
    "molis_work_v1_context_list_projects", "molis_work_v1_context_reject_suggestion", "molis_work_v1_context_bind", "molis_work_v1_context_unbind",
    "molis_work_v1_context_create_and_bind", "molis_work_v1_project_delete"]);
  const wire = MCP_TOOLS.find(item => item.name === "molis_work_v1_review_request")!;
  assert.deepEqual(Object.keys(wire.inputSchema.properties as object).sort(), ["action", "database_path", "draft", "project_id", "reference", "request_id"]);
  assert.deepEqual(wire.inputSchema.required, ["project_id"]);
});

test("CD-03 PEQ-04: Goals opens to other plugins only the actions another plugin or the platform calls (contract-design §4)", () => {
  // Coding: list, contract, state, progress; Feed and Inbox: contract; the platform's shapes: object reader, search entries, presentation
  // values, fragment offers. Everything else keeps its user, agent, workflow and MCP audiences and drops `plugin`.
  const open = (goalsManifest.actions ?? []).filter(action => action.action.audiences?.includes("plugin")).map(action => action.capability_id).sort();
  assert.deepEqual(open, ["goals.contract.read", "goals.fragment.offers", "goals.list", "goals.presentation.values", "goals.progress.receipt",
    "goals.progress.record", "goals.search.entries", "goals.state.read", "goals.subject.read"]);
  const note = goalsManifest.actions?.find(action => action.capability_id === "goals.note");
  assert.deepEqual(note?.action.audiences, ["user", "agent", "workflow", "mcp"]);
});

// The classes Goals composes for itself: how a goal tree's proposals are read, checked, decided and turned into Goal facts.
const INNER_CLASSES = ["GoalEventApplication", "GoalReadApplication", "GoalDecisionAttentionSync", "GoalTreeQueryApplication",
  "GoalTreeSubmissionApplication", "GoalTreeInputReader", "GoalTreeFactMaterializer", "GoalTreeMaterializationConflicts",
  "GoalTreeMaterializationApplication", "GoalTreeCheckApplication", "GoalTreeDecisionNormalizer", "GoalTreeDecisionFollowup",
  "GoalTreeDecisionApplication"];

test("PG094-07 Goals hands out the factory that composes its application, not the classes inside it", () => {
  assert.equal(typeof goals.createGoalsApplication, "function");
  for (const name of INNER_CLASSES) assert.equal(name in goals, false, `${name} stays inside the Goals package`);
});

test("PG094-07 a project's runtime and its plugin platform write through one pair of version stores", { timeout: 30_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "goals-application-factory-"));
  await writeFile(join(home, "note.txt"), "固定\n");
  const molisHome = join(home, "molis-home");
  const { projectId, reference, workspace } = await catalogProject(molisHome, { plugins: ["goals", "diff"].map(builtinPluginUuid), output: await realpath(home) });
  // The runtime's pair keeps the Host's clock; a second pair inside the platform would stamp the machine's time instead.
  const fixed = new Date("2031-02-03T04:05:06.000Z");
  const folders = catalogPorts(molisHome);
  const host = new MolisWorkLocalHost({ homeDirectory: molisHome, completeText: null, clock: () => fixed, ...folders.ports });
  folders.attach(host);
  const caller: ActionCallContext = { actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["artifact:read", "artifact:write", "storage:private", "workspace:read"] };
  const bound = bindActionClient(host.actionClient(reference), () => caller);
  try {
    await initializeBoard(host, reference, { actor_id: caller.actor_id, idempotency_key: "init" });
    // The materials service fixes the file as a process item and hands it on at Diff's port on the project's platform, in one commit.
    const captured = await bound.invoke(materialsActions.capture, { workspace_id: workspace.workspace_id, path: ["note.txt"], port: "before",
      fingerprint: createHash("sha256").update("固定\n").digest("hex") }) as MaterialsCaptureResult;
    const version = captured.ref.pin.mode === "snapshot" ? captured.ref.pin.version : assert.fail("a snapshot");
    const read = await host.withProject(reference, runtime => runtime.processItems.query.getArtifactVersion(projectId, version));
    assert.equal(read?.created_at, fixed.toISOString());
  } finally {
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});
