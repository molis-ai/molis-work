import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";
import { MolisWorkServer, withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MCP_TOOLS, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference, createPrivateDevelopmentHost, developInPrivateHost, runV1Cli } from "@molis-ai/molis-work-app-local-host/testing";
import type { GoalEventDecisionResult } from "@molis-ai/molis-work-plugin-goals/contract";
import { goalsActions, type GoalTreeProposalDecisionResult } from "@molis-ai/molis-work-plugin-goals";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { TrustedReviewCommand } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { projectReviewDecisions } from "@molis-ai/molis-work-service-permissions";
import { hostOwnClient } from "./fixtures/principals.js";
/** The retired development entry as an old caller still holding the literal would pass it: no action behind it. */
const retiredDevelopment = { capability_id: "io.molis.work.local-host.plugin.development", operation: "command" } as ActionDefinition<unknown, unknown>;
import { managementGoals } from "./goal-management-caller.js";
import { callerPlugin, startProjectPlugins } from "./fixtures/plugin-callers.js";
import { goalApplicationOf } from "./fixtures/goal-application.js";
import { hostGoalReviews, mcpGoalReviews } from "./fixtures/project-review-entry.js";

/**
 * The management door (the CLI and the management MCP) has no caller identity of its own: the Host reads as the person on this machine and
 * drops an identity carried in the arguments (repository-anti-corruption §9.5 #6, W1-b). It decides nothing: the structure decision and
 * the event decision are the person's in the workbench, where the Host fixes who decided the same way.
 */
const IDENTITY_FIELDS = [{ runtime_actor_id: "forged-runtime" }, { actor_id: "someone-else" }, { actor_kind: "runtime" }, { audit_actor_id: "runtime:forged:session" },
  { actor_id: LOCAL_PERSON_ACTOR_ID, actor_kind: "user" }];

async function structureProject(name: string, plugins: readonly PluginDefinition[] = []) {
  const home = await mkdtemp(join(tmpdir(), `management-door-${name}-`));
  const project = await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: name, actor_id: LOCAL_PERSON_ACTOR_ID }));
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null, pluginFixtures: { project: [...plugins] } });
  const typed = host.client(ref), project_id = project.project_id;
  const runtime = bindActionClient(host.actionClient(ref), () => ({ actor_id: "runtime:writer", audit_actor_id: "runtime:writer:session",
    audience: "agent", principal: { kind: "assistant" }, project_id, permissions: ["goals:read", "goals:write"], runtime_session_id: "session" }));
  const management = new MolisWorkServer("management", null, null, host);
  try {
    await runtime.invoke(goalsActions.create, { goal_id: "draft", title: "整理入口", outcome: "提案先保存，用户决定后生效", idempotency_key: "start" });
    // The person submits it as the management caller (the CLI's `goal-tree-propose` was removed, PEQ-15).
    await managementGoals(host.actionClient(ref), project_id).invoke(goalsActions.treeSubmit, { summary: "拆一个子目标", idempotency_key: "propose", root_goal_id: "draft",
      items: [{ item_id: "child", kind: "goal", operation: "create", payload: { goal_id: "child", title: "子目标", outcome: "结果" }, source_refs: ["runtime"], reason: "需要", confidence: 0.9 }] } as never);
    const proposal = (await runtime.invoke(goalsActions.treeRead, {})).proposals[0]!;
    const reviews = mcpGoalReviews(management, project_id, project.database_path), workbench = hostGoalReviews(host, ref);
    const stored = (requestId: string) => host.withProject(ref, runtime => projectReviewDecisions(runtime.store.db, project_id).forRequest(requestId));
    const decision = (key: string) => reviews.prepare(goalsActions.treeDecide, { proposal_id: proposal.proposal_id,
      decisions: [{ item_id: "child", decision: "confirm" as const }], reason: "确认", idempotency_key: key });
    const decisions = async () => (await runtime.invoke(goalsActions.treeRead, { proposal_id: proposal.proposal_id })).proposals[0]!.decisions;
    return { home, ref, host, typed, runtime, management, reviews, workbench, project_id, proposal, decision, decisions, stored, databasePath: project.database_path,
      done: async () => { await management.close(); await host.close(); await rm(home, { recursive: true, force: true }); } };
  } catch (error) {
    try { await management.close(); }
    finally { try { await host.close(); } finally { await rm(home, { recursive: true, force: true }); } }
    throw error;
  }
}

// A model may be at the other end of an MCP connection or a terminal, so neither records the person's decision, whoever its arguments say
// is asking. The request stays open for the person, who answers it in the workbench (user decision 2026-12-24).
test("neither management door records a structure decision, whatever identity its arguments name; the person's answer in the workbench does", async () => {
  const { host, management, reviews, workbench, decision, decisions, stored, project_id, databasePath, done } = await structureProject("structure-refused");
  try {
    const command = await decision("decide"), open = await reviews.read({ reference: command.reference });
    const claims: object[] = [...IDENTITY_FIELDS, ...[{ actor_id: "someone-else" }, { authority_source: "web" }, { actor_kind: "runtime" }].map(authority => ({ authority }))];
    for (const claim of [{}, ...claims]) {
      const answer = { project_id, ...command, ...claim };
      await assert.rejects(management.callTool("molis_work_v1_review_decide", { database_path: databasePath, ...answer }), { code: "mcp.tool_unknown" }, JSON.stringify(claim));
      await assert.rejects(runV1Cli(["review-decide", "--db", databasePath, "--json", JSON.stringify(answer)], { localHost: host }),
        { code: "actions.input_invalid", text_key: "workbench.cli.protocol-unknown-op" }, JSON.stringify(claim));
    }
    assert.deepEqual(await decisions(), [], "nothing was decided");
    assert.equal(await stored(command.reference.id), null, "no decision row");
    assert.deepEqual(await reviews.read({ reference: command.reference }), open, "the request is still open");
    // An identity named beside the person's own answer, or inside an authority the door does not take, is dropped: the Host fixes who decides.
    const decided = await workbench.submit<GoalTreeProposalDecisionResult>({ ...command, ...claims[0] } as TrustedReviewCommand);
    assert.deepEqual(decided.result?.applied_item_ids, ["child"]);
    assert.deepEqual((await decisions()).map(item => [item.actor_id, item.authority_source, item.runtime_actor_id]), [[LOCAL_PERSON_ACTOR_ID, "web", null]],
      "the person on this machine decided on the page, and no Runtime relayed it");
    for (const claim of [{}, ...claims.slice(1)])
      assert.deepEqual(await workbench.submit({ ...command, ...claim } as TrustedReviewCommand), { record: decided.record, replayed: true }, `replays with ${Object.keys(claim).join(" and ")}`);
    assert.equal((await decisions()).length, 1);
    assert.doesNotMatch(JSON.stringify([decided.record, await decisions()]), /forged|someone-else/u, "no claimed identity is kept");
  } finally { await done(); }
});

test("the Host records the page's own request as the source of the structure decision", async () => {
  const { workbench, project_id, proposal, decision, decisions, done } = await structureProject("evidence");
  try {
    const decided = await workbench.submit<GoalTreeProposalDecisionResult>(await decision("defaults"));
    assert.deepEqual(decided.result?.applied_item_ids, ["child"]);
    const [record] = await decisions(), { conversation_ref, message_ref } = decided.record.source.entry;
    assert.match(message_ref, /^web:[0-9a-f-]+$/u);
    assert.deepEqual([record!.actor_id, record!.authority_source, record!.runtime_actor_id, record!.conversation_ref, record!.message_ref],
      [LOCAL_PERSON_ACTOR_ID, "web", null, conversation_ref, message_ref]);
    assert.equal(proposal.project_id, project_id);
  } finally { await done(); }
});

test("the common CLI and management MCP drop a supplied identity and read as the person on this machine", async t => {
  const { host, reviews, decision, decisions, project_id, proposal, databasePath, done } = await structureProject("doors");
  try {
    const { reference } = await decision("door"), plain = await reviews.read({ reference });
    assert.equal(plain.approver.actor_id ?? LOCAL_PERSON_ACTOR_ID, LOCAL_PERSON_ACTOR_ID);
    const printed: string[] = [];
    const printing = t.mock.method(console, "log", (line: string) => { printed.push(line); });
    try {
      for (const identity of [...IDENTITY_FIELDS, { authority: { conversation_ref: "conversation://identity", message_ref: "message://confirm" } }]) {
        const named = Object.keys(identity).join(" and ");
        assert.equal(await runV1Cli(["review-request", "--db", databasePath, "--json", JSON.stringify({ project_id, reference, ...identity })], { localHost: host }), 0, `the CLI takes the call with ${named}`);
        assert.deepEqual(JSON.parse(printed.at(-1)!), plain, `the CLI reads the same request with ${named}`);
        assert.deepEqual(await reviews.read({ reference, ...identity }), plain, `the management MCP reads the same request with ${named}`);
      }
    } finally { printing.mock.restore(); }
    assert.deepEqual(await decisions(), [], "a read decides nothing");
    assert.equal(proposal.project_id, project_id);
  } finally { await done(); }
});

/** An event review uses the same Host-authenticated door as a structure review. */
async function eventDecisionProject(name: string) {
  const home = await mkdtemp(join(tmpdir(), `management-door-${name}-`));
  const project = await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: name, actor_id: LOCAL_PERSON_ACTOR_ID }));
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const project_id = project.project_id, goal_id = "EVENT-DECISION";
  const management = new MolisWorkServer("management", null, null, host);
  const reviews = mcpGoalReviews(management, project_id, project.database_path), workbench = hostGoalReviews(host, ref);
  try {
    await managementGoals(host.actionClient(ref), project_id).invoke(goalsActions.create, { goal_id, title: "事件决定", idempotency_key: "create" });
    const cursor = () => host.withProject(ref, runtime => goalApplicationOf(runtime).goalEvents.readState(project_id, goal_id).goal_event_cursor);
    const decide = (key: string) => reviews.prepare(goalsActions.decide, { goal_id, idempotency_key: key, conclusion: "允许发布当前结果",
      effects: [{ kind: "authorize_action" as const, action: "publish" }], scope: { action: "publish" } });
    const stored = (governanceId: string) => host.withProject(ref, runtime => projectReviewDecisions(runtime.store.db, project_id).read(governanceId));
    const storedFor = (requestId: string) => host.withProject(ref, runtime => projectReviewDecisions(runtime.store.db, project_id).forRequest(requestId));
    return { home, ref, host, management, reviews, workbench, project_id, goal_id, cursor, decide, stored, storedFor, databasePath: project.database_path,
      done: async () => { await management.close(); await host.close(); await rm(home, { recursive: true, force: true }); } };
  } catch (error) {
    try { await management.close(); }
    finally { try { await host.close(); } finally { await rm(home, { recursive: true, force: true }); } }
    throw error;
  }
}

test("the management MCP records no event decision, whatever identity its arguments or its authority name; the person's answer in the workbench does", async () => {
  const { management, reviews, workbench, project_id, cursor, decide, stored, storedFor, databasePath, done } = await eventDecisionProject("event-refused");
  try {
    const before = await cursor();
    const command = await decide("decide"), open = await reviews.read({ reference: command.reference });
    // An identity or origin named in the arguments, or inside an authority the door does not take, is dropped: the Host fixes who decides, as for a structure decision.
    const evidence = { conversation_ref: "conversation://identity", message_ref: "message://confirm" };
    const claims: object[] = [...IDENTITY_FIELDS, ...[{ actor_id: "someone-else" }, { actor_id: LOCAL_PERSON_ACTOR_ID }, { actor_kind: "runtime" }, { authority_source: "management" },
      { actor_id: LOCAL_PERSON_ACTOR_ID, actor_kind: "user", authority_source: "web" }].map(authority => ({ authority: { ...evidence, ...authority } }))];
    for (const claim of [{}, ...claims])
      await assert.rejects(management.callTool("molis_work_v1_review_decide", { database_path: databasePath, project_id, ...command, ...claim }), { code: "mcp.tool_unknown" }, JSON.stringify(claim));
    assert.equal(await cursor(), before, "no event");
    assert.equal(await storedFor(command.reference.id), null, "no decision row");
    assert.deepEqual(await reviews.read({ reference: command.reference }), open, "the request is still open");
    const decided = await workbench.submit<GoalEventDecisionResult>({ ...command, ...claims[0] } as TrustedReviewCommand);
    assert.equal(decided.replayed, false);
    assert.notEqual(await cursor(), before);
    assert.deepEqual([decided.result?.decision.actor_id, decided.result?.decision.authority_source], [LOCAL_PERSON_ACTOR_ID, "web"], "the person on this machine decided on the page");
    assert.deepEqual(await stored(decided.result!.decision.governance_decision_id), decided.record);
    assert.deepEqual([decided.record.actor_id, decided.record.source.kind, decided.record.source.entry.source], [LOCAL_PERSON_ACTOR_ID, "person", "web"]);
    assert.match(decided.record.source.entry.message_ref, /^web:[0-9a-f-]+$/u);
    for (const claim of [{}, ...claims.slice(1)])
      assert.deepEqual(await workbench.submit({ ...command, ...claim } as TrustedReviewCommand), { record: decided.record, replayed: true }, `replays with ${JSON.stringify(claim)}`);
    assert.doesNotMatch(JSON.stringify(decided.record), /forged|someone-else|conversation:\/\/identity/u, "no claimed identity or source is kept");
  } finally { await done(); }
});

test("a second management MCP connection reads the person's decision through its original reference", async () => {
  const { host, workbench, project_id, cursor, decide, stored, databasePath, done } = await eventDecisionProject("event-mcp");
  const second = new MolisWorkServer("management", null, null, host);
  try {
    const before = await cursor();
    const command = await decide("mcp-decide"), reviews = mcpGoalReviews(second, project_id, databasePath);
    const decided = await workbench.submit<GoalEventDecisionResult>(command);
    assert.notEqual(await cursor(), before);
    assert.deepEqual(await stored(decided.result!.decision.governance_decision_id), decided.record);
    const settled = await reviews.read({ reference: command.reference });
    assert.equal(settled.decision?.decision_id, decided.record.decision_id);
    assert.ok(settled.choices.every(choice => !choice.availability.available), "a decided request offers no choice");
    // The tool takes nothing about who reads: an identity or an authority in its arguments is dropped, and the answer is the same.
    for (const extra of [{ authority: { conversation_ref: "conversation://mcp" } }, { authority: { actor_id: "someone-else" } }, { actor_id: "someone-else" }, { authority_source: "web" }])
      assert.deepEqual(await reviews.read({ reference: command.reference, ...extra }), settled, `reads with ${Object.keys(extra).join(" and ")}`);
  } finally { await second.close(); await done(); }
});

test("the management MCP's review schema names no identity, claimed source or choice", () => {
  const tool = MCP_TOOLS.find(item => item.name === "molis_work_v1_review_request");
  assert.ok(tool, "the management tool is listed");
  const properties = Object.keys((tool.inputSchema as { properties: Record<string, unknown> }).properties);
  assert.deepEqual(properties.sort(), ["action", "database_path", "draft", "project_id", "reference", "request_id"]);
});

/** A plugin that reached these entries would otherwise be recorded as the person, or run unsigned code with the grants it names. */
test("a plugin that calls the plugin development run is refused", async () => {
  const writer = callerPlugin("doorwriter", {});
  const { host, ref, decisions, project_id, done } = await structureProject("plugin", [writer.definition]);
  try {
    await startProjectPlugins(host, ref);
    const entries = [
      { name: "run plugin development", capability: retiredDevelopment,
        input: { directory: "/nonexistent", project_id, grants: [] } as unknown },
    ];
    // W3-07-6-02: the old protocol is absent from the actual Host, including the normal user client.
    for (const { capability, input } of entries) await assert.rejects(hostOwnClient(host, ref).invoke(capability, input), { code: "actions.missing" });
    // The plugin's own action client does not bring it back.
    const sdk = writer.actions(project_id), control = { beforeEffect: async () => {} };
    for (const { name, capability, input } of entries) {
      const available = sdk.availability(capability);
      assert.equal(available.available, false, `${name} is not available to a plugin`);
      assert.equal(!available.available && available.code, "actions.dependency_missing", name);
      await assert.rejects(sdk.invoke(capability, input, control), { code: "actions.dependency_missing" }, `${name}: through the plugin client`);
      const forged = { ...capability, host_only: false };
      await assert.rejects(sdk.invoke(forged, input, control), { code: "actions.dependency_missing" }, `${name}: through an unflagged copy`);
    }
    assert.deepEqual(await decisions(), [], "nothing was decided");
  } finally { await done(); }
});

test("W3-07-6-01 RAC-997: the plugin development run takes no actor: one named in its arguments is refused, and the Host records its own", async () => {
  const { host: ordinary, ref, project_id, done } = await structureProject("development");
  // RAC-997: the door takes a Host made for development (no Home, closed after), never the project's ordinary Host.
  const host = createPrivateDevelopmentHost();
  try {
    await assert.rejects(developInPrivateHost(ordinary, ref, { directory: "/nonexistent", project_id, grants: [] }), { code: "actions.forbidden" },
      "an ordinary Host, with a Home and its projects, does not run unsigned code");
    for (const identity of [{ actor_id: "someone-else" }, { actor_id: LOCAL_PERSON_ACTOR_ID }, { actor_kind: "user" }, { audit_actor_id: "runtime:forged:session" }]) {
      await assert.rejects(developInPrivateHost(host, ref, { directory: "/nonexistent", project_id, grants: [], ...identity } as never),
        { code: "actions.input_invalid" }, `refuses ${Object.keys(identity).join(" and ")}`);
    }
    // The project is the one the client opened: another project in the arguments is a scope mismatch, checked before the identity.
    await assert.rejects(developInPrivateHost(host, ref, { directory: "/nonexistent", project_id: "foreign", grants: [], actor_id: "someone-else" } as never),
      { code: "actions.scope_mismatch" });
    // Without an identity the call gets as far as the directory it was asked to load: the refusal above came first.
    await assert.rejects(developInPrivateHost(host, ref, { directory: "/nonexistent", project_id, grants: [] }),
      (error: unknown) => (error as { code?: string }).code !== "actions.input_invalid");
  } finally { await host.close(); await done(); }
});

/** Type errors a small caller gets from the built declarations. The test runner strips types, so the types are checked here. */
function typeErrors(source: string): string[] {
  const file = fileURLToPath(new URL("./management-door-types.virtual.ts", import.meta.url));
  const options: ts.CompilerOptions = { noEmit: true, strict: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: ["node"],
    typeRoots: [fileURLToPath(new URL("../node_modules/@types", import.meta.url))] };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...rest) => name === file ? ts.createSourceFile(file, source, rest[0], true) : read(name, ...rest);
  return ts.getPreEmitDiagnostics(ts.createProgram([file], options, host))
    .filter(diagnostic => !diagnostic.file || diagnostic.file.fileName === file)
    .map(diagnostic => `line ${diagnostic.file ? ts.getLineAndCharacterOfPosition(diagnostic.file, diagnostic.start ?? 0).line + 1 : 0}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`);
}

test("the decision actions and plugin development input carry no caller identity", { timeout: 180_000 }, () => {
  const source = `
import type { PluginDevelopmentInput } from "@molis-ai/molis-work-contracts/platform/tooling";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
type Input<T> = T extends ActionDefinition<infer I, infer _O> ? I : never;
type Identity = "actor_id" | "actor_kind" | "audit_actor_id" | "runtime_actor_id" | "authority";
type KeysOf<T> = T extends readonly [infer First, ...unknown[]] ? keyof First : keyof T;
type Free<T> = [Extract<KeysOf<T>, Identity>] extends [never] ? true : false;
export const decideFree: Free<Input<typeof goalsActions.treeDecide>> = true;
export const eventDecideFree: Free<Input<typeof goalsActions.decide>> = true;
export const developmentFree: Free<PluginDevelopmentInput> = true;
`;
  assert.deepEqual(typeErrors(source), []);
});
