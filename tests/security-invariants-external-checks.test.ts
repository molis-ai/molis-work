import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { boardWait, externalChecks, openStep, pause, toolTitled, until } from "./fixtures/external-checks.js";

/**
 * S-27 (docs/system/SECURITY-INVARIANTS.md): a step's wait on something outside only looks. A query is one the round may
 * call now, read-only, and no judgment; each look checks the round again through the action service and its own check;
 * a write, a judgment, an action the round was not given, or authority taken back is refused, and nothing goes on.
 */

// The action tool by the name the model was offered and calls; the Host maps it back with its own naming (prologue-action-tools.ts).
const statusParams = (tool: string) => ({ tool, input: { job: "j-1" }, status: { path: ["state"], satisfied: ["done"], pending: ["running"] } });

test("S-27 PA-16 a wait may not rest on a write, a judgment, an action the round was not given, an unknown checker or a path outside", { timeout: 60_000 }, async t => {
  let roundTurn = 0;
  const f = await externalChecks(t, (_turn, _messages, tools) => {
    // The builder has tools in every turn. A tool-free compaction request has its own reply.
    if (!tools.length) return { text: JSON.stringify({ selections: [] }) };
    const waitFor = (title: string) => {
      const name = toolTitled(tools, title);
      assert.ok(tools.some(tool => tool.name === name), `${title} is offered`);
      return boardWait("molis.action-query@1", statusParams(name));
    };
    return [
      openStep(),
      boardWait("molis.shell@1", { command: "ls" }),
      boardWait("molis.file-present@1", { path: "../outside.txt" }),
      waitFor("Cancel job"),
      waitFor("Judge job"),
      { text: "没有可以等的。" },
      openStep("again"),
      boardWait("molis.action-query@1", statusParams("molis-action-not-in-this-round")),
    ][roundTurn++] ?? { text: "没有可以等的。" };
  });
  const completedActivity = async (ref: AgentRunRef) => {
    const run = await f.adapter.read(ref);
    assert.equal(run.phase, "completed");
    assert.equal(await f.wait(), undefined, "no wait was registered");
    return run.activity.filter(({ name }) => name === "board-open" || name === "board-wait")
      .map(({ name, state, error_code }) => [name, state, error_code]);
  };

  const first = await f.start("等作业 j-1", { action_tools: [f.refs.cancel, f.refs.judge] });
  assert.equal(roundTurn, 6, "the first round answers after its four refusals");
  assert.deepEqual(await completedActivity(first.ref), [
    ["board-open", "completed", undefined],
    ["board-wait", "failed", "WAIT_CHECKER_UNKNOWN"],
    ["board-wait", "failed", "WAIT_CONDITION_INVALID"],
    ["board-wait", "failed", "EFFECT_NOT_AUTHORIZED"],
    ["board-wait", "failed", "EFFECT_NOT_AUTHORIZED"],
  ]);

  const second = await f.start("再等作业 j-1", { action_tools: [f.refs.cancel, f.refs.judge] });
  assert.equal(roundTurn, 9, "the second round opens its own step and answers after the remaining refusal");
  assert.deepEqual(await completedActivity(second.ref), [
    ["board-open", "completed", undefined],
    ["board-wait", "failed", "EFFECT_NOT_AUTHORIZED"],
  ]);
  assert.deepEqual([f.calls.status, f.calls.cancel, f.calls.judge], [0, 0, 0], "registering called no action");
});

// Coordinator 2026-10-16: a checker looks again and again, so a query that asks a model would spend on every look.
// specs/prologue-adoption §6.0o: the Host names a followed job's query by its exact reference, in a form a round's tool table never has.
test("S-27 JOB-01 a round's wait may not name the query of a job a work follows", { timeout: 60_000 }, async t => {
  const tool = `molis-job-query:${JSON.stringify(["fixture.jobs", "fixture.jobs.status", 1])}`;
  const f = await externalChecks(t, turn => turn === 1 ? openStep() : turn === 2 ? boardWait("molis.action-query@1", statusParams(tool)) : { text: "没有可以等的。" });
  await f.start("等作业 j-1", { action_tools: [f.refs.status] });
  assert.equal(f.requests.length, 3);
  assert.match(f.requests[2]!, /EFFECT_NOT_AUTHORIZED.*not an action tool offered to this run/s, "the Host's name for a job query is not a tool of the round");
  assert.equal(await f.wait(), undefined, "no wait was registered");
  assert.equal(f.calls.status, 0, "registering called nothing");
  assert.equal(f.prompts.uses("system:agent-host/tool.wait.unknown-tool").length, 1);
  assert.deepEqual(f.prompts.uses("system:agent-host/tool.wait.model-query"), []);
});

test("S-27 JOB-02 a Host wait on a job a work follows is checked against the work's authority at every look: taken back, nothing is asked and the job is no longer followed", { timeout: 60_000 }, async t => {
  const f = await externalChecks(t, () => ({ text: "好的。" }));
  const works = f.adapter.collaboration!.boards!;
  const { taskboard_id } = await works.open({ session_id: f.session.session_id, title: "Work" });
  await works.follow({ taskboard_id, key: "k1", job_id: "j-1", title: "Jobs · Start", deadline_ms: 3_600_000, every: { first_ms: 1000, max_ms: 1000 },
    query: { action: f.refs.status, input: { job: "j-1" }, path: ["state"], done: ["done"], failed: ["failed"] } });
  const job = async () => (await works.read(taskboard_id)).find(node => node.node_id === "job.k1");
  await until("the first look", () => f.calls.status === 1);
  assert.equal(f.calls.status, 1);
  f.switches.actionsGranted = false;
  f.switches.state = "done";
  await until("the next look is refused", async () => (await job())?.state === "needs-reconciliation");
  assert.deepEqual([(await job())?.job?.ended, f.calls.status], ["unchecked", 1], "the refused look called nothing, and the job is no longer followed");
  await pause(2_500);
  assert.equal(f.calls.status, 1, "no look after the refusal");
  assert.equal(f.requests.length, 0, "and no model call");
});

test("S-27 PA-16 a wait may not rest on a read-only query that asks a model (model:invoke), even one the round holds", { timeout: 60_000 }, async t => {
  const f = await externalChecks(t, (turn, _messages, tools) => turn === 1 ? openStep() : turn === 2 ? boardWait("molis.action-query@1", statusParams(toolTitled(tools, "Summarize job"))) : { text: "没有可以等的。" });
  await f.start("等作业 j-1 的总结", { action_tools: [f.refs.summary] });
  assert.equal(f.requests.length, 3);
  assert.match(f.requests[2]!, /EFFECT_NOT_AUTHORIZED.*queries that invoke a model/s, "a query that declares model:invoke is refused");
  assert.match(f.requests[2]!, /Nothing was run\./);
  assert.equal(f.prompts.uses("system:agent-host/tool.wait.model-query").length, 1);
  assert.deepEqual(f.prompts.uses("system:agent-host/tool.wait.unknown-tool"), []);
  assert.equal(await f.wait(), undefined, "no wait was registered");
  assert.equal(f.calls.summary, 0, "registering called nothing");
});

test("S-27 PA-16 a failure marker that leads outside the directory through a link is refused, like the path and its marker", { timeout: 60_000 }, async t => {
  const f = await externalChecks(t, turn => turn === 1 ? openStep() : turn === 2 ? boardWait("molis.file-present@1", { path: "out/result.json", failed_marker: "out/failed" }) : { text: "在等。" });
  const outside = await mkdtemp(join(tmpdir(), "molis-outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await f.start("等 out/result.json");
  await writeFile(join(outside, "failed"), "exit 1");
  await mkdir(join(f.root, "out"), { recursive: true });
  await symlink(join(outside, "failed"), join(f.root, "out/failed"));
  const last = async () => (await f.wait())?.conditions[0]?.last;
  await until("the look is refused", async () => (await last())?.checker_error !== undefined);
  assert.equal((await last())!.checker_error, "agent.collaboration_check_refused");
  assert.equal((await last())!.status, "unknown", "not read as the step's failure");
  assert.notEqual((await f.continuation())?.state, "eligible", "nothing goes on");
});

for (const taken of ["actions-revoked", "plugin-stopped", "directory-revoked", "host-restarted"] as const)
  test(`S-27 PA-19 every look checks the round again: ${taken} stops the looking and nothing goes on`, { timeout: 60_000 }, async t => {
    const file = taken === "directory-revoked";
    const f = await externalChecks(t, (turn, _messages, tools) => turn === 1 ? openStep() : turn === 2
      ? file ? boardWait("molis.file-present@1", { path: "out/result.json" }) : boardWait("molis.action-query@1", statusParams(toolTitled(tools, "Job status")))
      : { text: "在等。" });
    await f.start("等作业 j-1", file ? {} : { action_tools: [f.refs.status] });
    const checks = f.calls.roundChecks;
    await until("the first look", async () => /回答 running|还没有 out/.test((await f.wait())?.conditions[0]?.last.note ?? ""));
    assert.ok(f.calls.roundChecks > checks, "the look asked the round's own check again");
    if (!file) assert.equal(f.calls.status, 1);
    let adapter = f.adapter;
    if (taken === "actions-revoked") f.switches.actionsGranted = false;
    if (taken === "plugin-stopped") f.switches.pluginActive = false;
    if (taken === "directory-revoked") f.switches.directoryAuthorized = false;
    if (taken === "host-restarted") { await f.adapter.close(); adapter = await f.reopen(); t.after(() => adapter.close()); }
    f.switches.state = "done";
    const seen = async () => (await adapter.collaboration!.read("p"))[0]?.wait?.conditions[0]?.last;
    await until("the next look is refused", async () => (await seen())?.checker_error !== undefined && (await seen())?.status === "unknown");
    const code = (await seen())!.checker_error;
    assert.equal(code, taken === "actions-revoked" || taken === "plugin-stopped" ? "actions.forbidden" : "agent.collaboration_check_refused");
    assert.equal(f.calls.status, file ? 0 : 1, "the refused look called nothing");
    const checked = f.calls.roundChecks;
    await pause(4_500);
    assert.deepEqual([f.calls.status, f.calls.roundChecks], [file ? 0 : 1, checked], "no look after the refusal");
    assert.notEqual((await adapter.collaboration!.read("p"))[0]?.continuation?.state, "eligible", "nothing goes on");
    assert.equal(f.requests.length, 3, "and no model call");
  });
