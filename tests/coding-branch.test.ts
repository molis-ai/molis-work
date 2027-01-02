import assert from "node:assert/strict";
import test from "node:test";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentConversationExport } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { codingLibrary } from "./fixtures/coding-sessions.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { type Read, type Session, codingPage } from "./fixtures/coding-page.js";
import { asideReply } from "./fixtures/background-calls.js";
import { decide } from "./fixtures/coding-conversation.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

test("a branch of a conversation keeps what was set for it, shows the rounds it was given, and leaves the conversation as it was", { timeout: 120_000 }, async t => {
  const c = await codingPage(t, request => cogniaModelResponse(JSON.stringify(request).includes("换成下拉框") ? "换好了。" : "做好了。"));
  const id = await c.make();
  assert.equal((await c.refused(`/${id}/fork`, {})).body.code, "coding.nothing_finished");
  await c.round(id, "第一轮：做场次选择");
  await c.round(id, "第二轮：满员的不能选");
  await c.ok(`/${id}`, { draft: "还没发出去的话", expected_input_revision: (await c.read(id) as Read & { input_revision: number }).input_revision, budget: { tokens: 200_000 },
    configuration: { intent: "execute", provider_id: "fixture", model_id: "fixture-model", workspace_id: c.f.workspaceId } }, "PATCH");
  const first = (await c.ok<{ runs: { ref: AgentRunRef }[] }>(`/${id}/runs?limit=20`)).runs[0]!.ref, before = await c.read(id);

  const branch = (await c.ok<{ session: Session }>(`/${id}/fork`, { run_id: first.run_id })).session;
  assert.deepEqual([branch.untitled, branch.title], [true, ""], "its name is its own, and is not made up in storage");
  const fresh = await c.read(branch.session_id);
  assert.deepEqual([fresh.forked_from?.session?.session_id, fresh.forked_from?.rounds, fresh.run_count], [id, 1, 0]);
  assert.deepEqual(fresh.saved_history.runs.map(run => run.turns.filter(turn => turn.text).map(turn => turn.text)), [["第一轮：做场次选择", "做好了。"]]);
  assert.equal(fresh.configuration?.model_id, "fixture-model");
  assert.deepEqual([fresh.draft, fresh.budget], ["", null], "a draft and a token reminder stay where they were set");

  assert.equal((await c.round(branch.session_id, "换成下拉框")).phase, "completed");
  const sent = JSON.stringify(c.f.requests.at(-1));
  assert.ok(sent.includes("第一轮：做场次选择") && !sent.includes("第二轮：满员的不能选"));
  const grown = await c.read(branch.session_id), after = await c.read(id);
  assert.deepEqual([grown.run_count, grown.saved_history.total], [1, 1]);
  const held = await c.ok<Read>(`/${branch.session_id}?history=${grown.saved_history.state}`);
  assert.deepEqual([held.saved_history.runs, held.saved_history.total, held.runs.length], [[], 1, 1], "a page that shows them already is not sent them again");
  assert.deepEqual([after.run_count, after.draft, after.forked_from], [before.run_count, "还没发出去的话", undefined]);

  // The project's list says which conversation it is of and after which turn, so each side can lead to the other.
  const listed = await c.f.call<{ sessions: { session_id: string; forked_from?: { session_id?: string; run_id?: string } }[] }>(c.f.project.project_id, `/api/plugins/${builtinPluginUuid("coding")}/state`);
  assert.deepEqual(listed.body.sessions.map(session => [session.session_id, session.forked_from]).sort(), [[id, undefined], [branch.session_id, { session_id: id, run_id: first.run_id }]].sort());
  assert.equal(grown.forked_from?.apart, false, "both work in the one folder");

  // A branch of the branch shows both, each read where it was run.
  const again = (await c.ok<{ session: Session }>(`/${branch.session_id}/fork`, {})).session, both = await c.read(again.session_id);
  assert.deepEqual(both.saved_history.runs.map(run => run.turns[0]!.text), ["第一轮：做场次选择", "换成下拉框"]);
  const file = await c.ok<AgentConversationExport>(`/${again.session_id}/export?format=markdown`);
  assert.equal(file.rounds, 2);
  assert.ok(file.text.includes("第一轮：做场次选择") && !file.text.includes("第二轮：满员的不能选") && file.text.includes("换成下拉框"));
  assert.equal((await c.ok<Read>(`/${again.session_id}/runs?history_before=1&limit=20`)).saved_history.runs.length, 1, "and they are read a page at a time");

  await c.ok(`/${id}`, { archive: true }, "PATCH");
  assert.equal((await c.refused(`/${id}/fork`, {})).body.code, "coding.fork_archived");
  assert.equal((await c.read(branch.session_id)).saved_history.runs.length, 1, "what it was given stays readable");
});

test("115-7: a round a branch was given says whose a failure is as it does in its own conversation", { timeout: 120_000 }, async t => {
  const script = [{ name: "write", input: { path: "a.txt", text: "one" } }, { name: "run-command", input: { executable: "false", argv: [] } }, "还没过。", "先放着。", { name: "run-command", input: { executable: "false", argv: [] } }, "还是没过。"];
  const c = await codingPage(t, request => { const aside = asideReply(JSON.stringify(request)); if (aside) return cogniaModelResponse(aside); const next = script.shift() ?? "好。"; return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next); }), id = await c.make();
  decide(t, { home: c.f });
  await c.round(id, "改一下"); await c.round(id, "再试一次");
  const own = (await c.read(id)).runs.at(-1) as { before?: object }, branch = (await c.ok<{ session: Session }>(`/${id}/fork`, {})).session, given = (await c.read(branch.session_id)).saved_history.runs.at(-1)!;
  assert.deepEqual([own.before, given.before], [{ changed: true, commands: { false: "own" } }, own.before]);
});

test("115-5 export includes the whole saved history before and after the first local turn", { timeout: 120_000 }, async t => {
  const c = await codingPage(t, () => cogniaModelResponse("已核对。"));
  const source = await c.make(), received = await c.make(), project_id = c.f.project.project_id;
  const secret = "sk-" + "river".repeat(6), first = "原设备的开场", second = "原设备的追问", local = "本机接着问";
  const opening = first + " " + secret, original = await c.round(source, opening);
  const continued = await c.ok<{ run: { ref: AgentRunRef } }>(`/${source}/runs`, {
    task: "根据前轮回执继续", continued_from: original.ref, intent: "execute", workspace_id: c.f.workspaceId, provider_id: "fixture", model_id: "fixture-model",
  });
  const resumed = await c.f.ended(continued.run.ref);
  assert.equal(resumed.phase, "completed");
  assert.deepEqual(resumed.original_input?.ref, original.original_input?.ref);
  await c.round(source, second);
  const repeated = await c.round(source, opening);
  assert.notEqual(repeated.original_input?.ref.input_id, original.original_input?.ref.input_id, "sending the same words again is a new request");
  const from = (await c.read(source)).session.runtime_session_id!;
  const json = await ensureSystemAgentService(c.f.host, c.f.home).savedHistory.read(from,
    { project_id, plugin_id: builtinPluginUuid("coding"), actor_id: LOCAL_PERSON_ACTOR_ID }, () => {});
  const library = codingLibrary(c.f.home, project_id);
  t.after(() => library.close());
  await library.database.transaction(tx => tx.run("INSERT INTO coding_saved_history VALUES (?,?,?)", [received, from, json]));
  const shown = await c.ok<Read>(`/${received}?window=1`);
  assert.deepEqual([shown.saved_history.total, shown.saved_history.offset, shown.session.runtime_session_id], [4, 3, null]);
  const check = async (phrases: string[]) => {
    for (const format of ["markdown", "html"]) {
      const file = await c.ok<AgentConversationExport>(`/${received}/export?format=${format}`);
      assert.equal(file.rounds, phrases.length + 1, "the continuation keeps its answer without repeating the opening");
      assert.ok(!file.text.includes(secret));
      assert.equal(file.text.split("已核对。").length - 1, file.rounds);
      for (const phrase of [first, second, local]) {
        assert.equal(file.text.split(phrase).length - 1, phrases.filter(word => word === phrase).length, `${phrase} per distinct input (${format})`);
      }
      let previous = -1;
      for (const phrase of phrases) {
        const at = file.text.indexOf(phrase, previous + 1);
        assert.ok(at > previous, `${phrase} in order (${format})`);
        previous = at;
      }
    }
  };
  await check([first, second, first]);
  assert.equal((await c.read(received)).session.runtime_session_id, null);
  await c.round(received, local);
  await check([first, second, first, local]);
  await library.database.transaction(tx => tx.run("UPDATE coding_saved_history SET archive_json=? WHERE session_id=?", ["{}", received]));
  assert.notEqual((await c.refused(`/${received}/export?format=markdown`)).status, 200, "never pass a partial file off as complete");
});
