import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { artifactSubjectId, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentQueuedInput, AgentSteerReceipt } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { compactionAnswer } from "./fixtures/compaction.js";
import { toolField, untilSetup } from "./fixtures/connector-assistant-model.js";
import { codingToolResponse } from "./fixtures/coding-sdk-runtime.js";

const prefix = "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8";
type Host = Awaited<ReturnType<typeof codingProductHost>>;
const namedTool = (request: CodingProviderRequest, name: string) => request.tools?.find(tool => tool.name === name)?.name;
/** The model reading one piece of project knowledge through the round's gateway. */
const readKnowledge = (subject: unknown) => codingToolResponse("read-capability", { capability_id: "knowledge.read", provider_id: "system.knowledge", input: { subject } });
async function material(f: Host, text: string) {
  const admitted = await f.call<{ item: { item_id: string } }>(f.project.project_id, "/api/platform/shelf/items", { filename: "selected.md", bytes_base64: Buffer.from(text).toString("base64") });
  assert.equal(admitted.status, 200, JSON.stringify(admitted.body));
  const path = `/api/platform/shelf/items/${admitted.body.item.item_id}/project-material`;
  const preview = await f.call<{ fingerprint: string }>(f.project.project_id, path);
  const pinned = await f.call<{ reference: ArtifactReference }>(f.project.project_id, path, { expected_fingerprint: preview.body.fingerprint });
  assert.equal(pinned.status, 200, JSON.stringify(pinned.body));
  return { ref: { subject: { kind: "artifact", id: artifactSubjectId(pinned.body.reference) }, pin: { mode: "fixed", version: pinned.body.reference } }, title: "材".repeat(1_200) };
}

// A named session unless a case passes `null`: these cases count the model requests, so the untitled-session naming a started round sets
// off in the background (decision 91) must not add one of its own. An untitled session is kept where the case proves a refused round
// changes nothing about it, its title included.
async function session(f: Host, title: string | null = "核对所选材料") {
  const created = await f.call<{ session: { session_id: string } }>(f.project.project_id, prefix + "/sessions", title === null ? {} : { title });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const path = `${prefix}/sessions/${created.body.session.session_id}`;
  const start = async (extra: Record<string, unknown> = {}) => {
    const result = await f.call<{ run: { ref: AgentRunRef } }>(f.project.project_id, path + "/runs", {
      task: "核对所选材料", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", ...extra,
    });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body.run.ref;
  };
  return { path, start, view: () => f.call<{ session: { queued_inputs: AgentQueuedInput[]; runtime_session_id: string | null; state: string; queued: { wait_id: string; note?: string } | null }; runs: AgentRunView[] }>(f.project.project_id, path) };
}

for (const mode of ["next-boundary", "interrupt"] as const) test(`QEA-43: ${mode} reads the selected material before delivering one supplement to a real active Run`, { timeout: 60_000 }, async t => {
  const release = Promise.withResolvers<void>(); t.after(() => release.resolve());
  let picked: Awaited<ReturnType<typeof material>>, read = false;
  const f = await codingProductHost(t, async (request, turn) => {
    if (turn === 1) { await release.promise; return codingToolResponse("read", { path: "notes.md" }); }
    if (!read && namedTool(request, "read-capability")) { read = true; return readKnowledge(picked.ref.subject); }
    return cogniaModelResponse("已采用所选材料。");
  }, { memoryExtractAside: true });
  await writeFile(join(f.directory, "notes.md"), "这一轮读取的工作区文件");
  const body = `实际 ${mode} 材料正文`;
  picked = await material(f, body);
  const s = await session(f), run = await s.start();
  await untilSetup(async () => f.requests.length ? true : undefined, "the original model call is in flight");
  const text = "  本人补充原句，不是材料的作者。  ", id = randomUUID();
  const sent = await f.call<{ receipt: AgentSteerReceipt }>(f.project.project_id, s.path + "/control", { kind: "steer", run_id: run.run_id, text, mode, key: `send.${id}`, materials: [picked], original_input: { input_id: id, text, use: "supplement" } });
  assert.equal(sent.status, 200, JSON.stringify(sent.body)); assert.equal(sent.body.receipt.delivered, "run");
  release.resolve(); const ended = await f.ended(run); assert.equal(ended.phase, "completed", ended.stop_reason);
  const supplements = ended.turns.filter(turn => turn.steer?.key === `send.${id}`);
  assert.equal(supplements.length, 1);
  assert.equal(supplements[0]!.steer!.source, "host");
  assert.deepEqual(supplements[0]!.steer!.original, { text, source: "person" });
  assert.equal(supplements[0]!.text, text, "the record holds the person's words; the pointer to the material is the model's (134-2)");
  assert.ok(JSON.stringify(f.requests[1]!.messages).includes(picked.ref.subject.id) && !JSON.stringify(f.requests[1]!.messages).includes(body), "the model gets the pointer first, and the body only through its tool");
  assert.ok(JSON.stringify(f.requests.slice(1)).includes(body), "the material reached an actual subsequent SDK model request through its tool");
  await f.restart();
  const saved = (await s.view()).body.runs.find(item => item.ref.run_id === run.run_id);
  assert.equal(saved?.phase, "completed");
  assert.deepEqual(saved.turns.filter(turn => turn.steer?.key === `send.${id}`).map(turn => turn.steer!.id), [sent.body.receipt.input_id]);
});

test("QEA-42 QEA-43: a selected fixed material with a long title reaches a real first Run and an after-run supplement with one personal original", { timeout: 60_000 }, async t => {
  let picked: Awaited<ReturnType<typeof material>>, read = false;
  const f = await codingProductHost(t, request => {
    const snapshot = compactionAnswer(request as never);
    if (snapshot !== undefined) return cogniaModelResponse(snapshot);
    if (!read && namedTool(request, "read-capability") && JSON.stringify(request.messages).includes("本人补充：请带上来源")) {
      read = true;
      return readKnowledge(picked.ref.subject);
    }
    return cogniaModelResponse("已核对。");
  }, { memoryExtractAside: true });
  picked = await material(f, "共享来源的固定正文：青松与白鹭。");
  const s = await session(f);
  const first = await f.ended(await s.start({ materials: [picked] }));
  assert.equal(first.phase, "completed", first.stop_reason);
  assert.ok(first.frozen.text_materials.some(item => item.source_version_uuid === picked.ref.subject.id));
  assert.ok(JSON.stringify(f.requests).includes("青松与白鹭"));
  const raw = "  本人补充：请带上来源。\r\n保留这段原话。  ", inputId = randomUUID();
  const send = { kind: "steer", run_id: first.ref.run_id, text: raw, key: `send.${inputId}`, mode: "after-run", materials: [picked], original_input: { input_id: inputId, text: raw, use: "supplement" } };
  const accepted = await f.call<{ receipt: AgentSteerReceipt }>(f.project.project_id, s.path + "/control", send);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  const adapter = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue"), ref = { session_id: first.ref.session_id, input_id: accepted.body.receipt.input_id };
  const queued = await adapter.inputs!.read!(ref);
  assert.ok(queued?.state === "queued");
  assert.equal(queued.input.source, "host");
  assert.deepEqual(queued.input.original, { text: raw, source: "person" });
  assert.equal(queued.input.text, raw, "what waits is shown in the person's words, without the material's pointer");
  const repeated = await f.call<{ receipt: AgentSteerReceipt }>(f.project.project_id, s.path + "/control", send);
  assert.equal(repeated.status, 200, JSON.stringify(repeated.body));
  assert.equal(repeated.body.receipt.replayed, true);
  assert.equal(repeated.body.receipt.input_id, ref.input_id);
  const other = await material(f, "不可替换原件的第二份材料。");
  assert.notEqual(other.ref.subject.id, picked.ref.subject.id);
  const changed = await f.call<{ code: string }>(f.project.project_id, s.path + "/control", { ...send, materials: [other] });
  assert.equal(changed.status, 400, JSON.stringify(changed.body));
  assert.equal(changed.body.code, "agent.input_key_reused", "the runtime's own code stays inside the Host (C-02)");
  assert.deepEqual(await adapter.inputs!.read!(ref), queued, "the refused replacement cannot alter the original receipt or material");
  const remaining = (await s.view()).body.session.queued_inputs;
  assert.equal(remaining.length, 1);
  assert.deepEqual(remaining[0]!.original, { source: "person", text: raw });
  assert.equal(remaining[0]!.text, queued.input.text);
  const next = await f.ended(await s.start());
  assert.equal(next.phase, "completed", next.stop_reason);
  const delivered = await adapter.inputs!.read!(ref);
  assert.ok(delivered?.state === "run");
  assert.equal(delivered.run.run_id, next.ref.run_id);
  assert.deepEqual(delivered.receipt.original, { text: raw, source: "person" });
  const wire = JSON.stringify(f.requests.at(-1));
  assert.ok(wire.includes("青松与白鹭"));
  assert.equal(wire.split("本人补充：请带上来源").length - 1, 1, "raw original is evidence, not a second model message");
  const visible = (await s.view()).body.runs.at(-1)!.turns.find(turn => turn.steer?.key === send.key)!;
  assert.equal(visible.kind, "user");
  assert.equal(visible.text, raw, "the supplement's actual words reach its receipt");
  const compacted = await f.call(f.project.project_id, s.path + "/compact", {});
  assert.deepEqual([compacted.status, compacted.body], [200, { status: "compacted" }]);
  const current = await f.ended(await s.start({ task: "继续核查" }));
  assert.equal(current.phase, "completed", current.stop_reason);
  // As it was delivered: its own line end included, only the blank at its two ends trimmed (decision 91), however deep in the app's envelope it
  // travels. Read from the round's own request: the background memory request carries the words too, before or after it.
  const sentAgain = JSON.stringify(f.requests.filter(request => namedTool(request, "read-capability")).at(-1)), quoted = (text: string) => JSON.stringify(text).slice(1, -1);
  let depth = raw.trim(), said = 0;
  for (let level = 0; level < 3; level++) { depth = quoted(depth); said += sentAgain.split(depth).length - 1; }
  assert.equal(said, 1, "a compacted conversation keeps a material-backed personal supplement in the person's words, once");
});

test("Decision 91: a selected document keeps its full title when it is too long for inline delivery", { timeout: 60_000 }, async t => {
  const f = await codingProductHost(t, () => cogniaModelResponse("已核对。")), s = await session(f);
  const title = "资料标题，含有  空格。".repeat(200) + "最后一个字";
  const imported = await f.call<ArtifactReference>(f.project.project_id, "/api/artifacts/import", {
    source: "file", filename: "wide-title.md", title, content: "这是材料正文。",
  });
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const reference = { version_uuid: imported.body.version_uuid };
  const picked = { ref: { subject: { kind: "artifact", id: artifactSubjectId(reference) }, pin: { mode: "fixed", version: reference } }, title };
  const completed = await f.ended(await s.start({ materials: [picked] }));
  assert.equal(completed.phase, "completed", completed.stop_reason);
  const kept = completed.frozen.text_materials.find(item => item.source_version_uuid === reference.version_uuid);
  assert.deepEqual([kept?.title, kept?.delivery], [title, "on-demand"]);
});

test("QEA-44: a real overlapping round refuses unreadable materials before queue writes and rereads admitted materials when the wait ends", { timeout: 60_000 }, async t => {
  const release = Promise.withResolvers<void>(); t.after(() => release.resolve());
  const f = await codingProductHost(t, async (_request, turn) => { if (turn === 1) await release.promise; return cogniaModelResponse("完成 src/label.ts 核对。"); }, { memoryExtractAside: true });
  const picked = await material(f, "等待时仍须有读取权限的材料。"), first = await session(f), waiting = await session(f, null);
  const active = await first.start({ task: "核对 src/label.ts 的格式" });
  await untilSetup(async () => f.requests.length ? true : undefined, "first real SDK round is waiting for its provider");
  const task = { task: "再核对 src/label.ts 的说明", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", materials: [picked] };
  const overlaps = await f.call<{ overlaps: Array<{ runtime_session_id: string }> }>(f.project.project_id, waiting.path + "/scope-check", task);
  assert.equal(overlaps.status, 200, JSON.stringify(overlaps.body)); assert.equal(overlaps.body.overlaps.length, 1);
  const send = { ...task, wait_for: overlaps.body.overlaps[0]!.runtime_session_id };
  const adapter = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue");
  const before = await waiting.view(), work = await adapter.projectBoard!.read(f.project.project_id);
  assert.equal(before.body.session.runtime_session_id, null);
  assert.equal((await f.call(f.project.project_id, "/api/knowledge/exclude", { subject: picked.ref.subject, excluded: true })).status, 200);
  const refused = await f.call<{ code: string }>(f.project.project_id, waiting.path + "/runs", send);
  // The Host checks the picks Coding carries into the wait, as Coding, and refuses them the way a start would.
  assert.equal(refused.status, 400, JSON.stringify(refused.body)); assert.equal(refused.body.code, "agent.material_unreadable");
  assert.deepEqual((refused.body as unknown as { details: { failed_materials: Array<{ index: number; failure_kind: string }> } }).details.failed_materials.map(item => [item.index, item.failure_kind]), [[0, "forbidden"]]);
  assert.deepEqual((await waiting.view()).body.session, before.body.session, "no runtime binding, title change, queue or state write on refused send");
  assert.deepEqual((await adapter.projectBoard!.read(f.project.project_id)).items, work.items, "no SDK queue item");
  assert.equal(f.requests.length, 1);
  assert.equal((await f.call(f.project.project_id, "/api/knowledge/exclude", { subject: picked.ref.subject, excluded: false })).status, 200);
  const queued = await f.call(f.project.project_id, waiting.path + "/runs", send);
  assert.equal(queued.status, 200, JSON.stringify(queued.body));
  assert.equal((await waiting.view()).body.session.state, "queued");
  assert.equal((await adapter.projectBoard!.read(f.project.project_id)).items.length, work.items.length + 1);
  // No cached successful read authorizes the later start.
  assert.equal((await f.call(f.project.project_id, "/api/knowledge/exclude", { subject: picked.ref.subject, excluded: true })).status, 200);
  release.resolve(); await f.ended(active);
  const stopped = await untilSetup(async () => { const view = await waiting.view(); return view.body.session.queued?.note ? view.body : undefined; }, "queued round reports its now-unreadable material");
  assert.equal(stopped.runs.length, 0);
  assert.equal(f.requests.length, 1, "revoked queued material starts no model, nor a title for the untitled session it never began");
  assert.ok(stopped.session.queued?.wait_id);
  assert.equal((await f.call(f.project.project_id, waiting.path + "/queued", { action: "cancel", wait_id: stopped.session.queued.wait_id })).status, 200);
});

test("QEA-43: unavailable materials leave no input, and a long personal supplement is saved whole and readable on demand", { timeout: 60_000 }, async t => {
  const tail = "保留  最后一行🟢", offset = 110_000, text = "x".repeat(offset) + tail, id = randomUUID();
  let read = false, again = false;
  const pages: Array<{ text: unknown; next: unknown }> = [];
  const f = await codingProductHost(t, request => {
    const tool = namedTool(request, "read-round-text");
    const snapshot = compactionAnswer(request as never);
    if (snapshot !== undefined) return cogniaModelResponse(snapshot);
    if (again && tool && JSON.stringify(request.messages).includes(`send.${id}`)) {
      again = false;
      return codingToolResponse(tool, { id: `send.${id}`, offset, length: 1536 });
    }
    if (!read && tool && JSON.stringify(request.messages).includes(`send.${id}`)) {
      read = true;
      return codingToolResponse(tool, { id: `send.${id}`, offset: offset - 64, length: 64 });
    }
    if (read && tool && pages.length < 2) {
      const last = request.messages.slice(-1);
      const next = toolField(last, "next");
      pages.push({ text: toolField(last, "text"), next });
      if (typeof next === "number") return codingToolResponse(tool, { id: `send.${id}`, offset: next });
    }
    return cogniaModelResponse("已核对。");
  }, { memoryExtractAside: true });
  const picked = await material(f, "正文已被本人从 Agent 可读范围排除。"), s = await session(f);
  const first = await f.ended(await s.start());
  const calls = f.requests.length, before = (await s.view()).body;
  const excluded = await f.call(f.project.project_id, "/api/knowledge/exclude", { subject: picked.ref.subject, excluded: true });
  assert.equal(excluded.status, 200, JSON.stringify(excluded.body));
  const commands = [
    { text: "读被排除材料", materials: [picked] },
    { text: "读不存在材料", materials: [{ ref: { subject: { kind: "todo.item", id: "missing" }, pin: { mode: "current", read_revision: "missing-revision" } }, title: "不存在" }] },
  ];
  for (const command of commands) {
    const id = randomUUID(), refused = await f.call<{ code: string }>(f.project.project_id, s.path + "/control", { kind: "steer", run_id: first.ref.run_id, key: `send.${id}`, mode: "after-run", ...command,
      original_input: { input_id: id, text: command.text, use: "supplement" } });
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.equal(refused.body.code, "agent.material_unreadable", JSON.stringify(refused.body));
  }
  const after = (await s.view()).body;
  assert.deepEqual(after.session.queued_inputs, before.session.queued_inputs);
  assert.deepEqual(after.runs, before.runs, "no refused supplement or claimed original enters the Run ledger");
  assert.equal(f.requests.length, calls);
  const accepted = await f.call<{ receipt: AgentSteerReceipt }>(f.project.project_id, s.path + "/control", {
    kind: "steer", run_id: first.ref.run_id, text, key: `send.${id}`, mode: "after-run", original_input: { input_id: id, text, use: "supplement" },
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  const adapter = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue");
  const queued = await adapter.inputs!.read!({ session_id: first.ref.session_id, input_id: accepted.body.receipt.input_id });
  assert.ok(queued?.state === "queued");
  assert.deepEqual(queued.input.original, { text, source: "person" });
  assert.equal(queued.input.text, text);
  const completed = await f.ended(await s.start());
  assert.equal(completed.phase, "completed", completed.stop_reason);
  assert.equal(completed.turns.find(turn => turn.steer?.key === `send.${id}`)?.steer?.original?.text, text);
  assert.deepEqual(pages, [{ text: text.slice(offset - 64, offset), next: offset }, { text: tail, next: null }]);
  assert.ok(JSON.stringify(f.requests.slice(calls)).includes(tail), "the full input's tail is returned by the live SDK tool");
  const sent = JSON.stringify(f.requests[calls]!.messages);
  assert.ok(!sent.includes(tail) && !sent.includes("next_offset"), "the model first gets the way to read the whole, not the whole, and is not directed to a role-only field");
  assert.equal((await s.view()).body.runs.at(-1)!.turns.find(turn => turn.steer?.key === `send.${id}`)?.text, text);
  const compacted = await f.call(f.project.project_id, s.path + "/compact", {});
  assert.deepEqual([compacted.status, compacted.body], [200, { status: "compacted" }]);
  again = true;
  const mark = f.requests.length, later = await f.ended(await s.start({ task: "核查补充末句" }));
  assert.equal(later.phase, "completed", later.stop_reason);
  assert.equal(again, false, "the compacted conversation still says how to read the long supplement");
  const messages = f.requests.slice(mark).filter(request => namedTool(request, "read-round-text")).map(request => JSON.stringify(request.messages));
  // What the last round read of it stands with that round's own steps, as they were.
  assert.ok(!messages[0]!.includes(text.slice(0, 200)), "the later round starts with the pointer, never the whole");
  assert.ok(messages.at(-1)!.includes(tail), "and reads the long original's last line by the same id");
});

// Stage 3b-2a of specs/ai-input-receipts (§4.6, D34): Coding's page takes back a supplement and sends a correction
// through coding.runs.control (v6 then, v7 since RCPT-368 added a supplement's source), which calls agent.inputs.withdraw and agent.inputs.send on the installed runtime.
test("RCPT-322: through Coding's control, a supplement the round has not read is taken back, and a correction names the input it corrects", { timeout: 90_000 }, async t => {
  type Controlled = { receipt: { input_id: string; delivered: "run" | "queued" }; withdrawn: { input_id: string; from: "run" | "queued" }; code?: string };
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const f = await codingProductHost(t, async (_request, turn) => {
    if (turn === 1) { await held; return codingToolResponse("read", { path: "note" }); }
    return cogniaModelResponse("好的。");
  }, { memoryExtractAside: true });
  await writeFile(join(f.directory, "note"), "login uses the old endpoint\n");
  const project = f.project.project_id;
  const createdSession = await f.call<{ session: { session_id: string } }>(project, prefix + "/sessions", {});
  const control = (body: Record<string, unknown>) => f.call<Controlled>(project, prefix + `/sessions/${createdSession.body.session.session_id}/control`, body);
  // As the page sends what the person typed: with the original its protected route attests.
  const say = (body: { run_id: string; text: string; key: string; about?: string }) => control({ kind: "steer", ...body, original_input: { input_id: body.key.slice(5), text: body.text, use: "supplement" } });
  const first = await f.call<{ run: { ref: AgentRunRef } }>(project, prefix + `/sessions/${createdSession.body.session.session_id}/runs`, {
    task: "把登录改到新接口", intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const run = first.body.run.ref.run_id, deadline = Date.now() + 15_000;
  while (!f.requests.length) { assert.ok(Date.now() < deadline, "the first model request was sent"); await new Promise(resolve => setTimeout(resolve, 20)); }

  const dropped = await say({ run_id: run, text: "不要动数据库", key: "send.c1" });
  const kept = await say({ run_id: run, text: "错误提示用中文", key: "send.c2" });
  assert.equal(dropped.status, 200, JSON.stringify(dropped.body));
  const taken = await control({ kind: "withdraw", run_id: run, input_id: dropped.body.receipt.input_id });
  assert.equal(taken.status, 200, JSON.stringify(taken.body));
  assert.deepEqual(taken.body.withdrawn, { input_id: dropped.body.receipt.input_id, from: "run" }, "RCPT-322 the round gave it back");
  const corrected = await say({ run_id: run, text: "错误提示只改登录页的", key: "send.c3", about: kept.body.receipt.input_id });
  assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
  assert.equal((await control({ kind: "withdraw", run_id: run })).status, 400, "RCPT-322 a withdrawal names the input");

  release();
  const ended: AgentRunView = await f.ended(first.body.run.ref);
  assert.equal(ended.phase, "completed", ended.stop_reason ?? "");
  const steer = (text: string) => ended.turns.find(turn => turn.text === text)?.steer;
  assert.equal(steer("不要动数据库")?.state, "withdrawn");
  assert.equal(steer("错误提示只改登录页的")?.about, kept.body.receipt.input_id, "RCPT-322 the correction's receipt names what it corrects");
  assert.ok(JSON.stringify(f.requests[0]).includes("把登录改到新接口"), "the kept requests are the ones sent");
  assert.ok(f.requests.every(request => !JSON.stringify(request).includes("不要动数据库")), "RCPT-322 what was taken back never reached the model");
  const refused = await control({ kind: "withdraw", run_id: run, input_id: kept.body.receipt.input_id });
  assert.deepEqual([refused.status, refused.body.code], [409, "agent.input_applied"], "RCPT-322 one the model read cannot be taken back");

  const late = await say({ run_id: run, text: "提示文案再短一点", key: "send.c4", about: kept.body.receipt.input_id });
  assert.equal(late.body.receipt.delivered, "queued", "RCPT-322 a correction to an ended round waits for the next round");
  const back = await control({ kind: "withdraw", run_id: run, input_id: late.body.receipt.input_id });
  assert.deepEqual(back.body.withdrawn, { input_id: late.body.receipt.input_id, from: "queued" }, "RCPT-322 and is taken back from the session");
});
