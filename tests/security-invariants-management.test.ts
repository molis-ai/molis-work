import { hostGoalReviews, proposeChildGoal } from "./fixtures/project-review-entry.js";
import { managementCaller, managementGoals } from "./goal-management-caller.js";
import type { ReviewRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { assertWrittenNowhere } from "./fixtures/written-nowhere.js";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { LocalMcpServer, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { bindStandaloneReviewActions, createMolisWorkLocalHost, decideProjectReview, molisWorkHostProjectReference, residentManagementActions, runV1Cli, type MolisWorkLocalHostOptions } from "@molis-ai/molis-work-app-local-host/testing";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import type { McpToolResult } from "@molis-ai/molis-work-app-mcp";
import { createStandaloneProject } from "./fixtures/standalone-project.js";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { trustedReviewActions, type TrustedReviewCommand } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { projectReviewDecisions } from "@molis-ai/molis-work-service-permissions";
import { residentManagement } from "./fixtures/resident-management.js";

test("S-03/S-07 W3-07-7-02 management HTTP refuses missing Origin, foreign Origin, token and key before any business write", async t => {
  const env = await residentManagement(t);
  // A review the person can read, made before the facts below are taken.
  const draft = await proposeChildGoal(managementGoals(env.host.actionClient(env.reference), env.project.project_id), "gate"), original = await env.facts();
  const refusals: Array<[Record<string, string | undefined>, number]> = [
    [{ origin: undefined }, 403], [{ origin: "http://evil.example" }, 403],
    [{ "x-molis-work-control-token": undefined }, 403], [{ "x-molis-work-control-token": "x".repeat(env.token.length) }, 403],
    [{ "x-molis-work-idempotency-key": undefined }, 400],
  ];
  for (const [headers, status] of refusals) {
    const body = env.body(), reply = await env.post(body, headers);
    assert.equal(reply.status, status); assert.equal("call_id" in reply.body, false);
    assert.deepEqual(env.host.callLog!.find(body.call_id), []);
    assert.deepEqual(await env.facts(), original);
  }
  // Past the gate, the person's read of the review is answered; it writes nothing, and its key then belongs to that body.
  const key = randomUUID(), body = env.body(draft);
  const reached = await env.post(body, { "x-molis-work-idempotency-key": key });
  assert.equal(reached.status, 200, JSON.stringify(reached.body));
  const accepted = await env.facts(), other = env.body();
  assert.deepEqual(accepted, original, "a read adds no event");
  assert.equal((await env.post(other, { "x-molis-work-idempotency-key": key })).status, 409);
  assert.deepEqual(env.host.callLog!.find(other.call_id), []);
  assert.deepEqual(await env.facts(), accepted);
});

test("S-07 W3-07-7-02 management HTTP keeps its body closed, trusts the catalog project and rejects an unknown action or version", async t => {
  const env = await residentManagement(t), original = await env.facts();
  const other = await env.catalog.createProject({ display_name: "另一个项目", actor_id: "test-user" });
  const base = env.body();
  const cases: Array<[unknown, string]> = [
    [[], "actions.input_invalid"], [null, "actions.input_invalid"],
    [{ ...base, actor_id: "other-user" }, "actions.input_invalid"],
    [{ ...base, call_id: "not-a-uuid" }, "actions.input_invalid"],
    [{ ...base, home_id: "different-home" }, "actions.home_mismatch"],
    [{ ...base, database_path: other.database_path }, "actions.scope_mismatch"],
    [{ ...base, project_id: other.project_id }, "actions.scope_mismatch"],
    [{ ...base, capability: { ...base.capability, provider_id: "forged" } }, "actions.input_invalid"],
    // Nothing a caller says about where a decision came from is a field.
    [{ ...base, evidence: { conversation_ref: "conversation://forged", message_ref: "message://forged" } }, "actions.input_invalid"],
    // Only the platform's review read with closed capability shape (44B: no plugin declares management actions; SLIM-08: no action version).
    [{ ...base, capability: { ...base.capability, version: 2 } }, "actions.input_invalid"],
    [{ ...base, capability: { ...base.capability, version: 3 } }, "actions.input_invalid"],
    [{ ...base, capability: { capability_id: "goals.progress.record" } }, "actions.missing"],
    [{ ...base, capability: { capability_id: trustedReviewActions.decide.capability_id } }, "actions.forbidden"],
  ];
  for (const [body, code] of cases) {
    const reply = await env.post(body); assert.ok(reply.status >= 400); assert.equal(reply.body.code, code);
    assert.equal("call_id" in reply.body, false); assert.deepEqual(await env.facts(), original);
  }
  assert.deepEqual(env.host.callLog!.find(base.call_id), []);
  // An actor named in the action's input is dropped before the handler (batch 113 W1-b): the read runs as the person on this machine.
  const identity = env.body({ ...base.input as object, actor_id: "other-user" });
  const plainBody = env.body({ ...base.input as object });
  const read = await env.post(identity), plain = await env.post(plainBody);
  assert.deepEqual([read.status, read.body.code], [plain.status, plain.body.code], "a named actor changes nothing: the same answer as the plain read");
  // The call stays findable by its operation number, as the person on this machine, with the dropped field's name (never its value). The
  // plain read fails the same way, so the log folds both into one row that lists each call.
  const [diagnostic, plainRow] = [env.host.callLog!.find(identity.call_id), env.host.callLog!.find(plainBody.call_id)];
  assert.equal(diagnostic.length, 1);
  assert.deepEqual(plainRow, diagnostic, "the same failure, folded into one row");
  assert.deepEqual([diagnostic[0]!.capability_id, diagnostic[0]!.actor_id, diagnostic[0]!.ok, diagnostic[0]!.code],
    ["project.approvals.request.read", LOCAL_PERSON_ACTOR_ID, false, plain.body.code]);
  assert.deepEqual(diagnostic[0]!.call_ids, [identity.call_id, plainBody.call_id]);
  assert.deepEqual(diagnostic[0]!.undeclared_fields, ["actor_id"]);
  assertWrittenNowhere(env.home, "other-user", "the actor the input named");
  assert.deepEqual(await env.facts(), original);
  const alias = join(env.home, "same-owner.db"); await symlink(env.project.database_path, alias);
  // An alias of the catalog's database is the same project: the call reaches the platform instead of being refused as another one.
  assert.equal((await env.post({ ...env.body(), database_path: alias })).body.code, "actions.missing");
});

// S-17, S-acceptance-person-decides (user decision 2026-12-24): what is at the other end of a terminal or an MCP connection may be a model, so
// the person's decision is made in the workbench alone. Every management door is tried with a request that is really open, and a request
// written by hand with the Home's own token is tried at the resident itself.
test("S-17 S-acceptance-person-decides no management door records a decision: the command line, the management MCP and a hand-written request are refused, nothing is written, and the request stays open for the workbench", { timeout: 60_000 }, async t => {
  const env = await residentManagement(t), project_id = env.project.project_id, opened: string[] = [];
  const draft = await proposeChildGoal(managementGoals(env.host.actionClient(env.reference), project_id), "workbench-only");
  const fallbackHost = createMolisWorkLocalHost({ onRuntimeOpen: ref => opened.push(ref.storage_key) });
  const context = { runtime_id: "management-decides", stable_work_context_id: "management-decides", host_declares_stable: true };
  // Neither knows such a tool. The installed one (it starts the resident first) says so; the embedded one looks for a client's action of that
  // name before it answers, and this connection has no client's credential.
  const installed = new LocalMcpServer(withMolisWorkProjectCatalog, "management", null, { homeDirectory: env.home, runtimeContext: context }, fallbackHost, env.origin, async () => undefined);
  const embedded = new LocalMcpServer(withMolisWorkProjectCatalog, "management", null, { homeDirectory: env.home, runtimeContext: context }, fallbackHost, env.origin);
  t.after(async () => { await installed.close(); await embedded.close(); await fallbackHost.close(); });
  const read = async () => {
    const reply = await env.post(env.body(draft));
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return reply.body.result as ReviewRequest;
  };
  const open = await read(), answer = { reference: open.reference as TrustedReviewCommand["reference"], choice_id: "apply", request_key: draft.draft.idempotency_key };
  const facts = await env.facts(), rows = env.host.callLog!.list(project_id);
  const untouched = async (door: string) => {
    assert.deepEqual(await env.facts(), facts, `${door}: no fact changed`);
    assert.equal(await env.host.withProject(env.reference, runtime => projectReviewDecisions(runtime.store.db, project_id).forRequest(open.reference.id)), null, `${door}: no decision row`);
    assert.deepEqual(env.host.callLog!.list(project_id), rows, `${door}: no action ran`);
    assert.deepEqual(await read(), open, `${door}: the request is still open`);
  };
  await assert.rejects(runV1Cli(["review-decide", "--db", env.project.database_path, "--json", JSON.stringify({ project_id, ...answer })],
    { homeDirectory: env.home, actionServiceUrl: env.origin, localHost: fallbackHost }), { code: "actions.input_invalid", text_key: "workbench.cli.protocol-unknown-op" });
  await untouched("command line");
  for (const [server, code] of [[installed, "mcp.tool_unknown"], [embedded, "actions.connection_required"]] as const) {
    await assert.rejects(server.callTool("molis_work_v1_review_decide", { database_path: env.project.database_path, project_id, ...answer }), { code });
    await untouched("management MCP");
  }
  const { decide } = trustedReviewActions;
  for (const port of [bindStandaloneReviewActions(env.host, env.reference), residentManagementActions({ home: env.home, origin: env.origin, databasePath: env.project.database_path, projectId: project_id,
    uncertain: stage => stage, fallback: () => assert.fail("nothing falls back") })]) {
    await assert.rejects(port.invoke(decide, answer), { code: "actions.forbidden", text_key: "workbench.project.error.decide-in-workbench" });
  }
  // The decision service itself takes a page's act and no other, whatever a caller in this process says it is.
  await assert.rejects(decideProjectReview(env.host, env.reference, answer, { caller: await env.host.localPersonContext(env.reference), assertCurrent: () => undefined,
    action: { source: "management", conversation_ref: `management:${project_id}`, message_ref: "management:forged" } as never }), { code: "actions.forbidden", text_key: "workbench.project.error.decide-in-workbench" });
  await untouched("the management ports");
  const byHand = await env.post({ ...env.body(answer), capability: { capability_id: decide.capability_id } });
  assert.deepEqual([byHand.status, byHand.body.code], [403, "actions.forbidden"], JSON.stringify(byHand.body));
  await untouched("a hand-written request");
  assert.deepEqual(opened, [], "no door opened the project in a Host of its own");
  // Control: the same answer to the same request is good in the workbench.
  const { record, replayed } = await hostGoalReviews(env.host, env.reference).submit(answer);
  assert.deepEqual([replayed, record.actor_id, record.source.entry.source], [false, LOCAL_PERSON_ACTOR_ID, "web"]);
});

for (const mode of ["cancel", "disconnect"] as const) {
  test(`S-07 W3-07-7-01/02 ${mode} while the real Host waits settles the management read as cancelled and never falls back`, { timeout: 60_000 }, async t => {
    const hold = heldRead();
    const env = await residentManagement(t, { actionAvailability: hold.actionAvailability });
    // A review of a Goals proposal: the owner's own read of it is what waits (the CLI's Goals commands were removed, PEQ-15).
    const draft = await proposeChildGoal(managementGoals(env.host.actionClient(env.reference), env.project.project_id), mode);
    const original = await env.facts(), opened: string[] = [];
    const fallbackHost = createMolisWorkLocalHost({ onRuntimeOpen: ref => opened.push(ref.storage_key) });
    t.after(async () => { hold.release(); await fallbackHost.close(); });
    const controller = new AbortController(); hold.arm();
    t.signal.addEventListener("abort", hold.release, { once: true });
    try {
      // A directory lookup between arming the hold and receiving the CLI request checks this same reader.
      if (mode === "cancel") {
        const listing = env.host.actionClient(env.reference).discover(managementCaller(env.project.project_id));
        const views = await Promise.race([listing, hold.entered]);
        assert.ok(views, "directory lookup took the management read's hold");
        assert.ok(views.some(view => view.capability_id === "goals.tree.review" && view.availability.available));
      }
      const operation = runV1Cli(["review-request", "--db", env.project.database_path, "--json", JSON.stringify({ project_id: env.project.project_id, ...draft })],
        { homeDirectory: env.home, actionServiceUrl: env.origin, localHost: fallbackHost, signal: controller.signal });
      await Promise.race([hold.entered, operation.then(() => assert.fail("CLI answered before reaching the owner's read"))]);
      assert.ok(hold.signal);
      assert.equal(hold.signal.aborted, false);
      const rejected = assert.rejects(operation, { code: mode === "cancel" ? "actions.cancelled" : "actions.delivery_unknown" });
      const aborted = hold.aborted();
      if (mode === "cancel") controller.abort(new ActionError("actions.cancelled", "用户取消管理调用", { text_key: "" }));
      else env.server.closeAllConnections();
      await Promise.all([rejected, aborted]);
    } finally {
      hold.release();
    }
    for (let attempt = 0; attempt < 300 && !env.host.callLog!.list(env.project.project_id).some(row => row.code === "actions.cancelled"); attempt++) await delay(10);
    // The read is settled as the platform's review action (S-07, batch 44): cancelled before the owner answered, it leaves its diagnostic row.
    assertCancelledRead(env.host, env.project.project_id);
    assert.deepEqual(await env.facts(), original); assert.deepEqual(opened, []);
  });
}

/** The Host settled the cancelled management read as the person's, with one row for the platform's action; every row of it is a cancelled one. */
function assertCancelledRead(host: Pick<MolisWorkLocalHost, "callLog">, projectId: string) {
  const cancelled = host.callLog!.list(projectId).filter(row => row.code === "actions.cancelled");
  assert.deepEqual(cancelled.filter(row => row.capability_id === trustedReviewActions.read.capability_id).map(row => [row.actor_id, row.ok]), [[LOCAL_PERSON_ACTOR_ID, false]],
    "the Host settled the actual cancelled operation");
  assert.equal(host.callLog!.list(projectId).some(row => row.capability_id === "goals.tree.review" && row.ok), false, "the owner's read never answered");
}

/** A Host check that holds the owner's read until released, keeping the Host's own signal for the call. */
function heldRead() {
  let armed = false, release!: () => void, reached!: () => void, signal: AbortSignal | undefined;
  const held = new Promise<void>(done => { release = done; }), entered = new Promise<void>(done => { reached = done; });
  const actionAvailability: NonNullable<MolisWorkLocalHostOptions["actionAvailability"]> = (caller, action) => {
    if (armed && caller.user_action?.source === "management" && action.capability_id === "goals.tree.review") {
      armed = false; signal = caller.signal; reached(); return held.then(() => ({ available: true as const }));
    }
    return { available: true };
  };
  // Listing an available action does not invoke it, even when the caller has the management source.
  actionAvailability.snapshotForDiscovery = () => () => ({ available: true });
  return { actionAvailability, release: () => release(), arm: () => { armed = true; }, entered,
    aborted: () => new Promise<void>(done => { if (signal!.aborted) done(); else signal!.addEventListener("abort", () => done(), { once: true }); }),
    get signal() { return signal; } };
}

// The management MCP passes its request's cancellation all the way to the resident Host, the installed door (which starts the resident
// first) and the embedded one alike: a cancelled read is settled as cancelled and answered by nobody else.
for (const door of ["installed", "embedded"] as const) {
  test(`S-07 W3-07-7-03 a cancelled ${door} management MCP read stops the waiting Host and never falls back`, { timeout: 15_000 }, async t => {
    const hold = heldRead();
    const env = await residentManagement(t, { actionAvailability: hold.actionAvailability });
    const draft = await proposeChildGoal(managementGoals(env.host.actionClient(env.reference), env.project.project_id), door);
    const opened: string[] = [];
    const fallbackHost = createMolisWorkLocalHost({ onRuntimeOpen: ref => opened.push(ref.storage_key) });
    const context = { runtime_id: `management-${door}`, stable_work_context_id: `management-${door}`, host_declares_stable: true };
    const mcp = new LocalMcpServer(withMolisWorkProjectCatalog, "management", null, { homeDirectory: env.home, runtimeContext: context }, fallbackHost, env.origin,
      door === "installed" ? async () => undefined : undefined);
    t.after(async () => { hold.release(); await mcp.close(); await fallbackHost.close(); });
    const call = (id: number, name: string, extra: Record<string, unknown>, signal?: AbortSignal) => mcp.handleMessage({ id, method: "tools/call", params: { name,
      arguments: { database_path: env.project.database_path, project_id: env.project.project_id, ...extra } } }, signal) as Promise<{ result: McpToolResult }>;
    const read = await call(1, "molis_work_v1_review_request", draft);
    assert.notEqual(read.result.isError, true, JSON.stringify(read.result));
    const original = await env.facts(), controller = new AbortController(); hold.arm();
    const reading = call(2, "molis_work_v1_review_request", draft, controller.signal).then(reply => reply, (error: unknown) => error);
    await hold.entered; assert.ok(hold.signal);
    const aborted = hold.aborted();
    controller.abort(new ActionError("actions.cancelled", "用户取消管理调用", { text_key: "" }));
    await aborted;
    const outcome = await reading; hold.release();
    const code = outcome instanceof Error ? (outcome as { code?: string }).code
      : (JSON.parse((outcome as { result: McpToolResult }).result.content[0]!.text) as { code?: string }).code;
    assert.equal(code, "actions.cancelled", JSON.stringify(outcome));
    for (let attempt = 0; attempt < 300 && !env.host.callLog!.list(env.project.project_id).some(row => row.code === "actions.cancelled"); attempt++) await delay(10);
    assertCancelledRead(env.host, env.project.project_id);
    assert.deepEqual(await env.facts(), original); assert.deepEqual(opened, []);
  });
}

// The same cancellation on the local fallback: a project no resident serves is read through the standalone entry
// (`bindStandaloneReviewActions`), which still hands the request's cancellation to the Host it reads in.
for (const door of ["command line", "embedded MCP"] as const) {
  test(`S-07 W3-07-7-01 a cancelled ${door} on its local fallback stops the waiting read`, { timeout: 20_000 }, async t => {
    const hold = heldRead();
    const root = await mkdtemp(join(tmpdir(), "management-fallback-"));
    const home = join(root, "home"), databasePath = join(root, "standalone", "project.db"), projectId = "management-fallback";
    await createStandaloneProject(databasePath, projectId);
    const reference = molisWorkHostProjectReference({ databasePath, projectId });
    const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null,
      actionAvailability: hold.actionAvailability });
    // Not the resident's address: nothing listens there, and a standalone project is never forwarded to it.
    const mcp = door === "embedded MCP" ? new LocalMcpServer(withMolisWorkProjectCatalog, "management", null, { homeDirectory: home,
      runtimeContext: { runtime_id: "management-fallback", stable_work_context_id: "management-fallback", host_declares_stable: true } }, host, "http://127.0.0.1:9") : undefined;
    t.after(async () => { hold.release(); await mcp?.close(); await host.close(); await rm(root, { recursive: true, force: true }); });
    const person = managementGoals(host.actionClient(reference), projectId);
    await person.invoke(goalsActions.initialize, { idempotency_key: "init" });
    const draft = await proposeChildGoal(person, "fallback");
    // A Home this machine already serves (its token is there) whose resident is down: the MCP then reads this unregistered library itself.
    if (mcp) { await mkdir(join(home, "config"), { recursive: true }); await writeFile(join(home, "config", "web-control-token"), randomUUID().repeat(2)); }
    const facts = () => host.withProject(reference, runtime => runtime.store.readEventsDescending(projectId));
    const read = async (signal?: AbortSignal): Promise<unknown> => {
      if (mcp) {
        const reply = await mcp.handleMessage({ id: 1, method: "tools/call", params: { name: "molis_work_v1_review_request",
          arguments: { database_path: databasePath, project_id: projectId, ...draft } } }, signal) as { result: McpToolResult };
        const value = JSON.parse(reply.result.content.find(block => block.type === "text")!.text) as Record<string, unknown>;
        if (reply.result.isError) throw Object.assign(new Error(JSON.stringify(value)), value);
        return value;
      }
      const lines: string[] = []; const printing = t.mock.method(console, "log", (line: string) => { lines.push(line); });
      try { await runV1Cli(["review-request", "--db", databasePath, "--json", JSON.stringify({ project_id: projectId, ...draft })], { homeDirectory: home, localHost: host, signal }); }
      finally { printing.mock.restore(); }
      return JSON.parse(lines.at(-1)!);
    };
    assert.equal((await read() as ReviewRequest).reference.owner.project_id, projectId);
    const original = await facts(), controller = new AbortController(); hold.arm();
    const rejected = assert.rejects(read(controller.signal), { code: "actions.cancelled" });
    await hold.entered; assert.ok(hold.signal, "the read waits in the Host with the request's signal");
    const aborted = hold.aborted();
    controller.abort(new ActionError("actions.cancelled", "用户取消管理调用", { text_key: "" }));
    // In this process the read waits on the hold itself: once the Host has seen the cancellation, let it go on and find it.
    await aborted; hold.release(); await rejected;
    for (let attempt = 0; attempt < 300 && !host.callLog!.list(projectId).some(row => row.code === "actions.cancelled"); attempt++) await delay(10);
    assertCancelledRead(host, projectId);
    assert.deepEqual(await facts(), original);
  });
}
