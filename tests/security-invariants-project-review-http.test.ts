import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { DatabaseSync, StatementSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { LocalMcpServer } from "@molis-ai/molis-work-app-local-host";
import { partitionPluginScope, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginDefinition, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ReviewRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA, TRUSTED_REVIEW_OWNER_INPUT_SCHEMA, type ProjectApprovalRulePage, type ProjectTrustedDecision, type TrustedReviewLookup, type TrustedReviewOffer } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { defineAction } from "@molis-ai/molis-work-plugin-sdk";
import { projectApprovalRules, projectReviewDecisions } from "@molis-ai/molis-work-service-permissions";
import { openTestHome } from "./fixtures/test-home.js";
import { person } from "./fixtures/home-sandbox.js";
import { packageAuthor, PACKAGE_PLUGIN_ID, codeBundle } from "./fixtures/code-package.js";
import { servicesCode } from "./fixtures/code-package-services.js";
import { assertWrittenNowhere } from "./fixtures/written-nowhere.js";

async function removeGoals(env: Awaited<ReturnType<typeof openTestHome>>, pid: string) {
  await env.host.shelf?.ready();
  await env.host.ensureWebCatalog(env.home, openMolisWorkProjectCatalog).withCatalog({ homeDirectory: env.home },
    catalog => catalog.removeProjectPlugin({ project_id: pid, plugin_id: builtinPluginUuid("goals"), actor_id: LOCAL_PERSON_ACTOR_ID }));
}

function notePlugin() {
  const pluginId = "f883dedd-8147-466d-95cd-ed29cf24ee07", permission = "storage:private";
  let wait: (() => Promise<void>) | undefined;
  let holdNextRead: (() => Promise<void>) | undefined;
  let mapOffer: ((offer: TrustedReviewOffer) => TrustedReviewOffer) | undefined;
  let lastDraft: TrustedReviewLookup["draft"];
  const libraries = new Map<string, NonNullable<NonNullable<Parameters<PluginDefinition["start"]>[0]["services"]>["database"]>>();
  const ports = (projectId: string | null | undefined) => libraries.get(projectId ?? "") ?? assert.fail("project instance was never started");
  const read = { capability_id: "approval-notes.review" };
  const apply = defineAction({ capability_id: "approval-notes.save", operation: "command",
    action: { title: "Save note", description: "Save the reviewed version of one note.", kind: "operation", effect: "local_write", scope: "project", scheduling: "concurrent",
      audiences: ["user", "agent"], permissions: [permission], subject_kinds: ["note"], requires_trusted_decision: true, trusted_decision_request: read,
      input_schema: { type: "object", properties: { id: { type: "string" }, version: { type: "number" }, text: { type: "string" } },
        required: ["id", "version", "text"] } } }, async (caller, input: { id: string; version: number; text: string }) => {
    await wait?.();
    return ports(caller.project_id).transaction(tx => {
      const changes = tx.run("UPDATE review_notes SET accepted=? WHERE id=? AND revision=? AND accepted IS NULL",
        [input.text, input.id, input.version]).changes;
      if (changes !== 1 && changes !== 1n) throw new ActionError("actions.conflict", "Original note changed", { text_key: "" });
      return { id: input.id, text: input.text };
    });
  });
  const reader = defineAction({ ...read, operation: "query", action: { title: "Read review", description: "Read the original pending note.",
    kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["user"], permissions: [permission], subject_kinds: ["note"],
    input_schema: TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA } }, async (caller, { request_id, draft }: Pick<TrustedReviewLookup, "request_id" | "draft">) => {
    lastDraft = draft;
    const pending = holdNextRead;
    holdNextRead = undefined;
    await pending?.();
    const row = ports(caller.project_id).get("SELECT id, body, revision, accepted FROM review_notes WHERE id=?", [request_id]);
    if (!row) throw new ActionError("actions.missing", "Missing note", { text_key: "" });
    const offer = { target: { subject: { kind: "note", id: String(row.id) }, version: String(row.revision) },
      request: { summary: String(row.body), requirements: [], approver: { kind: "person" },
        choices: [{ id: "accept", label: { literal: "Approve note" }, availability: row.accepted === null ? { available: true }
          : { available: false, code: "actions.conflict", reason: { literal: "Already approved" } }, accepts: [], returns: [] }], expires_at: null },
      commands: { accept: { id: row.id, version: row.revision, text: row.body } } } satisfies TrustedReviewOffer;
    return mapOffer ? mapOffer(offer) : offer;
  });
  const manifest: PluginManifest = { plugin_uuid: pluginId, 
    name: "Approval notes", publisher: { publisher_id: "example" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.js" }], permissions: [{ permission, reason: "Read and update the original note" }],
    capabilities: { provides: [] }, actions: [apply.definition, reader.definition], ui: { contributions: [] }, artifacts: { produces: [], consumes: [] },
    databases: { partition: { version: 1, schema: "CREATE TABLE review_notes (id TEXT PRIMARY KEY, body TEXT NOT NULL, revision INTEGER NOT NULL, accepted TEXT)",
      read_permission: permission, write_permission: permission } },
  };
  const definition: PluginDefinition = { manifest, async start(context) {
    libraries.set(context.project_id!, context.services!.database!);
    return { views: [], actions: [apply.handler, reader.handler] };
  } };
  return { definition, apply, pluginId,
    lastDraft: () => lastDraft,
    wait(value?: () => Promise<void>) { wait = value; },
    nextRead(value?: () => Promise<void>) { holdNextRead = value; },
    present(value?: typeof mapOffer) { mapOffer = value; },
  };
}

test("APR-17/18 S-17 the real Web and management MCP read one original review in a project without the Goals activation, and only the Web decides it", async t => {
  const fixture = notePlugin(), env = await openTestHome(t, { host: { pluginFixtures: { project: [fixture.definition] } } });
  const project = await env.createProject("Project review fixture"), other = await env.createProject("Other project");
  const pid = project.project_id, ref = project.reference;
  const activate = await env.host.localPersonContext(ref);
  await removeGoals(env, pid);
  const owner = (await env.host.inspectPreparedActionMetadata(activate, ref)).find(view => view.capability_id === fixture.apply.definition.capability_id)?.provider;
  assert.ok(owner?.plugin_install_id, "fixture plugin started");
  // Per-partition plugins register BL-088 `actions.plugin_disabled` stubs when turned off; none may be available.
  assert.equal((await env.host.inspectActions(activate, ref)).some(view => view.provider.plugin_id === "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891"
    && view.provider.project_id === pid && view.availability.available), false);
  const action = { capability_id: fixture.apply.definition.capability_id, provider_id: owner.provider_id };
  const noteDbPath = partitionPluginScope(env.home, pid, fixture.pluginId, fixture.pluginId).libraryPath();
  const withNoteDb = <T>(use: (db: DatabaseSync) => T): T => {
    const db = new DatabaseSync(noteDbPath);
    try { return use(db); } finally { db.close(); }
  };
  withNoteDb(db => {
    db.prepare("INSERT INTO review_notes VALUES ('web','Web note',1,NULL),('mcp','MCP note',1,NULL),('stale','Before change',1,NULL),('past-deadline','Past deadline',1,NULL)").run();
  });
  const prefix = (id = pid) => `/projects/${encodeURIComponent(id)}/api/project-approvals`;
  const settings = (id = pid) => "/api/settings/authorizations/project-rules?project=" + encodeURIComponent(id);
  const get = (path: string) => fetch(env.origin + path, { headers: { "x-molis-work-control-token": env.controlToken } });
  const readRules = async (id = pid, tail = ""): Promise<ProjectApprovalRulePage> => {
    const response = await get(settings(id) + tail);
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body as ProjectApprovalRulePage;
  };
  await assert.rejects(env.web.get(settings()), { code: "actions.forbidden" });
  const ruleReason = "Review project writes\r\n  With evidence.\n\n".repeat(70) + "Last condition.";
  const edit = { kind: "set", scope: { kind: "project_default" }, requires_person: true, reason: ruleReason };
  // An `actor_id` in the body is dropped before the action reads it (batch 113 W1-b): the entry stamps who acted.
  const revisedRules = await env.web.post<ProjectApprovalRulePage>(settings(), { ...edit, actor_id: "forged-rule-author" });
  assert.equal(revisedRules.rules[0]?.created_by, LOCAL_PERSON_ACTOR_ID);
  assert.equal((await readRules()).rules[0]?.reason, ruleReason);
  // SUP-07 / D6: repeated local rule saves succeed LWW without CAS conflict, and projects remain isolated.
  const repeatedRules = await env.web.post<ProjectApprovalRulePage>(settings(), edit);
  assert.equal(repeatedRules.project_default_requires_person, true);
  assert.deepEqual((await readRules(other.project_id)).rules, []);
  const lookup = (request_id: string): TrustedReviewLookup => ({ action, request_id });
  const read = (id: string) => env.web.post<ReviewRequest>(prefix() + "/request", lookup(id));
  const management = new LocalMcpServer(withCatalog, "management", null,
    { homeDirectory: env.home, runtimeContext: { runtime_id: "review-management-fixture", stable_work_context_id: "review-fixture", host_declares_stable: true } },
    env.host, env.origin, async () => undefined);
  t.after(() => management.close());
  const mcp = async <T>(name: string, input: object) => JSON.parse(await management.callTool(name,
    { database_path: project.database_path, project_id: pid, ...input })) as T;
  const readBack = (id: string) => env.host.withProject(ref, runtime => projectReviewDecisions(runtime.store.db, pid).read(id));
  const notes = async () => withNoteDb(db => db.prepare("SELECT id,accepted FROM review_notes WHERE accepted IS NOT NULL ORDER BY id").all().map(row => ({ ...(row as { id: string; accepted: string }) })));
  const reason = "A reason with  spaces.\r\n".repeat(4_800) + "Final line";
  const longDraft = await env.web.post<ReviewRequest>(prefix() + "/request", { ...lookup("web"), draft: { reason } });
  assert.ok(fixture.lastDraft()?.reason === reason, "the review owner receives the full draft from the web entry");
  await env.web.post<ReviewRequest>(prefix() + "/request", { reference: longDraft.reference });
  assert.ok(fixture.lastDraft()?.reason === reason, "a reference reopens the same draft");
  const webReview = await read("web");
  const webCommand = { reference: webReview.reference, choice_id: "accept", request_key: "same-click" };
  const originalOwner = webReview.target.owner;
  assert.equal(originalOwner.kind, "plugin");
  for (const otherOwner of [
    { ...originalOwner, provider_id: "other-provider" },
    { ...originalOwner, installation_generation: "other-generation" },
  ]) {
    fixture.present(offer => ({ ...offer, request: { ...offer.request, requirements: [{
      id: "evidence-scope", version: "1", target: webReview.target, statement: "Review checked note", requires_person: true,
      evidence: [{ kind: "check", target: { ...webReview.target, owner: otherOwner }, reported_by: "agent:test", method: "checked note", verdict: "supports", gap: null }],
    }] } }));
    await assert.rejects(read("web"), { code: "actions.input_invalid" });
  }
  // P1-31: retired tier-based ReviewEvidence payloads are rejected.
  fixture.present(offer => ({ ...offer, request: { ...offer.request, requirements: [{
    id: "evidence-legacy-tier", version: "1", target: webReview.target, statement: "Review checked note", requires_person: true,
    evidence: [{ target: webReview.target, tier: "machine_checked" } as never],
  }] } }));
  await assert.rejects(read("web"), { code: "actions.input_invalid" });
  fixture.present();
  assert.deepEqual(await read("web"), webReview);
  assert.deepEqual((await mcp<ReviewRequest>("molis_work_v1_review_request", lookup("web"))).reference, webReview.reference);
  assert.deepEqual(await env.web.post(prefix() + "/request", { reference: webReview.reference }), webReview);
  await assert.rejects(env.web.post(prefix(other.project_id) + "/request", { reference: webReview.reference }), { code: "actions.missing" });

  // Decision 70: a past `expires_at` timestamp never auto-expires or blocks a pending review request.
  fixture.present(offer => ({ ...offer, request: { ...offer.request, expires_at: "2000-01-01T00:00:00.000Z" } }));
  try {
    const pastDeadline = await read("past-deadline"), byReference = { reference: pastDeadline.reference };
    assert.equal(pastDeadline.summary, "Past deadline");
    assert.equal(pastDeadline.decision, undefined);
    assert.deepEqual(pastDeadline.choices.map(choice => choice.availability), [{ available: true }]);
    assert.deepEqual(await env.web.post(prefix() + "/request", byReference), pastDeadline);
    assert.deepEqual(await mcp<ReviewRequest>("molis_work_v1_review_request", byReference), pastDeadline);
    const decided = await env.web.post<{ record: ProjectTrustedDecision; replayed: boolean }>(prefix() + "/decide", { ...byReference, choice_id: "accept", request_key: "past-deadline" });
    assert.equal(decided.replayed, false);
    assert.ok(await env.host.withProject(ref, runtime => projectReviewDecisions(runtime.store.db, pid).forRequest(pastDeadline.reference.id)));
  } finally { fixture.present(); }

  await assert.rejects(env.web.post(prefix(other.project_id) + "/decide", webCommand), { code: "actions.missing" });
  await assert.rejects(env.web.post(prefix() + "/decide", { ...webCommand,
    reference: { ...webCommand.reference, owner: { ...webCommand.reference.owner, installation_generation: "old" } } }), { code: "actions.missing" });
  const forged = { ...activate, user_action: { source: "web", conversation_ref: "untrusted", message_ref: "approve me" } };
  for (const audience of ["user", "agent"] as const) await assert.rejects(env.host.actionClient(ref).invoke({ ...forged, audience }, action,
    { id: "web", version: 1, text: "Web note" }), { code: "actions.forbidden" });
  assert.deepEqual((await notes()).filter(note => note.id === "web"), []);
  let readStarted!: () => void, resumeRead!: () => void;
  const reading = new Promise<void>(resolve => { readStarted = resolve; });
  const resumeOriginalRead = new Promise<void>(resolve => { resumeRead = resolve; });
  fixture.nextRead(async () => {
    readStarted();
    await resumeOriginalRead;
    throw new ActionError("actions.missing", "The original pending request is closed", { text_key: "" });
  });
  const originalRead = env.web.post<ReviewRequest>(prefix() + "/request", { reference: webReview.reference });
  const completed = Promise.allSettled([originalRead]);
  await reading;
  const web = await (async () => {
    try {
      const decided = await env.web.post<{ record: ProjectTrustedDecision }>(prefix() + "/decide", { ...webCommand, actor_id: "forged-review-decider" });
      withNoteDb(db => db.prepare("UPDATE review_notes SET body='Edited after approval',revision=2 WHERE id='web'").run());
      return decided;
    } finally { resumeRead(); }
  })();
  assert.equal(web.record.source.entry.source, "web");
  assert.equal(web.record.actor_id, LOCAL_PERSON_ACTOR_ID, "the body's actor_id is dropped; the entry stamps who decided");
  for (const forged of ["forged-rule-author", "forged-review-decider"]) assertWrittenNowhere(env.home, forged, "the actor a body named");
  assert.deepEqual(await readBack(web.record.decision_id), web.record);
  const applied = await mcp<ReviewRequest>("molis_work_v1_review_request", { reference: webReview.reference });
  assert.deepEqual(applied.decision, { reference: webReview.reference, decision_id: web.record.decision_id });
  assert.equal(applied.summary, webReview.summary);
  assert.ok(applied.choices.every(choice => !choice.availability.available));
  assert.deepEqual(await completed, [{ status: "fulfilled", value: applied }]);
  await assert.rejects(read("web"), { code: "actions.conflict" });
  assert.deepEqual(await mcp<ReviewRequest>("molis_work_v1_review_request", { reference: webReview.reference }), applied);
  assert.deepEqual(await env.web.post(prefix() + "/decide", webCommand), { record: web.record, replayed: true });
  // W1-b review 4: the offered command carries a field the action does not declare. The review holds the command as the action will
  // get it, so the person's decision commits instead of being refused at the call, and the dropped value is kept nowhere.
  fixture.present(offer => ({ ...offer, commands: { accept: { ...offer.commands.accept as object, smuggled: "smuggled-by-the-offer" } } }));
  let readThroughMcp: ProjectTrustedDecision;
  try {
    // The management MCP reads this request and cannot decide it: nothing is written and it stays open for the person, who decides in the Web.
    const mcpReview = await mcp<ReviewRequest>("molis_work_v1_review_request", lookup("mcp"));
    const choice = { reference: mcpReview.reference, choice_id: "accept", request_key: "management-choice" }, before = await notes();
    await assert.rejects(mcp("molis_work_v1_review_decide", choice), { code: "mcp.tool_unknown" });
    assert.deepEqual(await notes(), before);
    assert.equal(await env.host.withProject(ref, runtime => projectReviewDecisions(runtime.store.db, pid).forRequest(mcpReview.reference.id)), null, "no decision row");
    assert.deepEqual(await mcp<ReviewRequest>("molis_work_v1_review_request", { reference: mcpReview.reference }), mcpReview, "the request is still open");
    readThroughMcp = (await env.web.post<{ record: ProjectTrustedDecision }>(prefix() + "/decide", choice)).record;
  } finally { fixture.present(); }
  assertWrittenNowhere(env.home, "smuggled-by-the-offer", "a field the action does not declare");
  assert.equal(readThroughMcp.source.entry.source, "web");
  assert.equal(readThroughMcp.actor_id, LOCAL_PERSON_ACTOR_ID);
  const reviewHistory = await get("/api/settings/authorizations/reviews?project=" + encodeURIComponent(pid));
  assert.equal(reviewHistory.status, 200);
  const sources = (await reviewHistory.json() as { rows: { id: string; person: string; title: string }[] }).rows;
  assert.ok(sources.some(row => row.id === web.record.decision_id && row.person === LOCAL_PERSON_ACTOR_ID && row.title === "Web note"));
  assert.ok(sources.some(row => row.id === readThroughMcp.decision_id && row.person === LOCAL_PERSON_ACTOR_ID && row.title === "MCP note"));
  const limited = await get("/api/settings/authorizations/reviews?project=" + encodeURIComponent(pid) + "&take=1");
  const firstReviews = await limited.json() as { rows: { id: string }[]; omitted: number };
  assert.deepEqual(firstReviews.rows, sources.slice(0, 1));
  assert.ok(firstReviews.omitted >= 1);
  const expanded = await get("/api/settings/authorizations/reviews?project=" + encodeURIComponent(pid) + "&take=" + (firstReviews.omitted + 1));
  assert.deepEqual(await expanded.json(), { rows: sources, omitted: 0 });
  const beforeRuleChange = await read("stale");
  await env.web.post(settings(), { ...edit, requires_person: false, reason: "Policy updated" });
  await assert.rejects(env.web.post(prefix() + "/decide", { reference: beforeRuleChange.reference, choice_id: "accept", request_key: "old-rule" }),
    { code: "actions.conflict" });
  const stale = await read("stale");
  assert.notEqual(stale.reference.version, beforeRuleChange.reference.version);
  let entered!: () => void, resume!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { resume = resolve; });
  fixture.wait(() => { entered(); return held; });
  try {
    const submitted = env.web.post(prefix() + "/decide", { reference: stale.reference, choice_id: "accept", request_key: "late-change" });
    const refused = assert.rejects(submitted, { code: "actions.conflict" });
    await waiting;
    withNoteDb(db => db.prepare("UPDATE review_notes SET body='Changed',revision=2 WHERE id='stale'").run());
    resume();
    await refused;
  } finally { resume(); fixture.wait(); }
  assert.deepEqual(await notes(), [{ id: "mcp", accepted: "MCP note" }, { id: "past-deadline", accepted: "Past deadline" }, { id: "web", accepted: "Web note" }]);
  assert.equal(await env.host.withProject(ref, runtime => projectReviewDecisions(runtime.store.db, pid).forRequest(stale.reference.id)), null);
  await env.host.withProject(ref, runtime => {
    const { db } = runtime.store, rule = projectApprovalRules(db, pid);
    const owner = { kind: "plugin", plugin_id: fixture.pluginId } as const;
    for (let index = 0; index < 51; index++) db.transaction(() => rule.commit({
      kind: "set", scope: { kind: "object", owner, subject: { kind: "note", id: String(index) } },
      requires_person: true, reason: "Original rule",
    }, LOCAL_PERSON_ACTOR_ID, new Date().toISOString(), () => undefined)).immediate();
    db.prepare("UPDATE project_approval_rules SET rule_order=? WHERE id=(SELECT id FROM project_approval_rules WHERE project_id=? ORDER BY rule_order DESC LIMIT 1)")
      .run(Number.MAX_SAFE_INTEGER, pid);
  });
  for (const invalid of ["&before_order=&before_id=", "&before_order=7", "&before_order=2.5&before_id=next"]) {
    assert.equal((await get(settings() + invalid)).status, 400);
  }
  const firstPage = await readRules();
  assert.equal(firstPage.rules[0]?.order, Number.MAX_SAFE_INTEGER);
  assert.equal(firstPage.rules.length, 50);
  assert.ok(firstPage.next_cursor);
  const next = "&before_order=" + firstPage.next_cursor.order + "&before_id=" + encodeURIComponent(firstPage.next_cursor.id);
  const following = await readRules(pid, next);
  assert.equal(following.revision, firstPage.revision);
  assert.equal(following.next_cursor, null);
  assert.equal(following.rules.length, 4);
  assert.equal(following.rules.some(row => firstPage.rules.some(prior => prior.id === row.id)), false);
  const earlier = following.rules.find(row => row.state === "active" && row.scope.kind === "object");
  assert.ok(earlier);
  await env.web.post(settings(), { kind: "withdraw", id: earlier.id, reason: "Original rule no longer applies" });
  const updated = await readRules(pid, next);
  assert.notEqual(updated.revision, following.revision);
  assert.equal(updated.rules.find(row => row.id === earlier.id)?.state, "withdrawn");
  await assert.rejects(env.web.post(settings(), edit), { code: "actions.conflict" });
  assert.deepEqual(await readRules(pid, next), updated, "running out of available rule orders does not modify any existing rule");
  await assert.rejects(env.web.post(settings(), { kind: "withdraw", id: earlier.id,
    reason: "Already withdrawn" }), { code: "actions.missing" });
});

const option = { id: "accept", label: { literal: "Accept" }, availability: { available: true }, accepts: [], returns: [] };
const offer = { target: { subject: { kind: "note", id: "a" }, version: "1" },
  request: { summary: "Original text", requirements: [], approver: { kind: "person" }, choices: [option], expires_at: null },
  commands: { accept: { id: "a", revision: 1, accepted: "Original text" } } };

/** The installed code package: a review reader and the command its trusted decision commits, over its own tables in the project's library. */
function signedNotesReview() {
  const review = { capability_id: "fixture.notes.review" } as const;
  const common = { scope: "project", audiences: ["user", "agent", "workflow", "mcp"], permissions: ["storage:private"], subject_kinds: ["note"] } as const;
  return codeBundle(packageAuthor(), (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = servicesCode({
      [review.capability_id]: `const row = services.database.get("SELECT id, body, revision FROM fixture_review_notes WHERE id=?", [input.request_id]);
  const view = ${JSON.stringify(offer)};
  view.target.subject.id = row.id;
  view.target.version = String(row.revision);
  view.request.summary = row.body;
  view.commands.accept = { id: row.id, revision: row.revision, accepted: row.body };
  return view;`,
      "fixture.notes.accept": `await services.database.transaction(tx => {
    tx.run("INSERT INTO fixture_review_audit VALUES (?)", [input.id]);
    const { changes } = tx.run("UPDATE fixture_review_notes SET accepted=? WHERE id=? AND revision=? AND accepted IS NULL", [input.accepted, input.id, input.revision]);
    if (Number(changes) !== 1) throw new Error("The note changed");
  });
  if (input.id === "d") throw new Error("Presentation failed after the write");
  return true;`,
    });
    return { ...manifest,
      databases: { partition: { version: 1, read_permission: "storage:private", write_permission: "storage:private",
        schema: "CREATE TABLE fixture_review_notes (id TEXT PRIMARY KEY, body TEXT, revision INTEGER, accepted TEXT); CREATE TABLE fixture_review_audit (id TEXT);" } },
      actions: [
        { ...review, operation: "query", action: { ...common, title: "Read review", description: "Read the original pending note.", kind: "query", effect: "read",
          input_schema: { ...TRUSTED_REVIEW_OWNER_INPUT_SCHEMA, required: ["request_id"] } } },
        { capability_id: "fixture.notes.accept", operation: "command", action: { ...common, title: "Accept note", description: "Accept the reviewed note.",
          kind: "operation", effect: "local_write", requires_trusted_decision: true, trusted_decision_request: review,
          trusted_decision_row: { table: "fixture_review_notes", id_column: "id", version_column: "revision" },
          input_schema: { type: "object", properties: { id: { type: "string" }, revision: { type: "integer" }, accepted: { type: "string" } }, required: ["id", "revision", "accepted"] } } },
      ] } as PluginManifest;
  });
}

/**
 * Watch the plugin's write land on the Host's connection to the project's library: `onUpdate` once its last statement has run (it is about
 * to ask the final permit), `onCommit` as that library's COMMIT begins (the permit was given). The plugin's code runs in its worker; its
 * statements run here.
 */
function watchWrite(t: TestContext, library: string, hooks: { onUpdate?: () => void; onCommit?: () => void }) {
  const baseRun = StatementSync.prototype.run, baseExec = DatabaseSync.prototype.exec;
  let written = false;
  const run = t.mock.method(StatementSync.prototype, "run", function (this: StatementSync, ...args: Parameters<StatementSync["run"]>) {
    const result = Reflect.apply(baseRun, this, args) as ReturnType<StatementSync["run"]>;
    if (this.sourceSQL.startsWith("UPDATE fixture_review_notes")) { written = true; hooks.onUpdate?.(); }
    return result;
  });
  const exec = t.mock.method(DatabaseSync.prototype, "exec", function (this: DatabaseSync, sql: string) {
    if (written && sql === "COMMIT" && realpathSync(this.location() ?? "") === library) { written = false; hooks.onCommit?.(); }
    return Reflect.apply(baseExec, this, [sql]);
  });
  return () => { run.mock.restore(); exec.mock.restore(); };
}

test("APR-17/18 S-17 an installed code package commits its review and project write together through the real Web, and neither through the management MCP", {
  timeout: 90_000,
}, async t => {
  let authorized = true;
  const env = await openTestHome(t, { assertAccountCurrent() {
    if (!authorized) throw new ActionError("actions.forbidden", "The original person lost access", { text_key: "" });
  } }), project = await env.createProject("Signed review");
  const pid = project.project_id, reference = project.reference, caller = person(pid), client = env.host.actionClient(reference);
  await removeGoals(env, pid);
  const { preview_id } = await client.invoke(caller, pluginInstallActions.preview, { bundle: signedNotesReview() }) as { preview_id: string };
  await client.invoke(caller, pluginInstallActions.confirm, { preview_id, consent: true });
  const active = await env.host.localPersonContext(reference);
  const entries = await env.host.inspectPreparedActionMetadata(active, reference);
  const row = entries.find(entry => entry.provider.plugin_id === PACKAGE_PLUGIN_ID && entry.capability_id.endsWith(".notes.accept"));
  assert.ok(row);
  // Per-partition plugins register BL-088 `actions.plugin_disabled` stubs when turned off; none may be available.
  assert.equal((await env.host.inspectActions(active, reference)).some(entry => entry.provider.plugin_id === "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891" && entry.provider.project_id === pid && entry.availability.available), false);
  const prefix = `/projects/${pid}/api`;
  // The installed project library uses the existing U4 storage grant; this operation still requires its trusted decision.
  assert.deepEqual(row.action.permissions, ["storage:private"]);
  assert.equal(row.action.requires_trusted_decision, true);
  const action = { capability_id: row.capability_id, provider_id: row.provider.provider_id };
  const pkgDbPath = partitionPluginScope(env.home, pid, PACKAGE_PLUGIN_ID, PACKAGE_PLUGIN_ID).libraryPath();
  const seedPkgDb = new DatabaseSync(pkgDbPath);
  try {
    seedPkgDb.exec("INSERT INTO fixture_review_notes VALUES ('a','Original text',1,NULL),('b','Was decided',1,'prior'),('c','Before permit',1,NULL),('d','After commit',1,NULL),('e','Receipt later',1,NULL)");
  } finally { seedPkgDb.close(); }
  const webRead = (request_id: string) => env.web.post<ReviewRequest>(prefix + "/project-approvals/request", { action, request_id });
  const management = new LocalMcpServer(withCatalog, "management", null, {
    homeDirectory: env.home, runtimeContext: { runtime_id: "signed-review-fixture", stable_work_context_id: "signed-review", host_declares_stable: true },
  }, env.host, env.origin, async () => undefined);
  t.after(() => management.close());
  const decide = (review: ReviewRequest, request_key: string) => env.web.post<{ record: ProjectTrustedDecision; replayed: boolean }>(prefix + "/project-approvals/decide", {
    reference: review.reference, choice_id: "accept", request_key,
  });
  await assert.rejects(client.invoke(active, action, offer.commands.accept), { code: "actions.forbidden" });
  const rejected = await webRead("b");
  await assert.rejects(decide(rejected, "invalid-business-rows"), { code: "actions.execution_failed" });
  const lastCheck = await webRead("c");
  const library = realpathSync(pkgDbPath);
  let readyForPermit = false;
  const request = { reference: lastCheck.reference, choice_id: "accept", request_key: "entry-closed-before-permit" };
  const stopWatching = watchWrite(t, library, { onUpdate() { readyForPermit = true; authorized = false; } });
  try {
    await assert.rejects(env.web.post(prefix + "/project-approvals/decide", request), { code: "actions.forbidden" });
  } finally { authorized = true; stopWatching(); }
  assert.equal(readyForPermit, true, "the real writer prepared its changes and requested its final permit");
  const approved = await webRead("a");
  // The same answer through the management MCP is refused there; the rows and the ledger read at the end show it left nothing.
  await assert.rejects(management.callTool("molis_work_v1_review_decide", { project_id: pid, database_path: project.database_path,
    reference: approved.reference, choice_id: "accept", request_key: "exact-choice" }), { code: "mcp.tool_unknown" });
  assert.equal(await env.host.withProject(reference, runtime => projectReviewDecisions(runtime.store.db, pid).forRequest(approved.reference.id)), null);
  const { record, replayed } = await decide(approved, "exact-choice");
  assert.deepEqual([replayed, record.source.entry.source], [false, "web"]);
  assert.deepEqual(await decide(approved, "exact-choice"), { record, replayed: true });
  const late = await webRead("d");
  const recovered = await decide(late, "lost-plugin-reply");
  assert.equal(recovered.replayed, true);
  assert.equal(recovered.record.request_key, "lost-plugin-reply");
  const receiptLater = await webRead("e");
  const check = { reference: receiptLater.reference, choice_id: "accept", request_key: "lost-authority-after-permit" };
  let lostReceipt = false;
  const stopWatchingCommit = watchWrite(t, library, { onCommit() { lostReceipt = true; authorized = false; } });
  try {
    await assert.rejects(env.web.post(prefix + "/project-approvals/decide", check), { code: "actions.outcome_unknown" });
  } finally { authorized = true; stopWatchingCommit(); }
  assert.equal(lostReceipt, true, "the original writer committed before the caller lost the ability to read its receipt");
  const checked = await env.web.post<{ record: ProjectTrustedDecision; replayed: boolean }>(prefix + "/project-approvals/decide", check);
  assert.equal(checked.replayed, true);
  assert.equal(checked.record.request_key, check.request_key);
  const verifyPkgDb = new DatabaseSync(pkgDbPath, { readOnly: true });
  try {
    assert.deepEqual(verifyPkgDb.prepare("SELECT id, accepted FROM fixture_review_notes ORDER BY id").all().map(row => ({ ...(row as object) })),
      [{ id: "a", accepted: "Original text" }, { id: "b", accepted: "prior" }, { id: "c", accepted: null },
        { id: "d", accepted: "After commit" }, { id: "e", accepted: "Receipt later" }]);
    assert.deepEqual(verifyPkgDb.prepare("SELECT id FROM fixture_review_audit ORDER BY id").all().map(row => ({ ...(row as object) })), [{ id: "a" }, { id: "d" }, { id: "e" }]);
  } finally { verifyPkgDb.close(); }
  await env.host.withProject(reference, runtime => {
    const { db } = runtime.store, history = projectReviewDecisions(db, pid);
    assert.equal(history.forRequest(rejected.reference.id), null);
    assert.equal(history.forRequest(lastCheck.reference.id), null);
    assert.deepEqual(history.read(record.decision_id), record);
    assert.deepEqual(history.read(recovered.record.decision_id), recovered.record);
    assert.deepEqual(history.read(checked.record.decision_id), checked.record);
  });
});
