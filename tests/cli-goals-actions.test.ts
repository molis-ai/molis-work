// Despite its name, this file is the command line's management entry, not Goals': its PEQ-15 / C-05 tests are the behavior refusals that
// replaced the source-shape scans of the CLI management port (batch 113, the scan-to-test table on PR #2427). When Goals is flattened,
// move or rename this file; do not delete it whole.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock } from "node:test";

import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { bindStandaloneReviewActions, dispatchCliProjectCommand, molisWorkHostProjectReference, residentManagementActions, runV1Cli } from "@molis-ai/molis-work-app-local-host/testing";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ReviewRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { trustedReviewActions, type TrustedReviewCommand } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { projectReviewDecisions } from "@molis-ai/molis-work-service-permissions";
import { managementCaller, managementGoals } from "./goal-management-caller.js";
import { hostGoalReviews, prepareGoalReview } from "./fixtures/project-review-entry.js";
import { createStandaloneProject } from "./fixtures/standalone-project.js";
import { assertWrittenNowhere } from "./fixtures/written-nowhere.js";
import { currentCallId } from "@molis-ai/molis-work-kernel";

// N-12 / W3-07: the CLI is a management entry. A `molis-work v1` command calls one platform action as the person on this machine
// (origin management); it does not go through a typed Host capability that calls the action a second time. Its Goals commands were
// removed (specs/plugin-equal-standing PEQ-15), and it records no decision (a model may hold the terminal): what is left reads a review
// request, here of a Goals proposal that the test submits through the action itself. The person answers it in the workbench.

const PROJECT = "cli-goals-actions";

/** A Home-backed Host that also keeps every caller the Host's action client was handed, so a test can read who a command acted as. */
class WatchedHost extends MolisWorkLocalHost {
  readonly callers: Array<{ capability_id: string; caller: ActionCallContext; prepared: boolean }> = [];
  override actionClient(reference: Parameters<MolisWorkLocalHost["actionClient"]>[0], preparePlugins = true) {
    const real = super.actionClient(reference, preparePlugins);
    return { ...real, invoke: (caller: ActionCallContext, action: Parameters<typeof real.invoke>[1], input: unknown) => {
      this.callers.push({ capability_id: action.capability_id, caller, prepared: preparePlugins });
      return real.invoke(caller, action, input);
    } } as typeof real;
  }
  /** The management callers made for one capability since `callers` was last emptied. */
  managed(capabilityId: string) {
    return this.callers.filter(entry => entry.capability_id === capabilityId && entry.caller.user_action?.source === "management").map(entry => entry.caller);
  }
  /** Whether any client a management call went through prepared the project's Runtime plugins first. */
  preparedManagementCalls() {
    return this.callers.filter(entry => entry.caller.user_action?.source === "management" && entry.prepared).map(entry => entry.capability_id);
  }
}

interface Settled { capability_id: string; operation: string; actor_id: string; audience: string | undefined; ok: boolean; call_id: string }

/** Every call this Home settles, with the number of the operation it belonged to. */
function watchCalls(host: WatchedHost): Settled[] {
  const seen: Settled[] = [];
  const log = host.callLog!;
  const record = log.record.bind(log);
  log.record = (caller, action, outcome) => {
    seen.push({ capability_id: action.capability_id, operation: action.operation,
      actor_id: caller.actor_id, audience: caller.audience, ok: outcome.ok, call_id: caller.call_id });
    record(caller, action, outcome);
  };
  return seen;
}

async function setup() {
  const home = await mkdtemp(join(tmpdir(), "cli-goals-actions-"));
  const host = new WatchedHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const databasePath = join(home, "cli", "project.db");
  await createStandaloneProject(databasePath, PROJECT);
  const reference = molisWorkHostProjectReference({ databasePath, projectId: PROJECT });
  /** Runs one command and returns what it printed, as JSON. */
  const cli = async <Printed = unknown>(operation: string, input: object = { project_id: PROJECT }, ...extra: string[]): Promise<Printed> => {
    const lines: string[] = [];
    const printing = mock.method(console, "log", (...values: unknown[]) => { lines.push(values.map(String).join(" ")); });
    try {
      assert.equal(await runV1Cli([operation, "--db", databasePath, "--json", JSON.stringify(input), ...extra], { localHost: host }), 0);
      assert.match(lines.at(-1)!, /\n  "/, "JSON output remains indented");
      return JSON.parse(lines.at(-1)!) as Printed;
    } finally { printing.mock.restore(); }
  };
  const person = managementGoals(host.actionClient(reference), PROJECT);
  await person.invoke(goalsActions.initialize, { idempotency_key: "init" });
  await person.invoke(goalsActions.create, { goal_id: "root", title: "根目标", outcome: "可以由命令行继续", idempotency_key: "root" });
  /** A proposal, submitted as the person through the Goals action (the CLI no longer has a command for it). */
  const propose = async (key: string, overrides: Record<string, unknown> = {}) => {
    const { project_id: _project, ...input } = { ...proposal(key), ...overrides };
    return (await person.invoke(goalsActions.treeSubmit, input as never) as Proposed).proposal.proposal_id;
  };
  const decisions = async (proposal_id: string) =>
    (await person.invoke(goalsActions.treeRead, { proposal_id } as never) as Listed).proposals[0]!.decisions;
  return { home, host, reference, cli, person, propose, decisions, calls: watchCalls(host),
    done: async () => { await host.close(); await rm(home, { recursive: true, force: true }); } };
}

const proposal = (key: string) => ({ project_id: PROJECT, root_goal_id: "root", summary: "新增一个子目标", idempotency_key: key,
  items: [{ item_id: "child", kind: "goal", operation: "create", payload: { goal_id: "child", title: "子目标", outcome: "结果" },
    source_refs: ["conversation://cli"], reason: "需要", confidence: 1, affected_objects: [{ object_type: "goal", object_id: "child" }] }] });
interface Proposed { proposal: { proposal_id: string } }
interface Listed { proposals: Array<{ decisions: Array<{ actor_id: string; authority_source: string; conversation_ref: string; message_ref: string }> }> }
const reviewed = (proposal_id: string, idempotency_key: string, whole = false, item_id = "child") => {
  const draft = { proposal_id, idempotency_key, reason: "确认",
    ...(whole ? { confirm_all_pending: true } : { decisions: [{ item_id, decision: "confirm" }] }) };
  return { project_id: PROJECT, ...prepareGoalReview(goalsActions.treeDecide, draft) };
};
const confirm = (reference: ReviewRequest["reference"], request_key: string) => ({ project_id: PROJECT, reference, choice_id: "apply", request_key });

test("a CLI review read is one operation as the person on this machine, and the command line has no command that decides: nothing is written and the request stays open", async () => {
  const { host, reference, cli, propose, decisions, calls, done } = await setup();
  try {
    const proposalId = await propose("propose");
    calls.length = 0;
    const request = await cli<ReviewRequest>("review-request", reviewed(proposalId, "decide"));
    const read = calls.splice(0);
    assert.ok(read.some(call => call.capability_id === trustedReviewActions.read.capability_id), "the read is the platform's review action");
    for (const row of read) assert.deepEqual([row.operation, row.actor_id, row.audience, row.ok], ["query", LOCAL_PERSON_ACTOR_ID, "user", true], `${row.capability_id}, as the person`);
    assert.ok(read[0]!.call_id, "the command has a call number");
    assert.equal(new Set(read.map(row => row.call_id)).size, 1, "the read and the owner's read under it are one operation");
    assert.equal(currentCallId(), undefined, "the number ends with the command");

    await assert.rejects(cli("review-decide", confirm(request.reference, "decide")), { code: "actions.input_invalid", text_key: "workbench.cli.protocol-unknown-op" });
    assert.equal(calls.length, 0, "the Host ran nothing");
    assert.deepEqual(await decisions(proposalId), []);
    assert.equal(await host.withProject(reference, runtime => projectReviewDecisions(runtime.store.db, PROJECT).forRequest(request.reference.id)), null, "no decision row");
    calls.length = 0;
    assert.deepEqual(await cli<ReviewRequest>("review-request", { project_id: PROJECT, reference: request.reference }), request, "the request is still open");
    assert.notEqual(calls[0]!.call_id, read[0]!.call_id, "each command is its own operation");
  } finally { await done(); }
});

test("the CLI reads as the caller the management test helper builds; the person's decision in the workbench keeps the stored provenance format", async () => {
  const { host, reference, cli, propose, decisions, done } = await setup();
  try {
    const pick = (caller: ActionCallContext) => JSON.parse(JSON.stringify({ actor_id: caller.actor_id, principal: caller.principal, audience: caller.audience,
      project_id: caller.project_id, user_action: caller.user_action }));
    const proposalId = await propose("propose");
    host.callers.length = 0;
    const request = await cli<ReviewRequest>("review-request", reviewed(proposalId, "decide", true));
    const asked = host.managed(goalsActions.treeReview.capability_id);
    assert.ok(asked.length > 0, "the owner's review is read as the management caller");
    for (const caller of asked) {
      assert.equal(caller.user_action!.conversation_ref, `management:${PROJECT}`);
      assert.match(caller.user_action!.message_ref, /^management:[0-9a-f-]+$/u);
      assert.deepEqual({ ...pick(caller), user_action: undefined }, { ...pick(managementCaller(PROJECT, "decide")), user_action: undefined },
        "the same actor, kind, audience and project as the helper");
    }
    assert.ok(host.preparedManagementCalls().includes(goalsActions.treeReview.capability_id),
      "a command goes through the project's client, which starts the project's Runtime plugins: Goals is one of them");

    const workbench = hostGoalReviews(host, reference);
    const { record } = await workbench.submit(confirm(request.reference, "decide") as unknown as TrustedReviewCommand), { entry } = record.source;
    assert.deepEqual([entry.source, entry.whole_confirmation_prompted, entry.prompted_subject_id], ["web", true, proposalId]);
    const [stored] = await decisions(proposalId);
    assert.deepEqual([stored!.actor_id, stored!.authority_source, stored!.conversation_ref, stored!.message_ref], [LOCAL_PERSON_ACTOR_ID, "web", entry.conversation_ref, entry.message_ref]);

    // An individual choice also names the page's own request.
    const second = await propose("propose-2", { items: [{ ...proposal("x").items[0], item_id: "other", payload: { goal_id: "other", title: "另一个", outcome: "结果" },
      affected_objects: [{ object_type: "goal", object_id: "other" }] }] });
    const next = await cli<ReviewRequest>("review-request", reviewed(second, "decide-2", false, "other"));
    const { record: secondRecord } = await workbench.submit(confirm(next.reference, "decide-2") as unknown as TrustedReviewCommand);
    const [individual] = await decisions(second);
    assert.deepEqual([individual!.actor_id, individual!.authority_source, individual!.conversation_ref, individual!.message_ref],
      [LOCAL_PERSON_ACTOR_ID, "web", entry.conversation_ref, secondRecord.source.entry.message_ref]);
    assert.match(individual!.message_ref, /^web:/u);
  } finally { await done(); }
});

test("the CLI keeps its wire: the payload's project must be the bound one, and an identity in it is dropped, never trusted", async () => {
  const { home, cli, propose, decisions, done } = await setup();
  try {
    // A payload that does not carry the project this command is bound to (here by --project-id) is refused.
    await assert.rejects(cli("review-request", { request_id: "p" }, "--project-id", PROJECT), { code: "actions.scope_mismatch" });
    const proposalId = await propose("propose");
    const asked = reviewed(proposalId, "decide"), request = await cli<ReviewRequest>("review-request", asked);
    // Identity fields and an unknown field are dropped before the handler (batch 113 W1-b): the answer is the plain read's.
    assert.deepEqual(await cli<ReviewRequest>("review-request", { ...asked, runtime_actor_id: "forged-runtime", audit_actor_id: "runtime:forged:session", actor_id: "someone-else", actor_kind: "runtime",
      unknown_field: 1, authority: { actor_id: "someone-else", authority_source: "web", actor_kind: "runtime" } }), request);
    assert.deepEqual(await decisions(proposalId), []);
    for (const forged of ["forged-runtime", "runtime:forged:session", "someone-else"]) assertWrittenNowhere(home, forged, "an identity the payload named");
  } finally { await done(); }
});

test("PEQ-15 H6 the command line's port refuses a Goals action, and the decision itself, on either path before anything is sent", async t => {
  const { home, host, reference, calls, done } = await setup();
  try {
    // The resident here records every request; the local port runs on a real Host whose calls are watched.
    const sent: Record<string, unknown>[] = [];
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk as Buffer);
      sent.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
      response.writeHead(200, { "content-type": "application/json", connection: "close" }); response.end(JSON.stringify({ result: {} }));
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const resident = residentManagementActions({ home, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, controlToken: "resident-token",
      databasePath: reference.storage_key, projectId: PROJECT, fallback: () => assert.fail("the resident answered") });
    calls.length = 0;
    const answer = { reference: { id: "r", version: "1", owner: { kind: "trusted-decision", scope: "project", project_id: PROJECT, provider_id: "p" } }, choice_id: "apply", request_key: "k" };
    for (const port of [bindStandaloneReviewActions(host, reference), resident]) {
      await assert.rejects(port.invoke(goalsActions.list, {}), { code: "actions.forbidden" });
      await assert.rejects(port.invoke(trustedReviewActions.decide, answer), { code: "actions.forbidden", text_key: "workbench.project.error.decide-in-workbench" });
    }
    assert.equal(sent.length, 0, "nothing was sent");
    assert.equal(calls.length, 0, "the Host ran nothing");
    await resident.invoke(trustedReviewActions.read, { request_id: "k" });
    assert.deepEqual(sent.map(body => [body.operation, body.capability, body.input]), [["management.invoke", { capability_id: trustedReviewActions.read.capability_id }, { request_id: "k" }]],
      "control: a review read goes through");
  } finally { await done(); }
});

// PEQ-15, C-05: the command line answers only the platform's review read. The retired decision commands `review-decide` and `goal-tree-decide`,
// the retired Goals commands and any other are unknown; nothing reaches the port, even with the bound project.
test("PEQ-15 C-05 the command line answers only the review read: a retired decision command or any other is unknown and sends nothing", async () => {
  const sent: unknown[] = [];
  const port = { project_id: "p-1", invoke: async <Output>(...args: unknown[]) => { sent.push(args); return {} as Output; } };
  const unknown = (operation: string) => ({ name: "ActionError", code: "actions.input_invalid",
    text_key: "workbench.cli.protocol-unknown-op", text_args: { operation } });
  for (const operation of ["review-decide", "goal-tree-decide", "snapshot", "init", "list"])
    await assert.rejects(dispatchCliProjectCommand(port, [operation], { project_id: "p-1", decision: "approve" }), unknown(operation), operation);
  await assert.rejects(dispatchCliProjectCommand(port, [], { project_id: "p-1" }), unknown(""), "no command at all");
  await assert.rejects(dispatchCliProjectCommand(port, ["review-request"], { project_id: "p-2" }),
    { code: "actions.scope_mismatch", text_key: "workbench.cli.protocol-scope-mismatch" });
  assert.deepEqual(sent, []);
  await dispatchCliProjectCommand(port, ["review-request"], { project_id: "p-1", request_key: "k" });
  assert.deepEqual(sent, [[trustedReviewActions.read, { request_key: "k" }]], "control: the review read goes through");
});

test("a management read reports an incomplete reply as a read and never repeats it locally", async t => {
  const home = await mkdtemp(join(tmpdir(), "management-read-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  let sent = 0;
  const server = createServer((request, response) => {
    sent++;
    request.resume();
    response.end("{}");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const resident = residentManagementActions({
    home, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, controlToken: "test",
    projectId: PROJECT, databasePath: join(home, "project.db"), fallback: () => assert.fail("already sent"),
  });
  await assert.rejects(resident.invoke(trustedReviewActions.read, { request_id: "pending" }),
    { code: "actions.delivery_unknown", text_key: "workbench.cli.management-incomplete" });
  assert.equal(sent, 1);
});

test("a management read can run locally without a service credential, but not when reading it failed", async t => {
  const home = await mkdtemp(join(tmpdir(), "management-credential-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  let local = 0;
  const resident = residentManagementActions({
    home, origin: "http://127.0.0.1:9", projectId: PROJECT, databasePath: join(home, "project.db"),
    fallback: () => ({ async invoke<Output>() { local++; return {} as Output; } }),
  });
  const read = () => resident.invoke(trustedReviewActions.read, { request_id: "pending" });
  await read();
  assert.equal(local, 1);
  const tokenFile = join(home, "config", "web-control-token");
  const refused = { code: "actions.service_unavailable", text_key: "workbench.http.service-credential-unreadable" };
  await mkdir(tokenFile, { recursive: true });
  await assert.rejects(read(), refused);
  await rm(tokenFile, { recursive: true });
  for (const invalid of ["", "incomplete", "a".repeat(31) + "\nb", "a".repeat(513)]) {
    await writeFile(tokenFile, invalid);
    await assert.rejects(read(), refused);
  }
  assert.equal(local, 1);
});
