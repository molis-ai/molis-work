import { pageText } from "./fixtures/page-text.js";
import { personalPartition } from "./fixtures/assistant-partition.js";
import { testProjectReference } from "./fixtures/test-home.js";
import { reviewDecisionStorage } from "./fixtures/review-decision-storage.js";
import { AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import { commandPermission, ReviewDecisionStore } from "@molis-ai/molis-work-service-agent-host/testing";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";

import { MolisWorkLocalHost, installHostUiText, resolveWebLocale } from "@molis-ai/molis-work-app-local-host";
import { agentReviewActions, assistantServiceFor, ensureSystemAgentService, handleAgentReviewHttp, handleUnscopedAgentReviews } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, WebSessions, webPageToken, withWebSessionRequest } from "@molis-ai/molis-work-host-base";
import type { AgentReviewRequest, AgentReviewDecisions, AgentReviewBatchResult, AgentReviewReceipt } from "@molis-ai/molis-work-contracts/services/agent-host";

import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";
import { deferred, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { reviewDocuments } from "./fixtures/agent-review-row.js";

/** 宿主的审查队列走 HTTP：只有宿主能决定，而且批准不等于已发生。 */

const BOARD = "board-a";
installHostUiText();

/** The Host whose action service carries the person's decisions (B9): one for this file, in a temporary Home. */
let reviewHost: Promise<MolisWorkLocalHost> | undefined;
const reviewHome = mkdtempSync(path.join(tmpdir(), "molis-review-host-"));
const hostForReviews = () => reviewHost ??= Promise.resolve(new MolisWorkLocalHost({ homeDirectory: reviewHome, completeText: null }));
after(async () => { await (await reviewHost)?.close(); rmSync(reviewHome, { recursive: true, force: true }); });

function pending(reviewId: string, projectId = BOARD): AgentReviewRequest {
  return {
    reference: { owner: { kind: "agent-review" as const, project_id: projectId, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install" }, id: reviewId, version: "proposal-1" }, review_id: reviewId,
    run: { run_id: "run-1", session_id: "s-1" },
    project_id: projectId,
    plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8",
    kind: "text-edit",
    document: {
      kind: "text-edit", target_path: "a.ts", exists: true,
      before_text: "old", after_text: "new",
    },
    requested_at: "2026-09-19T14:00:00Z",
  };
}

async function fixture(observe?: import("@molis-ai/molis-work-app-local-host/testing").AgentReviewHttpPorts["observe"], entry: Pick<import("@molis-ai/molis-work-app-local-host/testing").AgentReviewHttpPorts, "computerHolder" | "now" | "assertAccountCurrent"> = {}, sessions?: WebSessions) {
  const { AgentHost: Host } = await import("@molis-ai/molis-work-service-agent-host");
  const agentHost = new Host({ reviews: new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store }) }), host = await hostForReviews();
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    sessions?.bind(request, "review-fixture-control", response);
    if (sessions && url.pathname === "/") { response.setHeader("content-type", "application/json"); response.end(JSON.stringify({ token: webPageToken(request) })); return; }
    void withWebSessionRequest(request, () => runWithLocale(resolveWebLocale(request.headers.cookie, request.headers["accept-language"]), () => handleAgentReviewHttp(request, response, url, {
      host, projectId: BOARD, agentHost, actorId: "user", observe, ...entry,
    }))).then((handled) => {
      if (!handled) { response.writeHead(404); response.end(); }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return { agentHost, server, base: `http://127.0.0.1:${port}` };
}

test("review history keeps person, personal-space and unfiltered reads distinct for both review owners", async t => {
  const f = await serveHomeRuntime(t), other = await f.project("Other space");
  const personal = await f.personal(), service = ensureSystemAgentService(f.host, f.home);
  await service.ready;
  service.agentHost.reviews.request(pending("personal-agent-review", PERSONAL_SPACE_PROJECT_ID));
  service.agentHost.reviews.request(pending("other-agent-review", other.project_id));
  const { projectReviewDecisions } = await import("@molis-ai/molis-work-service-permissions");
  const provider_id = "system.acceptance", project_id = PERSONAL_SPACE_PROJECT_ID;
  const decision = await f.host.withProject(personal.reference, runtime => runtime.store.db.transaction(() => projectReviewDecisions(runtime.store.db, project_id).commit(
    { reference: { owner: { kind: "trusted-decision", scope: "project", project_id, provider_id }, id: "approval", version: "v1" },
      choice_id: "accept_all", request_key: "personal-approval" },
    { actor_id: LOCAL_PERSON_ACTOR_ID, source: { kind: "person", actor_id: LOCAL_PERSON_ACTOR_ID,
      entry: { source: "web", conversation_ref: "personal", message_ref: "click" } } }, { version: 1 },
    { review: { target: { owner: { kind: "system", scope: "project", project_id, provider_id },
      subject: { kind: "todo_item", id: "draft" }, version: "v1" }, requirements: [] } }, new Date().toISOString(), () => {}).record).immediate());
  const ids = async (query: string) => {
    const response = await f.request("/api/settings/authorizations/reviews" + query);
    assert.equal(response.status, 200);
    return (await response.json() as { rows: { id: string }[] }).rows.map(row => row.id).sort();
  };
  const own = ["personal-agent-review", decision.decision_id];
  assert.deepEqual(await ids("?project=" + project_id), [...own].sort());
  assert.deepEqual(await ids("?project="), []);
  assert.deepEqual(await ids("?project=" + other.project_id), ["other-agent-review"]);
  assert.deepEqual(await ids(""), [...own, "other-agent-review"].sort());
  const detach = service.agentHost.reviews.registerRefresh(async scope => {
    if (scope === project_id) throw new Error("Simulated review owner outage");
  });
  try {
    assert.deepEqual(await ids("?project=" + other.project_id), ["other-agent-review"]);
    const partial = await f.request("/api/settings/authorizations/reviews");
    assert.equal(partial.status, 200);
    const body = await partial.json() as { incomplete?: true; rows: { id: string; title: string; decision: string | null }[] };
    const history = body.rows.find(item => item.id === decision.decision_id);
    assert.ok(history?.title && history.title !== "draft");
    assert.equal(history.decision, null, "a missing choice label cannot expose its internal ID");
    assert.equal(body.incomplete, true, "an unavailable owner cannot return a complete review history");
    assert.deepEqual(body.rows.map(row => row.id).sort(), [decision.decision_id, "other-agent-review"].sort());
  } finally { detach(); }
  assert.deepEqual(await ids("?project=" + project_id), [...own].sort());
});

test("the review list names an action's fields from the dictionary of the plugin that declares it", async () => {
  const item = await fixture();
  try {
    item.agentHost.reviews.request({ ...pending("todo-review"), kind: "tool-operation", document: { kind: "tool-operation", tool: "change-capability", summary_text: ["Todo"],
      fields: [{ key: "remind_at", label_text: [{ owner: TODO_PLUGIN_ID, key: "todo.field.remind-at", fallback: "Reminder time (with offset)" }], value: "2026-12-24" }] } });
    for (const [language, word] of [["zh", "提醒时间"], ["ja", "リマインダー日時"]] as const) {
      const { html } = await (await fetch(`${item.base}/api/agent/reviews`, { headers: { "accept-language": language } })).json() as { html: string };
      assert.ok(html.includes(word), language);
      assert.doesNotMatch(html, /Reminder time/);
    }
  } finally { item.server.close(); }
});

test("待审列表读得到，批准之后回执说「还没发生」", async () => {
  const item = await fixture();
  try {
    item.agentHost.reviews.request(pending("r1"));
    item.agentHost.reviews.registerDecisionHandler("r1", async (_input, commit) => await commit());

    const listed = await (await fetch(`${item.base}/api/agent/reviews?status=pending`)).json() as
      { reviews: Array<{ request: { review_id: string }; receipt: { status: string; decided_by: string | null; effect_settled: boolean } }> };
    assert.deepEqual(listed.reviews.map((row) => row.request.review_id), ["r1"]);
    // 回执总是在，它描述的是当前处境；待审时没有决定人，也谈不上已发生
    assert.equal(listed.reviews[0]?.receipt.status, "pending");
    assert.equal(listed.reviews[0]?.receipt.decided_by, null);
    assert.equal(listed.reviews[0]?.receipt.effect_settled, false);

    const decided = await fetch(`${item.base}/api/agent/reviews/decide`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ review_id: "r1", version: "proposal-1", decision: "approve" }),
    });
    assert.equal(decided.status, 200);
    const { receipt } = await decided.json() as { receipt: { status: string; effect_settled: boolean } };
    assert.equal(receipt.status, "approved");
    assert.equal(receipt.effect_settled, false,
      "批准只是允许它发生，不是它已经发生");
  } finally {
    item.server.close();
  }
});

test("C6: an incomplete edit explains the refusal on its card and cannot be approved through the decision door", async () => {
  const item = await fixture();
  try {
    const edit = pending("unreadable-base");
    assert.ok(edit.document.kind === "text-edit");
    edit.document.before_text = null; // The proposal claims an existing file, but its base could not be produced.
    item.agentHost.reviews.request(edit);
    const delivered: string[] = [];
    item.agentHost.reviews.registerDecisionHandler(edit.review_id, async (input, commit) => {
      const receipt = await commit();
      delivered.push(input.decision);
      return receipt;
    });
    const headers = { "accept-language": "ja", "content-type": "application/json" };
    const listed = await fetch(item.base + "/api/agent/reviews?status=pending", { headers });
    const { reviews, html } = await listed.json() as { reviews: Array<{ decisions: AgentReviewDecisions }>; html: string };
    const decision = reviews[0]!.decisions.approve;
    assert.ok(!decision.available);
    const notice = pageText("ja")("workbench.agent-review.change-unavailable");
    assert.ok(html.includes(notice));
    assert.doesNotMatch(html, /data-agent-review-approve=/);
    const respond = (decision: string) => fetch(item.base + "/api/agent/reviews/decide", { method: "POST", headers,
      body: JSON.stringify({ review_id: edit.review_id, version: edit.reference.version, decision }) });
    const refused = await respond("approve");
    assert.equal(refused.status, 403);
    assert.equal((await refused.json() as { code: string }).code, decision.code);
    assert.equal(item.agentHost.reviews.receipt(edit.review_id)?.status, "pending");
    assert.deepEqual(delivered, []);
    assert.equal((await respond("reject")).status, 200);
    assert.deepEqual(delivered, ["reject"]);
  } finally {
    item.server.close();
  }
});

test("C-08: the decision door refuses to approve an unreadable card of any kind, still takes a rejection, and approves a readable one", async () => {
  const item = await fixture();
  try {
    const delivered: string[] = [];
    const ask = (id: string, document: AgentReviewRequest["document"]) => {
      item.agentHost.reviews.request({ ...pending(id), kind: document.kind, document });
      item.agentHost.reviews.registerDecisionHandler(id, async (input, commit) => { const receipt = await commit(); delivered.push(`${id}:${input.decision}`); return receipt; });
    };
    const headers = { "accept-language": "en", "content-type": "application/json" };
    const respond = (review_id: string, decision: string) => fetch(item.base + "/api/agent/reviews/decide", { method: "POST", headers,
      body: JSON.stringify({ review_id, version: "proposal-1", decision }) });
    for (const [kind, { readable, unreadable }] of Object.entries(reviewDocuments)) {
      const whole = `whole-${kind}`, broken = `broken-${kind}`;
      ask(whole, readable); ask(broken, unreadable[0]!);
      const refused = await respond(broken, "approve");
      assert.equal(refused.status, 403, kind);
      assert.equal((await refused.json() as { code: string }).code, "agent.review_not_permitted", kind);
      assert.equal(item.agentHost.reviews.receipt(broken)?.status, "pending", kind);
      assert.equal((await respond(broken, "reject")).status, 200, kind);
      assert.equal((await respond(whole, "approve")).status, 200, kind);
      assert.deepEqual(delivered.splice(0), [`${broken}:reject`, `${whole}:approve`]);
    }
  } finally {
    item.server.close();
  }
});

test("the folder picked on a card reaches whoever asked, answered alone or with others, and one the card did not offer is refused", async () => {
  const item = await fixture();
  try {
    const picked: unknown[] = [], headers = { "content-type": "application/json" };
    const respond = (body: object) => fetch(item.base + "/api/agent/reviews/decide", { method: "POST", headers, body: JSON.stringify(body) });
    for (const id of ["alone", "batch"]) {
      item.agentHost.reviews.request({ ...pending(id), kind: "tool-operation", document: { kind: "tool-operation", tool: "delegate-work", summary_text: ["Hand it over"], fields: [{ key: "hand-task", label_text: ["Task"], value: "Fix the form" }],
        folders: { chosen: "main", items: [{ workspace_id: "main", name: "Site" }, { workspace_id: "docs", name: "Docs" }] } } });
      item.agentHost.reviews.registerDecisionHandler(id, async (input, commit) => { const receipt = await commit(); picked.push([id, input.folder]); return receipt; });
    }
    const answer = (review_id: string, folder: string) => ({ review_id, version: "proposal-1", decision: "approve", folder });
    assert.equal((await respond(answer("alone", "elsewhere"))).status, 409);
    assert.equal((await respond(answer("alone", "docs"))).status, 200);
    assert.equal((await respond({ items: [answer("batch", "docs")] })).status, 200);
    assert.deepEqual(picked, [["alone", "docs"], ["batch", "docs"]]);
  } finally { item.server.close(); }
});

test("同一条不能决定两次——换个入口重放也不行", async () => {
  const item = await fixture();
  try {
    item.agentHost.reviews.request(pending("r1"));
    item.agentHost.reviews.registerDecisionHandler("r1", async (_input, commit) => await commit());
    const body = JSON.stringify({ review_id: "r1", version: "proposal-1", decision: "reject" });
    const headers = { "content-type": "application/json" };

    const first = await fetch(`${item.base}/api/agent/reviews/decide`, { method: "POST", headers, body });
    assert.equal(first.status, 200);

    const second = await fetch(`${item.base}/api/agent/reviews/decide`, { method: "POST", headers, body });
    assert.equal(second.status, 409, "重放必须是冲突，不能当成又一次成功");
    const payload = await second.json() as { error: string };
    assert.equal(typeof payload.error, "string");
  } finally {
    item.server.close();
  }
});

test("a selection from two runs in one session is refused before either answer is stored or delivered", async t => {
  const f = await serveHomeRuntime(t), agents = ensureSystemAgentService(f.host, f.home);
  await agents.ready;
  const queue = agents.agentHost.reviews, delivered: string[] = [];
  const path = "/api/agent/reviews/decide";
  const approved = { version: "proposal-1" };
  const save = t.mock.method(ReviewDecisionStore.prototype, "saveMany");
  queue.request(pending("later", PERSONAL_SPACE_PROJECT_ID));
  queue.registerDecisionHandler("later", async (_input, commit) => { delivered.push("later"); return commit(); });
  queue.request({ ...pending("another-round", PERSONAL_SPACE_PROJECT_ID), run: { session_id: "s-1", run_id: "run-2" } });
  queue.registerDecisionHandler("another-round", async (_input, commit) => { delivered.push("another-round"); return commit(); });
  const mixed = await f.request(path, { method: "POST", body: { items: [
    { ...approved, review_id: "later", decision: "reject" }, { ...approved, review_id: "another-round", decision: "reject" },
  ] } });
  assert.equal(mixed.status, 409);
  assert.equal(save.mock.callCount(), 0);
  assert.deepEqual(delivered, []);
  assert.equal(queue.receipt("later")?.status, "pending");
  assert.equal(queue.receipt("another-round")?.status, "pending");
});

test("the protected review door uses one web key, the Host's person and the same receipt for single and batch choices", async t => {
  const f = await serveHomeRuntime(t), agents = ensureSystemAgentService(f.host, f.home);
  await agents.ready;
  const queue = agents.agentHost.reviews, entered = deferred(), release = deferred();
  t.after(() => release.resolve());
  const delivered: string[] = [];
  for (const id of ["single", "first", "second", "stale", "later"]) {
    queue.request(pending(id, PERSONAL_SPACE_PROJECT_ID));
    queue.registerDecisionHandler(id, async (input, commit) => {
      if (id === "first") { entered.resolve(); await release.promise; }
      const receipt = await commit();
      delivered.push(id);
      if (input.decision === "reject") return receipt;
      queue.consumeApproval(id);
      return queue.settle(id, { ok: true });
    });
  }
  const save = t.mock.method(ReviewDecisionStore.prototype, "saveMany");
  const path = "/api/agent/reviews/decide", key = "same-person-submission";
  const approved = { review_id: "first", version: "proposal-1", decision: "approve", note: "保留这一行\n和下一行", actor_id: "forged" };
  const body = { actor_id: "forged", submission_id: "forged", items: [
    approved, { ...approved, review_id: "second", decision: "reject" }, { ...approved, review_id: "stale", version: "old" },
  ] };
  const post = (authorized = true) => f.request(path, { method: "POST", body, authorized, headers: { "x-molis-work-idempotency-key": key } });
  assert.equal((await post(false)).status, 403);
  await assert.rejects(f.host.homeActionClient().invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null,
    audience: "agent", principal: { kind: "assistant" }, permissions: [] }, agentReviewActions.decide.definition, body),
    { code: "actions.forbidden" });
  assert.equal(save.mock.callCount(), 0); assert.deepEqual(delivered, []);
  const first = post();
  await Promise.race([entered.promise, first.then(response => { throw new Error(`owner not reached: ${response.status}`); })]);
  const whileSaving = await f.request("/api/agent/reviews?submission_key=" + key + "&review_id=first&review_id=later");
  assert.equal(whileSaving.status, 200);
  assert.deepEqual(await whileSaving.json(), { results: [], not_saved: [{ review_id: "later", version: "proposal-1" }] },
    "only an idle, still-open proposal without a stored decision is known to be unsaved");
  const duplicate = await post();
  assert.equal(duplicate.status, 409); assert.equal((await duplicate.json() as { code: string }).code, "request.in_flight");
  assert.equal(save.mock.callCount(), 0); assert.deepEqual(delivered, []);
  release.resolve();
  const response = await first;
  assert.equal(response.status, 200);
  const { results } = await response.json() as { results: AgentReviewBatchResult[] };
  assert.deepEqual(results.map(item => "receipt" in item ? item.receipt.status : item.code), ["approved", "rejected", "agent.review_version_changed"]);
  assert.equal(queue.receipt("stale")?.status, "pending"); assert.equal(queue.receipt("later")?.status, "pending");
  // 105-1b scheme D: the card handed back keeps its place in the round's deck beside the ones not yet answered; the saved answers
  // leave the deck as their own result rows.
  const listed = (await (await f.request("/api/agent/reviews")).json() as { html: string }).html;
  assert.equal(listed.match(/data-agent-review-deck="run-1"/g)?.length, 1);
  assert.deepEqual([...listed.matchAll(/<article class="agent-review-card" data-agent-review-item="([^"]+)"/g)].map(match => match[1]).sort(), ["later", "single", "stale"]);
  assert.match(listed, /<article class="agent-review-row" data-agent-review-item="first"[^>]*data-agent-review-phase="done"/);
  assert.match(listed, /<article class="agent-review-row" data-agent-review-item="second"[^>]*data-agent-review-phase="rejected"/);
  assert.equal((await post()).status, 409);
  const lookup = async (submission: string) => {
    const query = new URLSearchParams({ submission_key: submission });
    for (const item of body.items) query.append("review_id",item.review_id);
    const reply = await f.request("/api/agent/reviews?" + query);
    assert.equal(reply.status, 200);
    return (await reply.json() as { results: { review_id: string; version: string; receipt: AgentReviewReceipt }[] }).results;
  };
  assert.deepEqual(await lookup("forged"), []);
  const recovered = await lookup(key);
  assert.deepEqual(recovered.sort((a,b) => a.review_id.localeCompare(b.review_id)),
    results.slice(0,2).map(item => ({ ...item, version: "proposal-1" })));
  assert.deepEqual(await lookup("different-key"), []);
  assert.equal(save.mock.callCount(), 1);
  assert.equal(save.mock.calls[0]!.arguments[1], "web:" + key);
  assert.deepEqual(delivered.sort(), ["first", "second"]);
  const single = await f.request(path, { method: "POST", body: { ...approved, review_id: "single" } });
  assert.equal(single.status, 200);
  const { receipt } = await single.json() as { receipt: AgentReviewReceipt };
  assert.ok("receipt" in results[0]!);
  const batchReceipt = results[0].receipt;
  assert.deepEqual(batchReceipt.source, { kind: "person", actor_id: LOCAL_PERSON_ACTOR_ID });
  assert.equal(batchReceipt.note, approved.note); assert.equal(batchReceipt.effect_settled, true);
  assert.deepEqual(batchReceipt, { ...receipt, review_id: "first", decided_at: batchReceipt.decided_at });
});

// 105-1 (the person's decision of 2026-12-15 ②): a record the efficient workspace tier answered can switch its space back to cautious,
// through the settings page's own door, and only that way round; it offers it only while the tier is still on.
test("105-1: a tier-answered record offers 「改回谨慎」 while the tier is on, and the person's call from it turns that space back to cautious", async t => {
  const f = await serveHomeRuntime(t), agents = ensureSystemAgentService(f.host, f.home);
  await agents.ready;
  const queue = agents.agentHost.reviews, service = f.host.permissions!.service, space = PERSONAL_SPACE_PROJECT_ID;
  await service.setProjectTrustTier({ principal: { kind: "human", entry: "workbench" }, project_id: space }, space, "workspace-auto");
  const permission = commandPermission({ project_id: space, plugin_id: ASSISTANT_PLUGIN_ID },
    { executable: "pnpm", argv: ["test"], cwd: ".", envAllowlist: ["PATH"], timeoutMs: 30000, escalate: false }, true);
  const request = queue.request({ ...pending("tiered", space), plugin_id: ASSISTANT_PLUGIN_ID, kind: "command",
    reference: { owner: { kind: "agent-review", project_id: space, plugin_id: ASSISTANT_PLUGIN_ID, install_id: "install" }, id: "tiered", version: "proposal-1" },
    document: { kind: "command", command: "pnpm", args: ["test"], cwd: ".", timeout_ms: 30000, env_allowlist: ["PATH"], escalate: false } });
  queue.registerDecisionHandler("tiered", async (_input, commit) => { const receipt = await commit(); queue.consumeApproval("tiered"); return receipt; }, { permission });
  const rule = await queue.matchRule(permission, true);
  assert.equal(rule?.source.owner, "agent.workspace-tier");
  await queue.respondAutomatically(request, rule.source, rule.assertCurrent);
  const offered = async () => (await (await f.request("/api/agent/reviews")).json() as { html: string }).html.includes("data-agent-review-tier-off");
  const tierOn = () => service.listGrantsSync({ scopeKey: `partition:${space}`, subjectKey: `space:${space}`, capabilityPrefix: "trust:workspace-auto", effect: "allow" }).length === 1;
  const turnBack = (body: unknown, authorized = true) => f.request("/api/agent/reviews/workspace-tier", { method: "POST", body, authorized });
  assert.equal(await offered(), true, "the record offers switching back while the tier is on");

  assert.equal((await turnBack({ review_id: "tiered" }, false)).status, 403, "without the page's own credential");
  assert.equal((await turnBack({ review_id: "absent" })).status, 404, "the space is the record's own, so a record is required");
  assert.equal(tierOn(), true, "a refused call changes nothing");

  const answer = await turnBack({ review_id: "tiered", tier: "workspace-auto" });
  assert.equal(answer.status, 200);
  assert.equal((await answer.json() as { tier: string }).tier, "cautious", "the card only ever turns the tier off, whatever it is sent");
  assert.equal(tierOn(), false);
  assert.throws(() => rule.assertCurrent(), { code: "agent.review_not_permitted", text_key: "workbench.agent-review.error.automatic-off" }, "the turn the tier answered no longer holds (C-09)");
  assert.equal(await offered(), false, "a cautious space's records offer nothing to switch back");
});

test("a review submission cannot borrow a different project's row or choose the same operation twice", async t => {
  const item = await fixture(), queue = item.agentHost.reviews;
  t.after(() => { queue.close(); item.server.close(); });
  let calls = 0;
  for (const review of [pending("mine"), pending("foreign", "elsewhere")]) {
    queue.request(review);
    queue.registerDecisionHandler(review.review_id, async (_input, commit) => { calls++; return commit(); });
  }
  const mine = { review_id: "mine", version: "proposal-1", decision: "approve" };
  const post = (items: unknown[]) => fetch(item.base + "/api/agent/reviews/decide", {
    method: "POST", headers: { "content-type": "application/json", "x-molis-work-idempotency-key": "review-submission" },
    body: JSON.stringify({ items }),
  });
  assert.equal((await post([mine, { ...mine, review_id: "foreign" }])).status, 404);
  assert.equal((await post([mine, { ...mine, review_id: "absent" }])).status, 404);
  assert.equal((await post([mine, { ...mine, decision: "reject" }])).status, 409);
  assert.equal((await post([mine, { review_id: "missing-version", decision: "approve" }])).status, 400);
  assert.equal(calls, 0); assert.equal(queue.receipt("mine")?.status, "pending"); assert.equal(queue.receipt("foreign")?.status, "pending");
});

test("review feedback is kept whole, scoped to the actual decision and cannot replace the Host actor", async () => {
  const item = await fixture();
  try {
    item.agentHost.reviews.request(pending("feedback"));
    item.agentHost.reviews.registerDecisionHandler("feedback", async (_input, commit) => await commit());
    const decide = (note: unknown) => fetch(`${item.base}/api/agent/reviews/decide`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ review_id: "feedback", version: "proposal-1", decision: "reject", note, actor_id: "forged" }) });
    assert.equal((await decide(42)).status, 400, "a note that is not text is refused");
    assert.equal(item.agentHost.reviews.receipt("feedback")?.status, "pending");
    // Decision 91: a long note is the person's words, kept whole.
    const note = "第 2 行请保留原校验，不要删除。\n<script>原样反馈</script>\n" + "补充说明。".repeat(1000);
    const result = await decide(note);
    assert.equal(result.status, 200);
    const data = await result.json() as any;
    assert.equal(data.receipt.note, note);
    assert.equal(data.receipt.decided_by, "user");
    const view = await (await fetch(`${item.base}/api/agent/reviews?run_id=run-1`)).json() as any;
    assert.ok(view.html.includes("&lt;script&gt;")); assert.ok(!view.html.includes("<script>"));
  } finally { item.server.close(); }
});

test("不存在的待审返回 404，而不是假装决定成功", async () => {
  const item = await fixture();
  try {
    const response = await fetch(`${item.base}/api/agent/reviews/decide`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ review_id: "nope", version: "proposal-1", decision: "approve" }),
    });
    assert.equal(response.status, 404);
  } finally {
    item.server.close();
  }
});

test("缺字段的请求被挡下", async () => {
  const item = await fixture();
  try {
    for (const body of [{}, { review_id: "r1" }, { review_id: "r1", decision: "approve" }, { review_id: "r1", version: "proposal-1", decision: "maybe" }]) {
      const response = await fetch(`${item.base}/api/agent/reviews/decide`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 400, `${JSON.stringify(body)} 应当被拒`);
    }
  } finally {
    item.server.close();
  }
});


test("another project's review cannot be decided even with a known review id", async () => {
  const item = await fixture();
  try {
    item.agentHost.reviews.request({ ...pending("foreign"), project_id: "board-b", reference: { ...pending("foreign").reference, owner: { ...pending("foreign").reference.owner, project_id: "board-b" } } });
    let calls = 0;
    item.agentHost.reviews.registerDecisionHandler("foreign", async (_input, commit) => { calls++; return await commit(); });
    const response = await fetch(`${item.base}/api/agent/reviews/decide`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ review_id: "foreign", version: "proposal-1", decision: "approve" }) });
    assert.equal(response.status, 404);
    assert.equal(calls, 0);
    assert.equal(item.agentHost.reviews.receipt("foreign")?.status, "pending");
  } finally { item.server.close(); }
});

test("an unconnected review owner cannot turn an HTTP approval into a false success", async () => {
  const item = await fixture();
  try {
    item.agentHost.reviews.request(pending("orphan"));
    const response = await fetch(`${item.base}/api/agent/reviews/decide`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ review_id: "orphan", version: "proposal-1", decision: "approve" }) });
    assert.equal(response.status, 409);
    assert.equal(item.agentHost.reviews.receipt("orphan")?.status, "pending");
  } finally { item.server.close(); }
});

test("Host review refresh reads owner receipts and renders only the requested run with escaped content", async () => {
  const item = await fixture();
  try {
    const first = pending("scoped"); first.document = { kind: "text-edit", target_path: "src/<unsafe>.js", exists: true, before_text: "old", after_text: "<script>attack()</script>" };
    item.agentHost.reviews.request(first);
    item.agentHost.reviews.request({ ...pending("other"), run: { session_id: "s-2", run_id: "run-2" } });
    item.agentHost.reviews.registerDecisionHandler("scoped", async (_input, commit) => commit());
    await item.agentHost.reviews.respond({ review_id: "scoped", version: "proposal-1", decision: "approve", actor_id: "user" });
    item.agentHost.reviews.consumeApproval("scoped");
    const detach = item.agentHost.reviews.registerRefresh(async board => {
      assert.equal(board, BOARD);
      item.agentHost.reviews.settle("scoped", { ok: true });
    });
    const data = await (await fetch(`${item.base}/api/agent/reviews?run_id=run-1`)).json() as { html: string; reviews: Array<{request: {review_id:string};receipt:{effect_settled:boolean}}> };
    assert.deepEqual(data.reviews.map(row=>row.request.review_id), ["scoped"]);
    assert.equal(data.reviews[0]?.receipt.effect_settled, true);
    assert.ok(data.html.includes("&lt;script&gt;attack()&lt;/script&gt;"));
    assert.ok(!data.html.includes("<script>"));
    assert.ok(!data.html.includes('data-agent-review-approve='));
    detach();
  } finally { await new Promise<void>(resolve => item.server.close(() => resolve())); }
});

test("manual rewind reviews are scoped to the selected runtime session and current project", async () => {
  const item=await fixture();try {
    for(const [id,session,board] of [['mine','sdk-a',BOARD],['other-session','sdk-b',BOARD],['other-board','sdk-a','foreign']]) {
      item.agentHost.reviews.request({...pending(id, board),run:null,operation:{operation_id:id,session_id:session,kind:'checkpoint-rewind'},kind:'rewind',document:{kind:'rewind',checkpoint_id:'cp',files:[{path:'a',change:'restore',before_text:'now',after_text:'old'}]}});
    }
    item.agentHost.reviews.request(pending('run-review'));
    const manual=await (await fetch(`${item.base}/api/agent/reviews?session_id=sdk-a`)).json();assert.deepEqual(manual.reviews.map((row:any)=>row.request.review_id),['mine']);
    const combined=await (await fetch(`${item.base}/api/agent/reviews?session_id=sdk-a&run_id=run-1`)).json();assert.deepEqual(combined.reviews.map((row:any)=>row.request.review_id).sort(),['mine','run-review']);
    const runs=await (await fetch(`${item.base}/api/agent/reviews?run_id=run-1`)).json();assert.deepEqual(runs.reviews.map((row:any)=>row.request.review_id),['run-review']);
  } finally {item.server.close();}
});

test('SUP-04: recovery enforces project ownership and Host identity, closes not-happened in one step without confirmed/reason, and supports undo', async () => {
  let reads = 0, resolves = 0, undos = 0, revokeWhileReading = false, accountCurrent = true;
  const seenActions: Array<{ action: string; reason: string | undefined }> = [];
  const original = "<script>unsafe</script>\"\n" + " 原始 Git 错误 ".repeat(300) + "Complete tail";
  const item = await fixture(async request => {
    reads++; assert.equal(request.review_id, 'mine');
    assert.equal(request.document.kind, 'text-edit', 'browser cannot replace the stored review');
    if (revokeWhileReading) accountCurrent = false;
    return { revision: 'host-version', observed_at: 'now', files: [], matches_before: true, matches_after: false };
  }, { assertAccountCurrent() { if (!accountCurrent) throw new ActionError("actions.forbidden", "original account revoked", { text_key: "" }); } });
  try {
    const queue = item.agentHost.reviews;
    queue.request(pending('mine')); queue.request(pending('foreign', 'other-project'));
    queue.registerRecoveryHandler('mine', {
      inspect: async observe => ({ review_id: 'mine', receipt: queue.receipt('mine')!, observation: await observe(), can_confirm_happened: false, can_confirm_not_happened: false, can_acknowledge: false, message: original }),
      resolve: async (input, observe, control) => {
        assert.equal(input.actor_id, 'user');
        seenActions.push({ action: input.action, reason: input.reason });
        const observation = await observe(); assert.equal(observation.revision, 'host-version');
        await control.beforeEffect(); control.assertCurrent();
        if (input.action === 'undo') undos++; else resolves++;
        return { review_id: 'mine', receipt: queue.receipt('mine')!, observation, can_confirm_happened: false, can_confirm_not_happened: input.action === 'undo', can_acknowledge: false, message: { owner: 'workbench', key: 'workbench.agent-review.recovery-settled' } };
      },
    });
    const post = (body: unknown) => fetch(`${item.base}/api/agent/reviews/recovery`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await fetch(`${item.base}/api/agent/reviews/recovery?review_id=foreign`)).status, 404);
    assert.equal((await post({ review_id: 'foreign', action: 'refresh' })).status, 404);
    assert.equal((await post({ review_id: 'mine', action: 'success' })).status, 409);
    assert.equal(reads, 0); assert.equal(resolves, 0);
    const inspected = await (await fetch(`${item.base}/api/agent/reviews/recovery?review_id=mine`)).json();
    assert.equal(inspected.view.message, original);
    assert.match(inspected.html, /translate="no">&lt;script&gt;/); assert.doesNotMatch(inspected.html, /<script>/);
    assert.doesNotMatch(inspected.html, /data-review-recovery-confirm/, "SUP-04 removes the extra confirmation checkbox");
    assert.match(inspected.html, /Complete tail<\/p>/u);
    const english = await (await fetch(`${item.base}/api/agent/reviews/recovery?review_id=mine`, { headers: { "accept-language": "en" } })).json();
    assert.equal(english.view.message, original);
    assert.match(english.html, /Verify the original operation/);
    assert.match(english.html, /Complete tail<\/p>/u);
    // SUP-04: one-step not-happened without confirmed or reason succeeds, ignoring forged identity/observation fields.
    const oneStep = await post({ review_id: 'mine', action: 'not-happened', actor_id: 'forged', revision: 'host-version', observation: { matches_before: true }, document: { kind: 'git-index' } });
    assert.equal(oneStep.status, 200); assert.equal(resolves, 1); assert.equal(reads, 3);
    assert.deepEqual(seenActions.at(-1), { action: 'not-happened', reason: undefined });
    // SUP-04: undo reopens in one step.
    const undone = await post({ review_id: 'mine', action: 'undo' });
    assert.equal(undone.status, 200); assert.equal(undos, 1); assert.equal(reads, 4);
    assert.deepEqual(seenActions.at(-1), { action: 'undo', reason: undefined });
    revokeWhileReading = true;
    const refused = await post({ review_id: 'mine', action: 'not-happened', reason: 'actual evidence', revision: 'host-version' });
    assert.equal(refused.status, 403);
    // The raise's message ("original account revoked") never reaches the person: the body carries the shared words for the code.
    assert.deepEqual(await refused.json(), { error: pageText("zh")("common.error.forbidden"), code: "actions.forbidden" });
    assert.equal(reads, 5); assert.equal(resolves, 1);
  } finally { item.server.close(); }
});

test("BL-360: GET carries current decisions and POST rechecks an owner lost after display", async () => {
  const item = await fixture(); let live = true, calls = 0;
  try {
    const queue = item.agentHost.reviews;
    queue.request(pending("availability"));
    queue.registerDecisionHandler("availability", async (_input, commit) => { calls++; return await commit(); }, { available: async () => () => live });
    const before = await (await fetch(`${item.base}/api/agent/reviews`)).json() as { reviews: Array<{ decisions: { approve: { available: boolean } } }>; html: string };
    assert.equal(before.reviews[0]?.decisions.approve.available, true);
    assert.match(before.html, /data-agent-review-approve/);
    live = false;
    const response = await fetch(`${item.base}/api/agent/reviews/decide`, { method: "POST", headers: { "content-type": "application/json", "accept-language": "en" },
      body: JSON.stringify({ review_id: "availability", version: "proposal-1", decision: "approve" }) });
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), {
      error: "This request is no longer awaiting approval. Submit it again if needed.",
      code: "agent.pending_not_open",
      text_key: "workbench.agent-review.no-waiter",
    });
    const after = await (await fetch(`${item.base}/api/agent/reviews`)).json() as { html: string };
    assert.doesNotMatch(after.html, /data-agent-review-approve|data-agent-review-reject/);
    assert.equal(calls, 0); assert.equal(queue.receipt("availability")?.status, "pending");
  } finally { item.agentHost.reviews.close(); item.server.close(); }
});

test("BL-360: GET rereads receipts and reapplies the pending filter after all owner reads", async () => {
  const item = await fixture(), queue = item.agentHost.reviews;
  let entered!: () => void, release!: () => void;
  const read = new Promise<void>(resolve => { entered = resolve; }), waiting = new Promise<void>(resolve => { release = resolve; });
  try {
    queue.request(pending("raced"));
    queue.registerDecisionHandler("raced", async (_input, commit) => commit(), { available: async () => { entered(); await waiting; return () => true; } });
    const response = fetch(`${item.base}/api/agent/reviews?status=pending`);
    await read; queue.cancel("raced", { code: "actions.cancelled", text_key: "common.workspaces.cancelled" }); release();
    const listed = await (await response).json() as { reviews: unknown[]; total: number; html: string };
    assert.deepEqual(listed.reviews, []); assert.equal(listed.total, 0);
    assert.doesNotMatch(listed.html, /data-agent-review-approve|data-agent-review-reject/);
    const all = await (await fetch(`${item.base}/api/agent/reviews`)).json() as { reviews: Array<{ receipt: { status: string }; decisions: { approve: { available: boolean }; reject: { available: boolean } } }> };
    assert.equal(all.reviews[0]!.receipt.status, "cancelled");
    assert.equal(all.reviews[0]!.decisions.approve.available, false); assert.equal(all.reviews[0]!.decisions.reject.available, false);
  } finally { release(); queue.close(); item.server.close(); }
});

for (const mode of ["expired", "closed"] as const) test(`BL-360: a Web session ${mode} during owner waiting cannot commit`, async () => {
  let now = 0;
  const sessions = new WebSessions("review-test-home", () => now, 60_000), item = await fixture(undefined, {}, sessions), queue = item.agentHost.reviews;
  let enter!: () => void, release!: () => void, finish!: () => void, effects = 0, refusal: unknown;
  const entered = new Promise<void>(resolve => { enter = resolve; }), waiting = new Promise<void>(resolve => { release = resolve; });
  const finished = new Promise<void>(resolve => { finish = resolve; });
  try {
    const page = await fetch(item.base, { headers: { connection: "close" } }), cookie = page.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    const { token } = await page.json() as { token: string };
    queue.request(pending("session-closed"));
    queue.registerDecisionHandler("session-closed", async (_input, commit) => {
      enter(); await waiting;
      try { const receipt = await commit(); effects++; return receipt; } catch (error) { refusal = error; throw error; } finally { finish(); }
    });
    const response = fetch(`${item.base}/api/agent/reviews/decide`, { method: "POST", headers: { "content-type": "application/json", connection: "close", cookie, "x-molis-work-page-session": token },
      body: JSON.stringify({ review_id: "session-closed", version: "proposal-1", decision: "approve" }) })
      .then(async value => ({ status: value.status, body: await value.text() }), error => ({ failure: error }));
    await Promise.race([entered, response.then(value => { throw new Error(`request ended before owner waiting: ${JSON.stringify(value)}`); })]);
    if (mode === "closed") sessions.close(); else now = 60_001;
    release(); await finished;
    const denied = await response;
    if (mode === "closed") assert.ok("failure" in denied, "closing the session also closes its HTTP response");
    else { assert.ok("status" in denied); assert.equal(denied.status, 403); assert.match(denied.body, /actions.forbidden/); }
    assert.equal((refusal as { code?: string })?.code, "actions.forbidden");
    assert.equal(effects, 0); assert.equal(queue.receipt("session-closed")?.status, "pending");
  } finally { release(); sessions.close(); queue.close(); item.server.close(); }
});

test("BL-360: a changed computer holder cannot return the previous project's pending rows", async () => {
  const holder = { sessionId: "s-1", projectId: "other-project" };
  const item = await fixture(undefined, { computerHolder: () => holder }), queue = item.agentHost.reviews;
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; }), waiting = new Promise<void>(resolve => { release = resolve; });
  try {
    queue.request(pending("other", "other-project"));
    queue.registerDecisionHandler("other", async (_input, commit) => commit(), { available: async () => { enter(); await waiting; return () => true; } });
    const response = fetch(`${item.base}/api/agent/reviews?run_session_id=s-1&status=pending`);
    await entered; holder.sessionId = "replacement"; release();
    const read = await (await response).json() as { reviews: unknown[]; total: number; html: string };
    assert.deepEqual(read.reviews, []); assert.equal(read.total, 0); assert.doesNotMatch(read.html, /data-agent-review-approve/);
  } finally { release(); queue.close(); item.server.close(); }
});

// BL-360 / S-page-entry-actions: real HTTP, Web session, Assistant work ownership and queue commit;
// only the execution owner's last read is controlled.
for (const withdrawn of ["session", "work"] as const) test(`BL-360: Assistant approval refuses a changed ${withdrawn} after its execution owner waits`, { timeout: 30_000 }, async t => {
  let now = 0;
  const sessions = new WebSessions("assistant-review-entry", () => now, 60_000);
  const f = await serveHomeRuntime(t, {}, { webSessions: sessions });
  const agents = ensureSystemAgentService(f.host, f.home);
  // This held execution is a queue owner fixture, so the SDK is never started to invent a replacement waiter.
  t.mock.getter(agents, "ready", () => Promise.resolve());
  const { store } = assistantServiceFor({ localHost: f.host, homeDirectory: f.home, projectReference: testProjectReference(f.host, f.home), agentHost: agents.agentHost,
    agentReady: () => agents.ready, projectTitle: async () => null, });
  const work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "原工作的待审操作", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const sessionId = "original-session";
  store.update(LOCAL_PERSON_ACTOR_ID, work.work_id, null, { session_id: sessionId });
  const queue = agents.agentHost.reviews, entered = deferred(), release = deferred();
  const decisions = reviewDecisionStorage();
  queue.bindDecisionStore(decisions.store);
  t.after(() => { release.resolve(); sessions.close(); });
  let effects = 0;
  queue.request({ reference: { owner: { kind: "agent-review" as const, project_id: PERSONAL_SPACE_PROJECT_ID, plugin_id: ASSISTANT_PLUGIN_ID, install_id: "install" }, id: "original-review", version: "proposal-1" }, review_id: "original-review", project_id: PERSONAL_SPACE_PROJECT_ID, plugin_id: ASSISTANT_PLUGIN_ID,
    run: { session_id: sessionId, run_id: "original-run" }, kind: "text-edit",
    document: { kind: "text-edit", target_path: "note.md", exists: true, before_text: "before", after_text: "after" },
    requested_at: new Date().toISOString() });
  queue.registerDecisionHandler("original-review", async (_input, commit) => {
    entered.resolve(); await release.promise;
    const receipt = await commit(); effects++; return receipt;
  });
  const page = await fetch(f.origin), html = await page.text();
  assert.equal(page.status, 200);
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/.exec(html)?.[1];
  assert.ok(proof);
  const cookie = page.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  const response = f.request(`/api/assistant/works/${work.work_id}/reviews/original-review`, { method: "POST", authorized: false,
    headers: { cookie, "x-molis-work-page-session": proof }, body: { decision: "approve", version: "proposal-1" } });
  await Promise.race([entered.promise, response.then(async value => { throw new Error(`request ended before owner waiting: ${value.status} ${await value.clone().text()}`); })]);
  if (withdrawn === "session") now = 60_001;
  else store.update(LOCAL_PERSON_ACTOR_ID, work.work_id, null, { archived: true });
  release.resolve();
  const refused = await response, body = await refused.json() as { code: string };
  assert.equal(refused.status, 403);
  assert.equal(body.code, withdrawn === "session" ? "actions.forbidden" : "assistant.scope");
  assert.equal(effects, 0, "the original owner gets no authorization and performs no effect");
  const receipt = queue.receipt("original-review");
  assert.equal(receipt?.status, "pending"); assert.equal(receipt?.decided_by, null); assert.equal(receipt?.effect_settled, false);
  assert.equal(await decisions.store.read(queue.get("original-review")!.reference), undefined);
});

// QEA-21: the queue owns actionable decisions; neither the HTTP projection nor a page guesses from pending alone.
test("QEA-21 a revoked live review only offers rejection, while a disconnected pending offers no decision", async () => {
  const item = await fixture();
  try {
    let held = true, effects = 0;
    const request: AgentReviewRequest = { ...pending("held-operation"), reference: { ...pending("held-operation").reference, owner: { ...pending("held-operation").reference.owner, install_id: "original" } }, run: null, kind: "operation",
      operation: { kind: "git-operation", operation_id: "operation-held-123", workspace_id: "main", writes_workspace: true, directory: "/fixture", plugin_text: { literal: "Git" } },
      document: { kind: "operation", title_text: { literal: "Commit" }, action_text: { literal: "Commit reviewed files" }, fields: [] } };
    item.agentHost.reviews.request(request, { plugin_id: request.plugin_id, install_id: "original", kind: "git-operation", holds: () => held });
    item.agentHost.reviews.registerDecisionHandler(request.review_id, async (input, commit) => {
      const receipt = await commit();
      if (input.decision === "approve") { item.agentHost.reviews.consumeApproval(input.review_id); effects++; }
      return receipt;
    });
    type Listed = { html: string; reviews: Array<{ decisions: AgentReviewDecisions }> };
    const read = async (): Promise<Listed> => (await fetch(`${item.base}/api/agent/reviews?workspace_id=main`)).json() as Promise<Listed>;
    const decide = (decision: "approve" | "reject") => fetch(`${item.base}/api/agent/reviews/decide`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ review_id: request.review_id, version: request.reference.version, decision }),
    });
    assert.match((await read()).html, /data-agent-review-approve/);
    held = false;
    const revoked = await read();
    assert.doesNotMatch(revoked.html, /data-agent-review-approve/, "do not offer an approval that the owner refuses");
    assert.match(revoked.html, /data-agent-review-reject/);
    assert.equal(revoked.reviews[0]?.decisions.approve.available === false ? revoked.reviews[0].decisions.approve.code : undefined, "agent.review_not_permitted");
    assert.equal(revoked.reviews[0]?.decisions.reject.available, true);
    assert.equal(item.agentHost.reviews.receipt(request.review_id)?.status, "pending", "reading records no decision");
    const denied = await decide("approve");
    assert.equal(denied.status, 403, "the current HTTP boundary preserves the owner authority refusal");
    assert.equal((await denied.json() as { code: string }).code, "agent.review_not_permitted", "the owner rejects forged or stale approval");
    assert.equal(item.agentHost.reviews.receipt(request.review_id)?.status, "pending");
    assert.equal((await decide("reject")).status, 200);
    assert.equal(item.agentHost.reviews.receipt(request.review_id)?.status, "rejected");
    assert.equal((await read()).reviews[0]?.decisions.approve.available, false);
    assert.equal((await read()).reviews[0]?.decisions.reject.available, false);
    assert.equal(effects, 0);

    item.agentHost.reviews.restoreDecision({ ...request, reference: { ...request.reference, id: "no-execution" }, review_id: "no-execution", operation: { ...request.operation!, operation_id: "no-execution-123" } }, null);
    const disconnected = await read();
    assert.doesNotMatch(disconnected.html, /data-agent-review-(approve|reject)=/);
    assert.equal(disconnected.reviews[1]?.decisions.approve.available, false);
    assert.equal(disconnected.reviews[1]?.decisions.reject.available === false ? disconnected.reviews[1].decisions.reject.code : undefined, "agent.capability_unavailable");
    await assert.rejects(item.agentHost.reviews.respond({ version: "proposal-1", review_id: "no-execution", decision: "reject", actor_id: "user" }), { code: "agent.capability_unavailable" });
    assert.equal(item.agentHost.reviews.receipt("no-execution")?.status, "pending");
    assert.equal(effects, 0);
  } finally { item.server.close(); }
});

test("the person settles an unknown write of a conversation in no project; nobody there can look at any other operation", async () => {
  const host = await hostForReviews(), { AgentHost: Host } = await import("@molis-ai/molis-work-service-agent-host"), answers: string[] = [];
  const agentHost = new Host({ reviews: new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store }) }), queue = agentHost.reviews;
  for (const id of ["write", "place"]) {
    queue.restoreDecision(pending(id, PERSONAL_SPACE_PROJECT_ID), { status: "approved", decided_by: "user", decided_at: "now", note: null });
    queue.uncertain(id, { code: "actions.outcome_unknown", text_key: "workbench.agent-review.unknown-write" }, id === "write" ? { holds: "conversation" } : {});
    const view = () => ({ review_id: id, receipt: queue.receipt(id)!, observation: null, can_confirm_happened: true, can_confirm_not_happened: true, can_acknowledge: false, message: { owner: "workbench", key: "workbench.agent-review.unknown-write" } as const });
    queue.registerRecoveryHandler(id, { inspect: async () => view(), resolve: async input => { answers.push(`${id} ${input.action} ${input.actor_id}`); return view(); } });
  }
  const server = createServer((request, response) => {
    void withWebSessionRequest(request, () => runWithLocale("en", () => handleUnscopedAgentReviews(request, response, new URL(request.url ?? "/", "http://127.0.0.1"), { host, agentHost, actorId: "user", assertAccountCurrent: () => undefined })))
      .then(handled => { if (!handled) { response.writeHead(404); response.end(); } });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const say = async (review_id: string) => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/agent/reviews/recovery`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ review_id, action: "happened" }) })).status;
    assert.deepEqual([await say("write"), await say("place")], [200, 409]);
    assert.deepEqual(answers, ["write happened user"]);
  } finally { server.close(); }
});

test("F-hc-11: /api/agent/reviews/decide rechecks account currency after refresh, preserves actions.unavailable as 503, and handleUnscopedAgentReviews forwards it", async () => {
  let accountCurrent = true;
  let effects = 0;
  const item = await fixture(undefined, {
    assertAccountCurrent() {
      if (!accountCurrent) throw new ActionError("actions.unavailable", "account switched", { text_key: "" });
    },
  });
  try {
    item.agentHost.reviews.request(pending("acct-raced"));
    item.agentHost.reviews.registerDecisionHandler("acct-raced", async (_input, commit) => {
      const receipt = await commit();
      effects += 1;
      return receipt;
    });
    const detach = item.agentHost.reviews.registerRefresh(async () => {
      accountCurrent = false;
    });
    try {
      const refused = await fetch(`${item.base}/api/agent/reviews/decide`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ review_id: "acct-raced", version: "proposal-1", decision: "approve" }),
      });
      assert.equal(refused.status, 503);
      assert.equal((await refused.json() as { code?: string }).code, "actions.unavailable");
      assert.equal(effects, 0, "lost account currency during refresh must not execute decision handler");
      assert.equal(item.agentHost.reviews.receipt("acct-raced")?.status, "pending");
    } finally {
      detach();
    }
  } finally {
    item.server.close();
  }

  // Unscoped entry point must also enforce assertAccountCurrent and preserve 503.
  const host = await hostForReviews();
  const { AgentHost: Host } = await import("@molis-ai/molis-work-service-agent-host");
  const unscopedAgentHost = new Host({ reviews: new AgentReviewQueue({ permissions: testPermissionService(), decisions: reviewDecisionStorage().store }) });
  let unscopedEffects = 0;
  unscopedAgentHost.reviews.request(pending("unscoped-acct", PERSONAL_SPACE_PROJECT_ID));
  unscopedAgentHost.reviews.registerDecisionHandler("unscoped-acct", async (_input, commit) => {
    unscopedEffects += 1;
    return commit();
  });
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    void withWebSessionRequest(request, () => runWithLocale("en", () => handleUnscopedAgentReviews(request, response, url, {
      host,
      agentHost: unscopedAgentHost,
      actorId: "user",
      assertAccountCurrent: () => { throw new ActionError("actions.unavailable", "account unavailable", { text_key: "" }); },
    }))).then(handled => {
      if (!handled) { response.writeHead(404); response.end(); }
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/agent/reviews/decide`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ review_id: "unscoped-acct", version: "proposal-1", decision: "approve" }),
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json() as { code?: string }).code, "actions.unavailable");
    assert.equal(unscopedEffects, 0);
  } finally {
    server.close();
  }
});
