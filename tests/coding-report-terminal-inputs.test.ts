import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { isTerminalAgentPhase, type AgentRunRef, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentSteerReceipt } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { codingToolResponse } from "./fixtures/coding-sdk-runtime.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { untilSetup } from "./fixtures/connector-assistant-model.js";
import { pageText } from "./fixtures/page-text.js";

type Saved = { report: { run_id: string; body_markdown: string }; reference: { version_uuid: string } };
type Expected = { id: string; text: string; state: "read" | "unread" | "withdrawn"; about?: string };

function checkReport(body: string, inputs: Expected[]) {
  const say = pageText("zh", "coding");
  const section = body.split("\n## ").find(part => part.startsWith(say("coding.report.doc.inputs-heading") + "\n"));
  assert.ok(section, "the fixed report has a supplement section");
  assert.ok(!section.includes(say("common.input-receipts.fact.received")));
  assert.ok(!section.includes(say("common.input-receipts.fact.applied")));
  const entries = section.trim().split("\n\n").slice(2);
  assert.equal(entries.length, inputs.length);
  for (const [i, input] of inputs.entries()) {
    const lines = entries[i]!.split("\n");
    const fact = say("common.input-receipts.fact." + input.state);
    assert.equal(lines[0], say("coding.report.doc.inputs-entry", { index: i + 1, fact }));
    assert.ok(lines.includes(input.text), "the fact accompanies the person's own words");
  }
  if (inputs[1]?.about) {
    const name = (index: number) => say("coding.report.doc.inputs-name", { index });
    assert.ok(entries[0]!.includes(say("coding.report.doc.inputs-corrected-by", { names: listArg([name(2)]) })));
    assert.ok(entries[1]!.includes(say("coding.report.doc.inputs-correction", { about: name(1) })));
  }
}

// QA-011 / RCPT-341. Hold the provider across the tool boundary so a sent request and a kept answer are distinguishable.
for (const scenario of ["withdraw", "correct", "stop"] as const) test(`Coding saves terminal supplement receipts after ${scenario}`, { timeout: 90_000 }, async t => {
  const first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>();
  t.after(() => { first.resolve(); second.resolve(); });
  const host = await codingProductHost(t, async (_request, turn) => {
    if (turn === 1) { await first.promise; return codingToolResponse("read", { path: "notes.md" }); }
    if (turn === 2) await second.promise;
    return cogniaModelResponse("已核对。");
  }, { memoryExtractAside: true });
  await writeFile(join(host.directory, "notes.md"), "本轮工作区记录");
  const project = host.project.project_id, sessions = "/api/plugins/" + CODING_PLUGIN_ID + "/sessions";
  const { session } = await host.web.post<{ session: { session_id: string } }>("/projects/" + project + sessions, { title: "核对记录" });
  const path = sessions + "/" + session.session_id, route = "/projects/" + project + path;
  const { run: { ref } } = await host.web.post<{ run: { ref: AgentRunRef } }>(route + "/runs", {
    task: "请读 notes.md", intent: "discuss", workspace_id: host.workspaceId, provider_id: "fixture", model_id: "fixture-model",
  });
  const reportPath = path + "/runs/" + ref.run_id + "/report";
  const control = <R>(body: object) => host.web.post<R>(route + "/control", { run_id: ref.run_id, ...body });
  async function readRun() {
    const { runs } = await host.web.get<{ runs: AgentRunView[] }>(route);
    return runs.find(run => run.ref.run_id === ref.run_id);
  }
  const waitFor = (id: string, state: "received" | "applied") => untilSetup(async () =>
    (await readRun())?.turns.find(turn => turn.steer?.id === id && turn.steer.state === state), "live supplement " + state);
  async function send(text: string, about?: string) {
    const id = randomUUID();
    const { receipt } = await control<{ receipt: AgentSteerReceipt }>({
      kind: "steer", text, key: "send." + id, ...(about ? { about } : { mode: "next-boundary" }),
      original_input: { input_id: id, text, use: "supplement" },
    });
    assert.equal(receipt.delivered, "run");
    await waitFor(receipt.input_id, "received");
    return { id: receipt.input_id, text };
  }

  await untilSetup(async () => host.requests[0], "the first provider call is in flight");
  const original = await send("单独核对橙色标记。");
  const terminal = { withdraw: "withdrawn", correct: "read", stop: "unread" } as const;
  const expected: Expected[] = [{ ...original, state: terminal[scenario] }];
  if (scenario === "withdraw") {
    const { withdrawn } = await control<{ withdrawn: { input_id: string; from: string } }>({ kind: "withdraw", input_id: original.id });
    assert.deepEqual(withdrawn, { input_id: original.id, from: "run" });
  } else if (scenario === "correct") {
    const correction = await send("改为核对紫色标记。", original.id);
    expected.push({ ...correction, state: "read", about: original.id });
  }
  first.resolve();
  await untilSetup(async () => host.requests[1], "the tool result reached the provider");
  if (scenario === "stop") {
    await waitFor(original.id, "applied");
    const pending = await send("另列绿色标记。");
    expected.push({ ...pending, state: "unread" });
    const early = await host.call<{ text_key: string }>(project, reportPath, {}, "zh");
    assert.equal(early.status, 400, JSON.stringify(early.body));
    assert.equal(early.body.text_key, "coding.server.report-not-ready");
    const { accepted } = await control<{ accepted: boolean }>({ kind: "stop" });
    assert.equal(accepted, true);
  } else second.resolve();
  const ended = await untilSetup(async () => {
    const run = await readRun();
    return run && isTerminalAgentPhase(run.phase) ? run : undefined;
  }, "the public Coding session shows the terminal round");
  second.resolve();
  assert.equal(ended.phase, scenario === "stop" ? "stopped" : "completed", ended.stop_reason);
  assert.deepEqual(ended.turns.flatMap(({ steer, text }) => steer ? [{
    id: steer.id, text: steer.original?.text ?? text, state: steer.state, ...(steer.about ? { about: steer.about } : {}),
  }] : []), expected);
  const messages = JSON.stringify(host.requests.map(request => request.messages));
  assert.equal(messages.includes(original.text), scenario !== "withdraw");
  if (scenario === "correct") assert.ok(messages.includes(expected[1]!.text));
  if (scenario === "stop") assert.ok(!messages.includes(expected[1]!.text));

  const saved = await host.call<Saved>(project, reportPath, {}, "zh");
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const { reference, report } = saved.body;
  assert.equal(report.run_id, ref.run_id);
  assert.ok(reference.version_uuid);
  const reopened = await host.call<Saved>(project, reportPath + "?fixed=1&version_uuid=" + reference.version_uuid, undefined, "zh");
  assert.equal(reopened.status, 200, JSON.stringify(reopened.body));
  assert.deepEqual(reopened.body.reference, reference);
  assert.equal(reopened.body.report.body_markdown, report.body_markdown);
  checkReport(reopened.body.report.body_markdown, expected);
});
