import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { artifactSubjectId } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";

// 91-4 CUI-11: two same-named reviews attached to one Coding round. The round gives each an address that names that text and no other, the answer's
// links to those lines are kept as the model wrote them, and the original is read again through the round, with today's access, when opened.
const prefix = "/api/plugins/" + CODING_PLUGIN_ID;
const NOV = "# 上线复盘（11 月）\n\n- 实际：推迟到 11 月 21 日（周五）上线。\n- 原因：支付回归测试未通过。\n";
const DEC = "# 上线复盘（12 月）\n\n- 实际：按期上线，没有延期。\n";
const pick = (workspaceId: string, path: string, text: string) => ({ ref: { subject: { kind: "workspace_file", id: `${workspaceId}:${path}` },
  pin: { mode: "current", read_revision: createHash("sha256").update(text).digest("hex") } }, title: "上线复盘.md" });
type Cited = { material_id: string; cite?: { anchor: string; lines: number } };
/** The materials the Host addressed for the round's answer, as its frozen record keeps them. */
const cited = (materials: readonly Cited[]) => materials.filter((item): item is Cited & { cite: NonNullable<Cited["cite"]> } => item.cite !== undefined);
/** The address each material's header gives the model, in the order the materials travel. */
const firstLines = (request: unknown) => [...JSON.stringify(request).matchAll(/\\+"first_line\\+":\\+"(#ref-[0-9a-f]+-\d+-L1)\\+",\\+"lines\\+":(\d+)/g)].map(([, line, lines]) => ({ line: line!, lines: Number(lines) }));

test("CUI-11: each attached text gets its line address, and the answer's citations read the original back with current access", { timeout: 90_000 }, async t => {
  let answer = "好";
  const host = await codingProductHost(t, () => cogniaModelResponse(answer));
  const { project, workspaceId, directory, call, ended, requests } = host, rounds = () => requests.filter(request => "tools" in request);
  for (const [path, text] of [["复盘/2026-11/上线复盘.md", NOV], ["复盘/2026-12/上线复盘.md", DEC]] as const) {
    await mkdir(dirname(join(directory, path)), { recursive: true }); await writeFile(join(directory, path), text);
  }
  const session = await call<{ session: { session_id: string } }>(project.project_id, prefix + "/sessions", {});
  const id = session.body.session.session_id, sessionPath = `${prefix}/sessions/${id}`;
  const materials = [pick(workspaceId, "复盘/2026-11/上线复盘.md", NOV), pick(workspaceId, "复盘/2026-12/上线复盘.md", DEC)];
  const start = (task: string) => call<{ run: { ref: AgentRunRef } }>(project.project_id, sessionPath + "/runs",
    { task, intent: "discuss", workspace_id: workspaceId, provider_id: "fixture", model_id: "fixture-model", materials });

  const first = await start("哪次延期了？");
  assert.equal(first.status, 200, JSON.stringify(first.body)); await ended(first.body.run.ref);
  const sent = firstLines(rounds().at(-1));
  assert.equal(sent.length, 2, "both attached texts carry an address");
  assert.deepEqual(sent.map(item => item.lines), [NOV.split("\n").length, DEC.split("\n").length], "lines are counted as the text has them, the last empty one included");
  assert.equal(new Set(sent.map(item => item.line.replace(/-\d+-L1$/, ""))).size, 1, "one send, one prefix");
  const [nov, dec] = sent.map(item => item.line.replace(/-L1$/, ""));

  // The answer is shown as the model wrote it: links stay in the turn's text, and the round's frozen materials keep which one each address names.
  answer = `11 月那次[推迟到周五](${nov}-L3)，原因是[支付回归未通过](${nov}-L4)；12 月[按期上线](${dec}-L3)。`;
  const second = await start("哪次延期了？为什么？");
  assert.equal(second.status, 200, JSON.stringify(second.body)); await ended(second.body.run.ref);
  // The same two files, unchanged: the same words with the same addresses, said once and standing where the first round had them.
  const again = firstLines(rounds().at(-1)).map(item => item.line);
  assert.deepEqual(again, sent.map(item => item.line), "the same texts keep their addresses and are not said again");
  const read = await call<{ runs: Array<{ ref: AgentRunRef; turns: Array<{ kind: string; text: string }>; frozen: { text_materials: Cited[] } }> }>(project.project_id, sessionPath + "/runs");
  const run = read.body.runs.find(item => item.ref.run_id === second.body.run.ref.run_id)!;
  assert.equal(run.turns.find(turn => turn.kind === "assistant")?.text, answer);
  const citations = cited(run.frozen.text_materials);
  assert.deepEqual(citations.map(item => item.cite.anchor + "-L1"), again);
  assert.notEqual(citations[0]!.material_id, citations[1]!.material_id, "two same-named files stay two sources");

  const source = (material: string, run_id = second.body.run.ref.run_id, path = sessionPath) =>
    call<{ title?: string; text?: string; problem?: string; error?: string; text_key?: string }>(project.project_id, `${path}/runs/${run_id}/sources?material=${encodeURIComponent(material)}`);
  assert.deepEqual((await source(citations[0]!.material_id)).body, { title: "上线复盘.md", text: NOV, truncated: false });

  // Only a material the round addressed is read, and only through the session that owns the round.
  const uncited = await source("workspace_file:" + workspaceId + ":复盘/2026-11/上线复盘.md@" + "0".repeat(64));
  assert.equal(uncited.status, 400, JSON.stringify(uncited.body));
  const other = await call<{ session: { session_id: string } }>(project.project_id, prefix + "/sessions", {});
  const foreign = await source(citations[0]!.material_id, second.body.run.ref.run_id, `${prefix}/sessions/${other.body.session.session_id}`);
  assert.notEqual(foreign.status, 200, "another session cannot read this round's sources");
  assert.equal("text" in foreign.body, false);

  // A changed original says so instead of showing other lines under the answer's numbers; a removed one says why.
  await writeFile(join(directory, "复盘/2026-11/上线复盘.md"), NOV.replace("周五", "周六"));
  const changed = await source(citations[0]!.material_id);
  assert.equal(changed.status, 200); assert.equal(changed.body.text, undefined); assert.ok(changed.body.problem);
  await rm(join(directory, "复盘/2026-12/上线复盘.md"));
  const gone = await source(citations[1]!.material_id);
  assert.equal(gone.status, 200); assert.equal(gone.body.text, undefined); assert.ok(gone.body.problem);
  assert.notEqual(gone.body.problem, changed.body.problem, "a removed original and a changed one are told apart");
});

test("CUI-11: a cited piece of project knowledge kept from agents after the round shows why, never its text", { timeout: 90_000 }, async t => {
  const text = "# 上线复盘\n\n- 计划周四上线，现已改到周五。\n- 原因：支付回归未通过。";
  const host = await codingProductHost(t, request => cogniaModelResponse(firstLines(request).length ? `[改到周五](${firstLines(request)[0]!.line.replace(/-L1$/, "-L3")})` : "好"));
  const { project, workspaceId, call, ended } = host;
  const admitted = await call<{ item: { item_id: string } }>(project.project_id, "/api/platform/shelf/items", { filename: "上线复盘.md", bytes_base64: Buffer.from(text).toString("base64") });
  const path = `/api/platform/shelf/items/${admitted.body.item.item_id}/project-material`;
  const preview = await call<{ fingerprint: string }>(project.project_id, path);
  const pinned = await call<{ reference: { version_uuid: string } }>(project.project_id, path, { expected_fingerprint: preview.body.fingerprint });
  assert.equal(pinned.status, 200, JSON.stringify(pinned.body));
  const subject = { kind: "artifact", id: artifactSubjectId(pinned.body.reference) };
  const session = await call<{ session: { session_id: string } }>(project.project_id, prefix + "/sessions", {});
  const sessionPath = `${prefix}/sessions/${session.body.session.session_id}`;
  const started = await call<{ run: { ref: AgentRunRef } }>(project.project_id, sessionPath + "/runs", { task: "最终哪天上线？", intent: "discuss", workspace_id: workspaceId,
    provider_id: "fixture", model_id: "fixture-model", materials: [{ ref: { subject, pin: { mode: "fixed", version: pinned.body.reference } }, title: "上线复盘.md" }] });
  assert.equal(started.status, 200, JSON.stringify(started.body)); await ended(started.body.run.ref);
  const runs = await call<{ runs: Array<{ ref: AgentRunRef; frozen: { text_materials: Cited[] } }> }>(project.project_id, sessionPath + "/runs");
  const material = cited(runs.body.runs.at(-1)!.frozen.text_materials)[0]!.material_id;
  const source = () => call<{ text?: string; problem?: string }>(project.project_id, `${sessionPath}/runs/${started.body.run.ref.run_id}/sources?material=${encodeURIComponent(material)}`);
  assert.equal((await source()).body.text, text);
  assert.equal((await call(project.project_id, "/api/knowledge/exclude", { subject, excluded: true })).status, 200);
  const kept = await source();
  assert.equal(kept.status, 200, JSON.stringify(kept.body));
  assert.equal(kept.body.text, undefined); assert.ok(kept.body.problem);
  assert.equal(JSON.stringify(kept.body).includes("支付回归"), false, "no excerpt outlives the access");
});

test("CUI-11: a cited pick is read again the way the Host read it: a folder listing through the materials service; lines gone from a changed file say it changed", async () => {
  const { readCitedSource } = await import("../plugins/native/coding/dist/materials.js");
  const { ActionError } = await import("@molis-ai/molis-work-contracts/platform/actions");
  const calls: string[] = [];
  let answer: (capability: string) => unknown = () => ({ state: "ok", text: "2026-11/\n2026-12/", truncated: true });
  const context = { services: { actions: { invoke: async (action: { capability_id: string }) => { calls.push(action.capability_id); return answer(action.capability_id); } } } };
  const folder = { subject: { kind: "workspace_folder", id: "ws:复盘" }, pin: { mode: "current", read_revision: "sha-listing" } };
  assert.deepEqual(await readCitedSource(context as never, folder as never, "sha-listing"), { text: "2026-11/\n2026-12/", truncated: true }, "a listing the workspace read stopped short says so");
  assert.deepEqual(calls, ["materials.read"]);
  const lines = { subject: { kind: "workspace_file", id: "ws:a.ts" }, pin: { mode: "current", read_revision: "sha-a" }, range: { line: 3, length: 2 } };
  answer = () => ({ state: "changed" });
  const changed = await readCitedSource(context as never, lines as never, "sha-a");
  answer = () => { throw new ActionError("actions.subject_changed", "Lines left the file", { text_key: "", kind: "conflict" }); };
  const gone = await readCitedSource(context as never, lines as never, "sha-a");
  assert.ok("problem" in changed && changed.problem);
  assert.deepEqual(gone, changed, "lines no longer in the changed file are that file changed, not a refusal");
});
