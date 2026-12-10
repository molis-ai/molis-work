import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";

import { confirmReferences, findReferenceCandidates } from "@molis-ai/molis-work-service-search";
import { person, referenceOwners } from "./fixtures/reference-owners.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import m_draft_references_assert from "node:assert/strict";
import m_draft_references_test from "node:test";
import { mkdtemp as m_draft_references_mkdtemp, rm as m_draft_references_rm } from "node:fs/promises";
import { tmpdir as m_draft_references_tmpdir } from "node:os";
import { join as m_draft_references_join } from "node:path";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { testPermissionService } from "./fixtures/test-permissions.js";

// S-26 (docs/system/SECURITY-INVARIANTS.md): a reference a person picked is used only while its owner still hands it to them.

test("S-26 a search for a question's objects never offers a kind the question did not ask for", async t => {
  const f = await referenceOwners(t);
  const access = f.access(person("a"));
  assert.ok((await findReferenceCandidates(f.search, access, { kinds: ["goal", "page"], query: "试用" })).candidates.some(item => item.kind === "page"), "a page matches these words");
  const found = await findReferenceCandidates(f.search, access, { kinds: ["goal"], query: "试用" });
  assert.ok(found.candidates.length > 0);
  assert.deepEqual([...new Set(found.candidates.map(item => item.kind))], ["goal"], "asked for goals, offered only goals");
});

test("S-26 a picked object its owner no longer hands to the person is refused", async t => {
  const f = await referenceOwners(t);
  const access = f.access(person("a"));
  assert.deepEqual(await confirmReferences(access, [{ kind: "goal", id: "g1" }, { kind: "page", id: "p1" }], ["goal", "page"]), [true, true]);
  f.goals.delete("g1");
  assert.deepEqual(await confirmReferences(access, [{ kind: "goal", id: "g1" }], ["goal"]), [false], "deleted since it was picked");
  assert.deepEqual(await confirmReferences(access, [{ kind: "goal", id: "g3" }], ["goal"]), [false], "its owner refuses it now");
  assert.deepEqual(await confirmReferences(access, [{ kind: "page", id: "p1" }], ["goal"]), [false], "a kind the question does not allow");
  assert.deepEqual(await confirmReferences(access, [{ kind: "goal", id: "gb" }], ["goal"]), [false], "an object of another project");
  assert.deepEqual(await confirmReferences(access, [{ kind: "goal", id: "made-up" }], ["goal"]), [false], "an id nobody has");
  assert.deepEqual(await confirmReferences(f.access(person("a", ["pages:read", "search:read"])), [{ kind: "goal", id: "g2" }], ["goal"]), [false], "a person who may not read goals");
});


function reply(tool?: { name: string; input: unknown }): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: tool ? { type: "tool_use", id: `call-${Math.random().toString(36).slice(2)}`, name: tool.name, input: {} } : { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: tool ? { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } : { type: "text_delta", text: "好的。" } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}
async function until<T>(read: () => T | Promise<T>, what: string): Promise<NonNullable<T>> {
  for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}

test("S-26 a reference answer the Host cannot confirm never reaches the run", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-s26-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const requests: string[] = [];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array);
    requests.push(body);
    return requests.length === 1
      ? reply({ name: "ask-user", input: { why: "复盘会挂在哪个 Goal 下？", questions: [{ id: "goal", prompt: "关联的 Goal", type: "reference", refKinds: ["goal"] }] } })
      : reply();
  });
  const asked: Array<{ owner: { project_id: string; actor_id: string }; picked: readonly { kind: string; id: string }[]; kinds: readonly string[] }> = [];
  // What the owner says of the picked object now: null once it is not the person's to use.
  let verdict: { label: string } | null = null;
  const start = async (confirm: boolean) => {
    requests.length = 0;
    const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "e66e3a68-2cc7-4c4b-8e0b-b5f26861a6ee", appVersion: "1.0.0" }, storageRoot: join(home, `sdk-${confirm}`), reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
      questionTypes: ["choice", "reference"],
      ...(confirm ? { readReferences: async (owner: { project_id: string; actor_id: string }, picked: readonly { kind: string; id: string }[], kinds: readonly string[]) => {
        asked.push({ owner, picked, kinds }); return picked.map(() => verdict); } } : {}),
      modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
    const owner = { project_id: "a", plugin_id: "caller", install_id: "i", actor_id: "web-user" };
    const session = await adapter.createSession({ ...owner, workspace: "business", role_id: "asker", title: "S-26" });
    const role = { role_id: "asker", workspace: "business" as const, execution: "operate" as const, prompts: [], host_tools: ["ask-user"] };
    const handle = await adapter.start({ ...owner, session, workspace: "business", role_id: "asker", role, task: "约一个复盘会" });
    const question = await until(async () => (await adapter.read(handle.ref)).awaiting_input[0], "the question");
    return { adapter, run: handle.ref, question };
  };
  // The page sends the label it offered the object with; only the owner's reaches the run.
  const answer = (question: { pending_id: string; pending_revision?: number }, id: string, kind = "goal") => ({ kind: "answer" as const, pending_id: question.pending_id,
    ...(question.pending_revision === undefined ? {} : { pending_revision: question.pending_revision }), answers: [{ question: 0, value: [{ kind, id, label: "页面写的标题" }] }] });
  const refused = (error: unknown) => (error as { code?: string }).code === "agent.answer_invalid"
    && JSON.stringify((error as { problems?: unknown }).problems) === JSON.stringify([{ question: 0, id: "goal", reason: "reference-unavailable" }]);

  // A Host that cannot read objects back lets no reference through.
  const bare = await start(false);
  try {
    assert.equal(bare.question.questions?.[0]?.type, "reference");
    await assert.rejects(bare.adapter.control(bare.run, answer(bare.question, "g1")), refused);
    assert.equal((await bare.adapter.read(bare.run)).awaiting_input.length, 1, "the question is still open");
    assert.equal(requests.length, 1, "the model heard nothing");
  } finally { await bare.adapter.close(); }

  const host = await start(true);
  try {
    verdict = null;
    await assert.rejects(host.adapter.control(host.run, answer(host.question, "gone")), refused);
    assert.deepEqual(asked.at(-1), { owner: { project_id: "a", plugin_id: "caller", install_id: "i", actor_id: "web-user" }, picked: [{ kind: "goal", id: "gone" }], kinds: ["goal"] },
      "asked as the session's owner, about exactly the object picked and the kinds the question allows");
    assert.equal((await host.adapter.read(host.run)).awaiting_input.length, 1, "a refused answer leaves the question open");
    assert.equal(requests.length, 1, "and the model heard nothing");
    // A kind the question does not take is refused before anything goes on, whatever its owner would say (AC-28-4).
    verdict = { label: "内部试用上线" };
    await assert.rejects(host.adapter.control(host.run, answer(host.question, "p1", "page")), (error: unknown) => (error as { code?: string }).code === "agent.answer_invalid"
      && JSON.stringify((error as { problems?: unknown }).problems) === JSON.stringify([{ question: 0, id: "goal", reason: "kind-not-allowed" }]));
    assert.equal(requests.length, 1, "the model heard nothing of it");
    await host.adapter.control(host.run, answer(host.question, "g1"));
    await until(() => requests.length >= 2, "the run to go on");
    assert.match(requests[1]!, /g1/, "a confirmed object reaches the run");
    assert.match(requests[1]!, /内部试用上线/, "under the label its owner gives it now");
    assert.doesNotMatch(requests[1]!, /页面写的标题/, "AC-28-4: the label the page sent never goes into the answer");
  } finally { await host.adapter.close(); }
});


// --- Consolidated from tests/security-invariants-draft-references.test.ts ---
{
// D0225: URLs hand over no source text; authority is bound to the context, never to caller input.
m_draft_references_test("D0225 draft references expire, consume once and refuse another actor, project or purpose without consuming", async t => {
  const home = await m_draft_references_mkdtemp(m_draft_references_join(m_draft_references_tmpdir(), "draft-references-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home });
  const projects = [await catalog.createProject({ display_name: "One", actor_id: "owner" }), await catalog.createProject({ display_name: "Two", actor_id: "owner" })];
  catalog.close();
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const clients = projects.map(project => host.actionClient(molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path })));
  const caller = (project = 0, actor_id = "alice"): ActionCallContext => ({ actor_id, project_id: projects[project]!.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["ui:drafts"] });
  const issue = { capability_id: "contextual.draft_reference.issue", provider_id: "system.home" };
  const take = { capability_id: "contextual.draft_reference.take", provider_id: "system.home" };
  const text = "Project-only private draft 😀";
  try {
    const draft = await clients[0]!.invoke(caller(), issue, { purpose: "project-guidance", text }) as { reference: string; expires_at: string };
    m_draft_references_assert.match(draft.reference, /^[0-9a-f-]{36}$/); m_draft_references_assert.equal(draft.reference.includes(text), false);
    const input = { purpose: "project-guidance", reference: draft.reference };
    await m_draft_references_assert.rejects(clients[0]!.invoke(caller(0, "bob"), take, input), { code: "contextual.draft_owner" });
    await m_draft_references_assert.rejects(clients[1]!.invoke(caller(1), take, input), { code: "contextual.draft_owner" });
    await m_draft_references_assert.rejects(clients[0]!.invoke(caller(), take, { ...input, purpose: "another-place" }), { code: "contextual.draft_owner" });
    const controller = new AbortController(); controller.abort();
    await m_draft_references_assert.rejects(clients[0]!.invoke({ ...caller(), signal: controller.signal }, take, input), { name: "AbortError" });
    m_draft_references_assert.deepEqual(await clients[0]!.invoke(caller(), take, input), { text });
    await m_draft_references_assert.rejects(clients[0]!.invoke(caller(), take, input), { code: "contextual.draft_missing" });
    const expiring = await clients[0]!.invoke(caller(), issue, { purpose: "project-guidance", text }) as { reference: string; expires_at: string };
    const after = Date.parse(expiring.expires_at) + 1;
    t.mock.method(Date, "now", () => after);
    await m_draft_references_assert.rejects(clients[0]!.invoke(caller(), take, { ...input, reference: expiring.reference }), { code: "contextual.draft_missing" });
    for (let i = 0; i < 100; i++) await clients[0]!.invoke(caller(), issue, { purpose: "project-guidance", text });
    await m_draft_references_assert.rejects(clients[0]!.invoke(caller(), issue, { purpose: "project-guidance", text }), { code: "contextual.draft_capacity" });
  } finally { t.mock.restoreAll(); await host.close(); await m_draft_references_rm(home, { recursive: true, force: true }); }
});
}
