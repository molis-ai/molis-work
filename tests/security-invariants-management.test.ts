import { proposeChildGoal } from "./fixtures/project-review-entry.js";
import { managementGoals } from "./goal-management-caller.js";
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
import { LocalMcpServer, MolisWorkLocalHost, createMolisWorkLocalHost, molisWorkHostProjectReference, runV1Cli, type MolisWorkLocalHostOptions } from "@molis-ai/molis-work-app-local-host";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import type { McpToolResult } from "@molis-ai/molis-work-app-mcp";
import { createStandaloneProject } from "./fixtures/standalone-project.js";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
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
    // Only the platform's review operations with closed capability shape (44B: no plugin declares management actions; SLIM-08: no action version).
    [{ ...base, capability: { ...base.capability, version: 2 } }, "actions.input_invalid"],
    [{ ...base, capability: { ...base.capability, version: 3 } }, "actions.input_invalid"],
    [{ ...base, capability: { capability_id: "goals.progress.record" } }, "actions.missing"],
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

for (const mode of ["cancel", "disconnect"] as const) {
  test(`S-07 W3-07-7-01/02 ${mode} while the real Host waits does not commit a late management action or fall back`, { timeout: 15_000 }, async t => {
    let armed = false, release!: () => void, reached!: () => void, signal: AbortSignal | undefined;
    const held = new Promise<void>(done => { release = done; }), entered = new Promise<void>(done => { reached = done; });
    const env = await residentManagement(t, { actionAvailability: (caller, action) => {
      if (armed && action.capability_id === "goals.tree.decide") {
        armed = false; signal = caller.signal; reached(); return held.then(() => ({ available: true as const }));
      }
      return { available: true };
    } });
    // A review of a Goals proposal, read first; the decision on it is what waits (the CLI's Goals commands were removed, PEQ-15).
    const draft = await proposeChildGoal(managementGoals(env.host.actionClient(env.reference), env.project.project_id), mode);
    const lines: string[] = []; const printing = t.mock.method(console, "log", (line: string) => { lines.push(line); });
    await runV1Cli(["review-request", "--db", env.project.database_path, "--json", JSON.stringify({ project_id: env.project.project_id, ...draft })],
      { homeDirectory: env.home, actionServiceUrl: env.origin });
    printing.mock.restore();
    const reference = (JSON.parse(lines.at(-1)!) as ReviewRequest).reference;
    const original = await env.facts(), opened: string[] = [];
    const fallbackHost = createMolisWorkLocalHost({ onRuntimeOpen: ref => opened.push(ref.storage_key) });
    t.after(async () => { release(); await fallbackHost.close(); });
    const controller = new AbortController(); armed = true;
    const operation = runV1Cli(["review-decide", "--db", env.project.database_path, "--json", JSON.stringify({ project_id: env.project.project_id,
      reference, choice_id: "apply", request_key: draft.draft.idempotency_key })],
      { homeDirectory: env.home, actionServiceUrl: env.origin, localHost: fallbackHost, signal: controller.signal });
    const rejected = assert.rejects(operation, { code: mode === "cancel" ? "actions.cancelled" : "actions.delivery_unknown" });
    await entered; assert.ok(signal);
    const aborted = new Promise<void>(done => { if (signal!.aborted) done(); else signal!.addEventListener("abort", () => done(), { once: true }); });
    if (mode === "cancel") controller.abort(new ActionError("actions.cancelled", "用户取消管理调用", { text_key: "" }));
    else env.server.closeAllConnections();
    await rejected; await aborted; release();
    for (let attempt = 0; attempt < 300 && !env.host.callLog!.list(env.project.project_id).some(row => row.code === "actions.cancelled"); attempt++) await delay(10);
    // The person's decision is settled as the platform's review action (S-07, batch 44): cancelled before the owner's command ran, it leaves
    // its diagnostic row; the owner's command, never dispatched, leaves none and changes nothing.
    const cancelled = env.host.callLog!.list(env.project.project_id).filter(row => row.code === "actions.cancelled");
    assert.deepEqual(cancelled.map(row => [row.capability_id, row.actor_id, row.ok]), [["project.approvals.request.decide", LOCAL_PERSON_ACTOR_ID, false]],
      "the Host settled the actual cancelled operation");
    assert.equal(env.host.callLog!.list(env.project.project_id).some(row => row.capability_id === "goals.tree.decide"), false, "the owner's command never ran");
    assert.deepEqual(await env.facts(), original); assert.deepEqual(opened, []);
  });
}

/** A Host check that holds the owner's decision until released, keeping the Host's own signal for the call. */
function heldDecision() {
  let armed = false, release!: () => void, reached!: () => void, signal: AbortSignal | undefined;
  const held = new Promise<void>(done => { release = done; }), entered = new Promise<void>(done => { reached = done; });
  const actionAvailability: NonNullable<MolisWorkLocalHostOptions["actionAvailability"]> = (caller, action) => {
    if (armed && action.capability_id === "goals.tree.decide") {
      armed = false; signal = caller.signal; reached(); return held.then(() => ({ available: true as const }));
    }
    return { available: true };
  };
  return { actionAvailability, release: () => release(), arm: () => { armed = true; }, entered,
    aborted: () => new Promise<void>(done => { if (signal!.aborted) done(); else signal!.addEventListener("abort", () => done(), { once: true }); }),
    get signal() { return signal; } };
}

// The management MCP passes its request's cancellation all the way to the resident Host, the installed door (which starts the resident
// first) and the embedded one alike: a cancelled decision is settled as cancelled and never commits late.
for (const door of ["installed", "embedded"] as const) {
  test(`S-07 W3-07-7-03 a cancelled ${door} management MCP decision stops the waiting Host: no late commit and no fallback`, { timeout: 15_000 }, async t => {
    const hold = heldDecision();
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
    const reference = (JSON.parse(read.result.content.find(block => block.type === "text")!.text) as ReviewRequest).reference;
    const original = await env.facts(), controller = new AbortController(); hold.arm();
    const deciding = call(2, "molis_work_v1_review_decide", { reference, choice_id: "apply", request_key: draft.draft.idempotency_key }, controller.signal)
      .then(reply => reply, (error: unknown) => error);
    await hold.entered; assert.ok(hold.signal);
    const aborted = hold.aborted();
    controller.abort(new ActionError("actions.cancelled", "用户取消管理调用", { text_key: "" }));
    await aborted;
    const outcome = await deciding; hold.release();
    const code = outcome instanceof Error ? (outcome as { code?: string }).code
      : (JSON.parse((outcome as { result: McpToolResult }).result.content[0]!.text) as { code?: string }).code;
    assert.equal(code, "actions.cancelled", JSON.stringify(outcome));
    for (let attempt = 0; attempt < 300 && !env.host.callLog!.list(env.project.project_id).some(row => row.code === "actions.cancelled"); attempt++) await delay(10);
    const cancelled = env.host.callLog!.list(env.project.project_id).filter(row => row.code === "actions.cancelled");
    assert.deepEqual(cancelled.map(row => [row.capability_id, row.actor_id, row.ok]), [["project.approvals.request.decide", LOCAL_PERSON_ACTOR_ID, false]]);
    assert.equal(env.host.callLog!.list(env.project.project_id).some(row => row.capability_id === "goals.tree.decide"), false, "the owner's command never ran");
    assert.deepEqual(await env.facts(), original); assert.deepEqual(opened, []);
  });
}

// The same cancellation on the local fallback: a project no resident serves is reviewed through the standalone entry
// (`bindStandaloneReviewActions`), which still hands the request's cancellation to the Host it decides in.
for (const door of ["command line", "embedded MCP"] as const) {
  test(`S-07 W3-07-7-01 a cancelled ${door} on its local fallback stops the waiting decision: no late commit`, { timeout: 20_000 }, async t => {
    const hold = heldDecision();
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
    // A Home this machine already serves (its token is there) whose resident is down: the MCP then reviews this unregistered library itself.
    if (mcp) { await mkdir(join(home, "config"), { recursive: true }); await writeFile(join(home, "config", "web-control-token"), randomUUID().repeat(2)); }
    const facts = () => host.withProject(reference, runtime => runtime.store.readEventsDescending(projectId));
    const run = async (operation: "review-request" | "review-decide", input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> => {
      if (mcp) {
        const reply = await mcp.handleMessage({ id: 1, method: "tools/call", params: { name: operation === "review-request" ? "molis_work_v1_review_request" : "molis_work_v1_review_decide",
          arguments: { database_path: databasePath, project_id: projectId, ...input } } }, signal) as { result: McpToolResult };
        const value = JSON.parse(reply.result.content.find(block => block.type === "text")!.text) as Record<string, unknown>;
        if (reply.result.isError) throw Object.assign(new Error(JSON.stringify(value)), value);
        return value;
      }
      const lines: string[] = []; const printing = t.mock.method(console, "log", (line: string) => { lines.push(line); });
      try { await runV1Cli([operation, "--db", databasePath, "--json", JSON.stringify({ project_id: projectId, ...input })], { homeDirectory: home, localHost: host, signal }); }
      finally { printing.mock.restore(); }
      return JSON.parse(lines.at(-1)!);
    };
    const review = (await run("review-request", draft) as ReviewRequest).reference;
    const original = await facts(), controller = new AbortController(); hold.arm();
    const rejected = assert.rejects(run("review-decide", { reference: review, choice_id: "apply", request_key: draft.draft.idempotency_key }, controller.signal),
      { code: "actions.cancelled" });
    await hold.entered; assert.ok(hold.signal, "the decision waits in the Host with the request's signal");
    const aborted = hold.aborted();
    controller.abort(new ActionError("actions.cancelled", "用户取消管理调用", { text_key: "" }));
    // In this process the decision waits on the hold itself: once the Host has seen the cancellation, let it go on and find it.
    await aborted; hold.release(); await rejected;
    for (let attempt = 0; attempt < 300 && !host.callLog!.list(projectId).some(row => row.code === "actions.cancelled"); attempt++) await delay(10);
    const cancelled = host.callLog!.list(projectId).filter(row => row.code === "actions.cancelled");
    assert.deepEqual(cancelled.map(row => [row.capability_id, row.actor_id, row.ok]), [["project.approvals.request.decide", LOCAL_PERSON_ACTOR_ID, false]]);
    assert.equal(host.callLog!.list(projectId).some(row => row.capability_id === "goals.tree.decide" && row.ok), false, "the owner's command never committed");
    assert.deepEqual(await facts(), original);
  });
}
