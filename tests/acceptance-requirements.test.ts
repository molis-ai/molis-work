import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { acceptanceActions, type AcceptanceReportInput, type AcceptanceRequirementState, type AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host/testing";
import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readWorkbenchText, runWithLocale } from "@molis-ai/molis-work-host-base";
import { renderAcceptanceOverview, renderRequirementColumn } from "../apps/workbench/dist/work-acceptance-parts.js";
import { openAcceptance, type AcceptanceCaller, type AcceptanceEvidencePorts, type AcceptanceService } from "@molis-ai/molis-work-module-acceptance";
import { writeProjectRoot } from "@molis-ai/molis-work-module-projects";
import { openHomeSqliteFile, type SqliteBaselineDatabase } from "@molis-ai/molis-work-storage";

/*
 * Requirements, evidence and acceptance as a platform capability (specs/proactive-assistant §7.3.1, PWA-144～146; the shared review
 * shapes of specs/agent-approval §3.5, APR-14). The object is any provider's — here an Assistant task — and nothing in this file,
 * or in `modules/acceptance`, knows Goals (APR-15).
 */

const shot = randomUUID(), gone = randomUUID(), broken = randomUUID(), artC = randomUUID();
const SUBJECT = { provider_id: "system.assistant.rules", subject: { kind: "assistant.work", id: "w1" } };
const agent = (session: string | null = "s-maker", project = "p1"): AcceptanceCaller => ({ project_id: project, actor_id: "agent:assistant", person: false, session });
const me = (project = "p1"): AcceptanceCaller => ({ project_id: project, actor_id: "person", person: true, session: null });
const code = (expected: string, key?: string) => (error: unknown) =>
  error instanceof ActionError && error.code === expected && (key === undefined || error.text_key === key);
const receipt = (call_id: string, run_id = "run-3") => ({ kind: "command_receipt" as const, run_id, call_id });
const ok = { recorded: true, exit_code: 0, timed_out: false, cancelled: false, changed_after: false };

/** The Agent Host and the 成果库 as the platform would answer: rounds by session, commands by call id, versions that can be read. */
function platform(sessions: Record<string, string[]>, commands: Record<string, Partial<typeof ok>> = {}, readable: string[] = []) {
  const asked: string[] = [];
  const ports = (caller: AcceptanceCaller): AcceptanceEvidencePorts => ({
    artifactReadable: async reference => { if (reference.version_uuid === broken) throw new Error("store down"); return readable.includes(reference.version_uuid); },
    checkRun: async (runId, callIds) => {
      asked.push(`${caller.session}:${runId}:${callIds.join(",")}`);
      if (!caller.session || !sessions[caller.session]?.includes(runId)) return "none";
      return { commands: callIds.map(call_id => ({ call_id, ...ok, ...(call_id in commands ? commands[call_id] : { recorded: false }) })) };
    },
    stopped: () => false,
  });
  return { ports, asked };
}

/**
 * Each project's library with the platform's acceptance in it (contract-design §10.2). `service` answers each call from the library of
 * the caller's project, as the Host does; `library` is one project's own service, `drop` deletes a project's library.
 */
function rig(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "acceptance-"));
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 10, 15, 8, 0, tick++)).toISOString();
  const libraries = new Map<string, { store: LocalProjectDatabase; service: AcceptanceService }>();
  const library = (projectId: string) => {
    let opened = libraries.get(projectId);
    if (!opened) {
      const store = new LocalProjectDatabase(join(home, `${projectId}.db`));
      writeProjectRoot(store.db, projectId, now());
      libraries.set(projectId, opened = { store, service: openAcceptance(store.db, projectId, { now }) });
    }
    return opened.service;
  };
  const drop = (projectId: string) => {
    const opened = libraries.get(projectId);
    if (!opened) return;
    opened.store.close();
    libraries.delete(projectId);
    rmSync(join(home, `${projectId}.db`), { force: true });
  };
  t.after(() => { for (const projectId of [...libraries.keys()]) drop(projectId); rmSync(home, { recursive: true, force: true }); });
  const service = {
    read: (caller, input) => library(caller.project_id).read(caller, input),
    set: (caller, input) => library(caller.project_id).set(caller, input),
    deliver: (caller, input, ports) => library(caller.project_id).deliver(caller, input, ports),
    report: (caller, input, ports) => library(caller.project_id).report(caller, input, ports),
    decide: (caller, input, decisionId?, beforeCommit?) => library(caller.project_id).decide(caller, input, decisionId, beforeCommit),
    attach: (caller, input) => library(caller.project_id).attach(caller, input),
    withdraw: (caller, input) => library(caller.project_id).withdraw(caller, input),
  } satisfies Pick<AcceptanceService, "read" | "set" | "deliver" | "report" | "decide" | "attach" | "withdraw">;
  const readOne = (caller: AcceptanceCaller, subject: typeof SUBJECT) => service.read(caller, { subjects: [subject] }).views[0]!;
  return { home, service, readOne, library, drop };
}
const item = (view: AcceptanceView, id: string): AcceptanceRequirementState => view.requirements.find(one => one.id === id)!;
const report = (requirement_id: string, version: string, extra: Partial<AcceptanceReportInput> = {}): AcceptanceReportInput =>
  ({ requirement_id, verdict: "supports", checked: { version }, method: "对照截图", observed: "符合", ...extra });
const SIX = [
  { id: "r1", statement: "三档并排，三种宽度都不掉行", part: "三档价格表", requires_person: false },
  { id: "r2", statement: "企业版写「联系我们」", part: "企业版一栏", requires_person: false },
  { id: "r3", statement: "发布前给你看一眼", part: "整页预览", requires_person: true },
  { id: "r4", statement: "价格与 11 月报价单一致", part: "价格数字", requires_person: false },
  { id: "r5", statement: "390 宽时按钮够大", part: "手机版按钮", requires_person: false },
  { id: "r6", statement: "页脚链接都能打开", part: "页脚", requires_person: false },
];

/** v2 then v3 delivered (v3 made in run-3 of the maker's session), with the six requirements reported the way the specimen shows them. */
async function delivered(t: TestContext) {
  const { home, service, readOne } = rig(t);
  const world = platform({ "s-maker": ["run-3"], "s-other": ["run-9"] }, { c1: {}, c3: {}, cfail: { exit_code: 1 }, clate: { changed_after: true }, ctime: { timed_out: true } }, [shot]);
  service.set(agent(), { subject: SUBJECT, requirements: SIX });
  await service.deliver(agent(), { subject: SUBJECT, version: "v2" }, world.ports(agent()));
  await service.deliver(agent(), { subject: SUBJECT, version: "v3", touches: SIX.map(one => one.id), made_in: { run_id: "run-3" }, summary: "改成三档" }, world.ports(agent()));
  return { home, service, world, readOne };
}

test("D-35 PWA-144 APR-14 each requirement records truthful reporter, method, observed outcome and cited evidence without tiers; stale, wrong-object, unreadable or failed cited evidence stays a factual gap", async t => {
  const { service, world, readOne } = await delivered(t);
  const view = await service.report(agent(), { subject: SUBJECT, reports: [
    report("r1", "v3", { evidence: [receipt("c1"), { kind: "artifact_version", version_uuid: shot }], method: "三种宽度截图比对" }),
    report("r2", "v3", { method: "执行者说明", observed: "已按决定改" }),
    report("r3", "v3", { evidence: [receipt("c3")] }),
    report("r4", "v2", { evidence: [receipt("c1")], method: "对过报价单" }),
    report("r5", "v3", { checked: { version: "v3", subject: { kind: "page", id: "home" } }, evidence: [receipt("c1")] }),
  ] }, world.ports(agent()));

  assert.equal(view.version, "v3"); assert.equal(view.round, 2);
  const r1 = item(view, "r1");
  assert.equal("tier" in (r1.check ?? {}), false);
  assert.deepEqual([r1.verified, r1.gap, r1.check?.reported_by, r1.check?.checked_version, r1.check?.method, r1.stands_on, r1.part], [true, null, "agent:assistant", "v3", "三种宽度截图比对", "v3", "三档价格表"]);
  assert.deepEqual(r1.check?.evidence, [receipt("c1"), { kind: "artifact_version", version_uuid: shot }]);
  assert.deepEqual([r1.person, r1.satisfied], ["not_needed", true]);
  // D-35: r2 has no tier/self_only downgrade; r4/r5/r6 remain factual gaps.
  assert.deepEqual(["r2", "r4", "r5", "r6"].map(id => [item(view, id).gap, item(view, id).verified, item(view, id).satisfied, item(view, id).person]),
    [[null, true, true, "not_needed"], ["evidence_stale", false, false, "pending"], ["wrong_object", false, false, "pending"], ["evidence_missing", false, false, "pending"]]);
  assert.deepEqual([item(view, "r2").check?.reported_by, item(view, "r4").check?.checked_version, item(view, "r5").check?.gap, item(view, "r6").check], ["agent:assistant", "v2", "wrong_object", null]);
  // Verified but requires_person: still pending the person's acceptance.
  assert.deepEqual([item(view, "r3").verified, item(view, "r3").person, item(view, "r3").satisfied], [true, "pending", false]);
  assert.deepEqual(view.counts, { total: 6, verified: 3, needs_person: 4, accepted: 0, satisfied: 2 });
  assert.equal(view.complete, false, "two deliveries and a full round of reports do not make it complete");

  // Factual checks on cited evidence still surface real gaps; readable artifacts and plain reports are never downgraded by tier.
  const check = async (extra: Partial<AcceptanceReportInput>, caller = agent()) => item(await service.report(caller, { subject: SUBJECT, reports: [report("r6", "v3", extra)] }, world.ports(caller)), "r6");
  assert.deepEqual([(await check({ evidence: [receipt("cfail")] })).gap, (await check({ evidence: [receipt("ctime")] })).gap], ["check_failed", "check_failed"]);
  assert.equal((await check({ evidence: [receipt("clate")] })).gap, "wrong_object", "the round wrote again after the command ran");
  assert.equal((await check({ evidence: [receipt("never")] })).gap, "evidence_missing", "no receipt under that id");
  assert.equal((await check({ evidence: [receipt("c1", "run-9")] })).gap, "wrong_object", "a command of another round");
  assert.equal((await check({ evidence: [receipt("c1")] }, agent("s-other"))).gap, "wrong_object", "another session did not make this version");
  assert.equal((await check({ evidence: [receipt("c1")] }, agent(null))).gap, "evidence_missing", "a caller the Host bound to no session");
  assert.equal((await check({ evidence: [{ kind: "artifact_version", version_uuid: gone }, receipt("c1")] })).gap, "evidence_unreadable");
  assert.equal((await check({ evidence: [{ kind: "artifact_version", version_uuid: broken }] })).gap, "evidence_unreadable", "a lookup that fails is evidence that could not be read");
  assert.equal((await check({ checked: { version: "v9" } })).gap, "wrong_object", "a version that was never delivered");
  assert.deepEqual([(await check({ evidence: [{ kind: "artifact_version", version_uuid: shot }] })).gap, item(await readOne(me(), SUBJECT), "r6").verified], [null, true],
    "a readable artifact is accepted truthfully regardless of reporter session");
  const forged = await check({ ...({ tier: "machine_checked", gap: null } as object) });
  assert.equal("tier" in (forged.check ?? {}), false, "a tier written into the report is not stored");
  assert.equal((await check({ verdict: "contradicts", evidence: [receipt("c1")] })).gap, "contradicted");
  // The earlier reports are all still there.
  assert.equal(item(await readOne(me(), SUBJECT), "r6").history.filter(entry => entry.type === "check").length, 13);

  await assert.rejects(service.report(agent(), { subject: SUBJECT, reports: [report("nope", "v3")] }, world.ports(agent())), code("acceptance.requirement_unknown"));
  await assert.rejects(service.report(agent(), { subject: { ...SUBJECT, subject: { kind: "assistant.work", id: "w2" } }, reports: [report("r1", "v3")] }, world.ports(agent())), code("acceptance.subject_unknown"));

  // EVD-16 / MR21-09: several requirements citing the same commands of the same round ask the platform once in one report.
  const before = world.asked.length;
  const twice = await service.report(agent(), { subject: SUBJECT, reports: [report("r1", "v3", { evidence: [receipt("c1")] }), report("r3", "v3", { evidence: [receipt("c1")] })] }, world.ports(agent()));
  assert.deepEqual([item(twice, "r1").verified, item(twice, "r3").verified], [true, true]);
  assert.equal(world.asked.length - before, 1);
});

test("a report with a missing command receipt never counts a different command twice", async t => {
  const { service, world } = await delivered(t);
  const evidence = [receipt("c1"), receipt("c3")];
  const submit = async (received: string[]) => item(await service.report(agent(), { subject: SUBJECT, reports: [report("r1", "v3", { evidence })] },
    { ...world.ports(agent()), checkRun: async () => ({ commands: received.map(call_id => ({ call_id, ...ok })) }) }), "r1");
  for (const ids of [[], ["c1"], ["c1", "c1"], ["c1", "another"]]) {
    const result = await submit(ids);
    assert.deepEqual([result.verified, result.gap, result.check?.evidence], [false, "evidence_missing", evidence]);
  }
  assert.equal((await submit(["c3", "c1"])).verified, true, "matching does not depend on reply order");
});

test("PWA-145 that the work ran, what was verified and what the person accepted are three separate readings; engineering evidence and trying the product stand apart; the person is asked only where it was agreed or where the check has a gap; only the person decides", async t => {
  const { service, readOne } = rig(t);
  const world = platform({ "s-maker": ["run-1"] }, { build: {}, tried: {} }, [artC]);
  const subject = SUBJECT, ports = world.ports(agent());
  service.set(agent(), { subject, requirements: [{ id: "a", statement: "构建通过", requires_person: false }, { id: "b", statement: "新手引导走得通", requires_person: true }, { id: "c", statement: "文案无错字", requires_person: false }] });
  const before = readOne(me(), subject);
  assert.deepEqual([before.version, before.round, before.counts.verified, before.complete], [null, 0, 0, false]);
  assert.deepEqual(before.requirements.map(one => [one.person, one.gap, one.satisfied]), [["not_needed", null, false], ["pending", null, false], ["not_needed", null, false]], "nothing is asked of the person before there is something to look at");

  // Delivered: execution is done, and that is all.
  const shipped = await service.deliver(agent(), { subject, version: "build-12", made_in: { run_id: "run-1" } }, ports);
  assert.deepEqual([shipped.version, shipped.counts.verified, shipped.counts.accepted, shipped.counts.satisfied, shipped.complete], ["build-12", 0, 0, 0, false]);

  const checked = await service.report(agent(), { subject, reports: [
    report("a", "build-12", { evidence: [receipt("build", "run-1")], method: "pnpm build" }),
    report("b", "build-12", { evidence: [receipt("build", "run-1")], method: "pnpm test" }),
    report("b", "build-12", { kind: "hands_on", method: "在预览里从头走了一遍", observed: "三步都能过" }),
  ] }, ports);
  const a = item(checked, "a"), b = item(checked, "b"), c = item(checked, "c");
  assert.deepEqual([a.verified, a.person, a.satisfied], [true, "not_needed", true], "no approval gate is added where none was agreed");
  assert.deepEqual([b.check?.kind, b.check?.reported_by, b.hands_on?.kind, b.hands_on?.reported_by, b.hands_on?.method], ["engineering", "agent:assistant", "hands_on", "agent:assistant", "在预览里从头走了一遍"], "engineering evidence and the hands-on try are kept apart");
  assert.deepEqual([b.verified, b.person, b.satisfied], [true, "pending", false], "neither stands for the person's acceptance");
  assert.deepEqual([c.gap, c.person, c.satisfied], ["evidence_missing", "pending", false]);
  assert.deepEqual(checked.counts, { total: 3, verified: 2, needs_person: 2, accepted: 0, satisfied: 1 });

  // The refusal: an Agent, however it is asked, cannot accept; nothing is written.
  assert.throws(() => service.decide(agent(), { subject, version: "build-12", accepts: [{ id: "b", version: 1 }], returns: [] }), code("acceptance.scope"));
  assert.equal(item(readOne(me(), subject), "b").decision, null);

  // The person accepts the one that waits on them; the unrelated gap still blocks only itself.
  const accepted = service.decide(me(), { subject, version: "build-12", accepts: [{ id: "b", version: 1 }], returns: [] });
  assert.deepEqual([item(accepted, "b").person, item(accepted, "b").satisfied, item(accepted, "b").decision?.actor_id, item(accepted, "b").decision?.version], ["accepted", true, "person", "build-12"]);
  assert.deepEqual([accepted.counts.accepted, accepted.counts.satisfied, accepted.complete], [1, 2, false]);
  // A hands-on try that contradicts overrides a green build for that requirement only.
  const tried = await service.report(agent(), { subject, reports: [report("a", "build-12", { kind: "hands_on", verdict: "contradicts", method: "点了构建产物", observed: "白屏" })] }, ports);
  assert.deepEqual([item(tried, "a").verified, item(tried, "a").gap, item(tried, "a").satisfied, item(tried, "b").satisfied], [false, "contradicted", false, true]);

  // D-35: readable artifact evidence is accepted truthfully for any session (no tier split between maker, unbound, and peer).
  const readableArtifact = { kind: "artifact_version" as const, version_uuid: artC };
  const selfArtifact = await service.report(agent("s-maker"), { subject, reports: [report("c", "build-12", { evidence: [readableArtifact], observed: "自查文案" })] }, ports);
  assert.deepEqual([item(selfArtifact, "c").verified, item(selfArtifact, "c").satisfied], [true, true]);
  const unbound = await service.report(agent(null), { subject, reports: [report("c", "build-12", { evidence: [readableArtifact], observed: "无会话复查" })] }, world.ports(agent(null)));
  assert.deepEqual([item(unbound, "c").verified, item(unbound, "c").satisfied], [true, true]);
  const peer = await service.report(agent("s-other"), { subject, reports: [report("c", "build-12", { evidence: [readableArtifact], observed: "独立会话核对文案" })] }, world.ports(agent("s-other")));
  assert.deepEqual([item(peer, "c").verified, item(peer, "c").satisfied], [true, true]);
});

test("PWA-146 rework keeps every round: what was accepted and not touched stays accepted, only the returned and the changed are checked again, a gap is not closed by delivering again, a changed requirement is recorded apart from the fix, and a selection that moved is not applied", async t => {
  const { service, world, readOne } = await delivered(t);
  const ports = world.ports(agent());
  await service.report(agent(), { subject: SUBJECT, reports: [report("r1", "v3", { evidence: [receipt("c1")] }), report("r2", "v3"), report("r3", "v3", { evidence: [receipt("c3")] }), report("r4", "v2", { evidence: [receipt("c1")] })] }, ports);

  // One decision: r3 accepted, r2 returned with why. The rest are not in it and do not move.
  const decided = service.decide(me(), { subject: SUBJECT, version: "v3", accepts: [{ id: "r3", version: 1 }], returns: [{ id: "r2", version: 1, note: "企业版还写着价格" }] });
  assert.equal(item(decided, "r3").decision?.decision_id, item(decided, "r2").decision?.decision_id, "one decision covers both");
  assert.deepEqual([item(decided, "r2").person, item(decided, "r2").recheck, item(decided, "r2").decision?.note, item(decided, "r2").satisfied], ["returned", "returned", "企业版还写着价格", false]);
  assert.deepEqual([item(decided, "r4").person, item(decided, "r5").person], ["pending", "pending"]);

  // The person changes what r5 asks: a new version of the requirement, recorded as such; the executor may not.
  assert.throws(() => service.set(agent(), { subject: SUBJECT, requirements: SIX.map(one => one.id === "r2" ? { ...one, statement: "企业版随便写" } : one) }), code("acceptance.requirements_fixed"));
  const changed = service.set(me(), { subject: SUBJECT, requirements: SIX.map(one => one.id === "r5" ? { ...one, statement: "390 宽时按钮不小于 44" } : one) });
  assert.deepEqual([item(changed, "r5").version, item(changed, "r5").statement, item(changed, "r3").version, item(changed, "r3").person], [2, "390 宽时按钮不小于 44", 1, "accepted"], "only the changed requirement gets a new version");

  // A selection frozen before the change is not applied, whole: the delivered version or a requirement moved.
  const untouched = JSON.stringify(readOne(me(), SUBJECT));
  assert.throws(() => service.decide(me(), { subject: SUBJECT, version: "v3", accepts: [{ id: "r1", version: 1 }, { id: "r5", version: 1 }], returns: [] }), code("acceptance.selection_changed", "workbench.acceptance.error.requirement-changed"));
  assert.throws(() => service.decide(me(), { subject: SUBJECT, version: "v2", accepts: [{ id: "r1", version: 1 }], returns: [] }), code("acceptance.selection_changed", "workbench.acceptance.error.version-changed"));
  assert.equal(JSON.stringify(readOne(me(), SUBJECT)), untouched, "a refused selection writes nothing, not even its unaffected items");

  // Rework comes back as v4 and says what it touched. Delivering closes nothing.
  await assert.rejects(service.deliver(agent(), { subject: SUBJECT, version: "v4" }, ports), code("acceptance.invalid"), "a later delivery must say what it touched");
  await assert.rejects(service.deliver(agent(), { subject: SUBJECT, version: "v4", touches: ["r9"] }, ports), code("acceptance.requirement_unknown"));
  const v4 = await service.deliver(agent(), { subject: SUBJECT, version: "v4", touches: ["r2", "r5"], summary: "企业版改成联系我们；按钮加大", made_in: { run_id: "run-3" } }, ports);
  assert.deepEqual(v4.changes, { summary: "企业版改成联系我们；按钮加大", touched: ["r2", "r5"] });
  assert.deepEqual(["r1", "r3", "r2", "r5"].map(id => [item(v4, id).stands_on, item(v4, id).carried]), [["v3", true], ["v3", true], ["v4", false], ["v4", false]]);
  assert.deepEqual([item(v4, "r1").verified, item(v4, "r1").satisfied, item(v4, "r3").person, item(v4, "r3").satisfied], [true, true, "accepted", true], "the accepted and the verified that were not touched are kept, without asking again");
  assert.deepEqual([item(v4, "r2").person, item(v4, "r2").recheck, item(v4, "r2").gap, item(v4, "r2").satisfied], ["pending", null, "evidence_stale", false], "the returned one waits for a check of the new version");
  assert.deepEqual([item(v4, "r5").gap, item(v4, "r5").satisfied], ["evidence_missing", false]);
  // Not touched and never passed: carried over as the gap it was, not as done.
  assert.deepEqual([item(v4, "r4").carried, item(v4, "r4").gap, item(v4, "r4").satisfied, item(v4, "r6").gap, item(v4, "r6").satisfied], [true, "evidence_stale", false, "evidence_missing", false]);
  assert.equal(v4.complete, false);

  // Only the two touched are checked again; then the person accepts on v4.
  const rechecked = await service.report(agent(), { subject: SUBJECT, reports: [report("r2", "v4", { evidence: [receipt("c1")] }), report("r5", "v4", { evidence: [receipt("c1")] })] }, ports);
  assert.deepEqual([item(rechecked, "r2").verified, item(rechecked, "r2").check?.checked_version, item(rechecked, "r5").verified, item(rechecked, "r5").check?.requirement_version], [true, "v4", true, 2]);
  const done = service.decide(me(), { subject: SUBJECT, version: "v4", accepts: [{ id: "r2", version: 1 }, { id: "r4", version: 1 }, { id: "r6", version: 1 }], returns: [] });
  assert.deepEqual([done.complete, done.counts.satisfied, item(done, "r4").decision?.version, item(done, "r2").decision?.version], [true, 6, "v3", "v4"], "an accepted item is recorded against the version it stands on");
  // Every round is still readable, in order, on the item itself.
  assert.deepEqual(item(done, "r2").history.map(entry => entry.type === "check" ? `check ${entry.checked_version} ${entry.verdict}` : entry.type === "decision" ? `${entry.decision} ${entry.version}` : entry.type === "delivery" ? `delivery ${entry.version}${entry.touched ? "" : " untouched"}` : entry.type === "requirement" ? `requirement v${entry.requirement_version}` : entry.type),
    ["requirement v1", "delivery v2", "delivery v3", "check v3 supports", "returned v3", "delivery v4", "check v4 supports", "accepted v4"]);
  assert.deepEqual(item(done, "r5").history.filter(entry => entry.type === "requirement").map(entry => entry.type === "requirement" && [entry.requirement_version, entry.by_person]), [[1, false], [2, true]]);
  assert.ok(item(done, "r1").history.some(entry => entry.type === "delivery" && entry.version === "v4" && !entry.touched));
});

test("SLIM-20-L1i acceptance stores every requested requirement and evidence and returns named objects in order", async t => {
  const { service } = rig(t);
  const ports = platform({}).ports(agent());
  const statement = "requirement ".repeat(120).trim();
  const observed = "observation ".repeat(190).trim();
  const requirements = Array.from({ length: 81 }, (_, i) => ({ id: `r${i}`, statement, requires_person: true }));
  const set = { subject: SUBJECT, requirements };
  assert.equal(compileActionSchema(acceptanceActions.set.action.input_schema)(set), true);
  service.set(agent(), set);
  await service.deliver(agent(), { subject: SUBJECT, version: "v1" }, ports);
  const evidence = Array.from({ length: 9 }, () => ({ kind: "artifact_version" as const, version_uuid: randomUUID() }));
  const reports = requirements.map(row => report(row.id, "v1", { evidence, observed }));
  const submitted = { subject: SUBJECT, reports };
  assert.equal(compileActionSchema(acceptanceActions.report.action.input_schema)(submitted), true);
  await service.report(agent(), submitted, ports);
  const returns = requirements.map(({ id }) => ({ id, version: 1, note: observed }));
  const decision = { subject: SUBJECT, version: "v1", accepts: [], returns };
  assert.equal(compileActionSchema(acceptanceActions.decide.action.input_schema)(decision), true);
  service.decide(me(), decision);
  const subjects = [...Array.from({ length: 32 }, (_, i) => ({ ...SUBJECT, subject: { kind: "assistant.work", id: `other${i}` } })), SUBJECT];
  assert.equal(compileActionSchema(acceptanceActions.read.action.input_schema)({ subjects }), true);
  const { views } = service.read(me(), { subjects });
  assert.deepEqual(views.map(view => view.subject), subjects);
  const last = views.at(-1)!;
  assert.deepEqual(last.requirements.map(row => row.id).sort(), requirements.map(row => row.id).sort());
  for (const row of last.requirements) {
    assert.deepEqual([row.statement, row.check?.observed, row.check?.evidence, row.decision?.note, row.person], [statement, observed, evidence, observed, "returned"]);
  }
});

test("113 D-24 a requirement is returned with or without a reason, and SUP-08 a check keeps every piece of evidence it was reported with", async t => {
  const { service, world } = await delivered(t);
  const nine = [receipt("c1"), receipt("c3"), ...Array.from({ length: 7 }, (_, index) => ({ kind: "artifact_version" as const, version_uuid: index === 0 ? shot : randomUUID() }))];
  const reported = await service.report(agent(), { subject: SUBJECT, reports: [report("r1", "v3", { evidence: nine }), report("r2", "v3"), report("r4", "v3")] }, world.ports(agent()));
  assert.equal(item(reported, "r1").check?.evidence.length, 9);
  // The decide input takes a return with no reason, an empty one or a blank one alike; each is kept as no reason at all.
  const decideInput = compileActionSchema(acceptanceActions.decide.action.input_schema);
  for (const note of [undefined, "", "  "]) {
    const returns = [{ id: "r2", version: 1, ...(note === undefined ? {} : { note }) }];
    assert.equal(decideInput({ subject: SUBJECT, version: "v3", accepts: [], returns }), true, `note ${JSON.stringify(note)}`);
  }
  const decided = service.decide(me(), { subject: SUBJECT, version: "v3", accepts: [], returns: [{ id: "r2", version: 1 }, { id: "r4", version: 1, note: "  " }, { id: "r5", version: 1, note: "" }] });
  assert.deepEqual([item(decided, "r2").person, item(decided, "r2").decision?.note, item(decided, "r4").person, item(decided, "r4").decision?.note, item(decided, "r5").person, item(decided, "r5").decision?.note],
    ["returned", null, "returned", null, "returned", null]);
});

test("PWA-144 APR-15 the record is the project's and goes with it: the same object in another project has nothing, a withdrawn requirement leaves the list and keeps its record, and deleting the project clears only that project", async t => {
  const { service, readOne, library, drop } = rig(t);
  const world = platform({ "s-maker": ["run-1"] });
  service.set(agent(), { subject: SUBJECT, requirements: SIX.slice(0, 2) });
  service.set(agent("s-maker", "p2"), { subject: SUBJECT, requirements: SIX.slice(0, 3) });
  assert.deepEqual([readOne(me(), SUBJECT).requirements.length, readOne(me("p2"), SUBJECT).requirements.length, readOne(me("p3"), SUBJECT).requirements.length], [2, 3, 0]);
  // One read answers for several objects, in the order asked, an object with nothing hung on it as an empty view: a page reads all its cards at once.
  const OTHER = { provider_id: SUBJECT.provider_id, subject: { kind: "assistant.work", id: "w2" } };
  assert.deepEqual(service.read(me(), { subjects: [OTHER, SUBJECT] }).views.map(view => [view.subject.subject.id, view.requirements.length]), [["w2", 0], ["w1", 2]]);
  assert.deepEqual(service.set(agent(), { subject: SUBJECT, requirements: [SIX[1]!, { ...SIX[0]!, id: "r7" }] }).requirements.map(one => [one.id, one.version]), [["r2", 1], ["r7", 1]], "r1 is withdrawn, r2 is unchanged");
  assert.throws(() => service.set(agent(), { subject: SUBJECT, requirements: [SIX[0]!, SIX[0]!] }), code("acceptance.invalid"));
  assert.throws(() => readOne({ ...me(), project_id: "p1" }, { provider_id: " ", subject: { kind: "k", id: "i" } }), code("acceptance.scope"));
  await service.deliver(agent(), { subject: SUBJECT, version: "v1" }, world.ports(agent()));
  await assert.rejects(service.deliver(agent(), { subject: SUBJECT, version: "v1", touches: [] }, world.ports(agent())), code("acceptance.invalid"), "a version is delivered once");
  await assert.rejects(service.report(agent("s-maker", "p2"), { subject: SUBJECT, reports: [report("r1", "v1")] }, world.ports(agent())), code("acceptance.version_unknown"), "nothing delivered in the other project");

  // A project's library answers for that project alone.
  assert.throws(() => library("p1").read(me("p2"), { subjects: [SUBJECT] }), code("acceptance.scope"));

  // Deleting the project deletes its library, and the record with it; the other project keeps its own.
  drop("p1");
  assert.deepEqual([readOne(me(), SUBJECT).requirements.length, readOne(me("p2"), SUBJECT).requirements.length], [0, 3]);
});

test("119-4 what the person attaches to a requirement is there to look at: it verifies and accepts nothing, follows the requirement's version, comes off again, and stays in the record", async t => {
  const { service, readOne } = rig(t), world = platform({}, {}, [shot]);
  service.set(agent(), { subject: SUBJECT, requirements: SIX.slice(0, 2) });
  const evidence = (evidence_id: string, version_uuid: string, title: string, id = "r1", version = 1) => ({ subject: SUBJECT, requirement: { id, version }, evidence_id, version_uuid, title });
  const [one, two, three] = [randomUUID(), randomUUID(), randomUUID()], stand = (view: AcceptanceView, id = "r1") => { const { verified, gap, person, satisfied, stands_on } = item(view, id); return { verified, gap, person, satisfied, stands_on }; };
  const names = (view: AcceptanceView, id = "r1") => item(view, id).attached.map(each => [each.title, each.earlier]);

  // Before anything is delivered, and it changes nothing about where the requirement stands.
  const before = stand(readOne(me(), SUBJECT));
  assert.deepEqual([names(service.attach(me(), evidence(one, shot, "现场照片"))), stand(readOne(me(), SUBJECT))], [[["现场照片", false]], before]);
  // The same call again, or the same version again, adds nothing; the same id for something else is refused.
  service.attach(me(), evidence(one, shot, "现场照片"));
  assert.deepEqual(names(service.attach(me(), evidence(two, shot, "现场照片"))), [["现场照片", false]]);
  assert.throws(() => service.attach(me(), evidence(one, artC, "别的")), code("acceptance.invalid"));
  await service.deliver(agent(), { subject: SUBJECT, version: "v1" }, world.ports(agent()));
  const delivered = stand(readOne(me(), SUBJECT));
  assert.deepEqual([delivered.person, delivered.satisfied], ["pending", false]);
  assert.deepEqual(names(service.attach(me(), evidence(three, artC, "报价单"))), [["现场照片", true], ["报价单", false]], "what was there before this delivery says so");
  assert.deepEqual([stand(readOne(me(), SUBJECT)), readOne(me(), SUBJECT).counts.verified, readOne(me(), SUBJECT).counts.satisfied, names(readOne(me(), SUBJECT), "r2")], [delivered, 0, 0, []]);
  // The person still decides, and what they attached neither answers for them nor takes it back.
  service.decide(me(), { subject: SUBJECT, version: "v1", accepts: [{ id: "r1", version: 1 }], returns: [] });
  assert.equal(item(service.withdraw(me(), { subject: SUBJECT, evidence_id: three }), "r1").person, "accepted");
  assert.deepEqual(names(service.withdraw(me(), { subject: SUBJECT, evidence_id: three })), [["现场照片", true]], "taking it off twice is taking it off");
  assert.deepEqual(item(readOne(me(), SUBJECT), "r1").history.flatMap(entry => entry.type === "evidence" ? [[entry.title, entry.withdrawn]] : []), [["现场照片", false], ["报价单", false], ["报价单", true]]);

  // A requirement asked differently starts without it; what was there stays in its record.
  const changed = service.set(me(), { subject: SUBJECT, merge: true, requirements: [{ ...SIX[0]!, statement: "四档并排" }] });
  assert.deepEqual([names(changed), item(changed, "r1").history.filter(entry => entry.type === "evidence").length], [[], 3]);
  assert.throws(() => service.attach(me(), evidence(randomUUID(), shot, "现场照片")), code("acceptance.selection_changed"));
  assert.throws(() => service.attach(me(), evidence(one, shot, "现场照片", "r1", 2)), code("acceptance.invalid"));
  assert.deepEqual(names(service.attach(me(), evidence(randomUUID(), shot, "现场照片", "r1", 2))), [["现场照片", false]]);
  assert.throws(() => service.withdraw(me(), { subject: SUBJECT, evidence_id: randomUUID() }), code("acceptance.evidence_unknown"));
  // Only the person: not the Agent that did the work, on its own object either.
  assert.throws(() => service.attach(agent(), evidence(randomUUID(), shot, "自己附的", "r2")), code("acceptance.person_only"));
  assert.throws(() => service.withdraw(agent(), { subject: SUBJECT, evidence_id: one }), code("acceptance.person_only"));
});

test("119-4 a requirement shows what the person attached, with the way to open and remove it, and what was let go on it before it is attached", t => {
  const { service } = rig(t), evidence_id = randomUUID();
  service.set(agent(), { subject: SUBJECT, requirements: SIX.slice(0, 1) });
  const view = service.attach(me(), { subject: SUBJECT, requirement: { id: "r1", version: 1 }, evidence_id, version_uuid: shot, title: "<现场>照片" }), ui = { returning: null, editing: null, adding: false, attaching: null, busy: false, error: "" };
  installHostUiText();
  runWithLocale("zh", () => {
    const shown = renderRequirementColumn(view, ui), asked = renderRequirementColumn(view, { ...ui, attaching: { id: "r1", items: ["报价单"], files: false } });
    assert.ok(shown.includes(`data-acceptance-evidence="${shot}"`) && shown.includes(`data-acceptance-detach="${evidence_id}"`) && shown.includes("&lt;现场&gt;照片") && !shown.includes("<现场>"));
    assert.equal(shown.includes("data-acceptance-attach="), false);
    assert.ok(asked.includes("附上：报价单") && asked.includes("附上依据不代表认可此要求。") && asked.includes("data-acceptance-attach="));
    assert.equal(asked.includes("data-acceptance-accept"), false, "one thing is asked at a time");
    // What the person is writing is still there under it, in this requirement or as a new one, with its own way out.
    for (const [writing, field] of [[{ returning: "r1" }, "data-acceptance-note"], [{ editing: "r1" }, "data-acceptance-text"], [{ adding: true }, "data-acceptance-new"]] as const) {
      const both = renderRequirementColumn(view, { ...ui, ...writing, attaching: { id: "r1", items: ["报价单"], files: false } });
      assert.ok(both.includes(`<textarea class="work-decision-note" ${field} `) && both.includes("data-acceptance-attach=") && both.includes("data-acceptance-attach-cancel="), field);
    }
  });
});

test("F-modules-server-06/09 stale or wrong-object contradicts reports cannot overturn verified or accepted items; blank method/observed and decision replay mismatch are refused", async t => {
  const { service, world } = await delivered(t);
  const ports = world.ports(agent());
  await service.report(agent(), { subject: SUBJECT, reports: [
    report("r1", "v3", { evidence: [receipt("c1")] }),
    report("r3", "v3", { evidence: [receipt("c3")] }),
  ] }, ports);
  const accepted = service.decide(me(), { subject: SUBJECT, version: "v3", accepts: [{ id: "r3", version: 1 }], returns: [] }, "dec-fixed");
  assert.equal(item(accepted, "r1").verified, true);
  assert.equal(item(accepted, "r3").person, "accepted");

  // Replaying the same decisionId with a different item set must fail.
  assert.throws(() => service.decide(me(), { subject: SUBJECT, version: "v3", accepts: [{ id: "r1", version: 1 }], returns: [] }, "dec-fixed"), code("acceptance.invalid"));

  // Blank method or observed is refused locally (aligned with sync replica validation).
  await assert.rejects(service.report(agent(), { subject: SUBJECT, reports: [report("r2", "v3", { method: "   " })] }, ports), code("acceptance.invalid"));
  await assert.rejects(service.report(agent(), { subject: SUBJECT, reports: [report("r2", "v3", { observed: " \t " })] }, ports), code("acceptance.invalid"));

  // Stale (v2) and wrong-object contradicts checks must neither clear verified nor overturn an accepted decision on v3.
  const afterStale = await service.report(agent(), { subject: SUBJECT, reports: [
    report("r1", "v2", { verdict: "contradicts", evidence: [receipt("c1")] }),
    report("r3", "v2", { verdict: "contradicts", evidence: [receipt("c3")] }),
    report("r1", "v3", { verdict: "contradicts", checked: { version: "v3", subject: { kind: "page", id: "other" } }, evidence: [receipt("c1")] }),
    report("r3", "v3", { verdict: "contradicts", checked: { version: "v3", subject: { kind: "page", id: "other" } }, evidence: [receipt("c3")] }),
  ] }, ports);
  assert.deepEqual([item(afterStale, "r1").verified, item(afterStale, "r1").satisfied], [true, true]);
  assert.deepEqual([item(afterStale, "r3").person, item(afterStale, "r3").verified, item(afterStale, "r3").satisfied], ["accepted", true, true]);
});

test("D-35 work-acceptance-parts renders reporter, method, and observed outcome without tier labels or maxlength truncation", () => {
  installHostUiText();
  const view: AcceptanceView = {
    subject: { provider_id: "system.assistant", subject: { kind: "assistant.work", id: "w-1" } },
    version: "v2",
    round: 2,
    asked: null,
    changes: null,
    counts: { total: 1, verified: 1, needs_person: 1, accepted: 0, satisfied: 0 },
    complete: false,
    review_reference: { owner: { kind: "trusted-decision", project_id: "proj-1", scope: "project", provider_id: "system.acceptance" }, id: "rev-1", version: "1" },
    requirements: [{
      id: "req-1",
      version: 1,
      statement: "Build passes cleanly",
      expected: null,
      part: null,
      requires_person: true,
      stands_on: "v2",
      verified: true,
      gap: null,
      person: "pending",
      awaiting_voucher: false,
      satisfied: false,
      carried: false,
      recheck: null,
      check: {
        requirement_version: 1,
        kind: "engineering",
        reported_by: "agent:builder-1",
        checked_version: "v2",
        method: "pnpm test",
        observed: "42/42 passing",
        verdict: "supports",
        gap: null,
        evidence: [],
        reported_at: "2026-12-08T00:00:00.000Z",
      },
      hands_on: null,
      attached: [],
      decision: null,
      history: [{
        type: "check",
        at: "2026-12-08T00:00:00.000Z",
        requirement_version: 1,
        kind: "engineering",
        reported_by: "agent:builder-1",
        checked_version: "v2",
        method: "pnpm test",
        observed: "42/42 passing",
        verdict: "supports",
        gap: null,
        evidence: [],
        reported_at: "2026-12-08T00:00:00.000Z",
      }],
    }],
  };
  for (const locale of ["zh", "en", "ja"] as const) {
    const html = runWithLocale(locale, () => renderRequirementColumn(view, { returning: "req-1", editing: null, adding: false, attaching: null, busy: false, error: "" }));
    assert.ok(html.includes("agent:builder-1"), `${locale}: displays who reported`);
    assert.ok(html.includes("pnpm test"), `${locale}: displays what ran`);
    assert.ok(html.includes("42/42 passing"), `${locale}: displays observed outcome`);
    assert.doesNotMatch(html, /self_only|machine_checked|peer_reviewed|self_reported/, `${locale}: zero tier jargon`);
    assert.doesNotMatch(html, /maxlength=/, `${locale}: no maxlength truncation on textareas`);
    const addingHtml = runWithLocale(locale, () => renderRequirementColumn(view, { returning: null, editing: null, adding: true, attaching: null, busy: false, error: "" }));
    assert.doesNotMatch(addingHtml, /maxlength=/, `${locale}: no maxlength truncation on add textarea`);
    runWithLocale(locale, () => {
      const ui = { returning: null, editing: null, adding: false, attaching: null, busy: false, error: "" };
      const newer: AcceptanceView = {
        ...view, changes: { touched: ["removed"], summary: "User & partner" },
        requirements: [{ ...view.requirements[0]!, check: null, verified: false, gap: "evidence_stale" }],
      };
      const explanation = readWorkbenchText("workbench.acceptance.gap-evidence_stale-why", locale, textArgs({ version: newer.version! }));
      assert.ok(!explanation.includes(newer.version!), "a missing check cannot identify the current delivery as the earlier version");
      const column = renderRequirementColumn(newer, ui);
      assert.ok(column.includes(explanation));
      assert.ok(column.includes(readWorkbenchText("workbench.acceptance.round-unchanged")), "a removed requirement is not a change to an item still shown");
      assert.ok(column.includes("User &amp; partner"));
      const overview = renderAcceptanceOverview(newer, "R&D");
      assert.ok(overview.includes("R&amp;D") && !overview.includes("R&amp;amp;D"), "the same key opens the rendered overview");
    });
  }
});

test("an initial attachment cannot undo withdrawals and evidence in flight belongs to the original requirement", async t => {
  const { service } = rig(t), caller = agent(), ports = platform({}).ports(caller);
  const first = { subject: SUBJECT, requirements: SIX.slice(0, 2), initialize_only: true };
  service.set(caller, first);
  service.set(me(), { subject: SUBJECT, requirements: [SIX[0]!] });
  assert.deepEqual(service.set(caller, first).requirements.map(row => row.id), ["r1"]);
  await service.deliver(caller, { subject: SUBJECT, version: "v1" }, ports);
  const start = Promise.withResolvers<void>(), done = Promise.withResolvers<boolean>();
  const pending = service.report(caller, { subject: SUBJECT, reports: [report("r1", "v1", {
    evidence: [{ kind: "artifact_version", version_uuid: shot }] })] },
    { ...ports, artifactReadable: async () => { start.resolve(); return done.promise; } });
  await start.promise;
  service.set(me(), { subject: SUBJECT, requirements: [{ ...SIX[0]!, statement: "只允许蓝色" }] });
  done.resolve(true);
  const changed = item(await pending, "r1");
  assert.equal(changed.statement, "只允许蓝色");
  assert.equal(changed.verified, false);
  assert.equal(changed.satisfied, false);
});

test("P1-26 acceptance overturned guard: actor checks cannot erase human rejection or auto-restore overturned acceptance without a fresh human decision", async t => {
  const { service, world } = await delivered(t);
  const ports = world.ports(agent());
  await service.report(agent(), { subject: SUBJECT, reports: [
    report("r1", "v3", { evidence: [receipt("c1")] }),
    report("r2", "v3", { evidence: [receipt("c1")] }),
  ] }, ports);

  // 1. Human explicitly rejects (`returned`) a `requires_person: false` requirement r1 on v3.
  const rejected = service.decide(me(), { subject: SUBJECT, version: "v3", accepts: [{ id: "r2", version: 1 }], returns: [{ id: "r1", version: 1, note: "宽度仍有问题" }] });
  assert.deepEqual([item(rejected, "r1").person, item(rejected, "r1").recheck, item(rejected, "r1").satisfied], ["returned", "returned", false]);
  assert.deepEqual([item(rejected, "r2").person, item(rejected, "r2").satisfied], ["accepted", true]);

  // An actor reports `contradicts` then `supports` on the SAME delivery v3 for BOTH r1 (returned) and r2 (accepted).
  const afterContradicts = await service.report(agent(), { subject: SUBJECT, reports: [
    report("r1", "v3", { verdict: "contradicts", method: "自检", observed: "发现问题" }),
    report("r2", "v3", { verdict: "contradicts", method: "自检", observed: "发现问题" }),
  ] }, ports);
  assert.deepEqual([item(afterContradicts, "r1").person, item(afterContradicts, "r1").recheck, item(afterContradicts, "r1").satisfied], ["returned", "returned", false], "contradicts check must never erase a human rejection");
  assert.deepEqual([item(afterContradicts, "r2").person, item(afterContradicts, "r2").satisfied], ["pending", false], "contradicts check overturns prior human acceptance");

  const afterFollowUpSupports = await service.report(agent(), { subject: SUBJECT, reports: [
    report("r1", "v3", { verdict: "supports", evidence: [receipt("c1")], method: "复查", observed: "再次通过" }),
    report("r2", "v3", { verdict: "supports", evidence: [receipt("c1")], method: "复查", observed: "再次通过" }),
  ] }, ports);
  assert.deepEqual(
    [item(afterFollowUpSupports, "r1").verified, item(afterFollowUpSupports, "r1").person, item(afterFollowUpSupports, "r1").recheck, item(afterFollowUpSupports, "r1").satisfied],
    [true, "returned", "returned", false],
    "actor contradicts+supports cannot erase human rejection on requires_person: false",
  );
  assert.deepEqual(
    [item(afterFollowUpSupports, "r2").verified, item(afterFollowUpSupports, "r2").person, item(afterFollowUpSupports, "r2").satisfied],
    [true, "pending", false],
    "actor supports after contradicts cannot auto-restore an overturned acceptance without a fresh human decision",
  );
  assert.equal(afterFollowUpSupports.counts.needs_person >= 2, true);

  // 2. Only a fresh human decision restores r2 (and r1 if accepted) on v3.
  const freshHuman = service.decide(me(), { subject: SUBJECT, version: "v3", accepts: [{ id: "r2", version: 1 }], returns: [] });
  assert.deepEqual([item(freshHuman, "r2").person, item(freshHuman, "r2").satisfied], ["accepted", true]);
  assert.deepEqual([item(freshHuman, "r1").person, item(freshHuman, "r1").satisfied], ["returned", false]);
});

test("P2-1d AcceptanceStore.write preserves root-cause error and restores savepoint depth when bare SQLite rollback fails or auto-rolled back", async t => {
  const dir = mkdtempSync(join(tmpdir(), "acceptance-rollback-"));
  const dbPath = join(dir, "p1.db");
  const seeded = new LocalProjectDatabase(dbPath);
  writeProjectRoot(seeded.db, "p1", "2026-11-15T08:00:00.000Z");
  seeded.close();
  const rawDb = openHomeSqliteFile(dbPath);
  t.after(() => { rawDb.close(); rmSync(dir, { recursive: true, force: true }); });

  const ports = platform({}).ports(agent());
  // 1. Bare DatabaseSync (no `.transaction()`): SQLite auto-rolls back the transaction before work() throws.
  const bareService = openAcceptance(rawDb, "p1");
  bareService.set(agent(), { subject: SUBJECT, requirements: [SIX[0]!] });
  await bareService.deliver(agent(), { subject: SUBJECT, version: "v1" }, ports);

  const autoRollbackRoot = new Error("simulated SQLITE_FULL after auto-rollback");
  assert.throws(
    () => bareService.decide(me(), { subject: SUBJECT, version: "v1", accepts: [{ id: "r1", version: 1 }], returns: [] }, randomUUID(), () => {
      rawDb.exec("ROLLBACK");
      throw autoRollbackRoot;
    }),
    error => error === autoRollbackRoot,
    "root cause must not be replaced by 'no such savepoint' after auto-rollback",
  );
  assert.equal(item(bareService.read(me(), { subjects: [SUBJECT] }).views[0]!, "r1").decision, null);

  // 2. Minimal bare SqliteBaselineDatabase (no isTransaction/isOpen): rollback itself throws during catch.
  const executedSql: string[] = [];
  let failRollbackWith: Error | undefined;
  let failReleaseWith: Error | undefined;
  const wrappedDb: SqliteBaselineDatabase = {
    exec(sql: string) {
      executedSql.push(sql);
      if (failRollbackWith && sql.startsWith("ROLLBACK TO")) throw failRollbackWith;
      if (failReleaseWith && sql.startsWith("RELEASE ")) {
        const err = failReleaseWith;
        failReleaseWith = undefined;
        throw err;
      }
      return rawDb.exec(sql);
    },
    prepare: sql => rawDb.prepare(sql),
  };
  const wrappedService = openAcceptance(wrappedDb, "p1");

  const rootFailure = new Error("root failure before commit");
  const rollbackFailure = new Error("SQLITE_IOERR during rollback");
  failRollbackWith = rollbackFailure;
  assert.throws(
    () => wrappedService.decide(me(), { subject: SUBJECT, version: "v1", accepts: [{ id: "r1", version: 1 }], returns: [] }, randomUUID(), () => {
      throw rootFailure;
    }),
    error => error === rootFailure && (error as { rollbackError?: unknown }).rollbackError === rollbackFailure,
    "root failure is preserved and rollback failure is attached as diagnostic rollbackError",
  );
  // Clean up the active savepoint left by the mocked failing rollback before continuing.
  failRollbackWith = undefined;
  rawDb.exec("ROLLBACK TO acceptance_write_0; RELEASE acceptance_write_0");

  // 3. Failure during RELEASE must also preserve the error and decrement depth exactly once (never negative).
  const releaseFailure = new Error("SQLITE_BUSY during release");
  failReleaseWith = releaseFailure;
  failRollbackWith = rollbackFailure;
  assert.throws(
    () => wrappedService.decide(me(), { subject: SUBJECT, version: "v1", accepts: [{ id: "r1", version: 1 }], returns: [] }, randomUUID()),
    error => error === releaseFailure && (error as { rollbackError?: unknown }).rollbackError === rollbackFailure,
  );
  failRollbackWith = undefined;
  rawDb.exec("ROLLBACK TO acceptance_write_0; RELEASE acceptance_write_0");

  // Subsequent write starts cleanly at depth 0 (`SAVEPOINT acceptance_write_0`) and commits.
  executedSql.length = 0;
  const accepted = wrappedService.decide(me(), { subject: SUBJECT, version: "v1", accepts: [{ id: "r1", version: 1 }], returns: [] });
  assert.equal(executedSql[0], "SAVEPOINT acceptance_write_0");
  assert.equal(item(accepted, "r1").person, "accepted");
});
test("editing what was read merges changed lines and independent fields, retaining both versions on a conflict", t => {
  const { service } = rig(t);
  const first = { ...SIX[0]!, statement: "三档并排\n价格不换行", expected: "3 列" };
  const set = (item: typeof first & { base_version?: number }) =>
    service.set(me(), { subject: SUBJECT, merge: true, requirements: [item] }).requirements[0]!;
  set(first);
  const elsewhere = { ...first, base_version: 1, statement: "四档并排\n价格不换行", part: "四档价格表", expected: "4 列", requires_person: true };
  const mine = { ...first, base_version: 1, statement: "三档并排\n价格和单位不换行" };
  set(elsewhere);
  const merged = set(mine);
  assert.equal(merged.statement, "四档并排\n价格和单位不换行");
  assert.deepEqual([merged.expected, merged.part, merged.requires_person], [elsewhere.expected, elsewhere.part, true]);
  assert.equal(set({ ...first, base_version: 1 }).version, merged.version, "saving unchanged words cannot undo another edit");
  const final = set({ ...mine, statement: "仅显示基础版价格" });
  assert.equal(final.statement, "仅显示基础版价格");
  assert.deepEqual(final.history.flatMap(row => row.type === "requirement" ? [row.statement] : []),
    [first.statement, elsewhere.statement, merged.statement, final.statement]);
  assert.deepEqual([final.expected, final.part, final.requires_person], [elsewhere.expected, elsewhere.part, true]);
});

test("editing what was read cannot reintroduce a withdrawn item or claim a non-existent baseline", t => {
  const { service, readOne } = rig(t);
  const [first, second] = [SIX[0]!, SIX[1]!];
  const initial = service.set(me(), { subject: SUBJECT, requirements: [first, second] });
  const mine = { ...first, base_version: 1, statement: "三档并排，不裁剪价格" };
  const update = (base_version: number) => service.set(me(), { subject: SUBJECT, merge: true, requirements: [{ ...second, statement: "按钮放在右边" }, { ...mine, base_version }] });
  assert.throws(() => update(2), code("acceptance.invalid"));
  assert.deepEqual(readOne(me(), SUBJECT).requirements, initial.requirements);
  service.set(me(), { subject: SUBJECT, requirements: [second] });
  assert.throws(() => update(1), code("acceptance.selection_changed", "workbench.acceptance.error.edit-withdrawn"));
  assert.deepEqual(readOne(me(), SUBJECT).requirements.map(one => [one.id, one.statement]), [[second.id, second.statement]]);
});

test("reviewing a requirement shows the expected result, and withdrawing it leaves a way to copy the draft", t => {
  const { service } = rig(t);
  const expected = "299 < 300 & 99 > 90";
  const first = { ...SIX[0]!, expected };
  const before = service.set(me(), { subject: SUBJECT, requirements: [first, SIX[1]!] });
  const after = service.set(me(), { subject: SUBJECT, requirements: [SIX[1]!] });
  const editing = { returning: null, editing: first.id, adding: false, attaching: null, busy: false, error: "" };
  installHostUiText();
  for (const locale of ["zh", "en", "ja"] as const) runWithLocale(locale, () => {
    const shown = renderRequirementColumn(before, editing);
    assert.ok(shown.includes("299 &lt; 300 &amp; 99 &gt; 90"));
    assert.ok(shown.includes(readWorkbenchText("workbench.acceptance.expected", locale)));
    const removed = renderRequirementColumn(after, editing);
    assert.ok(removed.includes("data-acceptance-unsubmitted") && !removed.includes("data-acceptance-text-send"));
  });
});
