import { homePrompts } from "@molis-ai/molis-work-app-local-host/testing";
import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { LocalMcpServer, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { AssistantService, AssistantStore, assistantRoundActions } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ReviewRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ProjectTrustedDecision } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { ACCEPTANCE_DECIDE_PERMISSION, ACCEPTANCE_PROVIDER_ID, ACCEPTANCE_READ_PERMISSION, acceptanceActions, acceptanceRequestId, type AcceptanceReadResult, type AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { backgroundPlugin, backgroundRig } from "./fixtures/home-background-plugin.js";
import { openTestHome, serveTestHost } from "./fixtures/test-home.js";
import { reply } from "./fixtures/fixture-replies.js";
import { roundEvent, roundMaterial } from "./fixtures/round-parts.js";
import { answeringTitles } from "./fixtures/background-calls.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

installHostUiText();

async function until<T>(read: () => T | Promise<T>, what = "state"): Promise<NonNullable<T>> {
  for (let i = 0; i < 600; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}

// specs/proactive-assistant §7.3.1 (PWA-144～146) on the Assistant's own tasks (user decision 2026-11-14: the requirements ride the
// Assistant's own delegation tools): what the result must satisfy is hung on the sub-task's own object when it is handed over; the
// sub-task records its delivered version and its checks as itself when it hands back; what counts as verified is the platform's
// finding, which is what the delegating work is told; rework names what it touched and the rest keeps its record.
test("PWA-144 PWA-145 PWA-146 S-assistant-delivery-own-object: a sub-task handed requirements carries them on its own object, reports its delivery as itself and nowhere else, and the delegating work is told the platform's findings, not the sub-task's word", { timeout: 120_000 }, async t => {
  // A real Host with one project in it (and no Goals): `system.acceptance` is the Host's own, and the Assistant reaches it as any Agent does.
  const home = await mkdtemp(join(tmpdir(), "molis-delegation-acceptance-"));
  const built = await backgroundRig(t, backgroundPlugin(() => ({ source: { surface: "example", title: "示例", icon: "list" }, tasks: [] })), ["A"]);
  const local = built.host, project = built.project("A");
  const served = await serveTestHost(t, { home: built.home, host: local });
  const requests: Array<{ child: boolean; tools: string[]; raw: string }> = [];
  const parentScript = [
    () => reply({ name: "delegate-work", input: { title: "定价页", brief: "起草「定价页」。", acceptance: "三档都在", requirements: [
      { statement: "有三档价格" }, { statement: "年付有折扣", expected: "年付八折" }, { statement: "文案由本人看过", requires_person: true }] } }),
    () => reply({ name: "delegate-work", input: { title: "页脚", brief: "起草「页脚」。", acceptance: "一行字" } }),
    () => reply(undefined, "已交给子任务，做完我再汇总。")];
  const first = { summary: "定价页第一版", checks: [
    { requirement_id: "r1", verdict: "supports", method: "读了页面", observed: "三档都在" },
    { requirement_id: "r2", verdict: "contradicts", method: "读了页面", observed: "没有写年付折扣" }] };
  const OTHER = { provider_id: "bcc39075-2153-4938-be45-33b3797f1114", subject: { kind: "homebg_task", id: "j1" } };
  const pricingScript = [
    // A report that names an object reports on its own all the same (W1-b: the undeclared `subject` is dropped before the handler), so it
    // is the first delivery; one that names a requirement that is not on the list is refused whole and records nothing.
    () => reply({ name: "report-delivery", input: { ...first, subject: OTHER } }),
    () => reply({ name: "report-delivery", input: { summary: "定价页第一版", checks: [{ requirement_id: "r9", verdict: "supports", method: "读了页面", observed: "都好" }] } }),
    () => reply(undefined, "交回：定价页第一版，年付折扣还没写。"),
    // The follow-up round: a second delivery that does not say what it touched is refused whole; then it says so.
    () => reply({ name: "report-delivery", input: { summary: "补上了年付折扣", checks: [{ requirement_id: "r2", verdict: "supports", method: "读了页面", observed: "年付八折写上了" }] } }),
    () => reply({ name: "report-delivery", input: { summary: "补上了年付折扣", touched: ["r2"], checks: [
      { requirement_id: "r2", verdict: "supports", method: "读了页面", observed: "年付八折写上了" }, { requirement_id: "r1", verdict: "supports", method: "读了页面", observed: "三档还在" }] } }),
    () => reply(undefined, "交回：补上了年付折扣。")];
  let parentStep = 0, pricingStep = 0;
  // The sub-tasks are held until the delegating round has ended, so each result comes back as the material of a round of its own.
  const released = Promise.withResolvers<void>();
  const modelFetch = answeringTitles(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const raw = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    const body = JSON.parse(raw) as { messages: unknown; tools?: Array<{ name: string }> }, said = JSON.stringify(body.messages);
    const child = roundEvent(said)?.source === "delegation";
    requests.push({ child, tools: (body.tools ?? []).map(tool => tool.name), raw });
    if (child) await Promise.race([released.promise, new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }))]);
    if (child && said.includes("起草「页脚」")) return reply(undefined, "页脚：一行字。");
    if (child) return pricingStep < pricingScript.length ? pricingScript[pricingStep++]!() : reply(undefined, "没有别的了。");
    return parentStep < parentScript.length ? parentScript[parentStep++]!() : reply(undefined, "已核对子任务的结果。");
  });
  const modelEndpoint = await loopbackModel(t, (url, init) => modelFetch(url, init));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: homePrompts(home), reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "4d1dec48-f36e-46c7-9a1a-c416c26df93c", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { personalSpace, host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work), undefined, undefined, undefined, undefined, undefined, undefined, [], service.delivery(work)),
    projectTitle: async () => "项目" }, "web-user");
  t.after(async () => { released.resolve(); service.continuations.close(); await adapter.close(); await rm(home, { recursive: true, force: true }); });

  const sent = await service.send({ text: "把定价页和页脚分给子任务起草，做完汇总", request_id: "req-acceptance" }, { project_ref: project });
  const parentId = sent.work.work_id;
  await until(async () => { const view = await service.read(parentId); return view.work.state === "completed" && view.delegated?.length === 2; }, "the delegating round ended with both sub-tasks under way");
  released.resolve();
  const done = await until(async () => { const view = await service.read(parentId); return view.delegated?.length === 2 && view.delegated.every(child => child.state === "completed") && view.rounds.length >= 2 && view.work.state === "completed" && requests.some(request => !request.child && roundMaterial(request.raw, "handed-back")?.results.some((item: { title: string; state: string }) => item.title === "定价页" && item.state === "completed")) ? view : undefined; }, "both sub-tasks handed back");
  const pricing = store.get("web-user", done.delegated!.find(child => child.title === "定价页")!.work_id), footer = store.get("web-user", done.delegated!.find(child => child.title === "页脚")!.work_id);

  // Handed over: the requirements are the sub-task's own object's, numbered by the Host, and its brief names them.
  assert.equal(pricing.delegated_by?.requirements, 3);
  assert.equal(footer.delegated_by?.requirements, undefined, "a sub-task handed none carries none");
  const brief = requests.find(request => request.child && request.raw.includes("起草「定价页」"))!;
  assert.deepEqual(roundEvent(brief.raw)?.requirements, [
    { id: "r1", statement: "有三档价格", requires_person: false },
    { id: "r2", statement: "年付有折扣", expected: "年付八折", requires_person: false },
    { id: "r3", statement: "文案由本人看过", requires_person: true },
  ]);
  const task = (JSON.parse(brief.raw) as { messages: { content: unknown }[] }).messages[0]!.content as string;
  assert.ok(task.indexOf("report-delivery") > 0 && task.indexOf("report-delivery") < task.indexOf("起草「定价页」"), "how to report stands ahead of the task it is about");
  assert.ok(brief.tools.includes("report-delivery"));
  assert.ok(!requests.find(request => request.child && request.raw.includes("起草「页脚」"))!.tools.includes("report-delivery"), "a sub-task without requirements has no report tool");
  assert.ok(requests.filter(request => !request.child).every(request => !request.tools.includes("report-delivery")), "the delegating work has no report tool");

  // What the platform kept, read as the person: one delivered version made in the sub-task's own round, a check per reported item.
  const person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: [ACCEPTANCE_READ_PERMISSION, ACCEPTANCE_DECIDE_PERMISSION] };
  const subject = { provider_id: "system.assistant.rules", subject: { kind: "assistant_work", id: pricing.work_id } };
  const asPerson = <T = AcceptanceView>(action: { capability_id: string }, input: unknown) => local.actionClient(project).invoke(person, { capability_id: action.capability_id, provider_id: ACCEPTANCE_PROVIDER_ID }, input) as Promise<T>;
  const readOf = async (one: typeof subject) => (await asPerson<AcceptanceReadResult>(acceptanceActions.read, { subjects: [one] })).views[0]!;
  const read = () => readOf(subject);
  const afterFirst = await read();
  assert.equal(afterFirst.version, "v1");
  assert.equal(afterFirst.round, 1, "the refused report left no delivery behind");
  const told = requests.filter(request => request.child).map(request => request.raw);
  assert.ok(!told.some(raw => raw.includes("does not accept")), "the object a report names is dropped, not argued about");
  assert.ok(told.some(raw => raw.includes("requirements do not include one of these IDs")), "a report of a requirement that is not on the list is refused");
  assert.deepEqual((await readOf(OTHER)).requirements, [], "nothing was written on the object the report named");
  assert.deepEqual(afterFirst.requirements.map(item => [item.id, item.statement, item.requires_person]), [["r1", "有三档价格", false], ["r2", "年付有折扣", false], ["r3", "文案由本人看过", true]]);
  // D-35: r1 was reported as supports without tier downgrading; r2 contradicts; r3 was not reported and requires_person.
  assert.deepEqual(afterFirst.requirements.map(item => [item.id, item.verified, item.gap, item.person]), [["r1", true, null, "not_needed"], ["r2", false, "contradicted", "pending"], ["r3", false, "evidence_missing", "pending"]]);
  assert.deepEqual(afterFirst.counts, { total: 3, verified: 1, needs_person: 2, accepted: 0, satisfied: 1 });
  assert.equal(afterFirst.complete, false, "a finished round completes nothing");

  // The delegating work's hand-back round is told the platform's record, item by item.
  const returned = requests.filter(request => !request.child).flatMap(({ raw }) => roundMaterial(raw, "handed-back")?.results ?? []);
  const handBack = returned.find(result => result.title === "定价页");
  assert.equal(handBack?.state, "completed");
  assert.equal(handBack.platform_record.version, "v1");
  assert.deepEqual(handBack.platform_record.counts, afterFirst.counts);
  assert.deepEqual(handBack.platform_record.items.map(({ id, reported, gap }: {id:string; reported:boolean; gap:unknown}) => [id, reported, gap]),
    [["r1", true, null], ["r2", true, "contradicted"], ["r3", false, "evidence_missing"]]);
  // And so is its check tool.
  const delegation = service.delegation(store.get("web-user", parentId))!;
  const checked = (await delegation.status({ work_ids: [pricing.work_id] }))[0]!;
  assert.deepEqual(checked.requirements?.counts, afterFirst.counts);
  assert.deepEqual(checked.requirements?.items.map(item => [item.id, item.reported, item.verified, item.gap]), [["r1", true, true, null], ["r2", true, false, "contradicted"], ["r3", false, false, "evidence_missing"]]);
  assert.equal((await delegation.status({ work_ids: [footer.work_id] }))[0]!.requirements, undefined);

  // The person accepts r3 as it stands through the platform's protected trusted-decision entry (direct action invocation is refused).
  // Rework then touches r2 only: r1 and r3 keep their records and the person's word (`person_decision` pointing to v1's ReviewReference); a
  // second delivery that does not say what it touched writes nothing.
  await assert.rejects(asPerson(acceptanceActions.decide, { subject, version: "v1", accepts: [{ id: "r3", version: 1 }], returns: [] }),
    (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden");
  const management = new LocalMcpServer(withCatalog, "management", null,
    { homeDirectory: built.home, runtimeContext: { runtime_id: "delegation-acceptance-mgmt", stable_work_context_id: "delegation-acceptance", host_declares_stable: true } },
    local, served.origin, async () => undefined);
  t.after(() => management.close());
  const dbPath = built.catalog[0]!.database_path;
  const mcp = async <T>(name: string, input: object) => JSON.parse(await management.callTool(name, { database_path: dbPath, project_id: project.project_id, ...input })) as T;
  const lookup = { action: { capability_id: acceptanceActions.decide.capability_id, provider_id: ACCEPTANCE_PROVIDER_ID }, request_id: acceptanceRequestId(subject) };
  const v1Review = await mcp<ReviewRequest>("molis_work_v1_review_request", lookup);
  const v1R1Check = v1Review.requirements.find(req => req.id === "r1")?.evidence.find(ev => ev.kind === "check");
  const v1R2Check = v1Review.requirements.find(req => req.id === "r2")?.evidence.find(ev => ev.kind === "check");
  assert.ok(v1R1Check && v1R2Check, "v1 review exposes factual check evidence");
  assert.equal("tier" in v1R1Check, false, "P1-31: ReviewEvidence has no grading tier");
  assert.deepEqual([v1R1Check.method, v1R1Check.verdict, v1R1Check.gap, v1R1Check.command_receipts], ["读了页面", "supports", null, undefined]);
  assert.ok(v1R1Check.reported_by.length > 0);
  assert.deepEqual([v1R2Check.method, v1R2Check.verdict, v1R2Check.gap, v1R2Check.command_receipts], ["读了页面", "contradicts", null, undefined]);
  const v1Decided = await served.web.post<{ record: ProjectTrustedDecision }>(`/projects/${encodeURIComponent(project.project_id)}/api/project-approvals/decide`, { reference: v1Review.reference, choice_id: "accept:r3", request_key: "accept-r3-v1" });
  await delegation.follow_up(pricing.work_id, "补上年付折扣");
  await until(async () => (await read()).version === "v2", "the second delivered version");
  await until(async () => (await service.read(pricing.work_id)).work.state === "completed", "the follow-up round ended");
  const afterSecond = await read();
  assert.equal(afterSecond.round, 2, "the refused report left no delivery behind");
  assert.deepEqual(afterSecond.changes, { summary: "补上了年付折扣", touched: ["r2"] });
  const [r1, r2, r3] = afterSecond.requirements;
  assert.deepEqual([r1!.stands_on, r1!.carried, r1!.check?.checked_version], ["v1", true, "v1"], "what was not touched keeps its version and check");
  assert.deepEqual([r3!.stands_on, r3!.carried, r3!.person, r3!.decision?.decision_id], ["v1", true, "accepted", v1Decided.record.decision_id], "what was not touched keeps the person's acceptance");
  assert.deepEqual([r2!.stands_on, r2!.carried, r2!.check?.verdict, r2!.check?.checked_version, r2!.gap, r2!.verified], ["v2", false, "supports", "v2", null, true]);
  assert.equal(r2!.history.filter(entry => entry.type === "check").length, 2, "the earlier finding stays in the record");
  const v2Review = await mcp<ReviewRequest>("molis_work_v1_review_request", lookup);
  const v2R2Check = v2Review.requirements.find(req => req.id === "r2")?.evidence.find(ev => ev.kind === "check");
  assert.ok(v2R2Check && !("tier" in v2R2Check));
  assert.deepEqual([v2R2Check.method, v2R2Check.verdict, v2R2Check.gap], ["读了页面", "supports", null]);
  assert.deepEqual(v2Review.requirements.find(req => req.id === "r3")?.evidence.find(ev => ev.kind === "person_decision")?.decision,
    { reference: v1Review.reference, decision_id: v1Decided.record.decision_id });
  assert.equal(v2Review.requirements.find(req => req.id === "r2")?.evidence.some(ev => ev.kind === "person_decision"), false);
  const refused = requests.filter(request => request.child).map(request => request.raw).find(raw => raw.includes("include touched on a later delivery"));
  assert.ok(refused, "the sub-task was told why its first report of the round wrote nothing");
  const receipts = requests.filter(request => request.child).map(request => request.raw);
  assert.ok(receipts.some(raw => raw.includes("Checks recorded: 1. Submitted checks skipped because their requirements were unchanged: 1.")));
  assert.ok(!receipts.some(raw => /这不是第一次交付|清单里没有「r9」|已记下交付版本/.test(raw)));
  const prompts = homePrompts(home);
  for (const [id, count] of [["tool.delivery", 2], ["tool.feedback.delivery-recorded", 2],
    ["tool.feedback.delivery-requirement", 1], ["tool.feedback.delivery-touched", 1]] as const) {
    assert.equal(prompts.uses(`system:agent-host/${id}`).length, count, id);
  }
});

test("PWA-145 S-assistant-delivery-own-object: a personal sub-task reports only on its own required object", { timeout: 90_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-delegation-acceptance-personal-"));
  const f = await openTestHome(t), local = f.host;
  const personal = await f.withCatalog({ homeDirectory: f.home }, catalog => {
    const row = catalog.getProject(personalPartition.project_id);
    return { project_id: row.project_id, storage_key: row.database_path };
  });
  const requests: Array<{ child: boolean; tools: string[]; raw: string }> = [];
  let step = 0, reported = false;
  const script = [() => reply({ name: "delegate-work", input: { title: "清单", brief: "起草「清单」。", acceptance: "两条", requirements: [{ statement: "列出两件事" }] } }), () => reply(undefined, "已交给子任务。")];
  const modelEndpoint = await loopbackModel(t, answeringTitles(text => reply(undefined, text), async (_url: unknown, init: RequestInit) => {
    const raw = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    const body = JSON.parse(raw) as { messages: unknown; tools?: Array<{ name: string }> }, child = roundEvent(JSON.stringify(body.messages))?.source === "delegation";
    requests.push({ child, tools: (body.tools ?? []).map(tool => tool.name), raw });
    if (child && !reported) {
      reported = true;
      return reply({ name: "report-delivery", input: { summary: "清单第一版", checks: [
        { requirement_id: "r1", verdict: "supports", method: "读了清单", observed: "列出了两件事" }] } });
    }
    return child ? reply(undefined, "清单：两件事。") : step < script.length ? script[step++]!() : reply(undefined, "好了。");
  }));
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ prompts: homePrompts(home), reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "6f59641e-24aa-4a90-b554-3d7207ae09cd", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service: AssistantService = new AssistantService(store, { personalSpace: async () => personal, host: async () => host,
    authority: async work => assistantRoundActions(local, work, () => new Set(), undefined, undefined, service.delegation(work), undefined, undefined, undefined, undefined, undefined, undefined, [], service.delivery(work)),
    projectTitle: async () => "项目" }, "web-user");
  t.after(async () => { service.continuations.close(); await adapter.close(); await rm(home, { recursive: true, force: true }); });
  const sent = await service.send({ text: "把清单交给子任务", request_id: "req-personal" }, {});
  const view = await until(async () => { const now = await service.read(sent.work.work_id); return now.delegated?.length === 1 && now.delegated[0]!.state === "completed" ? now : undefined; }, "the sub-task handed back");
  const child = store.get("web-user", view.delegated![0]!.work_id);
  assert.deepEqual(child.project_ref, personal);
  assert.equal(child.delegated_by?.requirements, 1);
  assert.deepEqual(child.serves, [{ kind: "assistant_work", id: sent.work.work_id }]);
  const parent = store.get("web-user", sent.work.work_id);
  const [status] = await service.delegation(parent)!.status({ work_ids: [child.work_id] });
  assert.equal(status?.requirements?.version, "v1");
  assert.deepEqual(status?.requirements?.items.map(item => [item.statement, item.reported]), [["列出两件事", true]]);
  assert.equal(service.delivery(parent), undefined);
  assert.ok(requests.filter(request => !request.child).every(request => !request.tools.includes("report-delivery")));
  const parentSubject = { provider_id: "system.assistant.rules", subject: { kind: "assistant_work", id: parent.work_id } };
  const { views: [parentReport] } = await local.actionClient(personal).invoke(await local.localPersonContext(personal),
    { provider_id: ACCEPTANCE_PROVIDER_ID, capability_id: acceptanceActions.read.capability_id }, { subjects: [parentSubject] }) as AcceptanceReadResult;
  assert.deepEqual(parentReport!.requirements, []);
  assert.equal(parentReport!.version, null);
  const brief = requests.find(request => request.child)!;
  assert.deepEqual(roundEvent(brief.raw)?.requirements, [{ id: "r1", statement: "列出两件事", requires_person: false }]);
  assert.ok(brief.tools.includes("report-delivery"));
});
