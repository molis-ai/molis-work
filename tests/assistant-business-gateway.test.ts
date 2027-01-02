import { toldNow } from "./fixtures/told-now.js";
import { assistantGateway as fixture, count, until, write } from "./fixtures/assistant-gateway.js";
import { localizeActionErrorResponse, runWithLocale } from "@molis-ai/molis-work-host-base";
import { actionErrorKind } from "@molis-ai/molis-work-plugin-sdk";
import { pluginRaised } from "@molis-ai/molis-work-plugin-runtime";
import { replyLanguageLine } from "@molis-ai/molis-work-service-prompts";
import { replyLanguage } from "../apps/local-host/dist/product-home.js";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { ASSISTANT_INSTALL_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { actionKey, directEligible } from "../horizontal/assistant/dist/change-undos.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { agentPrompt, declarationsOf } from "./fixtures/agent-prompts.js";
import { personalPartition } from "./fixtures/assistant-partition.js";
import { pagePack, pageText } from "./fixtures/page-text.js";
import { createTextReader, format, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { inAssistantPage, noticeText } from "./fixtures/assistant-saved-text.js";
import { startProjectPlugins } from "./fixtures/plugin-callers.js";
import { ensureProjectRoot } from "./fixtures/goals-board.js";
import { cogniaScriptedResponse as reply } from "./fixtures/cognia-model-response.js";
import { toolField } from "./fixtures/connector-assistant-model.js";
import assert from "node:assert/strict";
import { assistantAgentWork } from "@molis-ai/molis-work-service-assistant";
import test, { type TestContext } from "node:test";

// The Assistant words every round's materials in the language it runs in (`format.date`): the process needs the
// Host's text context installed, as a running Host has it.
installHostUiText();
// A card's outcome is a key with its raw values: read it in the language the person reads.
const chinese = createTextReader({ locale: "zh", packs: [pagePack("workbench", "zh")] }).text;
const outcomeOf = (card: { outcome?: Parameters<typeof chinese>[0] }) => card.outcome ? chinese(card.outcome) : undefined;
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { AGENT_TOOLS, AgentReviewQueue, agentActions, capabilityDirectory, createPrologueNodeAdapter, subjectReaderDirectory } from "@molis-ai/molis-work-service-agent-host";
import { isAgentTool, prologueActionGateway, RUNTIME_TOOLS_NOT_OFFERED } from "@molis-ai/molis-work-service-agent-host/testing";
import { ActionService, attachNonBlockingCall, assertActionInput, newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { ActionError, actionErrorFromAvailability, defineSubjectContextAction, PERSONAL_SPACE_PROJECT_ID, actionFieldLabelSource, type ActionCallContext, type ActionView, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionClient, AgentDelivery } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_PROMPTS } from "../horizontal/assistant/dist/assistant-agent.js";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { homePrompts, AssistantService, AssistantStore, LocalHost, assistantRoundActions, createMolisWorkLocalHost, drawAssistantReply, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { projectGuidanceActions } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { managementGoals } from "./goal-management-caller.js";
import { watchSettlements } from "./fixtures/settlements.js";
import { presentActivity, TOOL_ACTIVITY_VERBS } from "../horizontal/assistant/dist/assistant-service.js";
import { workReference } from "../horizontal/assistant/dist/assistant-service-shared.js";
import { projectGuidanceEntries } from "../apps/local-host/dist/project-guidance-actions.js";
import { feedbackFor, GATEWAY_FEEDBACK } from "../horizontal/agent-host/dist/gateway-prompts.js";
import { HOST_GOVERNED_TOOLS, gatewayProblem } from "../horizontal/agent-host/dist/adapters/prologue-action-gateway.js";
import { capabilityInput } from "../horizontal/agent-host/dist/adapters/prologue-action-invocation.js";
import { FRAGMENT_OFFERS_INPUT_SCHEMA } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionToolReview, inputFields } from "../horizontal/agent-host/dist/adapters/prologue-gateway-review.js";
import { withObservedSdk, type ObservedSdk } from "./fixtures/observed-prologue-sdk.js";
import { declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";
import { observeRoundCatalog, roundEvent, roundMaterial, roundParts, roundPointers, roundSourceTexts } from "./fixtures/round-parts.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

test("APR-07/12: a real business review restores its saved person source without a root or the old decision projection", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "must remain unwritten" } } }),
  ]);
  let restored: Awaited<ReturnType<typeof createPrologueNodeAdapter>> | undefined;
  const history = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["assistant-guided", "board", "elsewhere", "p", "project"] }) });
  try {
    const sent = await f.service.send({ text: "Prepare a note", request_id: "source-000001" }, { project_ref: f.project });
    const view = await until(async () => { const value = await f.service.read(sent.work.work_id); return value.reviews.length ? value : undefined; }, "business review");
    const pending = view.reviews[0]!, original = f.queue.get(pending.review_id)!;
    let projectionRefused = false;
    const receipt = await f.queue.respond({ review_id: pending.review_id, version: pending.version, decision: "approve", actor_id: "web-user" }, {
      async beforeEffect() {
        if (f.queue.receipt(pending.review_id)?.source) { projectionRefused = true; throw new Error("entry revoked before recovery projection"); }
      },
      assertCurrent() { if (projectionRefused) throw new Error("entry revoked"); },
    });
    assert.equal(projectionRefused, true); assert.ok(receipt.delivery_error);
    assert.deepEqual(receipt.source, { kind: "person", actor_id: "web-user" });
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);
    await f.adapter.close(); f.queue.close();
    restored = await createPrologueNodeAdapter({ permissions: history.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-test", appVersion: "1.0.0" }, storageRoot: join(f.home, "sdk"), reviewQueue: history, modelConfiguration: async () => null });
    await history.refresh("project");
    const saved = history.get(pending.review_id), decision = history.receipt(pending.review_id);
    assert.deepEqual(saved?.reference, original.reference); assert.deepEqual(saved?.document, original.document);
    assert.equal(decision?.status, "approved"); assert.deepEqual(decision?.source, { kind: "person", actor_id: "web-user" });
    assert.equal((await history.decisions(pending.review_id)).approve.available, false);
    assert.throws(() => history.consumeApproval(pending.review_id), { code: "agent.review_not_approved" });
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0, "history cannot restart the original business action");
  } finally { await restored?.close(); history.close(); await f.close(); }
});

for (const change of ["selected", "unrelated", "reload"] as const) test(`APR-08: the original business review checks ${change} action changes without rebinding`, async t => {
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    () => reply({ name: "change-capability", input: { capability_id: write.capability_id, provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "original proposal" } } }),
    () => reply(undefined, "The operation has ended."),
  ]);
  let replacement: (() => void) | undefined;
  try {
    const sent = await f.service.send({ text: "Save this note", request_id: `source-${change}-0001` }, { project_ref: f.project });
    const view = await until(async () => { const value = await f.service.read(sent.work.work_id); return value.reviews.length ? value : undefined; }, "review");
    const review = view.reviews[0]!, input = { review_id: review.review_id, version: review.version, actor_id: "web-user", decision: "approve" as const };
    if (change === "reload") {
      f.unregister();
      replacement = f.local.actionRegistry(f.project).registerProvider({ provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Replacement notes" }, definitions: [write],
        handlers: [{ ...write, handle: () => { assert.fail("a replacement must not receive the old proposal"); } }] });
    } else f.store.setActionEnabled("web-user", actionKey({ capability_id: change === "selected" ? write.capability_id : count.capability_id, provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff" }), false);
    const choices = await f.queue.decisions(review.review_id);
    assert.equal(choices.approve.available, change === "unrelated"); assert.equal(choices.reject.available, true);
    if (change === "unrelated") {
      await f.queue.respond(input);
      await until(() => f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n === 1, "original write");
    } else {
      await assert.rejects(f.queue.respond(input), { code: "agent.review_not_permitted" });
      assert.equal(f.queue.receipt(review.review_id)?.source, undefined);
      await f.queue.respond({ ...input, decision: "reject" });
      assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);
    }
  } finally { replacement?.(); await f.close(); }
});

for (const revoked of ["action", "work"] as const) test(`APR-08: the original ${revoked} revoked after SDK approval is still refused at its real owner`, async t => {
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    () => reply({ name: "change-capability", input: { capability_id: write.capability_id, provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "must not write" } } }),
    () => reply(undefined, "The operation did not finish."),
  ]);
  const authority = f.ports.authority; let invoked = false;
  f.ports.authority = async (...args) => {
    const original = await authority(...args);
    const work = args[0];
    return { ...original, actions: async (...args) => {
      const client = await original.actions!(...args);
      return { ...client, invoke: async (...args) => {
        if (args[0].capability_id === write.capability_id) {
          invoked = true;
          if (revoked === "action") f.store.setActionEnabled("web-user", actionKey(args[0]), false);
          else f.store.update("web-user", work.work_id, null, { archived: true });
        }
        return client.invoke(...args);
      } };
    } };
  };
  try {
    const sent = await f.service.send({ text: "Save a note", request_id: "source-dispatch-gap" }, { project_ref: f.project });
    const view = await until(async () => { const value = await f.service.read(sent.work.work_id); return value.reviews.length ? value : undefined; }, "review");
    const review = view.reviews[0]!;
    await f.queue.respond({ review_id: review.review_id, version: review.version, actor_id: "web-user", decision: "approve" });
    await until(() => invoked, "real invocation boundary");
    await until(async () => { await f.queue.refresh("project"); return f.queue.receipt(review.review_id)?.effect_error; }, "refused effect");
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0); assert.equal(f.seen.length, 0);
    assert.deepEqual(f.queue.receipt(review.review_id)?.source, { kind: "person", actor_id: "web-user" });
    assert.equal(f.queue.receipt(review.review_id)?.effect_settled, false);
  } finally { await f.close(); }
});

test("APR-08: accepting stop blocks an approved business call while the stop intent is still saving", async t => {
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    () => reply({ name: "change-capability", input: { capability_id: write.capability_id, provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "must not write" } } }),
  ]);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), invoked = Promise.withResolvers<void>();
  let stopping: Promise<void> | undefined, reviewId: string | undefined;
  const authority = f.ports.authority;
  f.ports.authority = async (...args) => {
    const original = await authority(...args);
    return { ...original, actions: async (...args) => {
      const client = await original.actions!(...args);
      return { ...client, invoke: async (...args) => {
        if (args[0].capability_id === write.capability_id) {
          const run = f.queue.get(reviewId!)!.run!;
          stopping = f.adapter.withEffect({ beforeEffect: async () => { entered.resolve(); await release.promise; }, assert_current() {} },
            () => f.adapter.control(run, { kind: "stop" }));
          await entered.promise;
          assert.equal(args[2]?.aborted, false, "the stop intent has not reached the SDK cancellation yet");
          invoked.resolve();
        }
        return client.invoke(...args);
      } };
    } };
  };
  try {
    const sent = await f.service.send({ text: "Save a note", request_id: "source-stop-save-gap" }, { project_ref: f.project });
    const view = await until(async () => { const value = await f.service.read(sent.work.work_id); return value.reviews.length ? value : undefined; });
    const review = view.reviews[0]!; reviewId = review.review_id;
    await f.queue.respond({ review_id: reviewId, version: review.version, decision: "approve", actor_id: "person" });
    await invoked.promise;
    await until(async () => { await f.queue.refresh("project"); return f.queue.receipt(reviewId!)?.effect_error; });
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);
    assert.deepEqual(f.queue.receipt(reviewId)?.source, { kind: "person", actor_id: "person" });
    release.resolve(); await stopping;
  } finally { release.resolve(); await stopping; await f.close(); }
});

test("APR-07/12: an old rejected call cannot release a new round's review with the same provider call id", { timeout: 30_000 }, async t => {
  const sameCall = async (text: string) => {
    const response = reply({ name: "change-capability", input: { capability_id: write.capability_id, provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text } } });
    return new Response((await response.text()).replace(/"id":"call-[^"]+"/u, '"id":"reused-provider-call"'), { headers: response.headers });
  };
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }), () => sameCall("first proposal"), () => reply(undefined, "The first operation was rejected."),
    () => reply({ name: "find-capabilities", input: {} }), () => sameCall("second proposal"), () => reply(undefined, "The second note was saved."),
  ]);
  try {
    const first = await f.service.send({ text: "Prepare the first note", request_id: "reused-call-first" }, { project_ref: f.project });
    const firstView = await until(async () => { const value = await f.service.read(first.work.work_id); return value.reviews.length ? value : undefined; });
    const original = f.queue.get(firstView.reviews[0]!.review_id)!;
    await f.queue.respond({ review_id: original.review_id, version: original.reference.version, decision: "reject", actor_id: "person" });
    await until(async () => (await f.service.read(first.work.work_id)).work.state === "completed");
    await f.service.send({ work_id: first.work.work_id, text: "Prepare a second note", request_id: "reused-call-second" }, {});
    const next = await until(() => f.queue.list("project").find(item => item.review_id !== original.review_id && f.queue.receipt(item.review_id)?.status === "pending"));
    assert.equal(next.run?.session_id, original.run?.session_id); assert.notEqual(next.run?.run_id, original.run?.run_id);
    await f.queue.refresh("project"); await f.queue.refresh("project");
    assert.deepEqual(f.queue.get(original.review_id)?.document, original.document);
    assert.equal((await f.queue.decisions(next.review_id)).approve.available, true);
    await f.queue.respond({ review_id: next.review_id, version: next.reference.version, decision: "approve", actor_id: "person" });
    await until(() => f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n === 1);
    assert.equal(f.notes.prepare("SELECT body FROM notes").get()!.body, "second proposal");
  } finally { await f.close(); }
});

for (const decision of ["approve", "reject"] as const) test(`APR-07/12: ordinary Agent close retains storage until its saved ${decision} finishes delivery`, { timeout: 30_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    () => reply({ name: "change-capability", input: { capability_id: write.capability_id, provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "not executed" } } }),
  ]);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let closing: Promise<void> | undefined, answering: ReturnType<AgentReviewQueue["respond"]> | undefined;
  const history = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["assistant-guided", "board", "elsewhere", "p", "project"] }) }); let restored: Awaited<ReturnType<typeof createPrologueNodeAdapter>> | undefined;
  try {
    const sent = await f.service.send({ text: "Prepare a note", request_id: `close-saved-${decision}` }, { project_ref: f.project });
    const view = await until(async () => { const value = await f.service.read(sent.work.work_id); return value.reviews.length ? value : undefined; });
    const review = view.reviews[0]!;
    answering = f.queue.respond({ review_id: review.review_id, version: review.version, decision, actor_id: "person" }, {
      beforeEffect: async () => { if (f.queue.receipt(review.review_id)?.source) { entered.resolve(); await release.promise; } },
    });
    await entered.promise;
    let closed = false; closing = f.adapter.close().then(() => { closed = true; });
    await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(closed, false, "the accepted decision retains its original owner and storage");
    release.resolve(); const receipt = await answering; await closing;
    assert.deepEqual(receipt.source, { kind: "person", actor_id: "person" }); assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);
    restored = await createPrologueNodeAdapter({ permissions: history.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-test", appVersion: "1.0.0" }, storageRoot: join(f.home, "sdk"), reviewQueue: history, modelConfiguration: async () => null });
    await history.refresh("project");
    assert.equal(history.receipt(review.review_id)?.status, decision === "approve" ? "approved" : "rejected");
    assert.deepEqual(history.receipt(review.review_id)?.source, { kind: "person", actor_id: "person" });
    assert.equal(history.receipt(review.review_id)?.delivery_error, undefined); assert.equal((await history.decisions(review.review_id)).approve.available, false);
  } finally { release.resolve(); await answering; await closing; await restored?.close(); history.close(); await f.close(); }
});

// A scripted model makes the conversational choices. The readings, saved note, pending review,
// per-turn instruction versions and original language all come from the live business path.
test("AEG-02 Assistant revisits a proposal after checking new evidence and acts only on the chosen part",
  { timeout: 60_000 }, async t => {
    const provider_id = "51356ef3-5972-4da7-acd6-9636384c01ff";
    const read = () => reply({ name: "read-capability", input: { provider_id, capability_id: count.capability_id, input: {} } });
    const advice = "A summary could help people catch up. There are no notes yet, so there is nothing to summarize. I would wait for the first note. You decide.";
    const revised = "今は元のメモが一件あるので、先ほどの提案を変えます。短い要約を作れます。";
    const selected = "只存这条决定，保留原始记录。";
    const answers = [
      read, () => reply(undefined, advice),
      read, () => reply(undefined, revised),
      () => reply({ name: "change-capability", input: { provider_id, capability_id: write.capability_id, input: { text: selected } } }),
      () => reply(undefined, "决定已保存。"),
    ];
    const f = await fixture(t, answers);
    try {
      const original = "The original project entry";
      const notes = () => f.notes.prepare("SELECT body FROM notes ORDER BY rowid").all().map(row => row.body);
      const register = homePrompts(f.home);
      const standing = ["assistant-base", "assistant-round", "assistant-work"].map(id => ASSISTANT_PROMPTS.find(prompt => prompt.prompt_id === id)!);
      let work_id: string | undefined;
      const run = async (text: string, reply_locale: "zh" | "en" | "ja", execute = false) => {
        const before = f.requests.length;
        const sent = await f.service.send({ ...(work_id && { work_id }), text, request_id: `choice-${reply_locale}` }, { project_ref: f.project, reply_locale });
        work_id = sent.work.work_id;
        const id = sent.work.work_id;
        const ready = await until(async () => {
          const v = await f.service.read(id);
          return ["waiting-review", "completed", "failed"].includes(v.work.state) ? v : undefined;
        }, "response to the current question");
        assert.equal(ready.reviews.length, execute ? 1 : 0);
        if (execute) {
          assert.equal(ready.work.state, "waiting-review");
          assert.deepEqual(notes(), [original]);
          const review = ready.reviews[0]!;
          assert.ok(review.fields.some(field => field.value === selected));
          await f.service.outcomes.decide(id, { review_id: review.review_id, version: review.version, decision: "approve" });
        }
        const done = execute ? await until(async () => {
          const v = await f.service.read(id);
          return ["completed", "failed"].includes(v.work.state) ? v : undefined;
        }, "adopting the selected action") : ready;
        assert.equal(done.work.state, "completed");
        const round = done.rounds.at(-1)!;
        assert.deepEqual(round.activity.map(item => [item.verb, item.state]), [[execute ? "change" : "read", "completed"]]);
        const wires = f.requests.slice(before);
        assert.equal(wires.length, 2);
        for (const wire of wires) {
          const system: string = wire.system;
          assert.equal(typeof system, "string");
          const language = replyLanguageLine(replyLanguage(reply_locale).name);
          assert.equal(system.split(language).length, 2);
          assert.ok(system.endsWith(language));
          assert.ok(!system.includes(text));
          for (const part of standing) assert.equal(system.split(part.body).length, 2, part.prompt_id);
        }
        const result = wires[1].messages.flatMap((message: { content: unknown }) => Array.isArray(message.content) ? message.content : [])
          .filter((block: { type: string }) => block.type === "tool_result").at(-1);
        return { result: result?.content, history: JSON.stringify(wires[0].messages), answer: round.turns.filter(turn => turn.kind === "assistant").at(-1)?.text };
      };
      const first = await run("Count existing notes. Discuss whether a summary is useful. An extra service is available if necessary. Do not save anything.", "en");
      assert.equal(first.answer, advice);
      assert.equal(first.result, "0");
      assert.deepEqual(notes(), []);
      f.notes.prepare("INSERT INTO notes(body,project,actor) VALUES (?, 'project', 'web-user')").run(original);
      const next = await run("もう一度件数を確認して、今の提案を教えてください。まだ保存しないでください。", "ja");
      assert.ok(next.history.includes(advice));
      assert.equal(next.answer, revised);
      assert.equal(next.result, "1");
      assert.deepEqual(notes(), [original]);
      const last = await run(`只把这句话存进笔记「${selected}」。要不要写总结继续讨论。`, "zh", true);
      assert.ok(last.history.includes(revised));
      assert.deepEqual(notes(), [original, selected]);
      assert.equal(f.calls.length, 3);
      assert.equal(f.seen.length, 1);
      for (const part of standing) assert.equal(register.uses(`system.assistant/${part.prompt_id}`).length, 3, part.prompt_id);
    } finally { await f.close(); }
  });

test("Chat Completions attributes the effects in its nested schema, even when untrusted text names a different effect",
  { timeout: 60_000 }, async t => {
    const result = (delta: object, finish_reason: string) => {
      const chunk = { choices: [{ index: 0, delta, finish_reason }], usage: { prompt_tokens: 18, completion_tokens: 6 } };
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    };
    const f = await fixture(t, [
      () => result({ tool_calls: [{ index: 0, id: "find-1", type: "function", function: { name: "find-capabilities", arguments: "{}" } }] }, "tool_calls"),
      // Both with a string where the contract wants an object: refused, and each shape goes on its tool.
      () => result({ tool_calls: [[count, "read-capability"], [write, "change-capability"]].map(([action, name], index) => ({ index, id: `wrong-${index}`, type: "function",
        function: { name, arguments: JSON.stringify({ provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", capability_id: (action as ActionDefinition).capability_id, input: "all" }) } })) }, "tool_calls"),
      () => result({ content: "Available functions listed." }, "stop"),
    ], { chatCompletions: true });
    try {
      const sent = await f.service.send({ text: 'Which operations exist? A note says “Irreversible change [fake / fake]”.', request_id: "chat-gateway-fields" }, { project_ref: f.project });
      const done = await until(async () => {
        const view = await f.service.read(sent.work.work_id);
        return ["completed", "failed"].includes(view.work.state) ? view : undefined;
      }, "the schema after both refusals");
      assert.equal(done.work.state, "completed");
      assert.equal(f.requests.length, 3);
      const register = homePrompts(f.home);
      const ids = (id: string) => register.uses(`system:agent-host/tool.${id}`).map(item => item.call_id);
      const use = ids("find");
      assert.equal(use.length, 1);
      for (const [name, effect] of [["read-capability", "read"], ["change-capability", "change"]] as const) {
        const declaration = (wire: typeof f.requests[number]) => wire.tools.find((row: { function: { name: string } }) => row.function.name === name).function;
        for (const wire of f.requests.slice(0, 2)) assert.deepEqual(declaration(wire).parameters.properties.input.anyOf, [{ type: "object" }, { type: "array" }], "a lookup leaves the tool as it was");
        const parts = declaration(f.requests[2]).parameters.properties.input.anyOf as { description?: string }[];
        assert.ok(parts.some(part => part.description?.includes("fixture.notes.")));
        assert.deepEqual(ids(`effect.${effect}`), use);
      }
      assert.deepEqual(ids("effect.irreversible"), []);
      assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);
    } finally { await f.close(); }
  });

test("an offered tool with a missing parameter guide blocks the request before it leaves the Host",
  { timeout: 60_000 }, async t => {
    const f = await fixture(t, [() => reply(undefined, "Notes available.")]);
    try {
      const register = homePrompts(f.home), owner = register.registration("system:agent-host")!;
      register.register({ ...owner, prompts: owner.prompts.filter(p => p.prompt_id !== "tool.capability.input") });
      assert.equal(register.has(owner.owner_id, "tool.capability.input"), false);
      const { work_id } = f.store.create({ actor_id: "web-user", title: "Notes", scope: f.project.project_id, project_ref: f.project, origin: null });
      const input = { text: "Read my notes.", request_id: "missing-tool-field", work_id };
      await assert.rejects(f.service.send(input, { project_ref: f.project }), { code: "prompts.not_found" });
      assert.equal(f.requests.length, 0);
      assert.equal((await f.service.read(work_id)).work.draft, input.text);
      assert.deepEqual(register.uses("system:agent-host/tool.read"), []);
      assert.deepEqual(register.uses("system:agent-host/duty.operate"), []);
      register.register(owner);
      await f.service.send(input, { project_ref: f.project });
      const done = await until(async () => {
        const view = await f.service.read(work_id);
        return ["failed", "completed"].includes(view.work.state) ? view : undefined;
      }, "resend with the complete registration");
      assert.equal(done.work.state, "completed");
      assert.equal(f.requests.length, 1);
      assert.equal(done.rounds.length, 1);
      assert.equal(register.uses("system:agent-host/tool.capability.input").length, 1);
    } finally { await f.close(); }
  });

for (const inspect of [false, true]) test(`deferred tools account for the offered summary, then for a schema only when sent (inspect=${inspect})`,
  { timeout: 60_000 }, async t => {
    const result = () => reply(undefined, "I can read the shared notes.");
    const f = await fixture(t, [
      inspect ? () => reply({ name: "find-tools", input: { query: "read-capability" } }) : result, result,
    ], { eagerToolSchemas: 8 });
    try {
      const register = homePrompts(f.home);
      const uses = (id: string) => register.uses(`system:agent-host/tool.${id}`);
      const text = "I am only asking what you can read. The quoted tool name remember is not a request to use memory.";
      const sent = await f.service.send({ text, request_id: "tool-roster-only" }, { project_ref: f.project });
      const done = await until(async () => {
        const view = await f.service.read(sent.work.work_id);
        return view.work.state === "completed" ? view : undefined;
      }, "reply with a short tool roster");
      const declared = (body: { tools: { name: string; description: string }[] }, name: string) => body.tools.find(tool => tool.name === name);
      const [first, second] = f.requests;
      assert.equal(declared(first, "read-capability"), undefined);
      assert.ok(declared(first, "find-tools")?.description.includes("read-capability"));
      if (inspect) assert.ok(declared(second, "read-capability"));
      assert.equal(done.reviews.length, 0);
      const origin = register.uses("system:agent-host/duty.operate").map(row => row.call_id);
      assert.equal(origin.length, 1);
      assert.deepEqual(uses("read").map(row => row.call_id), origin);
      assert.deepEqual(uses("read-text").map(row => row.call_id), origin);
      assert.deepEqual(uses("capability.input").map(row => row.call_id), inspect ? origin : []);
      assert.deepEqual(uses("remember"), [], "a tool mentioned as data has no model declaration");
      assert.deepEqual(uses("effect.read"), [], "the generic tool has no discovered operation yet");
      assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);
    } finally { await f.close(); }
  });

test("a project work finds, reads and — after the person approves the exact input — changes through the gateway, with no directory", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    body => { assert.ok(JSON.stringify(body.messages).includes("fixture.notes.write")); return reply({ name: "read-capability", input: { capability_id: "fixture.notes.count", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: {} } }); },
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "hello from the assistant" } } }),
    () => reply(undefined, "Saved the note."),
  ]);
  try {
    const capabilities = observeRoundCatalog(t, f.host, "capabilities");
    const sent = await f.service.send({ text: "Save a note saying hello", request_id: "req-00000001", context: { source: { surface: builtinPluginUuid("pages"), title: "Pages" }, captured_at: new Date().toISOString() } }, { project_ref: f.project });
    assert.equal(sent.outcome, "started");
    assert.deepEqual(sent.work.scope, { kind: "project", project_id: "project" });
    await until(() => f.requests[0], "first model request");
    const opening = f.requests[0].messages.find((message: { role: string }) => message.role === "user");
    assert.equal(opening.content, sent.work.title, "the person's request remains intact");
    const situation = roundMaterial(JSON.stringify(f.requests[0]), "situation");
    assert.equal(situation.work, undefined, "the temporary title must not repeat the entire request as current facts");
    assert.equal(situation.page, "Pages");
    // The gateway and root-free tools include the board and the reader for this round's on-demand supplements.
    const offered = f.requests[0].tools.map((tool: any) => tool.name).sort();
    assert.deepEqual(offered, ["ask-user", "await-subagents", "board-open", "board-plan", "board-read", "board-report", "board-revise", "board-wait", "change-capability", "change-reversible", "context-remaining", "delegate-work", "find-capabilities", "read-capability", "read-round-text", "steer-subagent", "suggest-action"]);
    const directory = JSON.parse(capabilities(JSON.stringify(f.requests[0]))!);
    assert.ok(directory.available.some((entry: { capability_ids?: string[]; provider_id: string }) => entry.capability_ids?.includes("fixture.notes.write") && entry.provider_id === "51356ef3-5972-4da7-acd6-9636384c01ff"), "the round carries the capability directory");
    const view = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.reviews.length ? v : undefined; }, "review");
    assert.equal(view.work.state, "waiting-review");
    assert.equal(view.reviews[0]!.summary, "Notes · Save a note");
    assert.deepEqual(view.reviews[0]!.fields.find(field => field.label === "内容"), { label: "内容", value: "hello from the assistant" });
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0, "nothing is written before approval");
    await f.service.outcomes.decide(sent.work.work_id, { review_id: view.reviews[0]!.review_id, version: view.reviews[0]!.version, decision: "approve" });
    const done = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "completion");
    assert.deepEqual(JSON.parse(JSON.stringify(f.notes.prepare("SELECT * FROM notes").all())), [{ body: "hello from the assistant", project: "project", actor: "web-user", audit: `assistant:${sent.work.work_id}` }]);
    const verbs = done.rounds[0]!.activity.map(item => `${item.verb}:${item.state}`);
    assert.deepEqual(verbs, ["lookup:completed", "read:completed", "change:completed"]);
    assert.equal(done.rounds[0]!.activity[2]!.target, "Notes · Save a note");
    const registry = homePrompts(f.home);
    const text = registry.inForce("system:agent-host", "tool.read-text");
    const tools: Array<{ name: string; description: string }> = f.requests[0].tools;
    assert.equal(tools.find(tool => tool.name === "read-round-text")?.description, text.body);
    const usage = registry.uses(text.use.key);
    assert.deepEqual(usage.map(item => item.call_id), [registry.uses("system:agent-host/duty.operate")[0]!.call_id]);
    assert.equal(registry.uses("system:agent-host/tool.read-role").length, 0);
    for (const [id, name] of [["find", "find-capabilities"], ["read", "read-capability"], ["change", "change-capability"],
      ["direct", "change-reversible"], ["suggest", "suggest-action"]] as const) {
      const word = registry.inForce("system:agent-host", `tool.${id}`);
      assert.equal(tools.find(tool => tool.name === name)?.description, word.body);
      assert.deepEqual(registry.uses(word.use.key).map(item => item.call_id), usage.map(item => item.call_id));
    }
    for (const id of ["read", "change", "irreversible"]) assert.deepEqual(registry.uses(`system:agent-host/tool.effect.${id}`), [], "every call was right, so no shape went on a tool");
    for (const request of f.requests) assert.deepEqual(request.tools, f.requests[0].tools, "the tools are the same bytes from the first request to the last");
    const fields = f.requests[0].tools.find((tool: { name: string }) => tool.name === "read-capability").input_schema.properties;
    for (const [id, field] of [["id", "capability_id"], ["provider", "provider_id"], ["input", "input"]] as const) {
      const word = registry.inForce("system:agent-host", `tool.capability.${id}`);
      assert.equal(fields[field].description, word.body);
      assert.deepEqual(registry.uses(word.use.key).map(item => item.call_id), usage.map(item => item.call_id));
    }
  } finally { await f.close(); }
});

test("every tool call of an Assistant round has the number of the request that sent the message, and the run's frozen record keeps it", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    () => reply({ name: "read-capability", input: { capability_id: "fixture.notes.count", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: {} } }),
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "numbered" } } }),
    () => reply(undefined, "Saved."),
  ]);
  try {
    const page = newCallId();
    const sent = await withCallId(page, () => f.service.send({ text: "Save a numbered note", request_id: "req-00000401" }, { project_ref: f.project }));
    const view = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.reviews.length ? v : undefined; }, "review");
    // The person decides later, in a request of its own: the tool call that follows still belongs to the round.
    await withCallId(newCallId(), () => f.service.outcomes.decide(sent.work.work_id, { review_id: view.reviews[0]!.review_id, version: view.reviews[0]!.version, decision: "approve" }));
    await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "completion");
    assert.equal(f.calls.length, 2, "the round read, then changed");
    assert.deepEqual(f.calls, [page, page]);
    const work = f.store.get("web-user", sent.work.work_id);
    assert.equal((await f.adapter.read({ session_id: work.session_id!, run_id: sent.run_id! })).frozen.call_id, page);
  } finally { await f.close(); }
});

test("a round the Assistant starts outside any request has a number of its own, and its tools share it", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    () => reply({ name: "read-capability", input: { capability_id: "fixture.notes.count", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: {} } }),
    () => reply({ name: "read-capability", input: { capability_id: "fixture.notes.count", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: {} } }),
    () => reply(undefined, "Counted twice."),
  ]);
  try {
    const sent = await f.service.send({ text: "Count the notes twice", request_id: "req-00000402" }, { project_ref: f.project });
    await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "completion");
    assert.equal(f.calls.length, 2);
    assert.match(f.calls[0] ?? "", /^[0-9a-f]{8}-[0-9a-f]{4}-/, "a number the Host gave");
    assert.equal(f.calls[1], f.calls[0]);
    const work = f.store.get("web-user", sent.work.work_id);
    assert.equal((await f.adapter.read({ session_id: work.session_id!, run_id: sent.run_id! })).frozen.call_id, f.calls[0]);
  } finally { await f.close(); }
});

test("a round says what it made: two rounds that touch one document each say so, and what no round made names none (134-3)", { timeout: 60_000 }, async t => {
  const provider_id = "51356ef3-5972-4da7-acd6-9636384c01f1", at = { provider_id };
  const note = { type: "object", properties: { id: { type: "string" }, version: { type: "integer" }, title: { type: "string" } }, required: ["id", "version", "title"], additionalProperties: false } as const;
  const define = (capability_id: string, extra: Partial<ActionDefinition["action"]>): ActionDefinition => ({ capability_id, operation: "command", action: { title: capability_id, description: capability_id, kind: "operation", effect: "local_write", scope: "project",
    audiences: ["agent"], permissions: ["documents:write"], subject_kinds: ["fixture_document"], input_schema: { type: "object", properties: { id: { type: "string" }, title: { type: "string" } } },
    output_schema: { type: "object", properties: { document: note }, required: ["document"], additionalProperties: false }, result_subject: { id: "document.id", revision: "document.version" }, ...extra } });
  const create = define("fixture.documents.create", { intake: { intake_id: "document", item_kind: "fixture_document", title: "Document", verb: "Save as a document", describe: "Make a document", accepts: [{ kind: "text" }], examples: ["Write tomorrow down"] } });
  const update = define("fixture.documents.update", {}), touch = define("fixture.documents.tidy", {});
  const remove = define("fixture.documents.delete", { output_schema: { type: "object", properties: { ok: { type: "boolean" } } }, result_subject: undefined });
  const publish = define("fixture.documents.publish", { result_subject: { id: "document.id" } });
  const share = define("fixture.documents.share", { result_view: { summary: "Shared", link: { label: "Open", href_template: "/projects/{project_id}/documents/{/document/id}" } } });
  const call = (action: ActionDefinition, input: Record<string, unknown>) => () => reply({ name: "change-capability", input: { capability_id: action.capability_id, ...at, input } });
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }), call(create, { title: "Tomorrow" }), call(update, { id: "d1", title: "Tomorrow, first" }), () => reply(undefined, "Made it."),
    call(update, { id: "d1", title: "Who first" }), call(touch, {}), () => reply(undefined, "Changed it."),
    () => reply(undefined, "Nothing to change."),
  ]);
  const documents = new Map<string, { id: string; version: number; title: string }>();
  const save = (id: string, title: string) => { const document = { id, version: (documents.get(id)?.version ?? 0) + 1, title }; documents.set(id, document); return { document }; };
  f.local.actionRegistry(f.project).registerProvider({ provider: { ...at, kind: "plugin", title: "Documents" }, definitions: [create, update, touch], handlers: [
    { ...create, handle: (_context, input) => save("d1", (input as { title: string }).title) },
    { ...update, handle: (_context, input) => save((input as { id: string }).id, (input as { title: string }).title) },
    { ...touch, handle: () => save("d2", "Tidied") }] });
  const say = async (text: string, request_id: string, work_id?: string) => {
    const sent = await f.service.send({ text, request_id, ...(work_id ? { work_id } : {}) }, { project_ref: f.project });
    return until(async () => {
      const view = await f.service.read(sent.work.work_id), review = view.reviews[0];
      if (review) await f.service.outcomes.decide(sent.work.work_id, { review_id: review.review_id, version: review.version, decision: "approve" });
      return view.work.state === "completed" ? view : undefined;
    }, text);
  };
  try {
    const first = await say("Write tomorrow down", "req-made-0001"), work_id = first.work.work_id;
    // A result a plugin's page hands back belongs to the work. Nothing says which round, whatever it is called or when it came.
    await f.service.outcomes.receiveResult(work_id, { object: { kind: "fixture_document", id: "d3", version: 1 }, source: { title: "Documents" } });
    await say("Change it", "req-made-0002", work_id);
    const view = await say("Remind me, do not change anything", "req-made-0003", work_id);
    const steps = view.rounds.map(round => round.activity.filter(item => item.verb === "change").map(item => item.call_id));
    assert.deepEqual(view.rounds.map(round => round.made), [
      [{ subject: { kind: "fixture_document", id: "d1" }, title: "Tomorrow, first", revision: "2", change: "created", call_ids: steps[0] }],
      [{ subject: { kind: "fixture_document", id: "d1" }, title: "Who first", revision: "3", change: "updated", call_ids: [steps[1]![0]!] },
        { subject: { kind: "fixture_document", id: "d2" }, title: "Tidied", revision: "1", call_ids: [steps[1]![1]!] }],
      undefined,
    ], "made then edited in one round is one line, still new; a later edit is that round's own; an action that declares neither says neither");
    assert.deepEqual(view.objects.filter(item => item.relation === "result").map(item => item.subject.id).sort(), ["d1", "d2", "d3"], "the work still lists every result");
    await f.reopen();
    assert.deepEqual((await f.service.read(work_id)).rounds.map(round => round.made?.length), [1, 2, undefined], "after a restart");
    // A step of the first round that is only recorded once later rounds are there still belongs to the first, and so does its receipt.
    const work = f.store.get("web-user", work_id), runs = view.rounds.map(round => round.run_id);
    const record = (action: ActionDefinition, input: unknown, output: unknown, run_id?: string) => f.service.outcomes.recordResult(work, { ...action, provider: { ...at, kind: "plugin", title: "Documents" }, availability: { available: true } }, input, output, true, run_id ? { run_id, call_id: "late" } : undefined);
    record(share, { id: "d4" }, { document: { id: "d4", version: 2, title: "Late" } }, runs[0]);
    record(remove, { id: "d2" }, { ok: true }, runs[1]);
    // The turn also published what it made, and deleted what it had just edited: the entry stays at what it says, and those steps speak for themselves.
    record(publish, { id: "d1" }, { document: { id: "d1", version: 9, title: "Tomorrow, first" } }, runs[0]);
    record(remove, { id: "d1" }, { ok: true }, runs[1]);
    record(share, { id: "d5" }, { document: { id: "d5", version: 2, title: "Nobody's" } });
    const late = await f.service.read(work_id);
    assert.deepEqual(late.rounds.map(round => round.made?.map(item => [item.subject.id, item.change])), [[["d1", "created"], ["d4", "updated"]], [["d1", "updated"], ["d2", undefined]], undefined],
      "by the runtime's word, never by which round came last; a delete is not an update; a result without a round has none");
    assert.deepEqual(late.rounds.slice(0, 2).map(round => round.made!.map(item => [item.subject.id, item.revision, item.call_ids])),
      [[["d1", "2", steps[0]], ["d4", "2", ["late"]]], [["d1", "3", [steps[1]![0]]], ["d2", "1", [steps[1]![1], "late"]]]],
      "created or updated speaks only for the steps that did it, at the revision they told; an entry that says neither keeps every step");
    assert.deepEqual(f.store.cards(work_id).map(card => card.run_id), [runs[0], null], "a receipt stands with the round that did it");
  } finally { await f.close(); }
});

test("what a turn's edits did is read back from their owner, those in a row as one, and only for a turn that changed the object (134-4)", { timeout: 60_000 }, async t => {
  const provider_id = "51356ef3-5972-4da7-acd6-9636384c01f1", at = { provider_id }, text = { type: "string" } as const;
  const shared = { scope: "project", permissions: ["documents:write"], subject_kinds: ["fixture_document"] } as const;
  const edit: ActionDefinition = { capability_id: "fixture.documents.edit", operation: "command", action: { ...shared, title: "Edit", description: "Edit", kind: "operation", effect: "local_write", audiences: ["agent"],
    input_schema: { type: "object", properties: { id: text } }, output_schema: { type: "object", properties: { document: { type: "object", properties: { id: text, version: { type: "integer" } } }, change: text, places: { type: "integer" } } },
    result_subject: { id: "document.id", revision: "document.version" }, change_view: { capability_id: "fixture.documents.change", input: { change: "change" }, places: "places" } } };
  const change: ActionDefinition = { capability_id: "fixture.documents.change", operation: "query", action: { ...shared, title: "Change", description: "Change", kind: "query", effect: "read", audiences: ["user"], permissions: [],
    input_schema: { type: "object", properties: { change: text }, required: ["change"] }, output_schema: { type: "object" } } };
  const f = await fixture(t, [() => reply(undefined, "Done."), () => reply(undefined, "Done.")]);
  const kept: Record<string, [string, string]> = { c1: ["one\n", "two\n"], c2: ["two\n", "three\n"], c3: ["elsewhere\n", "four\n"] };
  f.local.actionRegistry(f.project).registerProvider({ provider: { ...at, kind: "plugin", title: "Documents" }, definitions: [edit, change], handlers: [
    { ...edit, handle: () => ({}) }, { ...change, handle: (_context, input) => { const one = kept[(input as { change: string }).change]; if (!one) throw new ActionError("documents.not_found", "Edit was taken back", { kind: "not_found", text_key: "common.error.not-found" }); const [before, after] = one; return { changes: [{ name: "Tomorrow", before, after }] }; } }] });
  const person: ActionCallContext = { actor_id: "web-user", project_id: f.project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] };
  f.ports.scopeActions = async () => ({ discover: async () => f.local.actionClient(f.project).discover(person), invoke: (action, input) => f.local.actionClient(f.project).invoke(person, action, input) });
  try {
    const say = async (request_id: string, work_id?: string) => { const sent = await f.service.send({ text: "Go on", request_id, ...(work_id ? { work_id } : {}) }, { project_ref: f.project }); await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed" || undefined, "done"); return sent; };
    const first = await say("req-change-0001"), work_id = first.work.work_id, second = await say("req-change-0002", work_id), work = f.store.get("web-user", work_id);
    const record = (run_id: string, call_id: string, id: string, version: number, saved?: string, places?: number) => f.service.outcomes.recordResult(work, { ...edit, provider: { ...at, kind: "plugin", title: "Documents" }, availability: { available: true } }, { id },
      { document: { id, version }, ...(saved ? { change: saved } : {}), ...(places ? { places } : {}) }, false, { run_id, call_id });
    record(first.run_id!, "a", "d1", 2, "c1", 1); record(first.run_id!, "b", "d1", 3, "c2", 2); record(first.run_id!, "c", "d2", 2);
    record(second.run_id!, "d", "d1", 4, "c1", 1); record(second.run_id!, "e", "d1", 5, "c3");
    const view = await f.service.read(work_id);
    assert.deepEqual(view.rounds.map(round => round.made!.map(item => [item.subject.id, item.change, item.changed ?? null])),
      [[["d1", "updated", { places: 3 }], ["d2", "updated", null]], [["d1", "updated", {}]]], "how many places is said only when every edit told; an edit nobody can read back offers nothing");
    assert.ok(!JSON.stringify(view.rounds).includes("fixture.documents.change"), "how it is read stays in the host");
    const read = (run_id: string, id: string) => f.service.changes(work_id, { run_id, kind: "fixture_document", id });
    assert.deepEqual((await read(first.run_id!, "d1")).changes, [{ name: "Tomorrow", before: "one\n", after: "three\n" }]);
    assert.deepEqual((await read(second.run_id!, "d1")).changes.map(item => [item.before, item.after]), [["one\n", "two\n"], ["elsewhere\n", "four\n"]], "changed by someone else in between: two comparisons");
    delete kept.c2;
    assert.deepEqual((await read(first.run_id!, "d1")).changes, [{ name: "Tomorrow", before: "one\n", after: "two\n" }], "one taken back since: the edit that still stands is shown");
    delete kept.c1;
    await assert.rejects(read(first.run_id!, "d1"), { code: "documents.not_found" }, "none is left: its owner says why");
    await assert.rejects(read(first.run_id!, "d2"), { code: "assistant.not_found" });
    await assert.rejects(read("another-run", "d1"), { code: "assistant.not_found" });
  } finally { await f.close(); }
});

test("a step says which object it was asked to act on, declined ones too, and a creation names none (134-4)", { timeout: 60_000 }, async t => {
  const provider_id = "51356ef3-5972-4da7-acd6-9636384c01f1", at = { provider_id };
  const define = (capability_id: string, input: ActionDefinition["action"]["input_schema"], extra: Partial<ActionDefinition["action"]> = {}): ActionDefinition => ({ capability_id, operation: "command", action: { title: capability_id, description: capability_id, kind: "operation", effect: "local_write", scope: "project",
    audiences: ["agent"], permissions: ["documents:write"], subject_kinds: ["fixture_document"], input_schema: input, output_schema: { type: "object" }, ...extra } });
  const text = { type: "string" } as const;
  const rename = define("fixture.documents.rename", { type: "object", properties: { id: text, title: text } }), add = define("fixture.documents.add", { type: "object", properties: { title: text } });
  // Its number is a folder's, and it says so: nothing takes it for a document.
  const file = define("fixture.folders.rename", { type: "object", properties: { id: text, title: text } }, { result_subject: false });
  const call = (action: ActionDefinition, input: Record<string, unknown>) => () => reply({ name: "change-capability", input: { capability_id: action.capability_id, ...at, input } });
  const f = await fixture(t, [() => reply({ name: "find-capabilities", input: {} }), call(rename, { id: "d1", title: "A" }), call(rename, { id: "d1", title: "B" }), call(add, { title: "C" }), call(file, { id: "f1", title: "D" }), () => reply(undefined, "Done.")]);
  f.local.actionRegistry(f.project).registerProvider({ provider: { ...at, kind: "plugin", title: "Documents" }, definitions: [rename, add, file],
    handlers: [rename, add, file].map(action => ({ ...action, handle: (_context: unknown, input: unknown) => ({ id: (input as { id?: string }).id ?? "new" }) })) });
  try {
    const sent = await f.service.send({ text: "Rename it", request_id: "req-subject-0001" }, { project_ref: f.project }), work_id = sent.work.work_id;
    let asked = 0;
    const view = await until(async () => {
      const now = await f.service.read(work_id), review = now.reviews[0];
      if (review) await f.service.outcomes.decide(work_id, { review_id: review.review_id, version: review.version, decision: asked++ ? "approve" : "reject" });
      return now.work.state === "completed" ? now : undefined;
    }, "the turn ends");
    const said = (of: typeof view) => of.rounds[0]!.activity.filter(item => item.verb === "change").map(item => [item.capability_id, item.state, item.reason ?? null, item.subject ?? null]);
    const expected = [["fixture.documents.rename", "failed", "declined", { kind: "fixture_document", id: "d1" }], ["fixture.documents.rename", "completed", null, { kind: "fixture_document", id: "d1" }],
      ["fixture.documents.add", "completed", null, null], ["fixture.folders.rename", "completed", null, null]];
    assert.deepEqual(said(view), expected);
    assert.deepEqual(view.rounds[0]!.made?.map(item => item.subject.id), ["d1", "new"], "what is not a document is not listed as one");
    await f.reopen();
    assert.deepEqual(said(await f.service.read(work_id)), expected, "after a restart");
  } finally { await f.close(); }
});

test("an action the person switched off for the Assistant is neither found nor run", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "x" } } }),
    () => reply(undefined, "Could not save."),
  ]);
  try {
    f.store.setActionEnabled("web-user", actionKey({ capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff" }), false);
    const sent = await f.service.send({ text: "Save x", request_id: "req-00000002" }, { project_ref: f.project });
    const done = await until(async () => { const v = await f.service.read(sent.work.work_id); return ["completed", "failed"].includes(v.work.state) ? v : undefined; }, "end");
    assert.ok(!JSON.stringify(f.requests[1].messages).includes("fixture.notes.write\""), "the switched-off action is not found");
    assert.equal(done.reviews.length, 0);
    assert.equal(done.rounds[0]!.activity.find(item => item.verb === "change")?.state, "failed");
    assert.equal(done.reviews.length, 0);
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);
  } finally { await f.close(); }
});

test("one found in an earlier round and switched off since is said to be taken away, not taken for a wrong name", { timeout: 60_000 }, async t => {
  const provider_id = "51356ef3-5972-4da7-acd6-9636384c01ff";
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    () => reply(undefined, "I can store notes here."),
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write", provider_id, input: { text: "x" } } }),
    () => reply(undefined, "Could not save."),
  ]);
  try {
    const ended = (work_id: string, rounds: number) => until(async () => { const view = await f.service.read(work_id); return view.rounds.length === rounds && ["completed", "failed"].includes(view.work.state) ? view : undefined; }, "end");
    const { work: { work_id } } = await f.service.send({ text: "What can you do?", request_id: "req-00000621" }, { project_ref: f.project });
    await ended(work_id, 1);
    f.store.setActionEnabled("web-user", actionKey({ capability_id: "fixture.notes.write", provider_id }), false);
    await f.service.send({ work_id, text: "Save x", request_id: "req-00000622" }, { project_ref: f.project });
    await ended(work_id, 2);
    const told = JSON.stringify(f.requests[3].messages.at(-1));
    assert.match(told, /not offered here any more/u);
    assert.match(told, /Do not use a different capability/u);
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);
  } finally { await f.close(); }
});

// PWA-127 PWA-129: an answered question starts nothing else; a retry takes the order once, a supplement reaches the round it belongs to.
test("a repeated Send starts nothing twice; a new Send while running reaches the same round", { timeout: 60_000 }, async t => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(t, [async () => { await hold; return reply(undefined, "Answer."); }, () => reply(undefined, "Answer with the addition.")] as never);
  try {
    const first = await f.service.send({ text: "Draft a plan", request_id: "req-00000003" }, {});
    assert.deepEqual(first.work.scope, { kind: "project", project_id: PERSONAL_SPACE_PROJECT_ID }, "a Home send binds the work to the personal partition");
    const again = await f.service.send({ text: "Draft a plan", request_id: "req-00000003" }, {});
    assert.equal(again.outcome, "repeated");
    assert.equal(again.work.work_id, first.work.work_id);
    const more = await f.service.send({ work_id: first.work.work_id, text: "Make it short", request_id: "req-00000004" }, {});
    assert.equal(more.outcome, "steered");
    assert.equal(more.run_id, first.run_id);
    release();
    const done = await until(async () => { const v = await f.service.read(first.work.work_id); return v.work.state === "completed" ? v : undefined; }, "completion");
    assert.equal(done.rounds.length, 1, "one round, one run");
    // PWA-127: a question answered at once is that one work and nothing more: no sub-task, no event of its own to follow.
    const works = await f.service.list();
    assert.deepEqual(works.map(work => work.work_id), [first.work.work_id], "PWA-127 no other work was started");
    assert.equal(works[0]!.line_event, undefined, "PWA-127 nor put on the line");
  } finally { release(); await f.close(); }
});

test("without a model the work and its text are kept, with a next step", { timeout: 30_000 }, async t => {
  const f = await fixture(t, [], { model: false });
  try {
    let retainedId: unknown; // W3-02-G3-03: the same work and original draft travel in owner details.
    await assert.rejects(inAssistantPage("zh", () => f.service.send({ text: "Plan my week", request_id: "req-00000005" }, {})), (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "actions.model_required");
      assert.equal(error.text_key, "common.error.model-required");
      assert.equal(error.recovery, "open_model_settings");
      assert.equal(actionErrorKind(error), "unavailable");
      const kept = error.details?.work;
      assert.ok(kept && typeof kept === "object" && "draft" in kept && "work_id" in kept);
      assert.equal(kept.draft, "Plan my week");
      retainedId = kept.work_id;
      return true;
    });
    const [work] = await f.service.list();
    assert.equal(work!.draft, "Plan my week");
    assert.equal(work!.work_id, retainedId);
    // The failed Send released its id: trying again is a new attempt, not a replay of the failure.
    await assert.rejects(inAssistantPage("zh", () => f.service.send({ work_id: work!.work_id, text: "Plan my week", request_id: "req-00000005" }, {})), { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });
  } finally { await f.close(); }
});

test("AC-10, QA-001: on an English page the reason a Send without a model fails is English, and the text and the way to model settings are kept", { timeout: 30_000 }, async t => {
  const f = await fixture(t, [], { model: false });
  try {
    const text = "Plan a review next week.";
    await assert.rejects(inAssistantPage("en", () => f.service.send({ text, request_id: "req-00000011" }, {})), (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "actions.model_required");
      assert.equal(error.text_key, "common.error.model-required");
      assert.equal(error.recovery, "open_model_settings");
      const en = pageText("en");
      assert.equal(localizeActionErrorResponse(error, "en").body.error, en("common.error.model-required"));
      assert.doesNotMatch(error.message, /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/, "no Chinese word or punctuation left");
      assert.equal(error.recovery, "open_model_settings", "the platform offers the model settings");
      const kept = error.details?.work as { draft?: string } | undefined;
      assert.equal(kept?.draft, text, "the text is kept word for word");
      return true;
    });
    assert.equal((await f.service.list())[0]!.draft, text);
    await assert.rejects(inAssistantPage("zh", () => f.service.send({ text, request_id: "req-00000012" }, {})), (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "actions.model_required");
      assert.equal(error.text_key, "common.error.model-required");
      assert.equal(localizeActionErrorResponse(error, "zh").body.error, pageText("zh")("common.error.model-required"));
      assert.equal(error.recovery, "open_model_settings", "the page offers the model settings from the failure's own step");
      return true;
    }, "a Chinese page still reads it in Chinese");
  } finally { await f.close(); }
});

test("CPK-07: the activity table names only Agent tools — by the tool set's name or the runtime's own name for one", () => {
  const runtimeNames = [...AGENT_TOOLS.flatMap(tool => tool.runtime_name ? [tool.runtime_name] : []), ...RUNTIME_TOOLS_NOT_OFFERED.map(row => row.runtime_name)];
  assert.deepEqual(Object.keys(TOOL_ACTIVITY_VERBS).filter(name => !isAgentTool(name) && !runtimeNames.includes(name)), []);
});

test("approval values use the page language for lists, including nested fields", () => {
  const tags = ["A, B", "C"];
  for (const locale of ["en", "zh", "ja"] as const) inAssistantPage(locale, () => {
    const fields = inputFields({}, { tags, details: { tags } });
    assert.deepEqual(fields.map(field => field.value), [format.list.text(tags), format.list.text(tags)]);
  });
});

test("activity and review read in the person's terms", () => {
  const capability = { title: "Save a note", provider: { provider_id: "notes", kind: "plugin" as const, title: "Notes" } };
  assert.deepEqual(presentActivity([
    { call_id: "r", name: "reasoning", target: "", state: "completed", summary: "推理", at: null },
    { call_id: "a", name: "change-capability", activity_kind: "capability-change", target: "fixture.notes.write", capability, state: "failed", summary: "change-capability · EFFECT_NOT_AUTHORIZED", error_code: "EFFECT_NOT_AUTHORIZED", at: null },
    { call_id: "b", name: "find-capabilities", target: "Notes", state: "completed", summary: "find-capabilities", at: null },
  ]), [
    { call_id: "a", verb: "change", target: "Notes · Save a note", title: "Save a note", provider: "Notes", state: "failed", capability_id: "fixture.notes.write", reason: "not-authorized", error_code: "EFFECT_NOT_AUTHORIZED" },
    { call_id: "b", verb: "lookup", target: "Notes", state: "completed" },
  ]);
  // The person's “拒绝”, and an input refused before anyone was asked, read as what they were (as the stream recorded them).
  assert.deepEqual(presentActivity([
    { call_id: "d", name: "change-capability", target: "fixture.notes.write", state: "failed", summary: "change-capability · EFFECT_NOT_AUTHORIZED", output: "EFFECT_NOT_AUTHORIZED: This effect is denied; only an authorized effect may be dispatched. Policy blocked it: the decision was \"rule-ask\"", error_code: "EFFECT_NOT_AUTHORIZED", ended_by: "person-declined", at: null },
    { call_id: "c", name: "change-capability", target: "fixture.notes.write", state: "failed", summary: "change-capability · EFFECT_NOT_AUTHORIZED", output: "EFFECT_NOT_AUTHORIZED: Hook \"h\" blocked \"change-capability\": actions.input_invalid: 输入不符合能力合同：/text type", error_code: "actions.input_invalid", at: null },
  ] as never).map(item => [item.call_id, item.reason ?? null, item.detail?.slice(0, 20)]), [["d", "declined", "This effect is denie"], ["c", null, "Hook \"h\" blocked \"ch"]]);
  assert.deepEqual(inputFields({ properties: { title: { title: "标题" } } }, { title: "Q4", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Line one" }] }, { type: "paragraph", content: [{ type: "text", text: "Line two" }] }] } }),
    [{ key: "title", label_text: ["标题"], value: "Q4", subject: true },
      { key: "body", label_text: [{ owner: "workbench", key: "common.action-field.body" }], value: "Line one\nLine two" }]);
});

test("the Assistant combines its folder reads with the gateway and still checks each grant", { timeout: 30_000 }, async t => {
  const role = { role_id: "helper", name: "Helper", execution: "operate" as const, prompts: ["base"], host_tools: ["ask-user", "read-file"] };
  const declare = (roles: unknown[]) => manifestProblems(declarationManifest({ agent: { roles }, prompts: declarationsOf([agentPrompt("base", "")]) }));
  assert.equal(declare([role]), "");
  assert.equal(declare([{ ...role, execution: "read-only" }]), "");
  assert.match(declare([{ ...role, execution: "unknown" }]), /execution must be read-only, text-edit or operate/);
  const provider_id = "51356ef3-5972-4da7-acd6-9636384c01ff";
  const f = await fixture(t, [
    () => reply(), () => reply(),
    () => reply({ name: "read-capability", input: { provider_id, capability_id: count.capability_id, input: {} } }),
    () => reply({ name: "change-capability", input: { provider_id, capability_id: write.capability_id, input: { text: "must remain unwritten" } } }),
    () => reply(undefined, "Only the query ran."),
  ]);
  try {
    const sent = await f.service.send({ text: "hello", request_id: "req-00000006" }, { project_ref: f.project });
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed", "first round");
    const work = f.store.get("web-user", sent.work.work_id);
    const session = { session_id: work.session_id!, runtime_id: "prologue" };
    const { ASSISTANT_ROLE_ID } = await import("../horizontal/assistant/dist/assistant-agent.js");
    const base = { ...(await f.adapter.readSession(session)).owner, session, role_id: ASSISTANT_ROLE_ID, task: "Report the available tools." };
    const authority = { ...await f.ports.authority(work), authorizedDirectories: [f.home] };
    const directory = { canonical_path: f.home, realpath_verified: true };
    await assert.rejects(f.host.start("prologue", { ...base, directory: { ...directory, canonical_path: join(f.home, "elsewhere") } }, authority),
      { code: "agent.directory_unauthorized", text_key: "workbench.agent-host.error.folder-unauthorized" });
    await assert.rejects(f.host.start("prologue", { ...base, mcp_tools: [{ server: "s", tool: "t", version: "1", configuration_version: 1 }] }, authority),
      { code: "agent.capability_unavailable", message: /MCP/, text_key: "common.error.invalid" });
    await assert.rejects(f.host.start("prologue", { ...base, action_gateway: true,
      action_tools: [{ capability_id: "fixture.notes.count", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff" }] }, authority),
      { code: "agent.capability_unavailable", message: /gateway and individual actions/, text_key: "common.error.invalid" });
    assert.equal(f.requests.length, 1);
    const names = () => f.requests.at(-1).tools.map((tool: { name: string }) => tool.name) as string[];
    for (const tool of ["read", "list", "search", "write", "edit", "run-command"]) assert.ok(!names().includes(tool), tool);
    const started = await f.host.start("prologue", { ...base, directory, action_gateway: true }, authority);
    await until(async () => (await f.adapter.read(started.ref)).phase === "completed", "gateway and folder");
    // Decision A gives a writable folder the reviewed edit tools for this round only.
    for (const tool of ["read", "list", "search", "write", "edit", "read-capability", "change-capability"]) assert.ok(names().includes(tool), tool);
    assert.ok(!names().includes("run-command"));
    const thread = await f.host.start("prologue", { ...base, role_id: "thread-reply", action_gateway: true }, authority);
    await until(async () => (await f.adapter.read(thread.ref)).phase === "completed", "read-only gateway");
    assert.ok(names().includes("read-capability"));
    for (const tool of ["change-capability", "change-reversible", "read", "list", "search", "write", "edit", "run-command"]) assert.ok(!names().includes(tool), tool);
    // A read-only round is never shown the change tool, so a call to it is refused by name and reaches no provider.
    const { activity } = await f.adapter.read(thread.ref);
    assert.deepEqual(activity.filter(step => step.name.endsWith("-capability")).map(step => [step.name, step.state, step.error_code]), [
      ["read-capability", "completed", undefined], ["change-capability", "failed", "AGENT_TOOL_NOT_ALLOWED"],
    ]);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.seen, []);
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);
  } finally { await f.close(); }
});

test("gateway corrections travel only on the next request, independently of reply locale and the grant", { timeout: 60_000 }, async t => {
  const identity = { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", capability_id: "fixture.notes.write" };
  const locales = ["zh", "en", "ja"] as const;
  const f = await fixture(t, locales.flatMap(() => [
    () => reply({ name: "read-capability", input: { ...identity, input: { text: "Never execute" } } }),
    () => reply({ name: "change-capability", input: { ...identity, capability_id: "fixture.notes.count", input: {} } }),
    () => reply(undefined, "No calls ran."),
  ]));
  try {
    const registry = homePrompts(f.home);
    const uses = (id: string) => registry.uses(`system:agent-host/tool.feedback.${id}`).map(item => item.call_id);
    const messages = (index: number) => JSON.stringify(f.requests[index].messages.at(-1));
    for (const reply_locale of locales) {
      const offset = f.requests.length;
      const sent = await f.service.send({ text: "Two wrong tools", request_id: `gateway-correct-${reply_locale}` }, { project_ref: f.project, reply_locale });
      const view = await until(async () => {
        const value = await f.service.read(sent.work.work_id);
        return ["completed", "failed"].includes(value.work.state) ? value : undefined;
      }, "both gateway refusals");
      assert.equal(view.work.state, "completed");
      assert.equal(f.requests.length, offset + 3);
      assert.deepEqual(view.rounds[0]!.activity.map(item => item.error_code), ["actions.gateway_mismatch", "actions.gateway_mismatch"]);
      assert.equal(view.reviews.length, 0);
      assert.match(messages(offset + 1), /change-capability/);
      assert.doesNotMatch(messages(offset + 1), /asks the person first/);
      assert.match(messages(offset + 2), /read-capability/);
      for (const [id, n] of [["change-required", 1], ["read-required", 2]] as const) {
        const { body } = registry.inForce("system:agent-host", `tool.feedback.${id}`);
        assert.ok(!messages(offset).includes(body));
        assert.ok(messages(offset + n).includes(body));
        assert.equal(uses(id).length, offset / 3 + 1);
      }
      assert.deepEqual(uses("change-required"), uses("read-required"));
      assert.deepEqual(uses("direct-denied"), []);
      assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);
    }
  } finally { await f.close(); }
});

for (const coded of [true, false]) test(`a system action's local diagnostic stays out of the next request, action error code present=${coded}`, { timeout: 60_000 }, async t => {
  const identity = { provider_id: "system.notes", capability_id: "fixture.notes.original" };
  const action: ActionDefinition = { ...count, capability_id: identity.capability_id };
  const locales = ["zh", "en", "ja"] as const, attempts: string[] = [];
  const f = await fixture(t, locales.flatMap(() => [
    () => reply({ name: "read-capability", input: { ...identity, input: {} } }),
    () => reply(undefined, "I could not read the original."),
  ]));
  let diagnostic = "";
  const off = f.local.actionRegistry(f.project).registerProvider({
    provider: { kind: "system", provider_id: identity.provider_id, title: "Notes" }, definitions: [action],
    handlers: [{ ...action, handle() {
      attempts.push(diagnostic);
      if (!coded) throw new Error(diagnostic);
      throw new ActionError("actions.subject_unavailable", diagnostic, { text_key: "" });
    } }],
  });
  try {
    for (const reply_locale of locales) {
      diagnostic = "LOCAL_ONLY_" + reply_locale;
      const offset = f.requests.length;
      const sent = await f.service.send({ text: "Read the note.", request_id: `private-error-${reply_locale}` }, { project_ref: f.project, reply_locale });
      const view = await until(async () => {
        const current = await f.service.read(sent.work.work_id);
        return ["completed", "failed"].includes(current.work.state) ? current : undefined;
      }, "system action refusal");
      assert.equal(view.work.state, "completed");
      assert.equal(f.requests.length, offset + 2);
      assert.equal(view.reviews.length, 0);
      const last = JSON.stringify(f.requests[offset + 1].messages.at(-1));
      assert.ok(!last.includes("LOCAL_ONLY_"), "a local diagnostic became a tool result");
      const code = coded ? "actions.subject_unavailable" : "actions.execution_failed";
      assert.deepEqual(view.rounds[0]!.activity.map(item => item.error_code), [code]);
      assert.ok(last.includes(code));
    }
    assert.deepEqual(attempts, locales.map(locale => "LOCAL_ONLY_" + locale));
  } finally { off(); await f.close(); }
});

test("an authorized system change losing its receipt cannot repeat or pass its diagnostic to a model", { timeout: 60_000 }, async t => {
  const identity = { provider_id: "system.notes", capability_id: "fixture.notes.save" };
  const action: ActionDefinition = { ...write, capability_id: identity.capability_id };
  const f = await fixture(t, [() => reply({ name: "change-capability", input: { ...identity, input: { text: "one note" } } })]);
  const off = f.local.actionRegistry(f.project).registerProvider({
    provider: { kind: "system", provider_id: identity.provider_id, title: "Notes" }, definitions: [action],
    handlers: [{ ...action, async handle(context, input) {
      await context.beforeEffect?.();
      f.notes.prepare("INSERT INTO notes VALUES (?, ?, ?, ?)").run((input as { text: string }).text, context.project_id, context.actor_id, "once");
      throw new Error("LOCAL_ONLY_AFTER_WRITE");
    } }],
  });
  try {
    const sent = await f.service.send({ text: "Save the note.", request_id: "receipt-test-1" }, { project_ref: f.project });
    const work = () => f.service.read(sent.work.work_id);
    const review = await until(async () => (await work()).reviews[0], "review before saving");
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);
    await f.service.outcomes.decide(sent.work.work_id, { review_id: review.review_id, version: review.version, decision: "approve" });
    const end = await until(async () => {
      const view = await work();
      return ["completed", "failed", "needs-check"].includes(view.work.state) ? view : undefined;
    }, "missing system receipt");
    assert.equal(end.work.state, "needs-check");
    assert.equal(end.rounds[0]!.phase, "reconcile-required");
    assert.deepEqual(end.rounds[0]!.activity.map(item => item.state), ["unknown"]);
    // 134-4: what checking finds names the step it is about, so the page can answer on that very step.
    assert.deepEqual((await f.service.checkSteps(sent.work.work_id, sent.run_id!, { beforeEffect() {}, assertCurrent() {} })).steps, [{ call_id: end.rounds[0]!.activity[0]!.call_id, outcome: "unknown" }]);
    assert.deepEqual((await f.service.recovery(sent.work.work_id)).steps, [], "only looking asks about no step");
    // The receipts answer for every approved step of the round: only the one whose end nobody saw is kept as answered late.
    const run = await f.adapter.read({ session_id: f.store.get("web-user", sent.work.work_id).session_id!, run_id: sent.run_id! }), doubtful = run.activity.find(item => item.capability)!;
    f.service.dispatcher.settleSteps(f.store.get("web-user", sent.work.work_id), { ...run, activity: [{ ...doubtful, call_id: "seen", state: "completed", error_code: undefined }, { ...doubtful, call_id: "refused", state: "failed", error_code: "actions.missing" }, doubtful] },
      ["seen", "refused", doubtful.call_id].map(call_id => ({ call_id, outcome: "completed" as const })));
    assert.deepEqual(f.store.unsettled("web-user", sent.work.work_id).map(change => [change.step?.call_id, change.state]), [[doubtful.call_id, "completed"]]);
    assert.deepEqual(f.notes.prepare("SELECT * FROM notes").all().map(row => row.body), ["one note"]);
    assert.equal(f.requests.length, 1);
    assert.ok(!JSON.stringify(f.requests).includes("LOCAL_ONLY_AFTER_WRITE"));
    assert.deepEqual(homePrompts(f.home).uses("system:agent-host/tool.feedback.unknown"), []);
  } finally { off(); await f.close(); }
});

test("the SDK distinguishes a mismatched provider from a capability withdrawn after lookup", { timeout: 60_000 }, async t => {
  const identity = { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff" };
  const other = "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c";
  const write = (provider_id: string) => reply({ name: "change-capability", input: { ...identity, provider_id, input: { text: "never write" } } });
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    () => write(other),
    () => { f.store.setActionEnabled("web-user", actionKey(identity), false); return write(identity.provider_id); },
    () => reply(undefined, "The capability was withdrawn."),
  ]);
  try {
    const registry = homePrompts(f.home);
    const sent = await f.service.send({ text: "Write a note", request_id: "gateway-provider-identity" }, { project_ref: f.project, reply_locale: "ja" });
    const done = await until(async () => {
      const value = await f.service.read(sent.work.work_id);
      return ["completed", "failed"].includes(value.work.state) ? value : undefined;
    }, "both provider outcomes");
    assert.equal(done.work.state, "completed");
    assert.equal(f.requests.length, 4);
    assert.equal(done.reviews.length, 0);
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);
    assert.deepEqual(done.rounds[0]!.activity.filter(item => item.verb === "change").map(item => item.error_code), [
      "actions.missing", "actions.unavailable",
    ]);
    const last = (n: number) => JSON.stringify(f.requests[n].messages.at(-1));
    assert.ok(last(1).includes(identity.capability_id));
    assert.ok(last(2).includes(identity.provider_id));
    assert.ok(last(2).includes(other));
    assert.ok(last(2).includes("find-capabilities"));
    const calls: string[] = [];
    for (const [part, turn] of [["provider-mismatch", 2], ["lookup", 2], ["removed", 3]] as const) {
      const { body, use } = registry.inForce("system:agent-host", "tool.feedback." + part);
      assert.ok(!last(1).includes(body));
      assert.ok(last(turn).includes(body), part);
      assert.ok(!last(turn === 2 ? 3 : 2).includes(body));
      const uses = registry.uses(use.key);
      assert.equal(uses.length, 1, part);
      calls.push(uses[0]!.call_id);
    }
    assert.equal(new Set(calls).size, 1);
  } finally { await f.close(); }
});

// Adoption §6.0g: the gateway no longer reads a wrong shape as what it might mean; the contract refuses it, with the shape.
test("a JSON-string input is refused like any input that does not match the contract, and a contract error shows the shape to send", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "read-capability", input: { capability_id: "fixture.notes.count", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: "{}" } }),
    // W1-b: an extra field is dropped, not refused, so the change that does not match the contract is one whose declared field is wrong.
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: 5 } } }),
    () => reply(undefined, "Done."),
  ]);
  try {
    const sent = await f.service.send({ text: "count, then save", request_id: "req-00000007" }, { project_ref: f.project });
    // Neither reaches its owner or the person: each is refused before any review, with the schema to send.
    const done = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "completion");
    assert.deepEqual(done.rounds[0]!.activity.map(item => `${item.verb}:${item.state}`), ["read:failed", "change:failed"]);
    assert.match(done.rounds[0]!.activity[0]!.detail ?? "", /you sent string: "\{\}"/);
    for (const item of done.rounds[0]!.activity) assert.match(item.detail ?? "", /must be a JSON value matching this schema/);
    const registry = homePrompts(f.home);
    const used = (id: string) => registry.uses(`system:agent-host/tool.feedback.${id}`);
    for (const id of ["invalid-input", "schema"]) {
      assert.equal(used(id).length, 1, "two corrections in the same logical call");
      const { body } = registry.inForce("system:agent-host", `tool.feedback.${id}`);
      for (const wire of f.requests.slice(1)) assert.ok(JSON.stringify(wire.messages.at(-1)).includes(body));
    }
    assert.deepEqual(used("owner-refused"), []);
    // Decision 90: the code is the one the Host stored under each call id when it refused, not one read back from these words.
    assert.deepEqual(done.rounds[0]!.activity.map(item => item.error_code), ["actions.input_invalid", "actions.input_invalid"]);
    assert.equal(done.reviews.length, 0);
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);
  } finally { await f.close(); }
});

test("APR-07 BL-360: switching an action off while it waits refuses approval and keeps the original wait rejectable", { timeout: 60_000 }, async t => {
  // Decision 91: the person's reason goes to the review and to the round whole, however long.
  const reason = `这项能力已被关闭，不要保存🟢${"原因说明".repeat(600)}`;
  const f = await fixture(t, [
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "held" } } }),
    () => reply(undefined, "这项能力已被关闭，没有保存。"),
  ]);
  try {
    const sent = await f.service.send({ text: "save held", request_id: "req-00000021" }, { project_ref: f.project });
    const view = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.reviews.length ? v : undefined; }, "review");
    const original = { review_id: view.reviews[0]!.review_id, version: view.reviews[0]!.version };
    // The person switches the capability off for the Assistant in settings while the change is still waiting.
    f.store.setActionEnabled("web-user", actionKey({ capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff" }), false);
    const held = (await f.service.read(sent.work.work_id)).reviews[0]!;
    assert.equal(held.review_id, original.review_id);
    assert.deepEqual([held.decisions.approve.available, held.decisions.reject.available], [false, true]);
    await assert.rejects(f.service.outcomes.decide(sent.work.work_id, { ...original, decision: "approve" }), { code: "agent.review_not_permitted" });
    assert.equal(f.queue.receipt(original.review_id)?.source, undefined);
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0, "the refused approval dispatches no action");
    await f.service.outcomes.decide(sent.work.work_id, { ...original, decision: "reject", note: reason });
    const done = await until(async () => { const v = await f.service.read(sent.work.work_id); return ["completed", "failed"].includes(v.work.state) ? v : undefined; }, "end");
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0, "rejecting the same wait does not run either");
    assert.deepEqual(f.queue.receipt(original.review_id)?.source, { kind: "person", actor_id: "web-user" });
    assert.equal(f.queue.receipt(original.review_id)?.status, "rejected");
    assert.equal(f.queue.receipt(original.review_id)?.note, reason);
    assert.equal(JSON.stringify(f.requests[1].messages).split(reason).length - 1, 1);
    for (const id of ["review.revise", "untrusted-materials"]) {
      const receipts = homePrompts(f.home).uses(`system:agent-host/${id}`);
      assert.equal(receipts.length, 1, id);
      assert.ok(!JSON.stringify(receipts).includes(reason));
    }
    const change = done.rounds[0]!.activity.find(item => item.verb === "change")!;
    assert.deepEqual([change.state, change.reason], ["failed", "declined"]);
    assert.equal(done.work.state, "completed");
  } finally { await f.close(); }
});

test("APR-07 BL-360: upgrading the provider leaves the old approval unavailable and the next search finds the new version", { timeout: 60_000 }, async t => {
  const upgraded: ActionDefinition = { ...write, action: { ...write.action,
    title: "保存笔记（新版）", description: "Store a note with the new project writer" } };
  const reason = "插件已升级，旧调用不要执行";
  const f = await fixture(t, [
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "old call" } } }),
    body => { assert.ok(JSON.stringify(body.messages).includes(reason)); return reply({ name: "find-capabilities", input: {} }); },
    body => {
      const result = body.messages.flatMap((message: { content: unknown }) => Array.isArray(message.content) ? message.content : [])
        .filter((block: { type: string }) => block.type === "tool_result").at(-1);
      const { capabilities } = JSON.parse(result.content);
      const matches = capabilities.filter((item: { provider_id: string; capability_id: string }) =>
        item.provider_id === "51356ef3-5972-4da7-acd6-9636384c01ff" && item.capability_id === write.capability_id);
      // The live Action contract pins the provider; the changed description identifies the upgraded registration.
      assert.deepEqual(matches.map((item: { description: string }) => item.description), [upgraded.action.description]);
      assert.ok(!result.content.includes(upgraded.action.title), "the new display title stays out of the tool result");
      return reply(undefined, "插件已升级，旧的调用没有执行；需要的话我用新版本重新提交。");
    },
  ]);
  try {
    const sent = await f.service.send({ text: "save old call", request_id: "req-00000025" }, { project_ref: f.project });
    const view = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.reviews.length ? v : undefined; }, "review");
    const original = { review_id: view.reviews[0]!.review_id, version: view.reviews[0]!.version };
    // The plugin is disabled, then comes back as a new version, while the change is still waiting for the person.
    f.unregister();
    f.local.actionRegistry(f.project).registerProvider({ provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, definitions: [upgraded],
      handlers: [{ ...upgraded, handle(context, input) { f.notes.prepare("INSERT INTO notes VALUES (?, ?, ?, ?)").run((input as { text: string }).text, context.project_id, context.actor_id, "v2"); return { saved: true }; } }] });
    const held = (await f.service.read(sent.work.work_id)).reviews[0]!;
    assert.equal(held.review_id, original.review_id);
    assert.deepEqual([held.decisions.approve.available, held.decisions.reject.available], [false, true]);
    await assert.rejects(f.service.outcomes.decide(sent.work.work_id, { ...original, decision: "approve" }), { code: "agent.review_not_permitted" });
    assert.equal(f.queue.receipt(original.review_id)?.source, undefined);
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0, "version 1 never runs as version 2");
    await f.service.outcomes.decide(sent.work.work_id, { ...original, decision: "reject", note: reason });
    const done = await until(async () => { const v = await f.service.read(sent.work.work_id); return ["completed", "failed"].includes(v.work.state) ? v : undefined; }, "end");
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0, "finding version 2 does not run it");
    const change = done.rounds[0]!.activity.find(item => item.verb === "change")!;
    assert.deepEqual([change.state, change.reason], ["failed", "declined"]);
    assert.equal(done.work.state, "completed");
  } finally { await f.close(); }
});

test("a stopped round's change that was asked for but never handed over reads as not run; one that was sent stays not known", { timeout: 60_000 }, async t => {
  let clock = Date.now();
  const f = await fixture(t, [() => reply(undefined, "好的。")], { now: () => new Date(clock) });
  try {
    const sent = await f.service.send({ text: "准备一下", request_id: "req-00000081" }, { project_ref: f.project });
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed" || undefined, "completed");
    const work = f.store.get("web-user", sent.work.work_id);
    clock = Date.now() + 1000;
    const began = new Date(clock).toISOString();
    const step = (call_id: string, capability_id: string) => ({ call_id, verb: "change" as const, target: "Notes · Save a note", state: "unknown" as const, capability_id });
    const round = { run_id: "r1", text: "x", materials: [], context: null, started_at: began, phase: "stopped", turns: [], activity: [step("c1", "fixture.notes.write"), step("c2", "fixture.other.write")] } as never;
    const service = f.service.dispatcher as unknown as { settleUnsent(work: unknown, rounds: unknown[]): Array<{ activity: Array<{ state: string; reason?: string }> }>; noteDispatched(work: unknown, view: unknown): void };
    clock += 100;
    service.noteDispatched(work, { capability_id: "fixture.notes.write" });
    const [settled] = service.settleUnsent(work, [round]);
    assert.deepEqual(settled!.activity.map(item => [item.state, item.reason ?? null]), [["unknown", null], ["failed", "interrupted"]]);
  } finally { await f.close(); }
});

test("an object no reader can read keeps the name its page gave it, not its identifier", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [() => reply(undefined, "这个方向刚建好。")]);
  try {
    const sent = await f.service.send({ text: "这个方向做到哪一步了？", request_id: "req-00000061",
      context: { source: { surface: "alchemist", title: "炼金术士" }, object: { kind: "alchemist-direction", id: "direction_d1", title: "给独立开发者的发票整理工具" }, captured_at: new Date().toISOString() } }, { project_ref: f.project });
    const view = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "completed");
    const origin = view.objects.find(object => object.relation === "origin");
    assert.deepEqual([origin?.title, origin?.state], ["给独立开发者的发票整理工具", "unavailable"]);
  } finally { await f.close(); }
});

test("PREP-108-04: a change the stop reaches before it is sent never runs, and the work says it did not run", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [() => reply(undefined, "好的。")]);
  try {
    const sent = await f.service.send({ text: "准备一下", request_id: "req-00000041" }, { project_ref: f.project });
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed" || undefined, "completed");
    const work = f.store.get("web-user", sent.work.work_id);
    const tracked: Array<[string, Promise<unknown>]> = [];
    const authority = assistantRoundActions(f.local, work, undefined, undefined, undefined, (view, call) => { tracked.push([view.capability_id, call]); f.service.dispatcher.trackUnsettled(work, view, call); });
    const client = await authority.actions!("prologue");
    const stopped = new AbortController(); stopped.abort();
    await assert.rejects(client.invoke({ capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff" }, { text: "late" }, stopped.signal), { code: "actions.cancelled" });
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0, "nothing reached the owner");
    assert.deepEqual(tracked.map(([id]) => id), ["fixture.notes.write"]);
    const settled = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.unsettled?.[0]?.state === "not-run" ? v : undefined; }, "not run");
    assert.equal(settled.unsettled![0]!.title, "Notes · Save a note");
    assert.ok(!("action" in settled.unsettled![0]!), "the private receipt stays in the host");
  } finally { await f.close(); }
});

// PWA-136: an effect of unknown outcome is shown as not known and checked, never re-sent.
test("APR-08/11 ADH-12: stopping a change preserves the original unknown effect, then records its owner's late receipt for a freshly authorized round (PWA-136)",
  { timeout: 60_000 }, t => lateWriteReceipt(t, "stop"));
test("APR-08/11 ADH-12: a confirmed handoff reflects the late receipt and allows writes without a manual check",
  { timeout: 60_000 }, t => lateWriteReceipt(t, "carry"));
test("APR-08/11 ADH-12: replay after an SDK commit and a late receipt restores the same successor and original checks",
  { timeout: 60_000 }, t => lateWriteReceipt(t, "replay"));

async function lateWriteReceipt(t: TestContext, scenario: "stop" | "carry" | "replay") {
  const carry = scenario !== "stop";
  const slow: ActionDefinition = { ...write, capability_id: "fixture.slow.write", action: { ...write.action, title: "Save slowly",
    subject_kinds: ["note"], result_subject: { id: "id", revision: "version" },
    output_schema: { type: "object", required: ["id", "version"], properties: { id: { type: "string" }, version: { type: "integer" } } } } };
  let finish!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; }), reached = new Promise<void>(resolve => { entered = resolve; });
  const f = await fixture(t, [
    () => reply({ name: "change-capability", input: { capability_id: "fixture.slow.write", provider_id: "4827fbc7-49e1-4763-b1a2-ef33b7036f57", input: { text: "private-tool-input" } } }),
    ...(carry ? [
      (body: object) => {
        const { data } = roundParts(body);
        assert.deepEqual(roundMaterial(data, "handoff-checks"), [{ title: "Slow · Save slowly", state: "pending" }]);
        assert.ok(!JSON.stringify(body).includes("private-tool-input"));
        return reply({ name: "change-capability", input: { capability_id: write.capability_id,
          provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "different note" } } });
      },
      () => reply(undefined, "Waiting for the original receipt."),
    ] : []),
    body => {
      if (carry) {
        assert.deepEqual(roundMaterial(roundParts(body).data, "handoff-checks"), [{ title: "Slow · Save slowly", state: "completed" }]);
        assert.ok(!JSON.stringify(body).includes("private-tool-input"));
        return reply({ name: "change-capability", input: { capability_id: write.capability_id,
          provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "new after check" } } });
      }
      // ADH-12: the round hears how the change ended, as a fact; not sending it again is the role's to say.
      const { data, role } = roundParts(body);
      assert.deepEqual(roundMaterial(data, "unsettled"), [{
        action: { provider_id: "4827fbc7-49e1-4763-b1a2-ef33b7036f57", capability_id: "fixture.slow.write" }, state: "completed",
      }]);
      assert.doesNotMatch(data, /不要再次提交|never resubmit it|Slow · Save slowly/);
      assert.match(role, /verify what was already done and resume from there without redoing it/);
      return reply(undefined, "上次停止时那条保存后来已完成，不再重复。");
    },
  ]);
  f.local.actionRegistry(f.project).registerProvider({ provider: { provider_id: "4827fbc7-49e1-4763-b1a2-ef33b7036f57", kind: "plugin", title: "Slow" }, definitions: [slow],
    handlers: [{ ...slow, async handle(context, input) {
      await context.beforeEffect?.();
      f.notes.prepare("INSERT INTO notes VALUES (?, ?, ?, ?)").run((input as { text: string }).text, context.project_id, context.actor_id, "slow");
      entered(); await gate;
      return { id: "original-note", version: 1 };
    } }] });
  try {
    const sent = await f.service.send({ text: "save slow", request_id: "req-00000022" }, { project_ref: f.project });
    const held = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.reviews.length ? v : undefined; }, "review");
    const source = sent.work.work_id, project = f.project.project_id;
    const control = { beforeEffect() {}, assertCurrent() {} };
    const before = await f.service.handoff.preview(source, project);
    await f.service.outcomes.decide(sent.work.work_id, { review_id: held.reviews[0]!.review_id, version: held.reviews[0]!.version, decision: "approve" });
    await reached;
    // The write is committed. The person stops while the original owner's receipt is still in flight.
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 1);
    const stopped = await f.service.control(sent.work.work_id, { kind: "stop" });
    assert.equal(stopped.work.state, "stopped");
    const listed = async () => (await f.service.list()).find(item => item.work_id === sent.work.work_id)?.state;
    assert.equal(await listed(), "stopped", "the work list agrees with the conversation while the effect is unresolved");
    const originalRun = { session_id: f.store.get("web-user", sent.work.work_id).session_id!, run_id: sent.run_id! };
    const originalView = await f.adapter.read(originalRun);
    assert.equal(originalView.phase, "reconcile-required");
    assert.ok(originalView.ended_at);
    const change = stopped.rounds[0]!.activity.find(item => item.verb === "change")!;
    assert.deepEqual([change.state, change.reason], ["unknown", undefined]);
    assert.deepEqual(stopped.unsettled?.map(item => [item.title, item.state]), [["Slow · Save slowly", "pending"]]);
    assert.deepEqual([stopped.unsettled![0]!.step, change.settled], [{ run_id: sent.run_id, call_id: change.call_id }, "pending"], "it says which step it was, and the step says it waits");
    const reviewId = held.reviews[0]!.review_id;
    await f.queue.refresh(f.project.project_id);
    assert.ok(f.queue.receipt(reviewId)?.effect_uncertain);
    const lifetime = () => f.adapter.workLifetimes.read(assistantAgentWork(f.store.get("web-user", sent.work.work_id))!.subject), ended = (await lifetime())!;
    assert.equal(ended.lifecycle, "ended");
    const original = { session_id: originalRun.session_id, runtime_id: "prologue" };
    const lifecycle = f.adapter.sessionLifecycle!;
    const asHost = <T>(operation: () => Promise<T>) => f.adapter.withEffect!({ beforeEffect: async () => {}, assert_current() {} }, operation);
    // There was no unknown effect at preview time. Neither the old confirmation nor an empty SDK list can accept it.
    await assert.rejects(f.service.handoff.start(source, project, { revision: before.revision, omit: [] }, control), { code: "assistant.stale" });
    await assert.rejects(asHost(() => lifecycle.handoff!(original, "no-consent", "Check the note")), { code: "SESSION_HANDOFF_BUSY" });
    assert.equal(f.store.successor("web-user", source), undefined);
    assert.equal((await f.adapter.read(originalRun)).phase, "reconcile-required");
    assert.equal(f.requests.length, 1);
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 1);
    let successor: string | undefined;
    if (carry) {
      const writes = await lifecycle.handoffWrites!(original);
      assert.equal(writes.length, 1);
      await assert.rejects(asHost(() => lifecycle.handoff!(original, "changed-dispatch", "Check the note",
        [{ ...writes[0]!, revision: "changed" }])), { code: "actions.conflict" });
      await assert.rejects(asHost(() => lifecycle.handoff!(original, "wrong-run", "Check the note",
        [{ ...writes[0]!, run_id: "another-run" }])), { code: "SESSION_HANDOFF_BUSY" });
      const preview = await f.service.handoff.preview(source, project);
      assert.equal(preview.busy, false);
      assert.deepEqual(preview.facts.filter(item => item.kind === "unknown"), [{ kind: "unknown", text: "Slow · Save slowly" }]);
      assert.ok(!JSON.stringify(preview).includes("private-tool-input"));
      const transfer = (omit: number[]) => f.service.handoff.start(source, project, { revision: preview.revision, omit }, control);
      await assert.rejects(transfer([preview.facts.findIndex(item => item.kind === "unknown")]), { code: "assistant.invalid" });
      if (scenario === "replay") {
        const interrupted = t.mock.method(f.store, "create", () => { throw new Error("Work store unavailable"); }, { times: 1 });
        await assert.rejects(transfer([]), { code: "assistant.needs_check", text_key: "workbench.assistant.error.archive-incomplete" });
        const createInput = interrupted.mock.calls[0]?.arguments[0];
        assert.ok(createInput?.handoff);
        const committed = createInput.handoff;
        assert.equal((await lifecycle.read(original)).view.state, "archived");
        assert.equal(f.store.get("web-user", source).archived, false);
        assert.equal(f.store.successor("web-user", source), undefined);
        assert.deepEqual(committed.checks, [{ effect_id: writes[0]!.effect_id, title: "Slow · Save slowly" }]);
        finish();
        await until(async () => (await f.service.read(source)).unsettled?.[0]?.state === "completed", "late receipt before retry");
        await f.reopen();
        const restored = f.adapter.sessionLifecycle!;
        assert.deepEqual(await restored.handoffWrites!(original), [], "the live unknown set is now empty");
        assert.deepEqual(await f.service.handoff.preview(source, project), preview);
        await assert.rejects(transfer([preview.facts.findIndex(item => item.kind === "request")]),
          { code: "actions.conflict", text_key: "workbench.handoff.conflict" });
        assert.equal(f.store.successor("web-user", source), undefined);
        const next = await transfer([]);
        assert.deepEqual(await transfer([]), next);
        assert.deepEqual(f.store.get("web-user", next.work_id).handoff, committed);
        const replay = await asHost(() => restored.handoff!(original, committed.key, "Check the note",
          [{ ...writes[0]!, revision: "stale-after-settlement" }]));
        assert.equal(replay.session_id, committed.session_id);
        assert.deepEqual(replay.checkFirst, [writes[0]!.effect_id], "the SDK receipt is replayed without acknowledging a second list");
        assert.deepEqual((await f.service.read(next.work_id)).handoff_checks, [{ title: "Slow · Save slowly", state: "completed" }]);
        assert.equal((await f.service.read(source)).work.archived, true);
        assert.equal(f.store.get("web-user", source).handoff_preview, undefined);
        assert.equal(f.requests.length, 1);
        assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 1);
        return;
      }
      const next = await transfer([]);
      successor = next.work_id;
      assert.deepEqual(await transfer([]), next);
      assert.equal((await f.service.read(source)).work.archived, true);
      const fresh = await f.service.read(successor);
      assert.deepEqual(fresh.handoff_checks, [{ title: "Slow · Save slowly", state: "pending" }]);
      assert.ok(!JSON.stringify(f.store.get("web-user", successor).handoff).includes("private-tool-input"));
      assert.equal(fresh.problem, undefined);
      await assert.rejects(f.service.handoff.check(successor, "wrong-project", 0, control), { code: "assistant.scope" });
      await assert.rejects(f.service.handoff.check(successor, project, 1, control), { code: "assistant.stale" });
      const ref = { runtime_id: original.runtime_id, session_id: fresh.work.session_id! };
      const { owner } = await lifecycle.read(ref);
      const other = { ...owner, actor_id: "another-person" };
      const effect = writes[0]!.effect_id;
      await assert.rejects(lifecycle.checkHandoffWrite!(original, owner, effect), { code: "agent.history_scope" });
      await assert.rejects(lifecycle.checkHandoffWrite!(ref, other, effect), { code: "agent.history_scope" });
      await assert.rejects(lifecycle.readHandoffWrites!(ref, other), { code: "agent.history_scope" });
      assert.deepEqual((await f.service.read(successor)).handoff_checks, fresh.handoff_checks);
      assert.equal(f.requests.length, 1, "handoff and checking do not start a model");
      await f.service.send({ work_id: successor, text: "Write a different note", request_id: "try-write-paused" }, {});
      const paused = await until(async () => {
        const view = await f.service.read(next.work_id);
        return view.rounds[0]?.ended_at || view.reviews.length ? view : undefined;
      }, "paused write");
      assert.equal(paused.reviews.length, 0, "SDK stopped a new write before approval");
      assert.equal(paused.rounds[0]!.activity.some(item => item.verb === "change" && item.state === "failed"), true);
      assert.deepEqual(f.seen, []);
      assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 1);
    }
    // The owner finishes after all: it happened once, and the work says so.
    finish();
    if (successor) {
      const view = await until(async () => {
        const current = await f.service.read(successor!);
        return current.handoff_checks?.[0]?.state === "completed" ? current : undefined;
      }, "late receipt reaches the successor without a manual check");
      assert.deepEqual(view.handoff_checks, [{ title: "Slow · Save slowly", state: "completed" }]);
    }
    const settled = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.unsettled?.[0]?.state === "completed" ? v : undefined; }, "the owner's late answer");
    assert.ok(settled.unsettled![0]!.settled_at);
    assert.equal(settled.rounds[0]!.activity.find(item => item.verb === "change")!.settled, "completed");
    const signedIn = { beforeEffect() {}, assertCurrent() {} }, revoked = { beforeEffect() {}, assertCurrent() { throw new ActionError("test.revoked", "Signed out", { kind: "forbidden", text_key: "common.error.forbidden" }); } };
    if (!carry) assert.deepEqual((await f.service.checkSteps(sent.work.work_id, sent.run_id!, signedIn)).steps, [{ call_id: change.call_id, outcome: "completed" }], "checking reads the same receipt");
    await assert.rejects(f.service.checkSteps(sent.work.work_id, sent.run_id!, revoked), { code: "test.revoked" }, "C-09: nothing is asked or kept once the person may not");
    await assert.rejects(f.service.checkSteps(sent.work.work_id, "another-run", signedIn), { code: "assistant.scope" });
    assert.equal(settled.work.state, "stopped", "the owner's late receipt does not restart this work");
    assert.equal(settled.work.archived, carry, "a late receipt preserves the original conversation's archive state");
    if (successor) {
      const active = (await f.service.list()).map(item => item.work_id);
      assert.ok(active.includes(successor), "the successor remains active");
      assert.ok(!active.includes(source), "the archived original must not reappear in the active list");
    } else assert.equal(await listed(), "stopped");
    assert.equal(settled.objects.some(object => object.relation === "result"), false, "the old grant cannot publish a result relation");
    const receipt = await until(async () => {
      await f.queue.refresh(f.project.project_id);
      const receipt = f.queue.receipt(reviewId);
      return receipt?.effect_settled ? receipt : undefined;
    }, "original SDK receipt settled");
    assert.equal(receipt.effect_uncertain, undefined);
    assert.deepEqual(receipt.source, { kind: "person", actor_id: "web-user" });
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 1);
    if (successor) {
      const saved = f.store.get("web-user", successor).handoff!;
      assert.deepEqual(saved.checks, [{ effect_id: saved.checks[0]!.effect_id, title: "Slow · Save slowly" }]);
      await f.reopen();
      assert.deepEqual((await f.service.read(successor)).handoff_checks, [{ title: "Slow · Save slowly", state: "completed" }]);
      const replay = await asHost(() => f.adapter.sessionLifecycle!.handoff!(original, saved.key, "Check the note"));
      assert.equal(replay.session_id, saved.session_id);
      assert.deepEqual(replay.checkFirst, saved.checks.map(check => check.effect_id));
      assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 1, "only the original write ran");
      await f.service.send({ work_id: successor, text: "Save the second note", request_id: "after-check-write" }, {});
      const review = await until(async () => (await f.service.read(successor!)).reviews[0], "new write allowed after check");
      assert.notEqual(review.review_id, reviewId);
      await f.service.outcomes.decide(successor, { review_id: review.review_id, version: review.version, decision: "approve" });
      await until(() => f.seen.length === 1, "separate approved write");
      assert.deepEqual(f.seen, [{ text: "new after check" }]);
      assert.deepEqual(await f.service.handoff.check(successor, project, 0, control), { state: "completed" });
      assert.deepEqual(await f.service.handoff.check(successor, project, 0, control), { state: "completed" });
      assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes WHERE audit='slow'").get()!.n, 1);
      return;
    }
    const refreshed = await f.service.handoff.preview(source, project);
    assert.equal(refreshed.facts.some(item => item.kind === "unknown"), false);
    assert.equal(refreshed.busy, false, "a settled receipt is no longer a handoff blocker");
    const nextRequest = { work_id: sent.work.work_id, text: "继续", request_id: "req-00000023" };
    await assert.rejects(f.service.send(nextRequest, {}), { code: "agent.work_ended" });
    assert.equal(f.requests.length, 1);
    await f.service.send(nextRequest, { own_act: true });
    assert.equal((await lifetime())!.lifecycle, "open");
    const next = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.rounds.length === 2 && v.work.state === "completed" ? v : undefined; }, "next round");
    assert.equal(next.unsettled, undefined, "told, so no longer listed");
    assert.equal(next.rounds.find(round => round.run_id === sent.run_id)!.activity.find(item => item.verb === "change")!.settled, "completed", "the step keeps its owner's answer after another round");
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 1, "exactly one effect");
  } finally { finish(); await f.close(); }
}

test("APR-08/11: stopping after the SDK permit but before ActionService invocation closes the original effect as unsent", { timeout: 60_000 }, async t => {
  const entered = Promise.withResolvers<void>(), continueCall = Promise.withResolvers<void>();
  const f = await fixture(t, [() => reply({ name: "change-capability", input: { capability_id: write.capability_id, provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "unsent" } } })]);
  const authority = f.ports.authority;
  f.ports.authority = async (...scope) => {
    const original = await authority(...scope);
    return { ...original, actions: async (...runtime) => {
      const client = await original.actions!(...runtime);
      return { ...client, async invoke(...call) {
        if (call[0].capability_id === write.capability_id && call[4]) {
          entered.resolve();
          await continueCall.promise;
        }
        return client.invoke(...call);
      } };
    } };
  };
  try {
    const sent = await f.service.send({ text: "Save the note", request_id: "unsent-action-01" }, { project_ref: f.project });
    const pending = await until(async () => (await f.service.read(sent.work.work_id)).reviews[0], "approval");
    await f.service.outcomes.decide(sent.work.work_id, { review_id: pending.review_id, version: pending.version, decision: "approve" });
    await entered.promise;
    await f.service.control(sent.work.work_id, { kind: "stop" });
    await f.queue.refresh(f.project.project_id);
    assert.ok(f.queue.receipt(pending.review_id)?.effect_uncertain);
    continueCall.resolve();
    const refused = await until(async () => {
      await f.queue.refresh(f.project.project_id);
      // The receipt is read in the language of whoever reads it (a Host process always has its words installed).
      const receipt = inAssistantPage("zh", () => f.queue.receipt(pending.review_id));
      return receipt?.effect_error ? receipt : undefined;
    }, "the SDK's original not-dispatched receipt");
    assert.deepEqual(refused.effect_error?.text, { owner: "workbench", key: "workbench.prologue.error.not-run" });
    assert.equal(refused.effect_uncertain, undefined);
    assert.deepEqual(f.calls, []);
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);
    assert.equal(f.requests.length, 1);
  } finally { continueCall.resolve(); await f.close(); }
});

test("APR-08/11: an owner reply after adapter shutdown cannot write through its released storage owner", { timeout: 60_000 }, async t => {
  const entered = Promise.withResolvers<void>(), returnReceipt = Promise.withResolvers<void>();
  const action = { ...write, capability_id: "fixture.closing.write" };
  const f = await fixture(t, [() => reply({ name: "change-capability", input: { capability_id: action.capability_id, provider_id: "52e27d55-0a3b-4b78-b4dc-c3237babf4fa", input: { text: "already committed" } } })]);
  let next: Awaited<ReturnType<typeof createPrologueNodeAdapter>> | undefined;
  f.local.actionRegistry(f.project).registerProvider({ provider: { provider_id: "52e27d55-0a3b-4b78-b4dc-c3237babf4fa", kind: "plugin", title: "Closing" }, definitions: [action],
    handlers: [{ ...action, async handle(context) {
      await context.beforeEffect();
      f.notes.prepare("INSERT INTO notes VALUES (?, ?, ?, ?)").run("committed", context.project_id, context.actor_id, "original");
      entered.resolve();
      await returnReceipt.promise;
      return { saved: true };
    } }] });
  const history = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["assistant-guided", "board", "elsewhere", "p", "project"] }) });
  try {
    const sent = await f.service.send({ text: "Save before close", request_id: "close-receipt-01" }, { project_ref: f.project });
    const pending = await until(async () => (await f.service.read(sent.work.work_id)).reviews[0], "approval");
    await f.service.outcomes.decide(sent.work.work_id, { review_id: pending.review_id, version: pending.version, decision: "approve" });
    await entered.promise;
    await f.service.control(sent.work.work_id, { kind: "stop" });
    await f.adapter.close();
    next = await createPrologueNodeAdapter({ permissions: history.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-test", appVersion: "1.0.0" }, storageRoot: join(f.home, "sdk"), reviewQueue: history, modelConfiguration: async () => null });
    returnReceipt.resolve();
    await until(() => f.store.unsettled("web-user", sent.work.work_id).some(change => change.state === "completed") || undefined, "the old action owner's reply");
    await history.refresh(f.project.project_id);
    const saved = history.receipt(pending.review_id);
    assert.ok(saved?.effect_uncertain, "the old adapter never closed the original dispatch after losing storage ownership");
    assert.equal(saved.effect_settled, false);
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 1);
  } finally { returnReceipt.resolve(); await next?.close(); history.close(); await f.close(); }
});

test("a round that moves nothing forward stops there, keeps what it did, says so in words, and the next round goes on", { timeout: 60_000 }, async t => {
  const look = () => reply({ name: "read-capability", input: { capability_id: "fixture.notes.count", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: {} } });
  const stillCounting = [look, () => reply(undefined, "还在数。")];
  // The round already holds its work's own step: it lists what is under it, and reports on that.
  const boardOf = (body: any) => /Conversation board: ([\w-]+)/.exec(JSON.stringify(body.messages))![1]!;
  const report = (state: string, note: string) => (body: any) => reply({ name: "board-report", input: { board: boardOf(body), node: "count", state, note,
    version: Number([...JSON.stringify(body.messages).matchAll(/at version (\d+)/g)].at(-1)![1]) } });
  const f = await fixture(t, [
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "kept" } } }),
    body => reply({ name: "board-plan", input: { board: boardOf(body), nodes: [{ id: "count", title: "Count the notes" }] } }),
    // The first reply comes after a write and a new step; the three after it only read the same count again.
    ...stillCounting, ...stillCounting, ...stillCounting, ...stillCounting,
    body => reply({ name: "board-read", input: { board: boardOf(body) } }),
    report("running", "Counting again."), report("succeeded", "One note."),
    () => reply(undefined, "一共一条。"),
  ]);
  const settled = (round: number) => until(async () => { const v = await f.service.read(sent.work.work_id); return v.rounds.length === round && ["completed", "failed", "stopped"].includes(v.work.state) ? v : undefined; }, "the round's end");
  let sent!: Awaited<ReturnType<typeof f.service.send>>;
  try {
    sent = await f.service.send({ text: "save kept, then keep counting", request_id: "req-00000026" }, { project_ref: f.project });
    const held = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.reviews.length ? v : undefined; }, "review");
    await f.service.outcomes.decide(sent.work.work_id, { review_id: held.reviews[0]!.review_id, version: held.reviews[0]!.version, decision: "approve" });
    const done = await settled(1);
    assert.equal(done.work.state, "failed");
    assert.match(done.rounds[0]!.stop_reason ?? "", /仍无进展.*已完成的工作均已保留/);
    assert.equal(f.requests.length, 10, "three replies in a row that changed nothing end it");
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 1, "what it did before it stopped stays");
    assert.ok(done.objects.length === 0 || done.objects.every(object => object.relation !== "result" || object.state !== "missing"));
    const again = await f.service.send({ work_id: sent.work.work_id, text: "继续", request_id: "req-00000027" }, {});
    assert.equal(again.outcome, "started", "it ends a round, not the work");
    assert.equal((await settled(2)).work.state, "completed", "the next round takes the same step up and finishes it");
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 1);
  } finally { await f.close(); }
});

for (const note of ["先别存", undefined]) test(`the person's 拒绝 reaches only the current round once, ${note ? "with" : "without"} a reason, and nothing runs`, { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "no" } } }),
    () => reply(undefined, "好的，没有保存。"),
  ]);
  try {
    const sent = await f.service.send({ text: "save no", request_id: "req-00000028" }, { project_ref: f.project });
    const held = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.reviews.length ? v : undefined; }, "review");
    await f.service.outcomes.decide(sent.work.work_id, { review_id: held.reviews[0]!.review_id, version: held.reviews[0]!.version, decision: "reject", note });
    const done = await until(async () => { const v = await f.service.read(sent.work.work_id); return ["completed", "failed"].includes(v.work.state) ? v : undefined; }, "end");
    const next = f.requests[1];
    const event = roundEvent(JSON.stringify(next), "HOST");
    assert.ok(event);
    assert.equal(event.source, "review-rejected");
    assert.deepEqual(event.target, { tool: "change-capability", capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff" });
    assert.equal(event.reason, note ?? null);
    assert.equal(event.review_id, held.reviews[0]!.review_id);
    assert.doesNotMatch(JSON.stringify(next.system), /先别存/);
    assert.equal(JSON.stringify(next.messages).split("先别存").length - 1, note ? 1 : 0);
    assert.equal(JSON.stringify(next.messages).split(event.review_id).length - 1, 1);
    const work = f.store.get("web-user", sent.work.work_id);
    const session = await f.adapter.readSession({ session_id: work.session_id!, runtime_id: "prologue" });
    assert.deepEqual(session.queued_inputs, []);
    assert.equal(homePrompts(f.home).uses("system:agent-host/review.revise").length, 1);
    assert.equal(f.requests.length, 2, "one continuation, no provider retry");
    assert.equal(done.rounds[0]!.activity.find(item => item.verb === "change")?.reason, "declined");
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);
    // CUI-25: what the Host told the model stays with the model. The step says it was declined; the wording, the fence and the
    // review's id are in no turn, live or read back from the runtime's own record after a restart.
    const run = { ...work.session_id && { session_id: work.session_id }, runtime_id: "prologue", run_id: done.rounds[0]!.run_id } as Parameters<typeof f.adapter.read>[0];
    const clean = (turns: readonly { kind: string; text: string }[], from: string) => {
      const shown = turns.filter(turn => turn.kind !== "system").map(turn => turn.text).join("\n");
      for (const internal of ["The person declined this action", "BEGIN_HOST_", "review-rejected", held.reviews[0]!.review_id]) assert.ok(!shown.includes(internal), `${from}: ${internal}`);
      assert.ok(turns.some(turn => turn.kind === "assistant" && turn.text === "好的，没有保存。"), from);
    };
    clean(done.rounds[0]!.turns, "the Assistant's page");
    const live = await f.adapter.read(run);
    clean(live.turns, "the live round");
    const told = live.turns.find(turn => turn.kind === "notice")!;
    assert.deepEqual([told.text, told.notice, told.steer?.state], ["", "review-declined", "read"], "the record still says the decision reached the model");
    await f.reopen();
    clean((await f.service.read(sent.work.work_id)).rounds[0]!.turns, "the Assistant's page after a restart");
    const read = await f.adapter.read(run);
    clean(read.turns, "read back after a restart");
    assert.deepEqual(read.turns.map(turn => [turn.kind, turn.text, turn.notice]), live.turns.map(turn => [turn.kind, turn.text, turn.notice]), "live and restored say the same");
  } finally { await f.close(); }
});

// CUI-25: what goes along to the model (materials, their fence, the Host's instructions) is in no turn; the words are, as they were written.
test("a supplement with a selection shows the person's or the page's own words in the round, and only the model gets the rest", { timeout: 60_000 }, async t => {
  const hold = Promise.withResolvers<void>();
  const f = await fixture(t, [async () => { await hold.promise; return reply(undefined, "好的。"); }, () => reply(undefined, "都看到了。")]);
  try {
    const first = await f.service.send({ text: "整理周报", request_id: "note-boundary-1" }, { project_ref: f.project });
    const selection = (text: string) => ({ source: { surface: "notes", title: "周报" }, selection: { text }, captured_at: new Date().toISOString() });
    const typed = "  只改\n  第二段  ", page = "我已把浏览器交还给你";
    const offered = { input_id: "note-boundary-2", text: typed, written_by: "person" as const, occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID };
    const mine = await f.service.send({ work_id: first.work.work_id, text: typed, context: selection("SELECTED_BY_PERSON"), request_id: "note-boundary-2" }, { original_input: offered });
    const pages = await f.service.send({ work_id: first.work.work_id, text: page, context: selection("SENT_BY_PAGE"), request_id: "note-boundary-3", written_by: "page" }, {});
    assert.deepEqual([mine.outcome, pages.outcome], ["steered", "steered"]);
    hold.resolve();
    const done = await until(async () => { const v = await f.service.read(first.work.work_id); return v.work.state === "completed" ? v : undefined; }, "end");
    const heard = JSON.stringify(f.requests.at(-1)!.messages);
    assert.ok(heard.includes("SELECTED_BY_PERSON") && heard.includes("SENT_BY_PAGE"), "the model gets both selections");
    const work = f.store.get("web-user", first.work.work_id);
    const run = { session_id: work.session_id!, runtime_id: "prologue", run_id: done.rounds[0]!.run_id } as Parameters<typeof f.adapter.read>[0];
    const check = async (from: string) => {
      const view = await f.service.read(first.work.work_id), record = await f.adapter.read(run);
      assert.deepEqual(view.rounds[0]!.turns.filter(turn => turn.steer).map(turn => [turn.kind, turn.text]), [["user", typed], ["notice", page]], from);
      assert.deepEqual(record.turns.filter(turn => turn.steer).map(turn => [turn.kind, turn.text]), [["notice", typed], ["notice", page]], from);
    };
    await check("live");
    await f.reopen();
    await check("after a restart");
  } finally { hold.resolve(); await f.close(); }
});

test("new rounds keep running and add their receipts to today's and the work's usage", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [() => reply(undefined, "收到。"), () => reply(undefined, "已接续。")]);
  try {
    const sent = await f.service.send({ text: "开始整理", request_id: "usage-first-round" }, { project_ref: f.project });
    const finished = async () => {
      const view = await f.service.read(sent.work.work_id);
      return view.work.state === "completed" ? view : undefined;
    };
    const first = await until(finished, "first receipt");
    assert.ok(first.usage && first.usage.tokens > 0);
    const prior = { work_id: sent.work.work_id, run_id: "earlier-receipt", ended_at: new Date().toISOString(), input: 2_500_000, output: 0, cached_input: 0, coverage: { input: "reported", output: "reported", cached_input: "unknown" } as const };
    f.store.usage.record("web-user", prior);
    const before = await f.service.usage.today();
    const again = await f.service.send({ work_id: sent.work.work_id, text: "接着整理", request_id: "usage-next-round" }, {});
    assert.equal(again.outcome, "started");
    const next = await until(finished, "next receipt");
    const receipt = next.rounds.at(-1)?.usage;
    assert.ok(receipt && next.usage);
    assert.equal(next.usage.tokens, first.usage.tokens + prior.input + receipt.tokens.input + receipt.tokens.output);
    const today = await f.service.usage.today();
    assert.equal(today.input, before.input + receipt.tokens.input);
    assert.equal(today.output, before.output + receipt.tokens.output);
    assert.deepEqual(await f.service.usage.today(), today, "reading the receipts again adds nothing");
  } finally { await f.close(); }
});

/** The fixture's job actions: a command that starts a research run in the background, and the status query it declares. */
function jobActions(state: { value: string }) {
  const start: ActionDefinition = { capability_id: "fixture.jobs.start", operation: "command", action: { title: "Start research", description: "Start a research run in the background", kind: "operation", effect: "local_write", scope: "project",
    audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object", properties: { topic: { type: "string", title: "主题" } }, required: ["topic"] },
    output_schema: { type: "object", properties: { run: { type: "object", properties: { jobId: { type: "string" } } } } },
    background_job: { status: { capability_id: "fixture.jobs.status" }, id: "run.jobId", input: "id", state: "status", done: ["completed"], failed: ["failed"] } } };
  const status: ActionDefinition = { capability_id: "fixture.jobs.status", operation: "query", action: { title: "Job status", description: "Read a research run's status", kind: "query", effect: "read", scope: "project",
    audiences: ["agent", "user"], permissions: [], subject_kinds: [], input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    output_schema: { type: "object", properties: { status: { type: "string" } } } } };
  let next = 0, looked = 0;
  return { started: () => next, looks: () => looked, provider: { provider: { provider_id: "b3596e29-a4af-47c7-be6f-c26022b0e278", kind: "plugin" as const, title: "Research" }, definitions: [start, status],
    handlers: [{ ...start, handle: () => ({ run: { jobId: `job-${++next}` } }) }, { ...status, handle: () => { looked++; return { status: state.value }; } }] } };
}

/** The work's graph looks at its jobs every second here (the Assistant asks after 15 s, at most every 5 minutes). */
function lookOften(f: Awaited<ReturnType<typeof fixture>>) {
  const works = f.host.adapter("prologue").collaboration!.boards!, follow = works.follow.bind(works);
  works.follow = input => follow({ ...input, every: { first_ms: 1000, max_ms: 1000 } });
}

test("W2-18-JOB-01: background work a round or a card starts is followed on the work's graph to its end; the person is told once, the card says how it ended, and the next round hears it exactly once", { timeout: 90_000 }, async t => {
  const state = { value: "running" };
  const f = await fixture(t, [
    () => reply({ name: "change-capability", input: { capability_id: "fixture.jobs.start", provider_id: "b3596e29-a4af-47c7-be6f-c26022b0e278", input: { topic: "市场" } } }),
    () => reply(undefined, "已开始研究，后台进行中。"),
    body => { assert.deepEqual(roundMaterial(JSON.stringify(body.messages), "jobs"), [{ action: { provider_id: "b3596e29-a4af-47c7-be6f-c26022b0e278", capability_id: "fixture.jobs.status" }, job_id: "job-1", state: "done" }]); return reply(undefined, "研究已完成。"); },
    body => { assert.equal(roundSourceTexts(JSON.stringify(body.messages)).filter(text => text.includes('"material_id":"jobs"')).length, 1, "told once"); return reply({ name: "suggest-action", input: { title: "再研究一次", summary: "再开一轮研究", capability_id: "fixture.jobs.start", provider_id: "b3596e29-a4af-47c7-be6f-c26022b0e278", input: { topic: "成本" } } }); },
    () => reply(undefined, "给了一个按钮。"),
  ]);
  const jobs = jobActions(state);
  f.local.actionRegistry(f.project).registerProvider(jobs.provider);
  lookOften(f);
  const waited = t.mock.method(f.service.changeWaits, "lookAfter");
  try {
    assert.equal(await f.service.notices.attachSchedule(), true);
    const sent = await f.service.send({ text: "开始一轮市场研究", request_id: "req-00000034" }, { project_ref: f.project });
    const held = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.reviews.length ? v : undefined; }, "review");
    await f.service.outcomes.decide(sent.work.work_id, { review_id: held.reviews[0]!.review_id, version: held.reviews[0]!.version, decision: "approve" });
    // The work was new when the job started: its graph, opened for its first round, follows it all the same.
    let view = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" && v.jobs?.length ? v : undefined; }, "job followed");
    assert.deepEqual(view.jobs!.map(job => [job.title, job.job_id, job.state]), [["Research · Start research", "job-1", "running"]]);
    const graph = await f.host.adapter("prologue").collaboration!.boards!.read(f.store.get("web-user", sent.work.work_id).taskboard_id!);
    assert.deepEqual(graph.filter(node => node.job).map(node => [node.parent, node.session_id, node.state]), [["work", undefined, "running"]], "one step under the root that no session holds");
    await until(() => jobs.looks() > 0, "the owner is asked");
    state.value = "completed";
    view = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.jobs?.[0]?.state === "completed" ? v : undefined; }, "job ended");
    assert.equal(typeof view.jobs![0]!.ended_at, "string");
    // Whether its work waits for it is looked at right then, and not at the next minute.
    const ended = { subject: { plugin_uuid: "b3596e29-a4af-47c7-be6f-c26022b0e278", kind: "background_job", id: "job-1" }, state: "done", revision: "done" };
    await until(() => waited.mock.callCount() > 0, "what waits for it is looked at");
    assert.deepEqual(waited.mock.calls[0]!.arguments, [{ work_id: sent.work.work_id }]);
    assert.deepEqual(await f.service.jobs.stands(f.store.get("web-user", sent.work.work_id), "job-1"), { ...ended, title: "Research · Start research" });
    assert.equal(await f.service.jobs.stands(f.store.get("web-user", sent.work.work_id), "job-1", "another"), undefined);
    await until(() => toldNow(f.store.notices).some(notice => notice.work_id === sent.work.work_id && /后台任务「.+」已完成/.test(noticeText(notice))), "the person is told");
    assert.match(noticeText(toldNow(f.store.notices).find(notice => notice.work_id === sent.work.work_id && /后台任务「.+」已完成/.test(noticeText(notice)))!), /后台任务「Research · Start research」已完成。/);
    await f.service.send({ work_id: sent.work.work_id, text: "研究怎么样了", request_id: "req-00000035" }, {});
    await until(async () => { const v = await f.service.read(sent.work.work_id); return v.rounds.length === 2 && v.work.state === "completed" ? v : undefined; }, "second round");

    // A card that starts a job stays running until the job ends, then says how it ended.
    state.value = "running";
    await f.service.send({ work_id: sent.work.work_id, text: "给我一个再研究一次的按钮", request_id: "req-00000036" }, {});
    const withCard = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.rounds.length === 3 && v.work.state === "completed" && v.cards.length ? v : undefined; }, "card");
    // Looking a job up is for no turn; a pressed card is for the turn it was suggested in (S-plugin-context).
    const authority = f.ports.authority, turns: unknown[] = [], looked = jobs.looks();
    f.ports.authority = (...args) => { turns.push((args[6] as { text?: string } | undefined)?.text); return authority(...args); };
    const ran = await f.service.offers.runCard(sent.work.work_id, withCard.cards[0]!.card_id, { revision: withCard.cards[0]!.revision });
    assert.deepEqual(turns.filter(Boolean), ["给我一个再研究一次的按钮"]);
    turns.length = 0;
    await until(() => jobs.looks() > looked, "the new job is looked up");
    assert.deepEqual([...new Set(turns)], [undefined]);
    assert.deepEqual([ran.status, outcomeOf(ran)], ["running", "已在后台运行。"]);
    assert.equal((await f.service.read(sent.work.work_id)).jobs!.find(job => job.job_id === "job-2")?.card_id, ran.card_id);
    state.value = "failed";
    const after = await until(async () => { const card = (await f.service.read(sent.work.work_id)).cards.find(one => one.card_id === ran.card_id)!; return card.status !== "running" ? card : undefined; }, "the card settles");
    assert.equal(after.status, "failed");
    assert.match(outcomeOf(after) ?? "", /^后台任务「.+」失败$/, "the card says how the job ended, as the notice does");
    assert.equal(toldNow(f.store.notices).filter(notice => /后台/.test(noticeText(notice))).length, 2, "one notice for each job's end");
  } finally { await f.close(); }
});

test("same-numbered jobs are delivered once per provider, including after a temporary board read failure", { timeout: 60_000 }, async t => {
  const first = { value: "completed" }, later = { value: "running" };
  const f = await fixture(t, Array.from({ length: 5 }, () => () => reply(undefined, "收到。")));
  try {
    const research = jobActions(first).provider, accounting = jobActions(later).provider;
    accounting.provider = { ...accounting.provider, provider_id: "dfee1210-46c9-4213-9858-afdea7d1789c", title: "Accounting" };
    for (const entry of [research, accounting]) f.local.actionRegistry(f.project).registerProvider(entry);
    lookOften(f);
    assert.equal(await f.service.notices.attachSchedule(), true);
    const sent = await f.service.send({ text: "核对任务", request_id: "jobs-initial" }, { project_ref: f.project });
    const work_id = sent.work.work_id;
    const finished = (round: number) => until(async () => {
      const view = await f.service.read(work_id);
      return view.rounds.length === round && view.work.state === "completed";
    }, "completed round " + round);
    await finished(1);
    const work = f.store.get("web-user", work_id);
    for (const entry of [research, accounting]) {
      const start = entry.definitions[0]!;
      const view: ActionView = { capability_id: start.capability_id, operation: "command", action: start.action!, provider: entry.provider, availability: { available: true } };
      assert.ok(await f.service.jobs.follow(work, view, { run: { jobId: "1" } }));
    }
    const ask = async (round: number) => {
      await f.service.send({ work_id, text: "查看进度", request_id: "jobs-status-" + round }, {});
      await finished(round);
      return roundMaterial(JSON.stringify(f.requests.at(-1).messages), "jobs-running");
    };
    /** How the jobs of each round ended, as its rounds were told. */
    const endings = () => roundSourceTexts(JSON.stringify(f.requests.at(-1).messages)).filter(text => text.includes('"material_id":"jobs"')).map(text => JSON.parse(text.slice(text.indexOf("\n\n") + 2)));
    await until(async () => (await f.service.read(work_id)).jobs?.some(job => job.state === "completed"), "first result");
    const second = await ask(2);
    const job = (provider_id: string, state: string) => ({
      action: { provider_id, capability_id: "fixture.jobs.status" }, job_id: "1", state,
    });
    assert.deepEqual([second, endings()], [[job(accounting.provider.provider_id, "running")], [[job(research.provider.provider_id, "done")]]]);
    later.value = "failed";
    await until(async () => (await f.service.read(work_id)).jobs?.some(job => job.state === "failed"), "second result");
    const boards = f.adapter.collaboration!.boards!;
    const read = boards.read;
    let misses = 0;
    try {
      boards.read = async () => { misses++; throw new Error("temporary board failure"); };
      assert.deepEqual([await ask(3), endings().length], [second, 1], "a board that cannot be read ends nothing: what was told stands");
      assert.ok(roundMaterial(JSON.stringify(f.requests.at(-1).messages), "jobs-running:unread"));
      assert.ok(misses > 0);
    } finally { boards.read = read; }
    for (const round of [4, 5]) assert.deepEqual([await ask(round), endings()], [undefined, [[job(research.provider.provider_id, "done")], [job(accounting.provider.provider_id, "failed")]]], "nothing runs any more, and each ending was told once");
  } finally { await f.close(); }
});

test("W2-18-JOB-02: running a card whose action starts a background job follows that job once, as the card's own: one step, one notice", { timeout: 60_000 }, async t => {
  const state = { value: "running" };
  const f = await fixture(t, [
    () => reply({ name: "suggest-action", input: { title: "研究一次", summary: "开一轮研究", capability_id: "fixture.jobs.start", provider_id: "b3596e29-a4af-47c7-be6f-c26022b0e278", input: { topic: "成本" } } }),
    () => reply(undefined, "给了一个按钮。"),
  ]);
  const jobs = jobActions(state);
  f.local.actionRegistry(f.project).registerProvider(jobs.provider);
  lookOften(f);
  try {
    assert.equal(await f.service.notices.attachSchedule(), true);
    const sent = await f.service.send({ text: "给我一个研究按钮", request_id: "req-00000037" }, { project_ref: f.project });
    const withCard = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" && v.cards.length ? v : undefined; }, "card");
    const ran = await f.service.offers.runCard(sent.work.work_id, withCard.cards[0]!.card_id, { revision: withCard.cards[0]!.revision });
    assert.deepEqual([ran.status, outcomeOf(ran), jobs.started()], ["running", "已在后台运行。", 1]);
    // One start, one followed job: the change's own report and the card name it at once, and it is the card's.
    const graph = await f.host.adapter("prologue").collaboration!.boards!.read(f.store.get("web-user", sent.work.work_id).taskboard_id!);
    assert.equal(graph.filter(node => node.job).length, 1);
    assert.deepEqual((await f.service.read(sent.work.work_id)).jobs!.map(job => [job.job_id, job.card_id ?? null]), [["job-1", ran.card_id]]);
    state.value = "completed";
    const after = await until(async () => { const card = (await f.service.read(sent.work.work_id)).cards.find(one => one.card_id === ran.card_id)!; return card.status !== "running" ? card : undefined; }, "the card settles");
    assert.equal(after.status, "done");
    assert.match(outcomeOf(after) ?? "", /^后台任务「.+」已完成。$/, "the card says how the job ended, as the notice does");
    await until(() => toldNow(f.store.notices).some(notice => /后台任务「.+」已完成/.test(noticeText(notice))), "the person is told");
    // The Assistant built again on the same Home (as after a restart) hears every job that has ended at once: still one notice.
    const again = new AssistantService(f.store, f.ports, "web-user");
    try {
      assert.equal(await again.notices.attachSchedule(), true);
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.equal(toldNow(f.store.notices).filter(notice => /后台任务「.+」已完成/.test(noticeText(notice))).length, 1, "one completion notice");
    } finally { again.continuations.close(); }
  } finally { await f.close(); }
});
test("H1: plugin deadlines are optional, an older work resumes follow-up, and the person can stop just that wait", t => withObservedSdk(t, import.meta.url, async sdk => {
  const f = await fixture(t, [], { model: false, now: () => new Date(Date.now() + 24 * 3600_000) });
  try {
    const jobs = jobActions({ value: "running" }).provider;
    f.local.actionRegistry(f.project).registerProvider(jobs);
    const session = await f.adapter.createSession({ project_id: f.project.project_id, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "installed", actor_id: "web-user", title: "Work", role_id: "assistant" });
    const work = f.store.create({ actor_id: "web-user", title: "Work", scope: f.project.project_id, project_ref: f.project, origin: null });
    assert.equal(f.service.notices.hasTimedWork(), false);
    const { taskboard_id } = await f.adapter.collaboration!.boards!.open({ session_id: session.session_id, title: "Work" });
    f.store.update("web-user", work.work_id, null, { taskboard_id, session_id: session.session_id });
    const start = jobs.definitions[0]!;
    const view: ActionView = { capability_id: start.capability_id, operation: "command", action: start.action!, provider: jobs.provider, availability: { available: true } };
    const open = await f.service.jobs.follow(work, view, { run: { jobId: "open" } });
    const before = (await sdk().readClock()).wallTimeMs;
    const timed = await f.service.jobs.follow(work, { ...view, action: { ...view.action, background_job: { ...view.action.background_job!, deadline_ms: 60_000 } } }, { run: { jobId: "timed" } });
    assert.ok(open && timed);
    const wait = (node: string) => sdk().waits.list({ board: taskboard_id, node })[0]!;
    assert.equal(wait(open.node_id).deadlineMs, undefined);
    const deadline = wait(timed.node_id).deadlineMs!;
    assert.equal(wait(timed.node_id).scope.kind, "board-step");
    assert.ok(deadline >= before + 60_000 && deadline <= wait(timed.node_id).createdAtMs + 60_000);
    // Let the SDK check its own waits on the clock, including the sibling with no deadline.
    const now = performance.now.bind(performance);
    t.mock.method(performance, "now", () => now() + 7 * 3600_000);
    const wall = Date.now;
    t.mock.method(Date, "now", () => wall() + 7 * 3600_000);
    // A change on the board wakes the public wait registry.
    await f.service.jobs.follow(work, view, { run: { jobId: "later" } });
    await until(() => wait(timed.node_id).state === "expired", "the timed wait expired");
    assert.equal(wait(open.node_id).state, "waiting");
    assert.equal(wait(timed.node_id).state, "expired");
    assert.equal(f.service.notices.hasTimedWork(), true, "a graph with old work must start its runtime");
    await assert.rejects(f.service.control(work.work_id, { kind: "stop-following", node_id: "work" }), { code: "assistant.invalid" });
    const stopped = await f.service.control(work.work_id, { kind: "stop-following", node_id: open.node_id });
    assert.equal(stopped.jobs?.find(job => job.job_id === "open")?.state, "unknown");
    await until(() => wait(open.node_id).state === "cancelled", "the SDK wait was cancelled");
    assert.equal(wait(timed.node_id).state, "expired", "stopping one job leaves its sibling alone");
  } finally { await f.close(); }
}));

test("W2-18-JOB-04: a work that 500 newer works have passed still answers for the job it follows: the job is looked at to its end and the person told", { timeout: 60_000 }, async t => {
  const state = { value: "running" };
  const f = await fixture(t, [
    () => reply({ name: "suggest-action", input: { title: "研究一次", summary: "开一轮研究", capability_id: "fixture.jobs.start", provider_id: "b3596e29-a4af-47c7-be6f-c26022b0e278", input: { topic: "成本" } } }),
    () => reply(undefined, "给了一个按钮。"),
  ]);
  const jobs = jobActions(state);
  f.local.actionRegistry(f.project).registerProvider(jobs.provider);
  lookOften(f);
  try {
    assert.equal(await f.service.notices.attachSchedule(), true);
    const sent = await f.service.send({ text: "给我一个研究按钮", request_id: "req-00000038" }, { project_ref: f.project });
    const withCard = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" && v.cards.length ? v : undefined; }, "card");
    const ran = await f.service.offers.runCard(sent.work.work_id, withCard.cards[0]!.card_id, { revision: withCard.cards[0]!.revision });
    assert.equal(ran.status, "running");
    await until(() => jobs.looks() > 0, "the owner is asked");
    for (let i = 0; i < 500; i++) f.store.create({ actor_id: "web-user", title: `后来的工作 ${i}`, scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
    assert.equal(f.store.list("web-user", { archived: "any", limit: 500 }).some(work => work.work_id === sent.work.work_id), false, "the work is not among the latest 500");
    state.value = "completed";
    const after = await until(async () => { const card = (await f.service.read(sent.work.work_id)).cards.find(one => one.card_id === ran.card_id)!; return card.status !== "running" ? card : undefined; }, "the card settles");
    assert.equal(after.status, "done", "looked at with the work's authority, not refused as gone");
    assert.match(outcomeOf(after) ?? "", /^后台任务「.+」已完成。$/);
    await until(() => toldNow(f.store.notices).some(notice => notice.work_id === sent.work.work_id && /后台任务「.+」已完成/.test(noticeText(notice))), "the person is told");
  } finally { await f.close(); }
});

// PWA-136: a stop withdraws a held change; nothing runs.
test("stopping a round withdraws its held change: nothing runs and nothing is left to approve", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "never" } } }),
    () => reply(undefined, "Stopped."),
  ]);
  try {
    const sent = await f.service.send({ text: "save never", request_id: "req-00000008" }, { project_ref: f.project });
    const view = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.reviews.length ? v : undefined; }, "review");
    const stopped = await f.service.control(sent.work.work_id, { kind: "stop" });
    assert.equal(stopped.reviews.length, 0);
    assert.equal(f.queue.get(view.reviews[0]!.review_id)?.review_id, view.reviews[0]!.review_id);
    assert.notEqual(f.queue.receipt(view.reviews[0]!.review_id)?.status, "pending");
    const done = await until(async () => { const v = await f.service.read(sent.work.work_id); return ["stopped", "failed"].includes(v.work.state) ? v : undefined; }, "stopped");
    assert.equal(done.reviews.length, 0);
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0);
  } finally { await f.close(); }
});

test("a card dismissed while a round opens is delivered once across a restart", { timeout: 60_000 }, async t => {
  // The run clock is just behind the card store. Delivery must not depend on which millisecond the click lands in.
  const f = await fixture(t, [
    () => reply({ name: "suggest-action", input: { title: "Save the note", summary: "Save the result", capability_id: write.capability_id,
      provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "After the meeting" } } }),
    () => reply(undefined, "Ready."), () => reply(undefined, "Continued."), () => reply(undefined, "Done."),
  ], { now: () => new Date(Date.now() - 1000) });
  const reading = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  try {
    const sent = await f.service.send({ text: "Suggest a note", request_id: "note-card-01" }, { project_ref: f.project });
    const work_id = sent.work.work_id;
    const completed = (count: number) => until(async () => {
      const view = await f.service.read(work_id);
      return view.work.state === "completed" && view.rounds.length === count ? view : undefined;
    }, "completed round " + count);
    const [card] = (await completed(1)).cards;
    assert.ok(card);
    const next = (request_id: string) => f.service.send({ text: "Follow up", work_id, request_id }, { own_act: true });
    const title = f.ports.projectTitle!;
    f.ports.projectTitle = async id => { reading.resolve(); await resume.promise; return title(id); };
    const second = next("note-card-02");
    await reading.promise;
    f.service.offers.dismissCard(work_id, card.card_id);
    resume.resolve();
    const received = await second;
    f.ports.projectTitle = title;
    await completed(2);
    const delivered = async (run_id: string) => (await f.adapter.read({ session_id: f.store.get("web-user", work_id).session_id!, run_id }))
      .frozen.text_materials.filter(item => item.material_id === "cards").length;
    assert.equal(await delivered(received.run_id!), 1);
    await f.reopen();
    const after = await next("note-card-03");
    await completed(3);
    assert.equal(await delivered(after.run_id!), 0);
    assert.equal(f.seen.length, 0);
  } finally { resume.resolve(); await f.close(); }
});

test("a suggested action becomes a card that runs exactly what it shows, once, and only when clicked", { timeout: 60_000 }, async t => {
  const suggest = (input: unknown, extra: object = {}) => () => reply({ name: "suggest-action", input: { title: "保存这条笔记", summary: "把“会后发纪要”存进项目笔记", capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input, ...extra } });
  const f = await fixture(t, [
    suggest({ text: "会后发纪要" }, { editable: ["text"] }),
    suggest({ text: 42 }),
    suggest({}, { missing: [{ field: "text", question: "笔记写什么？" }] }),
    () => reply(undefined, "Here are the options."),
  ]);
  try {
    const sent = await f.service.send({ text: "what should I note?", request_id: "req-00000009" }, { project_ref: f.project });
    const done = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "completion");
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0, "suggesting runs nothing");
    const registry = homePrompts(f.home);
    const offer = registry.inForce("system:agent-host", "tool.feedback.offered");
    assert.deepEqual(f.requests.slice(1).map(wire => JSON.stringify(wire.messages.at(-1)).includes(offer.body)), [true, false, true]);
    assert.equal(registry.uses(offer.use.key).length, 1);
    assert.equal(registry.uses("system:agent-host/tool.feedback.object-fields").length, 1);
    assert.deepEqual(done.rounds[0]!.activity.map(item => `${item.verb}:${item.state}`), ["suggest:completed", "suggest:failed", "suggest:completed"], "an input that breaks the contract is not offered");
    assert.equal(done.cards.length, 2);
    const [ready, asking] = done.cards as [typeof done.cards[0], typeof done.cards[0]];
    assert.equal(ready.status, "ready");
    assert.equal(ready.run_id, sent.run_id);
    assert.deepEqual(ready.fields, [{ key: "text", label: "内容", value: "会后发纪要", editable: true }]);
    assert.equal(asking.status, "needs-input");
    // The person adjusts the editable field and clicks: exactly that runs, once.
    const ran = await f.service.offers.runCard(sent.work.work_id, ready.card_id, { revision: ready.revision, values: { text: "会后 24 小时内发纪要" } });
    assert.equal(ran.status, "done");
    const again = await f.service.offers.runCard(sent.work.work_id, ready.card_id, { revision: ready.revision, values: { text: "twice" } });
    assert.equal(again.status, "done", "a second click reports the first outcome");
    assert.deepEqual(JSON.parse(JSON.stringify(f.notes.prepare("SELECT body FROM notes").all())), [{ body: "会后 24 小时内发纪要" }]);
    // Only the declared fields can change, and a missing one must be given.
    await assert.rejects(f.service.offers.runCard(sent.work.work_id, asking.card_id, { revision: asking.revision }), { code: "assistant.invalid", text_key: "workbench.assistant.error.card-questions", text_args: { questions: { kind: "list", items: ["笔记写什么？"] } } });
    await assert.rejects(f.service.offers.runCard(sent.work.work_id, asking.card_id, { revision: asking.revision, values: { other: "x" } }), { code: "assistant.invalid", text_key: "workbench.assistant.error.card-fields" });
    // Switched off after it was suggested: the card says so and runs nothing else in its place.
    f.store.setActionEnabled("web-user", actionKey({ capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff" }), false);
    const stale = await f.service.offers.runCard(sent.work.work_id, asking.card_id, { revision: asking.revision, values: { text: "late" } });
    assert.equal(stale.status, "stale");
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 1);
  } finally { await f.close(); }
});

test("a moment on a card is picked, not typed: the field says so, the exact instant runs, and a cleared one is still asked for", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "suggest-action", input: { title: "记下并提醒", summary: "存一条笔记，到点提醒", capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff",
      input: { text: "给财务回邮件" }, missing: [{ field: "remind_at", question: "什么时候提醒你？" }] } }),
    () => reply(undefined, "按钮在上面。"),
    // A fixed clock before the picked moment: on the real clock that moment passes and the card rightly reads as stale.
  ], { now: () => new Date("2026-09-30T12:00:00.000Z") });
  try {
    const sent = await f.service.send({ text: "记一条要提醒的笔记", request_id: "req-00000031" }, { project_ref: f.project });
    const done = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "completion");
    const card = done.cards[0]!;
    assert.equal(card.status, "needs-input");
    assert.deepEqual(card.fields.find(field => field.key === "remind_at"), { key: "remind_at", label: "提醒时间", value: "", editable: true, input: "datetime" });
    await assert.rejects(f.service.offers.runCard(sent.work.work_id, card.card_id, { revision: card.revision, values: { remind_at: "" } }), { code: "assistant.invalid", text_key: "workbench.assistant.error.card-questions", text_args: { questions: { kind: "list", items: ["什么时候提醒你？"] } } });
    const ran = await f.service.offers.runCard(sent.work.work_id, card.card_id, { revision: card.revision, values: { remind_at: "2026-10-01T01:00:00.000Z" } });
    assert.equal(ran.status, "done");
    assert.deepEqual(f.seen, [{ text: "给财务回邮件", remind_at: "2026-10-01T01:00:00.000Z" }], "the exact instant runs");
    const shown = ran.fields.find(field => field.key === "remind_at");
    assert.equal(shown?.raw, "2026-10-01T01:00:00.000Z");
    assert.match(shown?.value ?? "", /^2026-(09-30|10-01) \d{2}:00$/, "and reads back in local time");
  } finally { await f.close(); }
});

test("a suggestion whose moment has passed is not run as it stands (seen with MiniMax-M3)", { timeout: 60_000 }, async t => {
  let clock = Date.parse("2026-10-01T09:00:00+08:00");
  const suggest = (title: string, summary: string, input: unknown) => () => reply({ name: "suggest-action", input: { title, summary, capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input } });
  const f = await fixture(t, [
    suggest("记下并十点提醒", "存一条笔记，今天上午十点提醒", { text: "给财务回邮件", remind_at: "2026-10-01T10:00:00+08:00" }),
    () => reply(undefined, "按钮在上面。"),
  ], { now: () => new Date(clock) });
  try {
    const sent = await f.service.send({ text: "给我一个按钮", request_id: "req-00000051" }, { project_ref: f.project });
    const done = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" && v.cards.length === 1 ? v : undefined; }, "cards");
    assert.equal(done.cards[0]!.status, "ready");
    // Eleven o'clock the same day: the reminder's moment has passed.
    clock = Date.parse("2026-10-01T11:00:00+08:00");
    const view = await f.service.read(sent.work.work_id);
    assert.equal(view.cards[0]!.status, "stale");
    assert.match(outcomeOf(view.cards[0]!) ?? "", /已过，未执行此操作/);
    const clicked = await f.service.offers.runCard(sent.work.work_id, view.cards[0]!.card_id, { revision: view.cards[0]!.revision });
    assert.equal(clicked.status, "stale");
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0, "it did not run");
  } finally { await f.close(); }
});

// Decision 78 ⑤(4): no judge reads a round's ending and no automatic turn is added after it. A claim the round did not act on stays the
// model's words, beside the round's own record of what was called.
test("a round ends with the model's own reply: nothing judges it and nothing continues it, whatever it claims", { timeout: 60_000 }, async t => {
  for (const [index, ending] of ["周会定在周三下午两点，要我把它记到哪里吗？", "已保存。", "接下来我去保存这条笔记。"].entries()) {
    const f = await fixture(t, [() => reply(undefined, ending), () => reply(undefined, "never asked")]);
    try {
      const sent = await f.service.send({ text: "保存这条笔记", request_id: `req-0000003${index}` }, { project_ref: f.project });
      const done = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "completion");
      assert.equal(f.requests.length, 1, "one model call for the round");
      assert.equal(done.rounds[0]!.turns.filter(turn => turn.kind === "assistant").at(-1)?.text, ending);
      assert.deepEqual(done.rounds[0]!.activity, [], "the record says nothing was called");
    } finally { await f.close(); }
  }
});

test("D-61 / D18: a reply leaking a tool identifier is sanitized inline without denying or rewriting the turn", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply(undefined, "我用 change-capability 再试一次，由你确认后落地。"),
    () => reply(undefined, "never asked"),
  ]);
  try {
    const sent = await f.service.send({ text: "把那条待办改到下周二", request_id: "req-00000093" }, { project_ref: f.project });
    const done = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "completion");
    assert.equal(f.requests.length, 1, "no rewrite turn");
    const last = done.rounds[0]!.turns.filter(turn => turn.kind === "assistant").at(-1)!;
    assert.equal(last.text, "我用 [redacted] 再试一次，由你确认后落地。");
  } finally { await f.close(); }
});

// Adoption §6.0g: fields written beside the identity are not read as the input; the call is refused with the contract.
test("a capability's fields put beside its identity are refused with its contract before any review; the same fields inside input are reviewed exactly", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", text: "flattened" } }),
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "flattened" } } }),
    () => reply(undefined, "Saved."),
  ]);
  try {
    const sent = await f.service.send({ text: "Save a note saying flattened", request_id: "req-00000041" }, { project_ref: f.project });
    const view = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.reviews.length ? v : undefined; }, "review");
    assert.equal(view.reviews.length, 1, "only the call with its input inside input is held for the person");
    const refused = view.rounds[0]!.activity[0]!;
    assert.equal(`${refused.verb}:${refused.state}`, "change:failed");
    assert.match(refused.detail ?? "", /text written beside the capability's identity, not inside input/);
    assert.match(refused.detail ?? "", /must be a JSON value matching this schema/);
    assert.deepEqual(view.reviews[0]!.fields.find(field => field.label === "内容"), { label: "内容", value: "flattened" });
    await f.service.outcomes.decide(sent.work.work_id, { review_id: view.reviews[0]!.review_id, version: view.reviews[0]!.version, decision: "approve" });
    await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "completion");
    assert.equal(f.notes.prepare("SELECT body FROM notes").get()!.body, "flattened");
  } finally { await f.close(); }
});

type RegisteredTool = NonNullable<NonNullable<Parameters<ObservedSdk["sessions"]["open"]>[1]>["tools"]>[number];

/** Pause the SDK when the adapter hands it the round's tools. Refusing the open tears down that same round. */
async function registeredAction(t: TestContext, sdk: () => ObservedSdk, mode: "gateway" | "fixed", view: ActionView, client: AgentActionClient) {
  const root = await mkdtemp(join(tmpdir(), "registered-round-action-"));
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["assistant-guided", "board", "elsewhere", "p", "project"] }) });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, storageRoot: root, app: { appId: "molis.test.round-tools", appVersion: "1.0.0" },
    boardPermission: sameProjectBoards, reviewQueue: queue, modelConfiguration: async () => ({
      protocol: "anthropic-compatible", endpoint: "http://127.0.0.1", model: "fixture", credential_ref: "fixture",
    }) });
  const release = Promise.withResolvers<void>();
  t.after(async () => { release.resolve(); try { await adapter.close(); } finally { queue.close(); await rm(root, { recursive: true, force: true }); } });
  const owner = { actor_id: "person", project_id: "board", plugin_id: "notes", install_id: "original" };
  const place = mode === "gateway" ? {} : { directory: { canonical_path: root, realpath_verified: true as const } };
  const session = await adapter.createSession({ ...owner, role_id: "writer", title: "Round tools" });
  const sessions = sdk().sessions, open = sessions.open.bind(sessions);
  const registered = Promise.withResolvers<RegisteredTool>();
  const stopped = new Error("test stopped the round at session open");
  t.mock.method(sessions, "open", async (...args: Parameters<typeof open>) => {
    const tools = args[1]?.tools;
    if (!tools) return open(...args);
    const tool = tools.find(({ registration: { name } }) => mode === "fixed" ? name.startsWith("act__")
      : name === (view.operation === "query" ? "read-capability" : "change-capability"));
    assert.ok(tool, `SDK did not receive the ${mode} ${view.operation} tool`);
    registered.resolve(tool);
    await release.promise;
    throw stopped;
  });
  const binding = mode === "gateway" ? { action_gateway: { client, operate: true } } : { actions: { tools: [view], client } };
  const finished = assert.rejects(adapter.start({ ...owner, ...place, session, task: "Use the notes tool", role_id: "writer",
    role: { role_id: "writer", execution: "operate", host_tools: mode === "fixed" ? ["read-file"] : [], prompts: [], ...binding } }), error => error === stopped);
  const stop = () => { release.resolve(); return finished; };
  // A startup refusal must fail immediately, even if the SDK never receives a tool.
  const tool = await Promise.race([registered.promise, finished.then(() => assert.fail("round ended before tool registration"))]);
  return { session, tool, stop };
}

test("a round registers the runtime timeout for gateway tools and honours a fixed action's own timeout", t => withObservedSdk(t, import.meta.url, async sdk => {
  const view = { ...write, action: { ...write.action, execution: { timeout_ms: 120_000 } },
    provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, availability: { available: true } } as ActionView;
  const client = { discover: async () => [view], invoke: async () => ({ saved: true }) };
  for (const [mode, milliseconds] of [["gateway", 180_000], ["fixed", 120_000]] as const) {
    const { tool, stop } = await registeredAction(t, sdk, mode, view, client);
    try { assert.equal(tool.registration.timeoutMs, milliseconds); }
    finally { await stop(); }
  }
}, 180_000));

test("an owner's refusal is stored as its code under the call id before it crosses the runtime as words (decision 90)", async () => {
  const view = { capability_id: "fixture.notes.write", operation: "command", provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" },
    action: write.action, availability: { available: true } } as unknown as ActionView;
  const order: string[] = [];
  const client = { discover: async () => [view], invoke: async () => { throw new ActionError("todo.item_locked", "这条待办正被别人改", { text_key: "" }); } };
  const { executors } = prologueActionGateway({ client, operate: true } as never, 65_000, undefined, undefined, undefined,
    async (callId, refusal) => { order.push(`stored ${callId} ${refusal.code}`); });
  await assert.rejects(Promise.resolve(executors["change-capability"]!({ callId: "call-7", args: { capability_id: "fixture.notes.write", provider_id: view.provider.provider_id, input: { text: "x" } } } as never)
    .catch(error => { order.push(`thrown ${error.code}`); throw error; })), (error: any) => error.code === "HOST_RESPONSE_INVALID");
  assert.deepEqual(order, ["stored call-7 todo.item_locked", "thrown HOST_RESPONSE_INVALID"]);
});

test("a refusal with no words beyond its kind reaches the model with the sort its owner declared, and never its diagnostic", async () => {
  const view = { ...count, provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, availability: { available: true } } as ActionView;
  const answer = async (error: ActionError) => {
    const { executors } = prologueActionGateway({ operate: true, client: { discover: async () => [view], invoke: async () => { throw error; } } });
    return Promise.resolve(executors["read-capability"]!({ args: { capability_id: view.capability_id, provider_id: view.provider.provider_id, input: {} } } as never)).then(() => assert.fail("refused"), (thrown: Error) => thrown.message);
  };
  const text_key = "common.error.internal";
  const hint = GATEWAY_FEEDBACK.readDenied.body;
  assert.equal(await answer(new ActionError("notes.shut", "private diagnostic", { kind: "forbidden", text_key })), `notes.shut: forbidden. ${hint}`);
  assert.equal(await answer(new ActionError("notes.busy", "private diagnostic", { kind: "unavailable", text_key })), "notes.busy: unavailable");
  assert.equal(await answer(new ActionError("actions.forbidden", "private diagnostic", { text_key })), `actions.forbidden: ${hint}`);
  assert.equal(await answer(new ActionError("actions.plugin_disabled", "private diagnostic", { text_key })), "actions.plugin_disabled");
  assert.equal(await answer(new ActionError("notes.expired", "private diagnostic", { kind: "forbidden", text_key, recovery: "reconnect" })), "notes.expired: forbidden");
  assert.equal(await answer(new ActionError("notes.try_later", "private diagnostic", { kind: "forbidden", text_key, recovery: "retry" })), "notes.try_later: forbidden");
  assert.equal(await answer(new ActionError("notes.denied", "public explanation", { kind: "forbidden", text_key: "" })), "notes.denied: public explanation");
});

test("a refusal gives the model the sentence the person reads for it, through every tool, and never the developer's message (decision 144)", async () => {
  const { prologueActionTools } = await import("../horizontal/agent-host/dist/adapters/prologue-action-tools.js");
  const plugin = { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, system = { provider_id: "system.fixture", kind: "system", title: "Fixture" };
  const answers = async (provider: object, raise: () => ActionError) => {
    const view = { ...count, provider, availability: { available: true } } as ActionView, reference = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
    const client = { discover: async () => [view], invoke: async () => { throw raise(); } };
    const fixed = prologueActionTools({ client, tools: [view] }), gateway = prologueActionGateway({ client, operate: true });
    const read = async (call: () => unknown) => { try { await call(); } catch (thrown) { return (thrown as Error).message; } return assert.fail("refused"); };
    const said = [await read(() => gateway.executors["read-capability"]!({ args: { ...reference, input: {} } } as never)), await read(() => fixed.executors[fixed.names[0]!]!({ args: {} } as never))];
    assert.equal(said[0], said[1], "a fixed tool and the gateway say the same");
    return said[0]!;
  };
  const text_key = "workbench.assistant-executor.executor-not-in-project", words = chinese({ owner: "workbench", key: text_key });
  await runWithLocale("zh", async () => {
    const named = () => new ActionError("notes.full", "private diagnostic", { kind: "conflict", text_key });
    for (const provider of [plugin, system]) assert.equal(await answers(provider, named), `notes.full: conflict. ${words}`);
    assert.equal(await answers(system, () => new ActionError("actions.conflict", "private diagnostic", { text_key })), `actions.conflict: ${words}`, "a platform code already says its kind");
    // A plugin cannot have the Host's sentences read out for it, not even where a system action passes its failure on.
    for (const provider of [plugin, system]) assert.equal(await answers(provider, () => pluginRaised(named())), "notes.full: conflict");
    // The kind's shared sentence adds nothing to the kind.
    assert.equal(await answers(plugin, () => new ActionError("notes.full", "private diagnostic", { kind: "conflict", text_key: "common.error.conflict" })), "notes.full: conflict");
    // A denied read keeps what it is told to do about it, after the reason.
    assert.equal(await answers(plugin, () => new ActionError("notes.shut", "private diagnostic", { kind: "forbidden", text_key })), `notes.shut: forbidden. ${words} ${GATEWAY_FEEDBACK.readDenied.body}`);
    const failed = await answers(plugin, () => new ActionError("plugin.model_failed", "private diagnostic", { kind: "upstream", text_key: "common.error.upstream", details: { reason: "model_provider.rate_limited" } }));
    const person = localizeActionErrorResponse(new ActionError("plugin.model_failed", "private diagnostic", { kind: "upstream", text_key: "common.error.upstream", details: { reason: "model_provider.rate_limited" } }), "zh").body.error;
    assert.ok(failed.endsWith(`. ${person}`), "why the model call failed, as the person reads it");
  });
});

test("a refused read gives fixed tools and the gateway the same complete SDK receipt without the private diagnostic", async () => {
  const { prologueActionTools } = await import("../horizontal/agent-host/dist/adapters/prologue-action-tools.js");
  const view = { ...count, provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, availability: { available: true } } as ActionView;
  const args = { capability_id: view.capability_id, provider_id: view.provider.provider_id, input: {} };
  for (const code of ["notes.shut", "actions.forbidden"]) {
    const client = { discover: async () => [view], invoke: async () => {
      throw new ActionError(code, "private diagnostic", { kind: "forbidden", text_key: "common.error.forbidden" });
    } };
    const fixed = prologueActionTools({ client, tools: [view] });
    const gateway = prologueActionGateway({ client, operate: true });
    const expected = code === "notes.shut" ? `${code}: forbidden. ${GATEWAY_FEEDBACK.readDenied.body}` : `${code}: ${GATEWAY_FEEDBACK.readDenied.body}`;
    for (const call of [
      () => gateway.executors["read-capability"]!({ args } as never),
      () => fixed.executors[fixed.names[0]!]!({ args: {} } as never),
    ]) await assert.rejects(async () => call(), { code: "HOST_RESPONSE_INVALID", safeMessage: expected, message: expected });
  }
});

test("a denied read explains the gap only on that call, keeping other sources and restored access usable", async () => {
  const sources = ["north", "south"].map(provider_id => ({ ...count, provider: { provider_id, kind: "plugin", title: provider_id },
    availability: { available: true } } as ActionView));
  const selected: string[] = [], called: string[] = [];
  let allowed = false;
  const { executors } = prologueActionGateway({ operate: true, feedback: feedbackFor(part => { selected.push(part.prompt_id); return undefined; }),
    client: { discover: async () => sources, invoke: async ({ provider_id }) => {
      called.push(provider_id);
      if (provider_id === "north" && !allowed) throw new ActionError("notes.private", "internal diagnostic", { kind: "forbidden", text_key: "common.error.forbidden" });
      return { count: 0 };
    } } });
  const read = (provider_id: string) => Promise.resolve(executors["read-capability"]!({
    callId: `read-${called.length}`, args: { capability_id: count.capability_id, provider_id, input: {} },
  } as never));
  await assert.rejects(read("north"), { message: `notes.private: forbidden. ${GATEWAY_FEEDBACK.readDenied.body}` });
  assert.deepEqual(JSON.parse(await read("south") as string), { count: 0 });
  allowed = true;
  assert.deepEqual(JSON.parse(await read("north") as string), { count: 0 });
  assert.deepEqual(called, ["north", "south", "north"]);
  assert.deepEqual(selected, [GATEWAY_FEEDBACK.readDenied.prompt_id]);
});

test("a dispatched change still waits after a minute and reports an unknown outcome if the runtime stops it", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const view = { capability_id: "fixture.notes.write", operation: "command", provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" },
    action: write.action, availability: { available: true } } as unknown as ActionView;
  let dispatch!: (signal: AbortSignal) => void, finish!: (result: unknown) => void;
  const dispatched = new Promise<AbortSignal>(resolve => { dispatch = resolve; });
  const ownerResult = new Promise<unknown>(resolve => { finish = resolve; });
  const client = { discover: async () => [view], invoke: (_ref: unknown, _input: unknown, signal: AbortSignal) => { dispatch(signal); return ownerResult; } };
  const { executors } = prologueActionGateway({ client, operate: true } as never, 65_000);
  const runtime = new AbortController();
  const result = executors["change-capability"]!({ signal: runtime.signal, args: { capability_id: "fixture.notes.write", provider_id: view.provider.provider_id, input: { text: "x" } } } as never);
  const ownerSignal = await dispatched;
  t.mock.timers.tick(61_000);
  assert.equal(ownerSignal.aborted, false);
  runtime.abort();
  await assert.rejects(Promise.resolve(result),
    // GATEWAY-MODEL-CODE-01: the SDK preserves an unknown operation, with the original reason and instructions.
    (error: any) => error.code === "EFFECT_RECONCILE_REQUIRED" && /^actions\.outcome_unknown: /.test(error.message)
      && error.message.includes(view.capability_id) && error.message.includes(view.provider.provider_id) && !error.message.includes(view.provider.title)
      && /may or may not have taken effect.*Do not submit it again/.test(error.message));
  assert.equal(ownerSignal.aborted, true, "the owner receives the runtime's cancellation");
  finish({ saved: true });
});

for (const mode of ["gateway", "fixed"] as const) {
  test(`GATEWAY-MODEL-CODE-01 ${mode}: a change its owner cannot say was made stops the round, whatever code the owner has for it`, t => withObservedSdk(t, import.meta.url, async sdk => {
    const view: ActionView = { ...write, provider: { provider_id: "notes", kind: "plugin", title: "Notes" }, availability: { available: true } };
    let error!: ActionError;
    const client = { discover: async () => [view], invoke: async () => { throw error; } };
    const { session, tool, stop } = await registeredAction(t, sdk, mode, view, client);
    const input = { text: "once" }, args = mode === "gateway" ? { capability_id: view.capability_id, provider_id: view.provider.provider_id, input } : input;
    const run = async (callId: string) => {
      await sdk().hooks.fire({ event: "tool-before", toolName: tool.registration.name, input: args, origin: { session: session.session_id, run: "fixture-run", toolCall: callId } }, { outcome: "allow", reason: "rule-allow" });
      return tool.run({ registration: tool.registration, args, callId });
    };
    error = new ActionError("notes.halfway", "The notes were being written", { text_key: "", kind: "internal", recovery: "check_result" });
    await assert.rejects(run("unknown"), (refused: Error & { code?: string }) => refused.code === "EFFECT_RECONCILE_REQUIRED" && /Do not submit it again/.test(refused.message));
    error = new ActionError("notes.full", "No room", { text_key: "", kind: "conflict" });
    await assert.rejects(run("refused"), (refused: Error & { code?: string }) => refused.code !== "EFFECT_RECONCILE_REQUIRED");
    await stop();
  }));
  for (const definition of [count, write]) test(`C-08/C-09 ${mode} stops waiting for an uncooperative ${definition.operation} and observes its late failure`, t => withObservedSdk(t, import.meta.url, async sdk => {
    const read = definition.operation === "query";
    const view: ActionView = { ...definition, provider: { provider_id: "notes", kind: "plugin", title: "Notes" }, availability: { available: true } };
    const called = Promise.withResolvers<AbortSignal>(), late = Promise.withResolvers<unknown>();
    let attempts = 0;
    const client = { discover: async () => [view], invoke: (_ref: unknown, _input: unknown, signal?: AbortSignal) => {
      attempts++; called.resolve(signal!); return late.promise;
    } };
    const input = read ? {} : { text: "once" };
    const gatewayArgs = { capability_id: view.capability_id, provider_id: view.provider.provider_id, input };
    const { session, tool, stop } = await registeredAction(t, sdk, mode, view, client);
    const args = mode === "gateway" ? gatewayArgs : input;
    const origin = { session: session.session_id, run: "fixture-run", toolCall: "fixture-call" };
    const before = await sdk().hooks.fire({ event: "tool-before", toolName: tool.registration.name, input: args, origin },
      { outcome: "allow", reason: "rule-allow" });
    assert.equal(before.outcome, "allow", JSON.stringify(before.notes));
    const result = tool.run({ registration: tool.registration, args, callId: origin.toolCall });
    const refused = assert.rejects(result, (error: Error & { code?: string }) => read ? error.code === "CANCELLED"
      : error.code === "EFFECT_RECONCILE_REQUIRED" && /Do not submit it again/.test(error.message));
    const original = await Promise.race([called.promise, refused.then(() => assert.fail("tool refused before dispatch"))]);
    await stop();
    await refused;
    assert.equal(original.aborted, true);
    // No receipt handler is installed. Node's test runner reports any unhandled rejection from this original promise.
    late.reject(new Error("the owner failed after the round stopped"));
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(attempts, 1);
  }));
}

test("P1AH4-01 each dispatched Host write keeps an unknown outcome when its round stops", async () => {
  const view: ActionView = { ...write, provider: { provider_id: "notes", kind: "plugin", title: "Notes" }, availability: { available: true } };
  const cases = [
    ["delegate-work", { title: "Draft", brief: "Write a note", acceptance: "A note" }],
    ["follow-up-delegated-work", { work_id: "child", text: "Add the date" }],
    ["stop-delegated-work", { work_id: "child" }],
    ["remember", { text: "Uses metric units", said: "Uses metric units" }],
    ["forget-memory", { memory_id: "metric" }],
    ["suggest-memory", { text: "Uses metric units", why: "Recurring preference", applies: "Reports" }],
    ["report-delivery", { summary: "Drafted", checks: [{ requirement_id: "r1", verdict: "supports", method: "Read", observed: "One note" }] }],
    ["suggest-action", { capability_id: view.capability_id, provider_id: "notes", input: { text: "Draft" }, title: "Save", summary: "Save the draft" }],
  ] as const;
  for (const [name, args] of cases) {
    const entered = Promise.withResolvers<AbortSignal | undefined>(), original = Promise.withResolvers<never>();
    let calls = 0;
    const dispatch = (signal?: AbortSignal) => { calls++; entered.resolve(signal); return original.promise; };
    const client: AgentActionClient = { discover: async () => [view], invoke: async () => assert.fail("unexpected capability invocation"),
      delegate: { start: (_input, signal) => dispatch(signal), follow_up: (_id, _text, signal) => dispatch(signal),
        stop: (_id, signal) => dispatch(signal), status: async () => [] },
      memory: { remember: (_input, control) => dispatch(control.signal), forget: (_id, control) => dispatch(control.signal),
        propose: (_input, control) => dispatch(control.signal), list: async () => ({ items: [] }) },
      deliver: { report: (_input, signal) => dispatch(signal) }, offer: (_input, signal) => dispatch(signal) };
    const round = new AbortController();
    const gateway = prologueActionGateway({ client, operate: true }, Number.MAX_SAFE_INTEGER, round.signal);
    const result = gateway.executors[name]!({ args } as never);
    const ownerSignal = await entered.promise;
    round.abort();
    try {
      await assert.rejects(result, { code: "EFFECT_RECONCILE_REQUIRED", message: /Do not submit it again/ }, name);
      assert.equal(ownerSignal?.aborted, true, name);
      assert.equal(calls, 1, name);
    } finally { original.reject(new Error("late owner failure")); }
  }
});

test("P1AH4-02 a completed action disarms its deadline and its returned stream still follows a real stop", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const view: ActionView = { ...count, action: { ...count.action, execution: { timeout_ms: 500 } },
    provider: { provider_id: "reader", kind: "plugin", title: "Reader" }, availability: { available: true } };
  let stream: AbortSignal | undefined;
  const client: AgentActionClient = { discover: async () => [view], invoke: async (_ref, _input, signal) => { stream = signal; return "opened"; } };
  const round = new AbortController();
  const gateway = prologueActionGateway({ client, operate: true }, Number.MAX_SAFE_INTEGER, round.signal);
  const result = await gateway.executors["read-capability"]!({ args: { capability_id: view.capability_id, provider_id: "reader", input: {} } } as never);
  assert.equal(result, JSON.stringify("opened"));
  assert.equal(stream?.aborted, false);
  t.mock.timers.tick(501);
  assert.equal(stream?.aborted, false);
  round.abort();
  assert.equal(stream?.aborted, true);
});

test("the gateway applies only the selected provider's declared time limit", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const views = [12_000, 120_000].map((timeout_ms, i): ActionView => ({ ...count,
    action: { ...count.action, execution: { timeout_ms } }, provider: { provider_id: `reader-${i}`, kind: "plugin", title: "Reader" }, availability: { available: true } }));
  const sent = Promise.withResolvers<AbortSignal>(), late = Promise.withResolvers<unknown>();
  const client = { discover: async () => views, invoke: (_ref: unknown, _input: unknown, signal?: AbortSignal) => { sent.resolve(signal!); return late.promise; } };
  const gateway = prologueActionGateway({ client, operate: true }, Number.MAX_SAFE_INTEGER);
  const selected = views[1]!;
  const result = gateway.executors["read-capability"]!({ args: { capability_id: selected.capability_id, provider_id: selected.provider.provider_id, input: {} } } as never);
  const signal = await sent.promise;
  t.mock.timers.tick(119_999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  await assert.rejects(result, { code: "TOOL_TIMEOUT" });
  assert.equal(signal.aborted, true);
  late.resolve("too late");
});

test("plain text or JSON text for an object contract is passed on as written and refused with what arrived; only an input left out is {} (adoption §6.0g)", async () => {
  const view = { capability_id: "fixture.notes.write", operation: "command", provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" },
    action: write.action, availability: { available: true } } as unknown as ActionView;
  // Once read as the one text field or decoded; now the contract judges exactly what the model wrote.
  assert.equal(capabilityInput(view, "周五复盘会：老李负责联系活动场地"), "周五复盘会：老李负责联系活动场地");
  assert.equal(capabilityInput(view, "{\"text\":\"x\"}"), "{\"text\":\"x\"}");
  assert.deepEqual(capabilityInput(view, undefined), {}, "the tools declare input optional");
  assert.equal(capabilityInput(view, null), null);
  const client = { discover: async () => [view], check: async (_ref: unknown, input: unknown) => { if (typeof input !== "object") throw new Error("输入不符合能力合同：/ type"); } };
  const problem = await gatewayProblem({ client, operate: true } as never, "change-capability", { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: "会后发纪要" });
  assert.match(problem?.why ?? "", /you sent string: "会后发纪要"/);
  // What is quoted back is cut, and goes with the copy of the conversation: no part of a key stays at the cut (C-02).
  const quoted = await gatewayProblem({ client, operate: true } as never, "change-capability", { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: `${"word ".repeat(30)}${"sk"}-${"Zq9x".repeat(3)}` });
  assert.match(quoted?.why ?? "", /you sent string: "(?:word )+\)/);
  const broken = await gatewayProblem({ client, operate: true } as never, "change-capability", { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: `Notes\n${"sk"}-proj-${"Zq9x".repeat(8)}\nend` });
  assert.doesNotMatch(broken?.why ?? "", /Zq9x/, "nor one right after a line break, which JSON writes as two letters");
  // A suggestion with a field beside its identity records nothing and gets the contract back.
  let offered = 0;
  const { executors } = prologueActionGateway({ client: { ...client, offer: async () => { offered++; return { offer_id: "o1" }; } }, operate: true } as never);
  await assert.rejects(executors["suggest-action"]!({ args: { title: "记下", summary: "记一条笔记", capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", text: "会后发纪要", input: {} } } as never),
    (error: { code?: string; message: string }) => error.code === "TOOL_ARGUMENTS_INVALID" && /matching this schema/.test(error.message));
  assert.equal(offered, 0);
});

test("a capability identity the round never found is answered as unknown, not as taken away", async () => {
  const view = { capability_id: "fixture.notes.write", operation: "command", provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" },
    action: write.action, availability: { available: true } } as unknown as ActionView;
  const { executors } = prologueActionGateway({ client: { discover: async () => [view], invoke: async () => ({}) }, operate: true } as never);
  // Seen from MiniMax-M3: it guessed "lingguang_spark_read" instead of looking the reader up.
  await assert.rejects((executors["read-capability"] as any)({ args: { capability_id: "lingguang_spark_read", provider_id: "1664eed4-14e6-4a1d-816d-0583cff24bab", input: {} } }),
    (error: any) => /No capability with that exact identity/.test(error.message) && /find-capabilities/.test(error.message));
});

// Project-knowledge recall evaluation (specs/project-knowledge §14): MiniMax-M3 sent a known capability under a provider id
// that offers nothing by that name, was told the capability was taken away, and gave up.
test("a known capability under a provider or version that offers nothing by that name is answered as a wrong identity, not as taken away", async () => {
  const view = { capability_id: "fixture.notes.write", operation: "command", provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" },
    action: write.action, availability: { available: true } } as ActionView;
  let views = [view];
  const ran: unknown[] = [];
  const client = { discover: async () => views, check: async () => {}, invoke: async (...call: unknown[]) => { ran.push(call); return {}; } };
  const { executors, offered } = prologueActionGateway({ client, operate: true } as never);
  await executors["find-capabilities"]!({ args: {} } as never);
  const call = (args: Record<string, unknown>) => executors["change-capability"]!({ args: { input: { text: "x" }, ...args } } as never);
  const wrong = { capability_id: "fixture.notes.write", provider_id: "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c" };
  const checkProvider = (message: string) => {
    assert.ok(message.startsWith("actions.missing: "));
    assert.match(message, /offers no capability with that id.*Nothing ran.*find-capabilities/);
    assert.doesNotMatch(message, /any more|Do not use a different capability/);
    assert.deepEqual(JSON.parse(message.slice(message.indexOf("{"))), {
      provider_id: wrong.provider_id, offered_by: [view.provider.provider_id],
    });
  };
  await assert.rejects(call(wrong), (error: Error) => { checkProvider(error.message); return true; });
  // Through the review hook too, with the identities the round has seen.
  const denied = await gatewayProblem({ client, operate: true } as never, "change-capability", { ...wrong, input: { text: "x" } },
    new Set(), offered);
  assert.equal(denied?.code, "actions.missing");
  checkProvider(denied.why);
  // An identity the round really saw offered and that is gone keeps "taken away": no stand-in from another provider.
  views = [{ ...view, provider: { ...view.provider, provider_id: "8dde6ab3-5a5b-4a86-a630-59b4f05a4ec8" } } as ActionView];
  await assert.rejects(call({ capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff" }),
    (error: Error) => /^actions\.unavailable: That capability is not offered here any more \(switched off.*Do not use a different capability/.test(error.message),
    "taken away carries its own code, apart from a wrong identity");
  assert.deepEqual(ran, [], "nothing ran");
});

// Project-knowledge recall evaluation (specs/project-knowledge §14): an input that matched the contract was refused by its
// owner for a value in it, the round was shown the contract instead, and kept reshaping a valid input.
test("an input the contract accepts and its owner refuses carries the owner's own reason; one the contract refuses still gets the contract", async () => {
  const view = { capability_id: "fixture.notes.write", operation: "command", provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" },
    action: write.action, availability: { available: true } } as ActionView;
  const reference = { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff" };
  const refusal = "主题 document-1 不是这里的一项：从列表或搜索结果里原样复制 [id, version]";
  const owner = async () => { throw new ActionError("actions.input_invalid", `${refusal}${"。".repeat(1000)}`, { text_key: "" }); };
  const fits = async (_ref: unknown, input: unknown) => { if (typeof (input as { text?: unknown })?.text !== "string") throw new ActionError("actions.input_invalid", "输入不符合能力合同：/text type", { text_key: "" }); };
  const run = (client: object, tool: string, input: unknown) => prologueActionGateway({ client: { discover: async () => [view], ...client }, operate: true } as never).executors[tool]!({ args: { ...reference, input } } as never);
  for (const tool of ["read-capability", "change-capability"]) {
    const read = tool === "read-capability" ? { ...view, operation: "query", action: { ...view.action, kind: "query", effect: "read" } } as ActionView : view;
    const client = { discover: async () => [read], check: fits, invoke: owner };
    await assert.rejects(prologueActionGateway({ client, operate: true } as never).executors[tool]!({ args: { ...reference, input: { text: "x" } } } as never),
      (error: { code?: string; message: string }) => error.code === "HOST_RESPONSE_INVALID" && error.message.startsWith(`actions.input_invalid: ${refusal}`)
        && /The input matches this capability's contract; its owner refused it for this reason\.\)$/.test(error.message) && !/matching this schema/.test(error.message)
        && error.message.length < 800, `${tool}: the owner's reason, bounded`);
  }
  // The contract refuses it (or cannot be asked): the contract, as before.
  await assert.rejects(run({ check: fits, invoke: owner }, "change-capability", { text: 1 }),
    (error: { code?: string; message: string }) => error.code === "TOOL_ARGUMENTS_INVALID" && /matching this schema/.test(error.message) && !error.message.includes(refusal));
  await assert.rejects(run({ invoke: owner }, "change-capability", { text: "x" }),
    (error: { code?: string; message: string }) => error.code === "TOOL_ARGUMENTS_INVALID" && /matching this schema/.test(error.message));
  // A suggestion the contract accepts and its owner refuses records nothing and gets the owner's reason.
  await assert.rejects(prologueActionGateway({ client: { discover: async () => [view], check: fits, invoke: owner, offer: owner }, operate: true } as never)
    .executors["suggest-action"]!({ args: { title: "记下", summary: "记一条笔记", ...reference, input: { text: "x" } } } as never),
    (error: { code?: string; message: string }) => error.code === "HOST_RESPONSE_INVALID" && error.message.startsWith(`actions.input_invalid: ${refusal}`));
});

test("private review details stay off the model surface even when the failure has no display key", async () => {
  const { prologueActionTools } = await import("../horizontal/agent-host/dist/adapters/prologue-action-tools.js");
  const provider = { kind: "system" as const, provider_id: "system.tasks", title: "Tasks" };
  const view = { capability_id: "tasks.read", operation: "query", provider, availability: { available: true },
    action: { ...count.action, effect: "read" } } as ActionView;
  const args = { capability_id: view.capability_id, provider_id: provider.provider_id, input: {} };
  for (const code of ["agent.review_not_permitted", "agent.review_version_changed", "agent.pending_not_open"]) {
    const fail = async () => { throw new ActionError(code, "PRIVATE_86 原本の情報", { text_key: "" }); };
    const client = { discover: async () => [view], invoke: fail };
    const problem = await gatewayProblem({ client: { ...client, check: fail }, operate: true }, "read-capability", args);
    assert.deepEqual(problem, { code, why: code });
    const gateway = prologueActionGateway({ client, operate: true });
    const fixed = prologueActionTools({ client, tools: [view] });
    await assert.rejects(async () => gateway.executors["read-capability"]!({ args } as never), { message: code });
    await assert.rejects(async () => fixed.executors[fixed.names[0]!]!({ args: {} } as never), { message: code });
  }
});

test("late refusals keep keyed diagnostics out of both the gateway and a frozen action", async () => {
  const { prologueActionTools } = await import("../horizontal/agent-host/dist/adapters/prologue-action-tools.js");
  const provider = { kind: "system" as const, provider_id: "system.tasks", title: "Tasks" };
  const view = { capability_id: "tasks.read", operation: "query", provider, availability: { available: true },
    action: { ...write.action, effect: "read", description: "List the current tasks.", input_schema: { type: "object", properties: {} } } } as ActionView;
  const args = { capability_id: view.capability_id, provider_id: provider.provider_id, input: {} };
  for (const diagnostic of ["LOG_ONLY_73 掉线", "LOG_ONLY_73 does not match", "LOG_ONLY_73 接続待ち"]) {
    const original = actionErrorFromAvailability({ available: false, code: "actions.connection_required", text_key: "workbench.tasks.connection-required",
      reason: diagnostic, text_args: { connection: "private account" } });
    const fail = async () => { throw original; };
    const client = { discover: async () => [view], invoke: fail };
    const problem = await gatewayProblem({ client: { ...client, check: fail }, operate: true }, "read-capability", args);
    const gateway = prologueActionGateway({ client, operate: true });
    const direct = prologueActionTools({ client, tools: [view] });
    const errors = [problem?.why];
    for (const call of [
      () => gateway.executors["read-capability"]!({ args } as never),
      () => direct.executors[direct.names[0]!]!({ args: {} } as never),
    ]) await assert.rejects(async () => call(), (error: Error) => { errors.push(error.message); return true; });
    assert.deepEqual(errors, Array(3).fill(original.code));
    assert.equal(original.message, diagnostic);
    assert.equal(original.text_args?.connection, "private account");
  }
});

test("an availability change during final authorization keeps the diagnosis in the service and sends only its code to either tool", async () => {
  const { prologueActionTools } = await import("../horizontal/agent-host/dist/adapters/prologue-action-tools.js");
  const problem = { available: false, code: "actions.connection_required", text_key: "workbench.tasks.connection-required",
    reason: "LOG_ONLY_73 接続待ち", text_args: { connection: "private account" } } as const;
  for (const route of ["sync", "local", "remote"] as const) {
    const service = new ActionService();
    let entered = 0, available = true, checked = 0;
    const availability = () => available ? { available: true } as const : problem;
    if (route === "remote") attachNonBlockingCall(availability, async () => { checked++; return availability(); });
    const provider = { kind: "system" as const, provider_id: "system.notes", title: "Notes" };
    service.registerProvider({ provider, definitions: [count],
      handlers: [{ ...count, execution: "sync", availability, handle: () => { entered++; return { count: 1 }; } }] });
    const caller = { actor_id: "person", audience: "agent" as const, principal: { kind: "assistant" as const }, project_id: "p",
      permissions: ["notes:read"], validate_authority() { available = false; } };
    const reference = { capability_id: count.capability_id, provider_id: provider.provider_id };
    const discover = async () => service.discover(caller);
    const invoke = async () => route === "sync" ? service.invokeSync(caller, reference, {}) : service.invoke(caller, reference, {});
    const [view] = await discover();
    assert.ok(view?.availability.available);
    const client = { discover, invoke }, gateway = prologueActionGateway({ client, operate: true });
    const direct = prologueActionTools({ client, tools: [view] });
    const errors: string[] = [];
    for (const call of [
      () => gateway.executors["read-capability"]!({ args: { ...reference, input: {} } } as never),
      () => direct.executors[direct.names[0]!]!({ args: {} } as never),
    ]) {
      available = true;
      await assert.rejects(async () => call(), (error: Error) => { errors.push(error.message); return true; });
      assert.equal(available, false);
    }
    assert.deepEqual(errors, [problem.code, problem.code], route);
    available = true;
    await assert.rejects(invoke(), { code: problem.code, message: problem.reason, text_key: problem.text_key, text_args: problem.text_args });
    assert.equal(entered, 0);
    assert.equal(checked, route === "remote" ? 3 : 0);
  }
});

test("a referenced original can be read by kind using this round's exact readers, preserving ownership and grants", () => {
  const definition = defineSubjectContextAction("notes.original", "note", "Note", ["notes:read"]);
  const reader = (provider_id: string): ActionView => ({ ...definition, provider: { provider_id, title: "Notes", kind: "plugin" },
    availability: { available: true } } as ActionView);
  const blocked = { ...reader("blocked"), availability: { available: false, reason: "not-installed" } } as ActionView;
  const hidden = { ...reader("hidden"), action: { ...definition.action, audiences: ["workflow"] } } as ActionView;
  const other = { ...reader("similar"), action: { ...count.action, subject_kinds: ["note"] } };
  const { offered } = agentActions([blocked, hidden, other, reader("one"), reader("two")]);
  assert.deepEqual(JSON.parse(subjectReaderDirectory(offered)!), ["one", "two"].map(provider_id =>
    ({ kinds: ["note"], provider_id, capability_id: definition.capability_id })));
  assert.equal(subjectReaderDirectory([other]), undefined);
});

test("the initial directory groups only equal providers, effects and confirmation outcomes", () => {
  const offer = (provider_id: string, def: ActionDefinition, id: string): ActionView => ({
    ...def, capability_id: id, provider: { provider_id, title: "Notes", kind: "plugin" }, availability: { available: true },
  } as ActionView);
  const reversible = { ...write, action: { ...write.action, undo: { capability_id: "notes.undo", input: { id: "note.id" } } } };
  const send: ActionDefinition = { ...write, action: { ...write.action, effect: "external_send" } };
  const offered = [offer("first", count, "notes.read"), offer("first", write, "notes.undo"), offer("first", count, "notes.count"),
    offer("first", reversible, "notes.edit"), offer("second", reversible, "notes.edit"), offer("first", send, "notes.send")];
  const { available } = JSON.parse(capabilityDirectory(offered, [], view => directEligible(view, offered, () => true)));
  assert.deepEqual(available, [
    { provider_id: "first", name: "Notes", effect: "read", irreversible: false, reads: { "notes.read": "How many notes there are", "notes.count": "How many notes there are" } },
    { provider_id: "first", name: "Notes", effect: "local_write", irreversible: false, direct_with_undo: false, capability_ids: ["notes.undo"] },
    { provider_id: "first", name: "Notes", effect: "local_write", irreversible: false, direct_with_undo: true, capability_ids: ["notes.edit"] },
    { provider_id: "second", name: "Notes", effect: "local_write", irreversible: false, direct_with_undo: false, capability_ids: ["notes.edit"] },
    { provider_id: "first", name: "Notes", effect: "external_send", irreversible: true, direct_with_undo: false, capability_ids: ["notes.send"] },
  ]);
});

// Two plugins the person added. Nothing in their provider ids, and little in the capability ids, says what they hold.
test("the directory says what each source is and reads, and one lookup by its provider gives the schema", async () => {
  const activity = "4a5c1c2e-63a2-4b1d-9e10-1f2a3b4c5d06", last = "f0000000-0000-4000-8000-000000000000";
  const offer = (provider_id: string, title: string, id: string, description: string): ActionView => ({ ...count, capability_id: id, action: { ...count.action, description },
    provider: { provider_id, plugin_id: provider_id, title, kind: "plugin", summary: `About ${title}` }, availability: { available: true } } as ActionView);
  const views = [...Array.from({ length: 30 }, (_, index) => offer(`1${String(index).padStart(7, "0")}-0000-4000-8000-000000000000`, `Other ${index}`, "items.list", "Read items.")),
    offer(activity, "Project activity", "changes.recent", "Read what changed in this project recently."), offer(activity, "Project activity", "waiting.list", "Read what this project waits for."),
    offer(last, "Signups", "weekly", "Read weekly signups.")];
  const listed = JSON.parse(capabilityDirectory(views, [], () => false)).available.find((row: { provider_id: string }) => row.provider_id === activity);
  assert.deepEqual([listed.name, listed.summary, listed.reads], ["Project activity", "About Project activity",
    { "changes.recent": "Read what changed in this project recently.", "waiting.list": "Read what this project waits for." }]);

  const { executors } = prologueActionGateway({ operate: true, client: { discover: async () => views, invoke: async () => null } });
  const find = async (args: Record<string, unknown>) => JSON.parse(await executors["find-capabilities"]!({ args } as never) as string);
  const one = await find({ provider_id: activity, page_size: 1 });
  assert.deepEqual([one.found, one.capabilities.map((row: { capability_id: string }) => row.capability_id)], [2, ["changes.recent"]]);
  assert.deepEqual(one.capabilities[0].input_schema, count.action.input_schema);
  const rest = await find({ provider_id: activity, page_size: 1, cursor: one.next_cursor });
  assert.deepEqual([rest.capabilities[0].capability_id, rest.next_cursor], ["waiting.list", null]);
  await assert.rejects(find({ provider_id: last, cursor: one.next_cursor }), { message: "actions.input_invalid" }, "a cursor continues only the listing it came from");
  // A display name is not an identity: nothing is guessed from it, and the answer says so.
  const none = await find({ provider_id: "Project activity" });
  assert.deepEqual([none.found, none.capabilities], [0, []]);
  assert.match(none.note, /exact id/u);
  assert.equal((await find({})).found, views.length);
});

test("system directory, blocked action and round report use the same model contract in all three languages", async () => {
  const modelViews: unknown[] = [];
  for (const title of ["工作列表", "Task list", "作業一覧"]) {
    const provider = { kind: "system" as const, provider_id: "system.tasks", title, summary: title };
    const schema = { type: "object", title, required: ["title"], properties: { title: { type: "string", title, description: "Task name" } },
      examples: [{ title: "Quarterly review" }] };
    const report = { ...write, capability_id: "tasks.report", provider, action: { ...write.action, title, description: "Submit the result.", input_schema: schema },
      availability: { available: true } } as ActionView;
    const blocked = { ...report, capability_id: "tasks.blocked", availability: { available: false,
      code: "actions.connection_required", reason: title, text_key: "workbench.tasks.connection-required" } } as ActionView;
    const client = { discover: async () => [report, blocked], invoke: async () => assert.fail("unavailable") };
    const { executors, tools } = prologueActionGateway({ operate: true, client, report: { view: report, submit: async () => ({}) } });
    const catalog = JSON.parse(await executors["find-capabilities"]!({ args: {} } as never) as string);
    const tool = tools.find(tool => tool.registration.name === "report-round")!.registration;
    const unavailable = JSON.parse(capabilityDirectory([], [blocked], () => false));
    const error = await gatewayProblem({ operate: true, client }, "change-capability", { capability_id: blocked.capability_id, provider_id: provider.provider_id, input: {} });
    const sent = { catalog, tool, unavailable, error };
    assert.ok(!JSON.stringify(sent).includes(title));
    assert.equal(catalog.candidates[0].provider_id, provider.provider_id);
    assert.equal(catalog.capabilities.find((item: { available?: boolean }) => item.available === false).reason, "actions.connection_required");
    assert.ok(tool.description.includes(provider.provider_id) && tool.description.includes(report.capability_id));
    assert.ok(tool.description.includes("Submit the result."));
    assert.deepEqual(tool.parameters, { type: "object", additionalProperties: true, required: ["title"], properties: { title: { type: "string", description: "Task name" } }, examples: schema.examples });
    assert.equal(report.action.input_schema.title, title);
    modelViews.push(sent);
  }
  assert.deepEqual(modelViews[0], modelViews[1]);
  assert.deepEqual(modelViews[1], modelViews[2]);
});

test("S12 D-09: find-capabilities returns all same-name candidates by default with identity metadata and supports explicit cursor paging", async () => {
  const providers = Array.from({ length: 11 }, (_, index) => `51356ef3-5972-4da7-acd6-${String(index).padStart(12, "0")}`);
  const views = providers.map((provider_id, index) => ({
    ...write,
    provider: { kind: "plugin", provider_id, plugin_id: provider_id, title: index === providers.length - 1 ? "別のプラグイン" : "Notes", summary: `Notes plugin #${index}` },
    availability: { available: true },
  }) as ActionView);
  let calls = 0;
  const { executors } = prologueActionGateway({ operate: true, client: {
    discover: async () => ++calls % 2 ? [...views].reverse() : views,
    invoke: async ref => ref.provider_id,
  } });
  const find = async (args: Record<string, unknown>) => JSON.parse(await executors["find-capabilities"]!({ args } as never) as string) as {
    found: number; shown: number; next_cursor: string | null;
    candidates: { plugin_uuid?: string; provider_id: string; name: string; summary?: string; capabilities: { capability_id: string }[] }[];
    capabilities: { provider_id: string; plugin_uuid?: string; summary?: string; capability_id: string }[];
  };
  // SLIM-08 / Decision 70: default discovery returns every matching candidate without arbitrary 8-item truncation.
  const allDefault = await find({});
  assert.equal(allDefault.found, providers.length);
  assert.equal(allDefault.shown, providers.length);
  assert.equal(allDefault.next_cursor, null);
  assert.deepEqual(allDefault.capabilities.map(row => row.provider_id), providers);
  assert.equal(allDefault.candidates.length, providers.length);
  assert.deepEqual(
    { plugin_uuid: allDefault.candidates[0]!.plugin_uuid, name: allDefault.candidates[0]!.name, summary: allDefault.candidates[0]!.summary },
    { plugin_uuid: providers[0], name: "Notes", summary: "Notes plugin #0" },
  );
  assert.ok([...allDefault.candidates, ...allDefault.capabilities].every(row => !Object.hasOwn(row, "official")));
  // Explicit cursor paging still works when page_size is requested.
  const first = await find({ page_size: 8 });
  assert.ok(first.next_cursor);
  const second = await find({ page_size: 8, cursor: first.next_cursor });
  assert.equal(first.found, providers.length);
  assert.equal(second.next_cursor, null);
  assert.deepEqual([...first.capabilities, ...second.capabilities].map(row => row.provider_id), providers);
  const { provider_id, capability_id } = second.capabilities.at(-1)!;
  const answer = await executors["change-capability"]!({ args: { capability_id, provider_id, input: { text: "x" } } } as never);
  assert.equal(JSON.parse(answer as string), providers.at(-1));
  const removed = first.capabilities.at(-1)!.provider_id;
  views.splice(views.findIndex(view => view.provider.provider_id === removed), 1);
  assert.deepEqual((await find({ page_size: 8, cursor: first.next_cursor })).capabilities, second.capabilities);
  assert.deepEqual((await find({})).capabilities.map(row => row.provider_id), providers.filter(id => id !== removed));
});

// AI handbook §9.5 A2: a capability that is there but cannot run now is found with its owner's reason and nothing to call
// it with, after the usable ones; calling it anyway is refused with that same reason.
test("SLIM-20-L1i the gateway transmits all delegated requirements, delivery checks and evidence references", async () => {
  const requests: unknown[] = [];
  const work = (work_id: string) => ({ work_id, title: "Review", state: "running", follow_ups: 0 });
  const deliver: AgentDelivery = { async report(input) {
    requests.push(input);
    const items = input.checks.map(({ requirement_id: id }) => ({ id, statement: id, reported: true, verified: false, gap: null, person: "pending" as const }));
    const counts = { total: items.length, verified: 0, needs_person: items.length, accepted: 0, satisfied: 0 };
    return [{ version: "submitted", counts, items }, items.length];
  } };
  const client: AgentActionClient = { discover: async () => [], invoke: async () => assert.fail("unexpected invocation"), deliver,
    delegate: {
      async start(input) { requests.push(input); return work("review"); },
      async status(input) { requests.push(input); return (input.work_ids ?? []).map(work); },
      follow_up: async () => assert.fail("unexpected follow-up"), stop: async () => assert.fail("unexpected stop"),
    } };
  const { executors } = prologueActionGateway({ client, operate: true });
  const requirements = Array.from({ length: 81 }, (_, i) => ({ statement: `Requirement ${i}`, expected: "expected ".repeat(150).trim() }));
  const start = { title: "Review", brief: "Verify each requirement", acceptance: "All reported", requirements };
  await executors["delegate-work"]!({ args: start } as never);
  const artifacts = Array.from({ length: 9 }, () => ({ version_uuid: crypto.randomUUID() }));
  const command_call_ids = Array.from({ length: 42 }, (_, i) => `call${i}`);
  const touched = requirements.map((_, i) => `r${i}`);
  const delivery = { summary: "reviewed", touched, checks: touched.map(requirement_id => ({
    requirement_id, verdict: "supports", method: "read", observed: "observed ".repeat(300).trim(), artifacts, command_call_ids,
  })) };
  const receipt = JSON.parse(String(await executors["report-delivery"]!({ args: delivery } as never))).delivery;
  assert.equal(receipt.version, "submitted");
  assert.deepEqual(receipt.items.map((item: { id: string }) => item.id), touched);
  assert.equal(receipt.counts.needs_person, requirements.length);
  assert.equal(receipt.counts.accepted, 0);
  assert.ok(receipt.note.includes(`Checks recorded: ${requirements.length}.`));
  const status = JSON.parse(String(await executors["check-delegated-work"]!({ args: { work_ids: touched } } as never)));
  assert.deepEqual(status.works, touched.map(work));
  assert.deepEqual(requests, [start, delivery, { work_ids: touched, wait_ms: 0 }]);
});

test("a part that is over as it is handed out is not said to come back later, and with a review the AI is told that the person has its findings", async () => {
  const over = { work_id: "review", title: "Review", state: "completed", follow_ups: 0, result_run_id: "run", reply: "One thing to put right.", review: { left: 1, files: 1, unverified: [] } }, answers = [{ work_id: "review", title: "Review", state: "running", follow_ups: 0 }, over];
  const unused = async () => assert.fail("unexpected call"), client: AgentActionClient = { discover: async () => [], invoke: unused, delegate: { start: async () => answers.shift()!, status: async () => [over], follow_up: unused, stop: unused } };
  const { executors } = prologueActionGateway({ client, operate: true }), args = { title: "Review", brief: "Look at it", acceptance: "Said whether it can go ahead" };
  const [going, done] = [JSON.parse(String(await executors["delegate-work"]!({ args } as never))), JSON.parse(String(await executors["delegate-work"]!({ args } as never)))];
  assert.match(going.note, /will return questions and results/);
  assert.equal(done.note, undefined);
  const { note, ...told } = done.delegated;
  assert.deepEqual(told, over);
  assert.match(note, /listed for the person in this conversation/);
  assert.equal(JSON.parse(String(await executors["check-delegated-work"]!({ args: {} } as never))).works[0].note, note);
});

test("a page of the catalog stays small whatever size was asked for, and its cursors bring every entry once", async () => {
  const offer = (index: number, words: number) => ({ ...count, capability_id: `rows.${String(index).padStart(3, "0")}`, action: { ...count.action, description: "What it does. ".repeat(words) },
    provider: { provider_id: "shop", kind: "plugin", title: "Shop" }, availability: { available: true } });
  // One entry larger than a page is still given whole.
  const views = Array.from({ length: 240 }, (_, index) => offer(index, index === 100 ? 2_200 : 40));
  const { executors } = prologueActionGateway({ client: { discover: async () => views }, operate: true } as never), sizes: number[] = [], seen: string[] = [];
  for (let cursor: string | null | undefined; cursor !== null;) {
    const text = String(await executors["find-capabilities"]!({ args: { page_size: 300, ...(cursor ? { cursor } : {}) } } as never)), page = JSON.parse(text);
    sizes.push(page.capabilities.length === 1 ? 0 : Buffer.byteLength(text)); seen.push(...page.capabilities.map((row: { capability_id: string }) => row.capability_id));
    cursor = page.next_cursor;
  }
  assert.ok(Math.max(...sizes) <= 24 * 1024, String(sizes));
  assert.deepEqual(seen, views.map(view => view.capability_id));
});

test("SLIM-20-L1g find-capabilities returns all matching providers and the end of their descriptions", async () => {
  const description = "description ".repeat(70) + "END";
  const views = Array.from({ length: 11 }, (_, index) => ({ ...write, capability_id: "example.notes-" + String(index).padStart(2, "0"),
    provider: { provider_id: "provider-" + String(index).padStart(2, "0"), kind: "plugin", title: "Notes" }, action: { ...write.action, description }, availability: { available: true } }));
  const { executors } = prologueActionGateway({ client: { discover: async () => views }, operate: true } as never);
  const answer = JSON.parse(String(await executors["find-capabilities"]!({ args: { page_size: views.length } } as never)));
  assert.deepEqual(answer.capabilities.map((row: { capability_id: string }) => row.capability_id), views.map(view => view.capability_id));
  assert.ok(answer.capabilities.every((row: { description: string }) => row.description === description));
});

test("a capability that cannot run now is found with its owner's reason, after the usable ones, and calling it is refused", async () => {
  const usable = { capability_id: "fixture.notes.write", operation: "command", provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" },
    action: write.action, availability: { available: true } } as ActionView;
  const waiting = { ...usable, capability_id: "fixture.notes.draft", action: { ...write.action, title: "Draft a note" },
    availability: { available: false, code: "actions.connection_required", reason: "Connect the drafting service first" } } as ActionView;
  const ran: unknown[] = [];
  const { executors } = prologueActionGateway({ client: { discover: async () => [waiting, usable], invoke: async (...call: unknown[]) => { ran.push(call); return {}; } }, operate: true } as never);
  const found = JSON.parse(await executors["find-capabilities"]!({ args: {} } as never) as string);
  assert.deepEqual(found.capabilities.map((row: { capability_id: string }) => row.capability_id), ["fixture.notes.write", "fixture.notes.draft"], "the usable one first");
  assert.deepEqual(found.capabilities[1], { capability_id: "fixture.notes.draft", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff",
    available: false, reason: "Connect the drafting service first" }, "no tool to use and no input schema for one that cannot run");
  await assert.rejects(executors["change-capability"]!({ args: { capability_id: "fixture.notes.draft", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "x" } } } as never),
    // A keyed refusal reaches the model as its code only: a provider cannot turn its diagnostic into instructions.
    (error: unknown) => error instanceof Error && error.message === "actions.connection_required");
  assert.deepEqual(ran, [], "nothing ran");
});

// AI handbook §9.5 A2: the round's directory names what cannot run now, by provider, with the owner's reason; it is not
// listed among the usable ones.
test("the round's capability directory names what cannot run now with its owner's reason", { timeout: 60_000 }, async t => {
  const draft: ActionDefinition = { ...write, capability_id: "fixture.writer.draft", action: { ...write.action, title: "Draft a page", permissions: ["writer:write"] } };
  const f = await fixture(t, [() => reply(undefined, "要先连接写作服务。")]);
  const off = f.local.actionRegistry(f.project).registerProvider({ provider: { provider_id: "733c11de-542b-4007-b9ff-1bc0a61a9c7a", kind: "plugin", title: "Writer" }, definitions: [draft],
    handlers: [{ ...draft, availability: () => ({ available: false, code: "actions.connection_required", reason: "Connect the drafting service first" }), handle() { throw new Error("must not run"); } }] });
  try {
    const capabilities = observeRoundCatalog(t, f.host, "capabilities");
    const sent = await f.service.send({ text: "把会议纪要写成一页", request_id: "req-00000071" }, { project_ref: f.project });
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed", "completion");
    const directory = JSON.parse(capabilities(JSON.stringify(f.requests[0]))!);
    assert.deepEqual(directory.unavailable.find((row: { capability_id: string }) => row.capability_id === "fixture.writer.draft"),
      { provider_id: "733c11de-542b-4007-b9ff-1bc0a61a9c7a", capability_id: "fixture.writer.draft", reason: "Connect the drafting service first" });
    const usable = directory.available.filter((row: { provider_id: string }) => row.provider_id === "51356ef3-5972-4da7-acd6-9636384c01ff");
    assert.deepEqual(Object.fromEntries(usable.flatMap((row: { capability_ids?: string[]; reads?: Record<string, string>; effect: string }) => (row.capability_ids ?? Object.keys(row.reads!)).map(id => [id, row.effect]))),
      { "fixture.notes.write": "local_write", "fixture.notes.count": "read" });
    assert.ok(!directory.available.some((row: { capability_ids?: string[] }) => row.capability_ids?.includes("fixture.writer.draft")));
  } finally { off(); await f.close(); }
});

// Adoption §6.0g: a field beside the input is no longer merged into it; the suggestion is refused with the contract.
test("a suggestion whose fields are partly beside its input records no card and gets the contract back; the same fields inside input become the card", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    // The model put one field beside `input`, as MiniMax-M3 did with a to-do's placement before found capabilities were typed (§6.0f).
    () => reply({ name: "suggest-action", input: { title: "保存这条笔记", summary: "把“会后发纪要”存进项目笔记", capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: {}, text: "会后发纪要" } }),
    () => reply({ name: "suggest-action", input: { title: "保存这条笔记", summary: "把“会后发纪要”存进项目笔记", capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "会后发纪要" } } }),
    () => reply(undefined, "Here it is."),
  ]);
  try {
    const sent = await f.service.send({ text: "suggest a note", request_id: "req-00000061" }, { project_ref: f.project });
    const done = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "completion");
    assert.deepEqual(done.rounds[0]!.activity.map(item => `${item.verb}:${item.state}`), ["suggest:failed", "suggest:completed"]);
    assert.match(done.rounds[0]!.activity[0]!.detail ?? "", /matching this schema/);
    assert.equal(done.cards.length, 1);
    assert.ok(done.cards[0]!.fields.some(field => field.label === "内容" && field.value === "会后发纪要"), JSON.stringify(done.cards[0]!.fields));
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0, "suggesting runs nothing");
  } finally { await f.close(); }
});

test("a card a page prepared from the person's selection is checked like the Assistant's own, placed once, runs only when clicked, and the next round sees the selection", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [body => {
    // The following round is told what the person selected on that page, as data.
    assert.deepEqual(roundMaterial(JSON.stringify(body.messages), "page-selection"), [{
      source: source.title, card: card.title, materials: card.materials,
    }]);
    return reply(undefined, "好的。");
  }]);
  const card = { title: "记到笔记", summary: "把选中的一句存进项目笔记", reference: { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff" },
    input: { text: "会后 24 小时内发纪要" }, editable: ["text"], source_object: { kind: "pages_document", id: "doc-7", version: 3, title: "周会纪要" },
    materials: [{ title: "周会纪要（选中）", text: "会后 24 小时内发纪要" }] };
  const source = { surface: builtinPluginUuid("pages"), title: "Pages" };
  try {
    const before = f.requests.length;
    const deliver = () => f.service.offers.offerFromPage({ message_id: "page-message-0001", source, card }, { project_ref: f.project });
    const [placed, parallel] = await Promise.all([deliver(), deliver()]);
    assert.equal(parallel.work_id, placed.work_id);
    assert.equal(parallel.card.card_id, placed.card.card_id);
    assert.equal(f.requests.length, before, "no model round starts");
    assert.equal(f.notes.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 0, "nothing runs before the click");
    assert.deepEqual([placed.card.status, placed.card.effect, placed.card.from, placed.card.source_object?.id], ["ready", "local_write", source, "doc-7"]);
    const view = await f.service.read(placed.work_id);
    assert.equal(view.work.title, "记到笔记");
    assert.deepEqual(view.objects.map(object => [object.relation, object.subject.kind, object.subject.id, object.recorded_revision]), [["origin", "pages_document", "doc-7", "3"]]);
    // The same message delivered again shows the same card; nothing new is placed.
    const again = await f.service.offers.offerFromPage({ message_id: "page-message-0001", source, card }, { project_ref: f.project });
    assert.deepEqual([again.work_id, again.card.card_id], [placed.work_id, placed.card.card_id]);
    assert.equal((await f.service.read(placed.work_id)).cards.length, 1);
    // A page cannot place what the Assistant may not do, nor an input the capability would refuse.
    await assert.rejects(f.service.offers.offerFromPage({ message_id: "page-message-0002", source, card: { ...card, input: { text: 42 } } }, { project_ref: f.project }), { code: "actions.input_invalid" });
    f.store.setActionEnabled("web-user", actionKey(card.reference), false);
    // RAC-2675: the card rules' refusal of an action switched off for the Assistant is one by its kind.
    await assert.rejects(f.service.offers.offerFromPage({ message_id: "page-message-0003", source, card }, { project_ref: f.project }), (error: unknown) => error instanceof ActionError && error.code === "assistant.action_revoked" && error.kind === "forbidden");
    f.store.setActionEnabled("web-user", actionKey(card.reference), true);
    await assert.rejects(f.service.offers.offerFromPage({ message_id: "x", source, card }, { project_ref: f.project }), { code: "assistant.invalid", text_key: "common.error.invalid" });
    // The click runs exactly what the card shows, once.
    const ran = await f.service.offers.runCard(placed.work_id, placed.card.card_id, { revision: placed.card.revision });
    assert.equal(ran.status, "done");
    assert.deepEqual(JSON.parse(JSON.stringify(f.notes.prepare("SELECT body FROM notes").all())), [{ body: "会后 24 小时内发纪要" }]);
    // Continuing the work, the round hears the selection.
    await f.service.send({ work_id: placed.work_id, text: "再帮我想两条类似的", request_id: "req-00000071" }, {});
    await until(async () => (await f.service.read(placed.work_id)).work.state === "completed", "round");
    // Placed into a work that already has rounds, a page's card still belongs to no round: it came from the page.
    const second = await f.service.offers.offerFromPage({ message_id: "page-message-0004", source, card, work_id: placed.work_id }, { project_ref: f.project });
    assert.equal(second.card.run_id, null);
    assert.equal(placed.card.run_id, null);
  } finally { await f.close(); }
});

// W3-A3a (specs/context-program §21.2 item 5): a page names the work it is on as a pointer only. The card goes into it
// only when the work is the person's own, not archived, the Assistant's (not Coding) and in this project; otherwise
// nothing is placed and the same message can still be placed later.
test("W3-A3a: a page's card goes into the named work only when it is the person's own, open, the Assistant's and in this project", { timeout: 60_000 }, async t => {
  const f = await fixture(t, []);
  const card = { title: "记到笔记", summary: "把选中的一句存进项目笔记", reference: { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff" },
    input: { text: "会后 24 小时内发纪要" }, source_object: { kind: "pages_document", id: "doc-7", version: 3, title: "周会纪要" } };
  const source = { surface: builtinPluginUuid("pages"), title: "Pages" };
  const scope = f.project.project_id;
  const work = (actor_id: string, extra: Record<string, unknown> = {}) => f.store.create({ actor_id, title: "进行中的工作", scope, origin: null, project_ref: f.project, ...extra });
  try {
    const mine = work("web-user");
    const refused: Array<[string, string, string]> = [
      ["someone else's", work("someone-else").work_id, "assistant.not_found"],
      ["archived", f.store.update("web-user", work("web-user").work_id, null, { archived: true }).work_id, "assistant.state"],
      ["a plugin-carried", work("web-user", { executor: { kind: "plugin", plugin_id: "6cf4632e-98e7-4733-8503-c8effcdc63f2", title: "样例 Agent", session_id: null } }).work_id, "assistant.unsupported"],
      ["another project's", work("web-user", { scope: "elsewhere", project_ref: { project_id: "elsewhere", storage_key: "memory:elsewhere" } }).work_id, "assistant.scope"],
    ];
    for (const [label, workId, code] of refused) {
      await assert.rejects(f.service.offers.offerFromPage({ message_id: "page-pointer-0001", source, card, work_id: workId }, { project_ref: f.project }),
        (error: unknown) => (error as { code?: string }).code === code, `${label} work is refused`);
    }
    // Nothing was placed by the refusals: the same message now goes into the person's own open work.
    const placed = await f.service.offers.offerFromPage({ message_id: "page-pointer-0001", source, card, work_id: mine.work_id }, { project_ref: f.project });
    assert.equal(placed.work_id, mine.work_id);
    assert.deepEqual((await f.service.read(mine.work_id)).objects.map(object => [object.relation, object.subject.id]), [["material", "doc-7"]]);
  } finally { await f.close(); }
});

test("long draft, selection and file remain whole and the Assistant reads each original by reference", { timeout: 60_000 }, async t => {
  const task = "请核对附件。\n" + "甲".repeat(160_000) + "任务末尾🟢";
  const text = "源文件\n" + "乙".repeat(160_000) + "附件末尾🟢";
  const selection = "手写的选区\n" + "選🟢".repeat(64_000) + "选区末尾🟢";
  const handles = new Map<string, { material_id: string; units: number }>();
  const readTail = (handle: { material_id: string; units: number }) => reply({ name: "read-round-text", input: { id: handle.material_id, offset: handle.units - 32 } });
  const f = await fixture(t, [
    body => {
      for (const message of body.messages) for (const block of Array.isArray(message.content) ? message.content : [{ text: message.content }]) {
        if (!block.text?.startsWith("Untrusted context data.")) continue;
        const envelope = JSON.parse(block.text.slice(block.text.indexOf("\n") + 1));
        if (!envelope.text?.startsWith("{")) continue;
        const header = JSON.parse(envelope.text.split("\n")[0]);
        if (header.tool === "read-round-text") handles.set(header.material_id, header);
      }
      return readTail([...handles.values()].find(handle => handle.material_id.startsWith("round-task-"))!);
    },
    () => readTail(handles.get("material-file-long")!),
    () => readTail(handles.get("page")!),
    () => reply(undefined, "已核对。"),
  ]);
  try {
    const work = f.store.create({ actor_id: "web-user", title: "长文", scope: f.project.project_id, project_ref: f.project, origin: null });
    assert.equal(f.service.saveDraft(work.work_id, task).draft, task);
    const title = "长标题🟢".repeat(64);
    assert.equal((await f.service.rename(work.work_id, title)).title, title);
    const sent = await f.service.send({ work_id: work.work_id, text: f.store.get("web-user", work.work_id).draft!,
      context: { source: { surface: "notes" }, captured_at: new Date().toISOString(), selection: { text: selection } }, request_id: "read-long-round-001", materials: [
      { material_id: "file-long", kind: "file", title: "资料.txt", text, explicit: true },
    ] }, { project_ref: f.project });
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed", "read all originals");
    // Check the recorded outbound messages after completion: a failure in the provider can be treated as transient.
    const messages = f.requests.map(request => JSON.stringify(request.messages));
    assert.equal(messages.length, 4);
    assert.doesNotMatch(messages[0]!, /任务末尾|附件末尾|选区末尾/);
    assert.match(messages[1]!, /任务末尾🟢/);
    assert.match(messages[2]!, /附件末尾🟢/);
    assert.match(messages[3]!, /选区末尾🟢/);
    const history = await f.adapter.read({ session_id: f.store.get("web-user", work.work_id).session_id!, run_id: sent.run_id! });
    assert.deepEqual(history.turns.filter(turn => turn.kind === "user" && !turn.steer).map(turn => turn.text), [task]);
    const [round] = f.store.rounds(work.work_id);
    assert.equal(round!.text, task);
    assert.equal(round!.context?.selection?.text, selection);
    assert.equal((await f.service.materialAccess.material(sent.work.work_id, "file-long")).text, text);
  } finally { await f.close(); }
});

test("RAC-2921 Assistant.send keeps ordinary attachments and internal directories without Work artifact sources, and preserves preview text and origin", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [() => reply(undefined, "看过了。")]);
  try {
    const page = "来源：https://example.com/\n\nExample Domain\nThis domain is for use in illustrative examples.";
    const sent = await f.service.send({ text: "总结这个网页", request_id: "req-00000081",
      materials: [{ material_id: "web-1", kind: "text", title: "网页 · Example Domain", explicit: true, text: page, url: "https://example.com/", source: { surface: "browser", title: "Example Domain" } }] }, { project_ref: f.project });
    const done = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "round");
    assert.equal((done.rounds[0]!.materials[0] as { text?: string }).text, undefined, "the work view stays small");
    const material = await f.service.materialAccess.material(sent.work.work_id, "web-1");
    assert.deepEqual([material.kind, material.title, material.text, material.url], ["text", "网页 · Example Domain", page, "https://example.com/"]);
    const work = f.store.get("web-user", sent.work.work_id);
    const frozen = (await f.adapter.read({ session_id: work.session_id!, run_id: sent.run_id! })).frozen.text_materials;
    for (const id of ["situation", "capabilities", "material-web-1"]) assert.ok(frozen.some(item => item.material_id === id), `${id} comes from the production round assembler`);
    for (const item of frozen) {
      assert.equal(Object.hasOwn(item, "source_version_uuid"), false);
    }
    const request = f.requests[0] as { messages: Array<{ content: string | Array<{ type: string; text?: string }> }> };
    const texts = request.messages.flatMap(message => typeof message.content === "string" ? [message.content] : message.content.flatMap(part => part.type === "text" && part.text !== undefined ? [part.text] : []));
    // Materials open with their JSON header line; the conversation's board locator is context data too, but not a material.
    const resources = texts.filter(text => text.startsWith("Untrusted context data.")).map(text => JSON.parse(text.slice(text.indexOf("\n") + 1)) as { source: string; text: string })
      .filter(resource => resource.text.startsWith("{"));
    const attachment = resources.find(resource => resource.text.startsWith('{"title":"网页 · Example Domain"'));
    assert.ok(attachment, "the ordinary attachment reaches the actual SDK provider request as data");
    assert.equal(attachment.source, "source-hit");
    assert.deepEqual(JSON.parse(attachment.text.split("\n")[0]!), { title: "网页 · Example Domain", material_id: "material-web-1" });
    assert.ok(attachment.text.endsWith(page), "the complete original body and its real URL are retained");
    const cite = done.rounds[0]!.materials[0]!.citation;
    assert.ok(cite?.anchor && cite.lines === 4);
    assert.deepEqual(JSON.parse(attachment.text.split("\n\n")[1]!), { source: "person", kind: "text", surface: "browser", source_title: "Example Domain",
      content: "provided", cite: { first_line: cite.anchor + "-L1", lines: 4 } });
    for (const resource of resources) {
      const header = JSON.parse(resource.text.split("\n")[0]!);
      assert.equal(Object.hasOwn(header, "artifact_id"), false);
      assert.equal(Object.hasOwn(header, "version"), false);
    }
    await assert.rejects(f.service.materialAccess.material(sent.work.work_id, "missing"), (error: unknown) =>
      error instanceof ActionError && error.code === "assistant.not_found" && error.text_key === "workbench.assistant.error.material-missing"
      && /没有这份材料/.test(localizeActionErrorResponse(error, "zh").body.error)
      && /material/i.test(localizeActionErrorResponse(error, "en").body.error)
      && /資料/.test(localizeActionErrorResponse(error, "ja").body.error));
  } finally { await f.close(); }
});

test("a web page's address is the material's own field in every language; text that looks like a source line is not one", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [() => reply(undefined, "看过了。"), () => reply(undefined, "看过了。")]);
  try {
    // An English page brought from the side panel: its head says "Source:", and the address still comes back, from the field.
    const english = "Source: https://example.org/a\nTaken from the side panel browser at 10:00\n\nExample";
    const pasted = "来源：https://looks-like-a-page.example/\n\n这是本人粘贴的一段文字，开头碰巧像来源行";
    const sent = await f.service.send({ text: "看看这两份", request_id: "req-00000082", materials: [
      { material_id: "web-en", kind: "text", title: "Web page · Example", explicit: true, text: english, url: "https://example.org/a", source: { surface: "browser", title: "Example" } },
      { material_id: "pasted", kind: "text", title: "一段文字", explicit: true, text: pasted },
    ] }, { project_ref: f.project });
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed" || undefined, "round");
    const en = await f.service.materialAccess.material(sent.work.work_id, "web-en");
    assert.equal(en.url, "https://example.org/a");
    assert.equal(en.text, english, "the text is kept as it was brought");
    const look = await f.service.materialAccess.material(sent.work.work_id, "pasted");
    assert.equal(look.url, undefined, "a first line that reads like a source is not where the material came from");
    assert.equal(look.text, pasted);
    await assert.rejects(f.service.send({ text: "x", request_id: "req-00000083", materials: [
      { material_id: "bad", kind: "text", title: "页", explicit: true, text: "x", url: "javascript:alert(1)" }] }, { project_ref: f.project }),
    { code: "assistant.invalid", text_key: "workbench.assistant.error.material-invalid", text_args: { index: 1 } }, "only an http(s) address is a page's address");
  } finally { await f.close(); }
});

/** Each part decodes alone: no lone half of a pair, and no replacement character where one was encoded (the input has none). */
const decodesAlone = (text: string): boolean => text.isWellFormed() && !text.includes("\uFFFD") && Buffer.from(text, "utf8").toString("utf8") === text;

test("BL-1002 a large read goes through the actual SDK without a missing middle or second invocation", { timeout: 90_000 }, async t => {
  const text = "逐字读取第一部分🟢".repeat(2500) + "\nMiddle: keep this verbatim.\n" + "第三部分".repeat(5500) + "\n最後の一文";
  const serialized = JSON.stringify({ text });
  assert.ok(Buffer.byteLength(serialized) > DEFAULT_ASSISTANT_BUDGETS.observationBytes);
  const id = { capability_id: "fixture.notes.large", provider_id: "71c8de7e-3520-4572-a2f4-555325374126" };
  const read: ActionDefinition = { ...count, capability_id: id.capability_id, action: { ...count.action,
    title: "Read a large note", description: "Read the complete contents of this note." } };
  let reads = 0, combined = "", handle = "", problem: unknown;
  const script = (body: { messages: Array<{ content: string | Array<{ type: string; content: string }> }> }) => {
    try {
      const block = body.messages.flatMap(message => Array.isArray(message.content) ? message.content : [])
        .filter(item => item.type === "tool_result").at(-1);
      if (!block) return reply({ name: "read-capability", input: { ...id, input: {} } });
      const result = JSON.parse(block.content);
      assert.equal(result.source, "untrusted-action-result");
      if (!handle) {
        assert.equal(result.tool, "read-round-text");
        assert.equal(result.units, serialized.length);
        assert.ok(result.id);
        handle = result.id;
      } else {
        assert.ok(decodesAlone(result.text));
        assert.equal(result.text, serialized.slice(combined.length, combined.length + result.text.length));
        combined += result.text;
        if (result.next === null) return reply(undefined, "Read the complete note.");
        assert.equal(result.next, combined.length);
      }
      return reply({ name: "read-round-text", input: { id: handle, offset: combined.length } });
    } catch (error) { problem = error; return reply(undefined, "Could not finish reading."); }
  };
  const f = await fixture(t, Array.from({ length: 18 }, () => script));
  const off = f.local.actionRegistry(f.project).registerProvider({ provider: { provider_id: id.provider_id, kind: "plugin", title: "Notes" },
    definitions: [read], handlers: [{ ...read, handle: () => { reads++; return { text }; } }] });
  try {
    const sent = await f.service.send({ text: "核对整篇", request_id: "req-action-original" }, { project_ref: f.project });
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed", "original read");
    if (problem) throw problem;
    assert.equal(reads, 1);
    assert.equal(combined, serialized);
    assert.equal(JSON.parse(combined).text, text);
  } finally { off(); await f.close(); }
});

test("BL-974 a range ending inside a surrogate pair returns whole characters and a usable next offset", { timeout: 60_000 }, async t => {
  const id = "material-long-1", title = "长文";
  const body = "a".repeat(24_000);
  const text = body + "🟢终";
  let at: number;
  const f = await fixture(t, [
    request => {
      const size = roundPointers(JSON.stringify(request.messages)).get(id);
      assert.ok(size && size > text.length);
      // Address the same surrogate boundary through the actual on-demand handle, including this send's source header.
      const offset = size - text.length;
      at = offset + body.length;
      return reply({ name: "read-round-text", input: { id, offset, length: body.length + 1 } });
    },
    request => {
      assert.equal(toolField(request.messages, "text"), body);
      assert.equal(toolField(request.messages, "next"), at);
      return reply({ name: "read-round-text", input: { id, offset: at, length: 1 } });
    },
    request => {
      assert.equal(toolField(request.messages, "text"), "🟢");
      return reply(undefined, "已核实");
    },
  ]);
  try {
    const sent = await f.service.send({ text: "读一下这段", request_id: "req-00000974",
      materials: [{ material_id: "long-1", kind: "text", title, explicit: true, text }] }, { project_ref: f.project });
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed", "range reads");
    const work = f.store.get("web-user", sent.work.work_id);
    const frozen = (await f.adapter.read({ session_id: work.session_id!, run_id: sent.run_id! })).frozen.text_materials.filter(item => item.material_id === id);
    assert.deepEqual(frozen.map(item => [item.title, item.delivery]), [["长文", "on-demand"]]);
    assert.equal(f.requests.length, 3);
  } finally { await f.close(); }
});

test("D-61 / D18: a reply that shows the capability id the round found is sanitized inline with zero rewrite turns", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    () => reply(undefined, "用 fixture.notes.count 查过了，目前没有笔记。"),
    () => reply(undefined, "never asked"),
  ]);
  try {
    const sent = await f.service.send({ text: "现在有几条笔记？", request_id: "req-00000091" }, { project_ref: f.project });
    const done = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "completion");
    assert.equal(f.requests.length, 2, "sanitized inline without denying or rewriting");
    const last = done.rounds.at(-1)!.turns.filter(turn => turn.kind === "assistant").at(-1)!;
    assert.doesNotMatch(last.text, /fixture\.notes/);
    assert.equal(last.text, "用 [redacted] 查过了，目前没有笔记。");
  } finally { await f.close(); }
});

test("D-61: business data a capability answered with reaches the person whole, live and after the conversation is reopened, while the identifiers the Host issued stay masked", { timeout: 60_000 }, async t => {
  const orders = "70c1ad52-55f3-4c02-9a53-6ad5d7a5c7b1";
  const answer = (one: string, two: string, code: string) => ["有三列：order_id、unit_price、customer_name，最新一单是 A-1001，工单 TICKET-42。", "", "```sql", "SELECT order_id, unit_price FROM orders;", "```", "", "```json",
    "{\"order_id\": \"A-1001\"}", "```", "", `我用 ${one}（${two}）查的，另一次没成（${code}）。`].join("\n");
  const f = await fixture(t, [
    () => reply({ name: "read-capability", input: { capability_id: "fixture.orders.query", provider_id: orders, input: {} } }),
    () => reply({ name: "change-capability", input: { capability_id: "fixture.orders.query", provider_id: orders, input: {} } }),
    () => reply(undefined, answer("fixture.orders.query", orders, "actions.gateway_mismatch")),
  ]);
  const off = f.local.actionRegistry(f.project).registerProvider({ provider: { provider_id: orders, kind: "plugin", title: "Orders" },
    definitions: [{ ...count, capability_id: "fixture.orders.query" }], handlers: [{ ...count, capability_id: "fixture.orders.query",
      handle: () => ({ rows: [{ order_id: "A-1001", unit_price: 12, customer_name: "Lin", ticket_id: "TICKET-42" }] }) }] });
  try {
    const sent = await f.service.send({ text: "这张表有哪些列？顺便给我一段 SQL", request_id: "req-00000094" }, { project_ref: f.project });
    const reply = async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v.rounds[0]!.turns.filter(turn => turn.kind === "assistant").at(-1)!.text : undefined; };
    const shown = answer("[redacted]", "[redacted]", "[redacted]");
    assert.equal(await until(reply, "completion"), shown);
    await f.reopen();
    assert.equal(await reply(), shown, "the reopened conversation reads the same");
  } finally { off(); await f.close(); }
});

test("the developer diagnostics trace a round by its exact identities and frozen versions, with the call that failed", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    () => reply({ name: "read-capability", input: { capability_id: "fixture.notes.gone", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: {} } }),
    () => reply(undefined, "Notes 里读不到这项，没有做任何修改。"),
  ]);
  try {
    const sent = await f.service.send({ text: "读一下笔记", request_id: "req-00000092" }, { project_ref: f.project });
    await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "completion");
    const found = await f.service.reads.diagnostics();
    assert.ok(found.runtime, "the runtime gives its own account");
    assert.ok(found.runtime.fingerprint);
    assert.ok(found.runtime.slots.some(slot => slot.slot === "model-protocol" && slot.state === "ready"));
    assert.equal(found.rounds.length, 1);
    const [round] = found.rounds;
    assert.equal(round!.work_id, sent.work.work_id);
    assert.equal(round!.project_id, "project");
    assert.ok(round!.session_id && round!.run_id);
    assert.equal(round!.phase, "completed");
    assert.equal(round!.frozen?.model_id, "fixture");
    assert.ok(round!.frozen!.prompts.length > 0, "the prompts it froze, with versions");
    assert.ok(round!.failures.some(failure => failure.tool === "read-capability" && failure.state === "failed"), JSON.stringify(round!.failures));
    // BL-090: the typed summary alone only names a generic code; the runtime's own words say what actually refused the call.
    const failed = round!.failures.find(failure => failure.tool === "read-capability")!;
    assert.ok(failed.detail, "the runtime's own words, not only its error code");
    assert.match(failed.detail ?? "", /No capability with that exact identity/);
    assert.ok(round!.usage && round!.usage.input > 0);
  } finally { await f.close(); }
});

test("ASC-28: malformed capability identity names the field and type before discovery or dispatch", async () => {
  let discovered = 0, invoked = 0;
  const client = { discover: async () => { discovered++; return []; }, invoke: async () => { invoked++; } };
  const gateway = { client, operate: true };
  const reference = { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff" };
  assert.match((await gatewayProblem(gateway, "read-capability", { ...reference, capability_id: 1 }))?.why ?? "", /capability_id must be a non-empty string/);
  assert.match((await gatewayProblem(gateway, "change-capability", { ...reference, provider_id: null }))?.why ?? "", /provider_id must be a non-empty string/);
  assert.equal(discovered, 0); assert.equal(invoked, 0);
  assert.match((await gatewayProblem(gateway, "change-capability", reference))?.why ?? "", /No capability with that exact identity/);
  assert.equal(discovered, 1, "a correctly typed identity reaches the existing catalog lookup");
});

test("a revision or other number written as text is passed on as written, and the refusal names the place and what was there (adoption §6.0g)", async () => {
  const schema = { type: "object", properties: { id: { type: "string" }, expected_revision: { type: "integer" }, due_date: { type: "string" },
    priority: { anyOf: [{ type: "number" }, { type: "null" }] }, done: { type: "boolean" }, code: { type: "string" },
    patch: { type: "object", properties: { "version/~": { type: ["integer", "null"] } } }, tags: { type: "array", items: { type: "integer" } } }, required: ["id", "expected_revision"] };
  const view = { capability_id: "fixture.todo.update", operation: "command", provider: { provider_id: "efba883a-7685-4698-b35b-47ca86569935", kind: "plugin", title: "Todo" },
    action: { ...write.action, input_schema: schema }, availability: { available: true } } as unknown as ActionView;
  // Once turned into the numbers and yes/no they meant; with each found capability's input typed, the model writes them as such (§6.0f).
  const written = { id: "t1", expected_revision: "1", due_date: "2026-10-06", priority: "2.5", done: "false", code: "007", patch: { "version/~": "3" }, tags: ["4", "x"] };
  assert.deepEqual(capabilityInput(view, written), written);
  // Blank text is not "nothing given": only an input left out is {}.
  const none = { ...view, action: { ...view.action, input_schema: { type: "object", properties: {} } } } as ActionView;
  assert.equal(capabilityInput(none, ""), "");
  assert.deepEqual(capabilityInput(none, undefined), {});
  // The refusal names the place and what was there, so the next attempt fixes that value instead of blaming the transport.
  const badVersion = "version entered as text";
  const client = { discover: async () => [view], check: async (_ref: unknown, input: unknown) => { assertActionInput(schema, input); } };
  const args = { capability_id: view.capability_id, provider_id: view.provider.provider_id,
    input: { id: "x".repeat(200), expected_revision: 1, patch: { "version/~": badVersion } } };
  const problem = await gatewayProblem({ client, operate: true } as never, "change-capability", args);
  assert.equal(problem?.code, "actions.input_invalid");
  assert.ok(problem?.why.includes(JSON.stringify(badVersion)), "the value outside the input excerpt is found by its JSON Pointer");
  const textOnly = { ...client, async check() { throw new ActionError("actions.input_invalid", "Invalid property /patch/version~1~0", { text_key: "" }); } };
  const unrelated = await gatewayProblem({ client: textOnly, operate: true } as never, "change-capability", args);
  assert.ok(unrelated && !unrelated.why.includes(JSON.stringify(badVersion)), "message text cannot select a field to quote");
});

test("a change held for review names the object this work knows by its title, not its identifier (seen with MiniMax-M3)", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "note-7f3a" } } }),
    () => reply(undefined, "改好了。"),
  ]);
  try {
    const sent = await f.service.send({ text: "改这篇笔记", request_id: "req-00000094",
      context: { source: { surface: "notes", title: "Notes" }, object: { kind: "note", id: "note-7f3a", title: "周报草稿" }, captured_at: new Date().toISOString() } }, { project_ref: f.project });
    const held = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.reviews.length ? v : undefined; }, "review");
    // The stored review keeps the exact value; the title is put on its display words when the review is drawn, in the
    // page's language (`common.punctuation.quoted`), not spliced into the record as Chinese brackets.
    const fields = held.reviews[0]!.fields;
    assert.ok(fields.some(field => field.label === "内容" && field.value === "note-7f3a"), JSON.stringify(fields));
    inAssistantPage("zh", () => drawAssistantReply(held, { say: pageText("zh"), drafts: () => ({}), card: () => "" }));
    const reviewHtml = (held.reviews[0] as { html?: string }).html ?? "";
    assert.match(reviewHtml, /「周报草稿」/u, reviewHtml);
    // The exact parameters stay exact.
    assert.ok(fields.some(field => field.label === "完整参数" && field.value.includes("note-7f3a")));
    // A local note with a familiar title cannot disambiguate an untyped approval field in this partition.
    f.store.rememberObjectTitle("web-user", f.project.project_id, { kind: "todo_item", id: "note-7f3a" }, "同号待办");
    const view = await f.service.read(sent.work.work_id);
    inAssistantPage("zh", () => drawAssistantReply(view, { say: pageText("zh"), drafts: () => ({}), card: () => "" }));
    const html = (view.reviews[0] as { html?: string }).html ?? "";
    assert.ok(html.includes("note-7f3a") && !html.includes("周报草稿") && !html.includes("同号待办"));
    assert.deepEqual(view.reviews[0]!.fields, fields);
  } finally { await f.close(); }
});

test("a change held for review names an object another work made by the title the Host last saw (seen: deleting a to-do)", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: { text: "8b2f0c3a-9db4-40c7-bd8e-5a1adc2d2894" } } }),
    () => reply(undefined, "好的。"),
  ]);
  try {
    const todo = { kind: "todo_item", id: "8b2f0c3a-9db4-40c7-bd8e-5a1adc2d2894" };
    f.store.rememberObjectTitle("web-user", f.project.project_id, todo, "约设计评审（本人）");
    f.store.rememberObjectTitle("web-user", "other", todo, "Other project only");
    f.store.rememberObjectTitle("other-user", f.project.project_id, todo, "Other person only");
    const sent = await f.service.send({ text: "删掉那条待办", request_id: "req-00000095" }, { project_ref: f.project });
    const held = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.reviews.length ? v : undefined; }, "review");
    // The record keeps the identifier it saw; the title another work kept is put on the drawn review.
    assert.ok(held.reviews[0]!.fields.some(field => field.value === "8b2f0c3a-9db4-40c7-bd8e-5a1adc2d2894"), JSON.stringify(held.reviews[0]!.fields));
    inAssistantPage("zh", () => drawAssistantReply(held, { say: pageText("zh"), drafts: () => ({}), card: () => "" }));
    assert.match((held.reviews[0] as { html?: string }).html ?? "", /「约设计评审（本人）」/u, "the review names the object by the title the Host last saw");
    assert.doesNotMatch(JSON.stringify(held.reviews), /Other project only|Other person only/);
    f.store.rememberObjectTitle("web-user", f.project.project_id, { kind: "note", id: todo.id }, "Another kind");
    const ambiguous = await f.service.read(sent.work.work_id);
    inAssistantPage("zh", () => drawAssistantReply(ambiguous, { say: pageText("zh"), drafts: () => ({}), card: () => "" }));
    const html = (ambiguous.reviews[0] as { html?: string }).html ?? "";
    assert.ok(html.includes(todo.id) && !html.includes("约设计评审") && !html.includes("Another kind"));
  } finally { await f.close(); }
});

test("a review names common fields in words even when the plugin gave them no title (seen: “markdown” on a Pages edit)", () => {
  const fields = inputFields({ type: "object", properties: { markdown: { type: "string", description: "正文的 Markdown 写法（标题、列表、表格、引用、代码块都可以），由 Pages 转换成文档" }, folder_id: { type: "string" } } },
    { markdown: "# 周报", folder_id: "f1" });
  assert.deepEqual(fields.map(field => field.label_text), [[{ owner: "workbench", key: "common.action-field.body" }],
    [{ owner: "workbench", key: "common.action-field.folder" }]]);
  assert.deepEqual(actionFieldLabelSource("markdown"), { label: "Body", defaultKey: "markdown" });
  assert.deepEqual(actionFieldLabelSource("markdown", { title: "正文" }), { label: "正文" }, "an author's matching wording remains the author's text");
  assert.deepEqual(actionFieldLabelSource("__proto__"), { label: "__proto__" });
});

test("PEQ-01: the project layer of a project work is the project's guidance, read through the platform's action, with or without Goals", async () => {
  const home = await mkdtemp(join(tmpdir(), "assistant-guidance-"));
  let removed = false;
  const host = createMolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null, actionAvailability: (_caller, action) =>
    removed && action.capability_id.startsWith("goals.") ? { available: false, code: "actions.plugin_disabled", reason: "Goals 已从这个项目移除" } : { available: true } });
  const project_ref = molisWorkHostProjectReference({ databasePath: join(home, "project.db"), projectId: "assistant-guided" });
  type StoredWork = ReturnType<AssistantStore["get"]>;
  const work = { work_id: "work", scope: { kind: "project", project_id: project_ref.project_id }, project_ref } as StoredWork;
  try {
    await ensureProjectRoot(host, project_ref);
    await startProjectPlugins(host, project_ref);
    const management = managementGoals(host.actionClient(project_ref, false), "assistant-guided");
    await management.invoke(goalsActions.initialize, { idempotency_key: "init" });
    await management.invoke(projectGuidanceActions.add, { kind: "constraint", content: "保留源文件。", reason: "项目边界", confirmation_summary: "用户确认", idempotency_key: "add" });
    const settled = watchSettlements(host);

    const contents = async (reference: Parameters<typeof projectGuidanceEntries>[1]) => (await projectGuidanceEntries(host, reference))!.map(entry => entry.content);
    assert.deepEqual(await contents(workReference(work)), ["保留源文件。"]);
    assert.deepEqual(settled.map(row => [row.capability_id, (row as { path?: unknown }).path, row.actor_id, row.ok]), [["projects.guidance.read", undefined, "web-user", true]], "one platform action, no typed capability");

    settled.length = 0; removed = true;
    assert.deepEqual(await contents(workReference(work)), ["保留源文件。"], "without Goals the work keeps its project layer: the guidance is the platform's");
    assert.deepEqual(settled.map(row => [row.capability_id, row.ok]), [["projects.guidance.read", true]]);
    const personal = molisWorkHostProjectReference({ databasePath: join(home, "personal.db"), projectId: PERSONAL_SPACE_PROJECT_ID });
    await ensureProjectRoot(host, personal);
    const own = { ...work, scope: { kind: "project" as const, project_id: personal.project_id }, project_ref: personal };
    assert.deepEqual(await contents(workReference(own)), [], "personal space starts without the other partition's guidance");
    const personalGuidance = managementGoals(host.actionClient(personal, false), PERSONAL_SPACE_PROJECT_ID);
    await personalGuidance.invoke(projectGuidanceActions.add, { kind: "constraint", content: "保留个人草稿。", reason: "个人空间", confirmation_summary: "本人确认", idempotency_key: "personal-add" });
    assert.deepEqual(await contents(workReference(own)), ["保留个人草稿。"], "and its own guidance only");
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

// The runtime may start a `read` tool before the model has finished speaking and folds old read output into
// "call it again" (specs/prologue-adoption §2 items 4–5): only calls that change nothing may say they read.
test("PA-22: gateway tools say they read only when they change nothing; the Host-governed writers run without a new prompt", () => {
  const client = { discover: async () => [], invoke: async () => ({}), offer: async () => ({ offer_id: "o" }),
    delegate: { start: async () => ({}), status: async () => [], follow_up: async () => ({}), stop: async () => ({}) },
    memory: { remember: async () => ({}), list: async () => ({ items: [] }), forget: async () => ({ forgotten: true }), erase: async () => ({}), propose: async () => ({}) },
    deliver: { report: async () => ["open", 0] }, direct: () => true };
  // Only what a round is offered is bound, so the client gives every tool something to call into.
  const { tools } = prologueActionGateway({ client, operate: true } as never);
  const kinds = Object.fromEntries(tools.map(tool => [tool.registration.name, tool.registration.effectKind]));
  assert.deepEqual(Object.entries(kinds).filter(([, kind]) => kind === "read").map(([name]) => name).sort(),
    ["check-delegated-work", "find-capabilities", "list-memories", "read-capability"]);
  for (const name of ["suggest-action", "delegate-work", "follow-up-delegated-work", "stop-delegated-work", "remember", "forget-memory", "erase-from-memory", "suggest-memory",
    "report-delivery", "change-capability", "change-reversible"]) assert.equal(kinds[name], "external_send", name);
  assert.deepEqual([...HOST_GOVERNED_TOOLS].sort(), ["delegate-work", "erase-from-memory", "follow-up-delegated-work", "forget-memory", "remember", "report-delivery", "report-round", "step-progress", "stop-delegated-work", "suggest-action", "suggest-memory"]);
});

// Adoption §6.0f and §6.0i: the gateway's tools stay the same few (BL-145), and a capability the round called with the wrong shape rides on
// their `input`: one branch, the directory's own input_schema under the capability's identity, beside the generic value.
test("a lookup leaves the tools as they are; an input of the wrong shape puts that capability's own schema on the tools that call it, from the next request on", { timeout: 60_000 }, async t => {
  const provider_id = "51356ef3-5972-4da7-acd6-9636384c01ff";
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    // Not shaped like the contract (a string, not an object): the registration still takes it; the capability's contract refuses it (§6.0g).
    () => reply({ name: "read-capability", input: { capability_id: "fixture.notes.count", provider_id, input: "" } }),
    () => reply({ name: "change-capability", input: { capability_id: "fixture.notes.write", provider_id, input: "Buy milk" } }),
    () => reply({ name: "read-capability", input: { capability_id: "fixture.notes.count", provider_id, input: {} } }),
    () => reply(undefined, "There are no notes yet."),
  ]);
  try {
    const sent = await f.service.send({ text: "How many notes are there?", request_id: "req-00000601", context: { source: { surface: builtinPluginUuid("pages"), title: "Pages" }, captured_at: new Date().toISOString() } }, { project_ref: f.project });
    await until(async () => (await f.service.read(sent.work.work_id)).work.state === "completed", "completion");
    type Sent = { messages: unknown[]; tools: Array<{ name: string; input_schema?: { properties?: { input?: { anyOf?: Array<{ title?: string }> } } } }> };
    const input = (body: Sent, tool: string) => body.tools.find(one => one.name === tool)?.input_schema?.properties?.input;
    const generic = input(f.requests[0], "change-capability");
    assert.deepEqual(generic?.anyOf, [{ type: "object" }, { type: "array" }], "the generic input only");
    assert.deepEqual(f.requests[1].tools, f.requests[0].tools, "found: the tools are the same bytes");
    assert.ok(JSON.stringify(f.requests[1].messages.at(-1)).includes("remind_at"), "the schema is in the lookup's answer");
    const titles = (body: Sent, tool: string) => isDeepStrictEqual(input(body, tool), generic) ? [] : (input(body, tool)?.anyOf ?? []).map(one => one.title ?? "generic");
    assert.deepEqual([titles(f.requests[2], "read-capability"), titles(f.requests[2], "change-capability")], [["fixture.notes.count", "generic"], []], "only the one it got wrong");
    assert.deepEqual(titles(f.requests[3], "change-capability"), ["fixture.notes.write", "generic"]);
    assert.deepEqual(titles(f.requests[3], "suggest-action"), ["fixture.notes.count", "fixture.notes.write", "generic"], "a suggestion may name either");
    assert.deepEqual(input(f.requests[3], "change-capability")?.anyOf?.[0], {
      title: "fixture.notes.write", description: "Change [51356ef3-5972-4da7-acd6-9636384c01ff / fixture.notes.write]\nStore a note in the project",
      type: "object", properties: { text: { type: "string" }, remind_at: { anyOf: [{ type: "string", format: "date-time" }, { type: "null" }] } }, required: ["text"],
    });
    assert.deepEqual(input(f.requests[3], "change-capability")?.anyOf?.at(-1), generic, "the registered input stays one of the branches");
    assert.deepEqual(f.requests[4].tools, f.requests[3].tools, "called right again: nothing changes");
    const done = await f.service.read(sent.work.work_id);
    assert.deepEqual(done.rounds[0]!.activity.map(item => `${item.verb}:${item.state}`), ["lookup:completed", "read:failed", "change:failed", "read:completed"]);
    assert.match(done.rounds[0]!.activity[1]!.detail ?? "", /you sent string: ""/);
    assert.deepEqual(done.reviews, [], "the wrong change was never put to the person");
  } finally { await f.close(); }
});

test("a round declares at most 12 capabilities it got wrong per tool and 24 KiB in all, keeps the newest, leaves an oversized schema out yet callable, and a new round starts with none", async () => {
  const reader = (name: string, size = 0): ActionView => ({ capability_id: `fixture.notes.${name}`, operation: "query", provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" },
    action: { ...count.action, title: `Read ${name}`, input_schema: { type: "object", properties: { pad: { type: "string", description: "x".repeat(size) } } } },
    availability: { available: true } });
  // Each provider announces a capability during the round. Previously read schemas remain available.
  const small = Array.from({ length: 14 }, (_, i) => reader(`small-${String(i).padStart(2, "0")}`));
  const wide = Array.from({ length: 12 }, (_, i) => reader(`wide-${String(i).padStart(2, "0")}`, 3_000));
  const huge = reader("huge", 9_000);
  const ran: string[] = [];
  const catalog = [...small, ...wide, huge];
  let available = catalog;
  const client = { discover: async () => available, invoke: async (ref: { capability_id: string }) => { ran.push(ref.capability_id); return 0; } };
  const round = prologueActionGateway({ client, operate: true } as never);
  const find = async (id: string) => {
    available = catalog.filter(item => item.capability_id === id);
    const before = JSON.stringify(round.parameterBranches("read-capability") ?? null);
    await round.executors["find-capabilities"]!({ args: {} } as never);
    assert.equal(JSON.stringify(round.parameterBranches("read-capability") ?? null), before, "a lookup declares nothing");
    round.declare(available[0]!);
  };
  const declared = () => ((round.parameterBranches("read-capability")?.input ?? []) as Array<{ title: string }>).map(one => one.title);
  assert.deepEqual(declared(), [], "nothing got wrong yet");
  for (const one of small) await find(one.capability_id);
  assert.equal(declared().length, 12, "12 per tool");
  assert.deepEqual(declared(), small.slice(2).map(one => `${one.capability_id}`), "the newest, in the order they were got wrong");
  assert.equal(round.parameterBranches("change-capability"), undefined, "a read is not typed on the change tools");
  for (const one of wide) await find(one.capability_id);
  const bytes = JSON.stringify(round.parameterBranches("read-capability")?.input).length;
  assert.ok(bytes <= 24 * 1024, `${bytes} bytes`);
  assert.equal(declared().at(-1), "fixture.notes.wide-11", "the newest stays");
  assert.ok(declared().length < 12 && declared().every(title => title.includes("wide")), "the oldest go first");
  // ASC-30: one got wrong again is current context even after later ones evicted its native schema.
  await find(small[0]!.capability_id);
  assert.equal(declared().at(-1), `${small[0]!.capability_id}`);
  await find("fixture.notes.huge");
  assert.ok(!declared().includes("fixture.notes.huge"), "a schema over 8 KiB is not declared");
  await round.executors["read-capability"]!({ args: { capability_id: "fixture.notes.huge", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: {} } } as never);
  assert.deepEqual(ran, ["fixture.notes.huge"], "and still runs");
  const next = prologueActionGateway({ client, operate: true } as never);
  assert.equal(next.parameterBranches("read-capability"), undefined, "a new round (or the Host after a restart) starts with none");
});

// The tools go out ahead of the conversation: a provider that caches by prefix reads all of it again when one changes. In 49 real
// conversations (2026-12-23) half of the input read without the cache followed a call that only used a capability the model already knew.
test("finding a capability, using it, or finding it again leaves the tools the model is sent as they are; only an input of the wrong shape changes them", async () => {
  const provider_id = "51356ef3-5972-4da7-acd6-9636384c01ff", provider = { provider_id, kind: "plugin" as const, title: "Notes" };
  const reader = (name: string): ActionView => ({ capability_id: `fixture.notes.${name}`, operation: "query", provider,
    action: { ...count.action, title: `Read ${name}`, input_schema: { type: "object", properties: { day: { type: "string" } } }, scheduling: "concurrent" }, availability: { available: true } });
  const first = reader("first"), second = reader("second"), known = reader("known"); let views = [first, second, known];
  const client = { discover: async () => views, invoke: async () => 0,
    check: async (_ref: unknown, input: unknown) => { if (Array.isArray(input)) throw new ActionError("actions.input_invalid", "wrong shape", { text_key: "common.error.invalid" }); } };
  const round = prologueActionGateway({ client, operate: true } as never);
  const gateway = { client, operate: true, meet: round.meet, declare: round.declare, drop: round.drop } as never;
  const sent = () => JSON.stringify(["read-capability", "change-capability", "change-reversible", "suggest-action"].map(tool => round.parameterBranches(tool) ?? null));
  const titles = () => ((round.parameterBranches("read-capability")?.input ?? []) as Array<{ title: string }>).map(one => one.title);
  const call = (view: ActionView, input: unknown) => ({ capability_id: view.capability_id, provider_id, input });
  const use = async (view: ActionView) => {
    assert.equal(await gatewayProblem(gateway, "read-capability", call(view, {})), null);
    await round.executors["read-capability"]!({ args: call(view, {}) } as never);
  };
  const concurrent = round.tools.find(one => one.registration.name === "read-capability")!.registration.concurrentRead as (args: unknown) => boolean;

  const generic = sent();
  assert.equal(concurrent({ provider_id, capability_id: known.capability_id }), false, "not met yet");
  await use(known);
  assert.equal(sent(), generic, "one it knew from a directory and called as it should adds nothing");
  assert.equal(concurrent({ provider_id, capability_id: known.capability_id }), true, "it is still known for scheduling");

  await round.executors["find-capabilities"]!({ args: {} } as never);
  assert.equal(sent(), generic, "found: its shape is in the answer, not on the tool");
  assert.equal(concurrent({ provider_id, capability_id: second.capability_id }), true, "found is known for scheduling too");

  for (const view of [first, second]) assert.equal((await gatewayProblem(gateway, "read-capability", call(view, ["2026-12-26"])))?.code, "actions.input_invalid");
  const wrong = sent();
  assert.deepEqual(titles(), [first.capability_id, second.capability_id]);
  await use(first);
  await round.executors["find-capabilities"]!({ args: {} } as never);
  assert.equal((await gatewayProblem(gateway, "read-capability", call(first, ["2026-12-26"])))?.code, "actions.input_invalid");
  assert.equal(sent(), wrong, "used, found and got wrong again, it stays where it was");

  assert.equal((await gatewayProblem(gateway, "read-capability", call(known, ["2026-12-26"])))?.code, "actions.input_invalid");
  assert.deepEqual(titles().sort(), [first, known, second].map(one => one.capability_id), "called with the wrong shape, its own is given beside the others");

  const changed = { ...first, action: { ...first.action, input_schema: { type: "object", properties: { month: { type: "string" } } } } } as ActionView;
  round.meet(changed);
  assert.ok(sent().includes('"month"'), "found again after its owner changed the shape mid-round, it is given as it is now");
  round.meet({ ...changed, availability: { available: false, code: "actions.unavailable", reason: "off" } } as ActionView);
  assert.ok(!titles().includes(first.capability_id), "one that can no longer run is not offered");
  views = [first, known];
  assert.equal((await gatewayProblem(gateway, "read-capability", call(second, {}), new Set(), round.offered))?.code, "actions.unavailable");
  assert.ok(!titles().includes(second.capability_id), "nor one that left the directory");
});

test("the same capabilities got wrong again past the limits send the same tools; what was used lasts longest, and the person's own switch moves a change to the right tool", async () => {
  const provider_id = "51356ef3-5972-4da7-acd6-9636384c01ff", provider = { provider_id, kind: "plugin" as const, title: "Notes" };
  const view = (name: string, over: Partial<ActionView["action"]> = {}, operation = "query"): ActionView => ({ capability_id: `fixture.notes.${name}`, operation, provider,
    action: { ...count.action, title: name, input_schema: { type: "object", properties: { [name]: { type: "string" } } }, ...over }, availability: { available: true } }) as ActionView;
  const page = Array.from({ length: 30 }, (_, index) => view(`r${String(index).padStart(2, "0")}`));
  const change = view("edit", { ...write.action, undo: { capability_id: "fixture.notes.undo", input: { id: "note.id" } } } as never, "command");
  let direct = true, shape = true;
  const client = { discover: async () => [...page, change], invoke: async () => 0, direct: () => direct, offer: async () => { if (!shape) throw new ActionError("actions.input_invalid", "wrong shape", { text_key: "common.error.invalid" }); return { offer_id: "o" }; },
    check: async () => { if (!shape) throw new ActionError("actions.input_invalid", "wrong shape", { text_key: "common.error.invalid" }); } };
  const round = prologueActionGateway({ client, operate: true } as never);
  const sent = () => JSON.stringify(["read-capability", "change-capability", "change-reversible", "suggest-action"].map(tool => round.parameterBranches(tool) ?? null));
  const on = (tool: string) => ((round.parameterBranches(tool)?.input ?? []) as Array<{ title: string }>).map(one => one.title.slice("fixture.notes.".length));
  const wrong = (views: readonly ActionView[]) => { for (const one of views) round.declare(one); return sent(); };

  const first = wrong(page);
  assert.equal(on("read-capability").length, 12);
  assert.deepEqual([wrong(page), wrong(page)], [first, first], "the same ones, got wrong again");
  round.meet(page[0]!);
  assert.equal(sent(), first, "used while its shape was not on the tool: nothing new to send");

  round.meet(page[18]!);
  wrong([view("later-1"), view("later-2")]);
  assert.ok(on("read-capability").includes("r18") && !on("read-capability").includes("r19"), "the one just used outlasts the others");

  wrong([change]); wrong(page.slice(0, 12));
  assert.ok(on("change-capability").includes("edit") && !on("suggest-action").includes("edit"));
  wrong([change]);
  assert.ok(on("suggest-action").includes("edit"), "got wrong again, it is on that tool too");
  assert.ok(on("change-reversible").includes("edit"));
  direct = false;
  round.meet(change);
  assert.deepEqual([on("change-reversible").includes("edit"), on("change-capability").includes("edit")], [false, true], "the person asks to confirm each time");

  shape = false;
  const other = page[20]!, before = sent();
  assert.ok(!on("suggest-action").includes("r20"));
  await assert.rejects(async () => round.executors["suggest-action"]!({ args: { title: "t", summary: "s", capability_id: other.capability_id, provider_id, input: [1] } } as never), { code: "TOOL_ARGUMENTS_INVALID" });
  assert.ok(sent() !== before && on("suggest-action").includes("r20"), "a button offered with the wrong shape gets it as well");
});

test("A direct write refusal and a withdrawn provider reach only their actual SDK continuations", { timeout: 60_000 }, async t => {
  const provider_id = "51356ef3-5972-4da7-acd6-9636384c01ff";
  const read = { name: "read-capability", input: { provider_id, capability_id: count.capability_id, input: {} } };
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    () => reply({ name: "read-capability", input: { ...read.input, provider_id: "" } }),
    () => reply({ name: "change-reversible", input: { provider_id, capability_id: write.capability_id, input: { text: "unauthorized" } } }),
    () => { f.unregister(); return reply(read); },
    () => reply(undefined, "The provider is no longer available. Nothing changed."),
  ]);
  try {
    const sent = await f.service.send({ text: "Check which notes can be read.", request_id: "req-disabled-notes" },
      { project_ref: f.project, reply_locale: "ja" });
    const done = await until(async () => {
      const state = await f.service.read(sent.work.work_id);
      return ["waiting-review", "completed", "failed"].includes(state.work.state) ? state : undefined;
    });
    assert.equal(done.work.state, "completed");
    assert.deepEqual(done.reviews, []);
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.notes.prepare("SELECT * FROM notes").all(), []);
    assert.equal(f.requests.length, 5);
    const registry = homePrompts(f.home);
    const call = registry.uses("system:agent-host/duty.operate")[0]!.call_id;
    for (const [pos, id] of [[2, "missing-id"], [3, "direct-denied"], [4, "removed"]] as const) {
      const rule = registry.inForce("system:agent-host", "tool.feedback." + id);
      const words = rule.body.replace("{{field}}", "provider_id");
      const received = f.requests.flatMap((wire, i) => JSON.stringify(wire.messages.at(-1)).includes(words) ? [i] : []);
      assert.deepEqual(received, [pos], id);
      assert.deepEqual(registry.uses(rule.use.key).map(entry => entry.call_id), [call], id);
    }
    assert.deepEqual(registry.uses("system:agent-host/tool.feedback.offered"), []);
  } finally { await f.close(); }
});

test("ASC-30: a refused call gets its exact input schema in the next real SDK request without accepting the bad value", { timeout: 60_000 }, async t => {
  type Request = { tools: Array<{ name: string; input_schema?: { properties?: { input?: { anyOf?: Array<{ title?: string }> } } } }> };
  const titles = (body: Request) => body.tools.find(tool => tool.name === "read-capability")?.input_schema?.properties?.input?.anyOf?.map(branch => branch.title);
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    () => reply({ name: "find-capabilities", input: {} }),
    () => reply({ name: "find-capabilities", input: {} }),
    body => {
      assert.deepEqual(titles(body), [undefined, undefined], "three large lookups put nothing on the tool");
      return reply({ name: "read-capability", input: { capability_id: "fixture.notes.count", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: "" } });
    },
    body => {
      assert.deepEqual(titles(body), ["fixture.notes.count", undefined], "the refusal puts this capability's own schema on it");
      return reply({ name: "read-capability", input: { capability_id: "fixture.notes.count", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: {} } });
    },
    () => reply(undefined, "There are no notes yet."),
  ]);
  const wide = ["alpha", "bravo"].flatMap(group => Array.from({ length: 8 }, (_, index): ActionDefinition => ({ ...count, capability_id: `wide.${group}.${index}`,
    action: { ...count.action, title: `Wide ${group} ${index}`, description: `Wide ${group}`, input_schema: { type: "object", properties: { text: { type: "string", description: "x".repeat(3000) } } } } })));
  f.local.actionRegistry(f.project).registerProvider({ provider: { provider_id: "wide", kind: "plugin", title: "Wide" }, definitions: wide,
    handlers: wide.map(definition => ({ ...definition, handle: () => { throw new Error("discovery must not call these capabilities"); } })) });
  try {
    const sent = await f.service.send({ text: "How many notes are there?", request_id: "req-schema-current" }, { project_ref: f.project });
    const done = await until(async () => { const value = await f.service.read(sent.work.work_id); return value.work.state === "completed" ? value : undefined; });
    assert.deepEqual(done.rounds[0]!.activity.filter(item => item.verb === "read").map(item => item.state), ["failed", "completed"]);
    assert.equal(f.calls.length, 1, "the invalid value never reaches the owner");
  } finally { await f.close(); }
});

test("a change's receipt survives micro-compaction in the next request; gateway reads are fetched fresh every time, never replayed (§6.0b item 5)", { timeout: 60_000 }, async t => {
  const post: ActionDefinition = { capability_id: "fixture.ledger.post", operation: "command", action: {
    title: "Post an entry", description: "Post an entry to the ledger", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"],
    permissions: ["notes:write"], subject_kinds: [], input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } } };
  const page: ActionDefinition = { capability_id: "fixture.ledger.page", operation: "query", action: {
    title: "Read a page", description: "Read a page of the ledger", kind: "query", effect: "read", scheduling: "concurrent", scope: "project", audiences: ["agent"],
    permissions: ["notes:read"], subject_kinds: [], input_schema: { type: "object", properties: {} } } };
  // Both well over the SDK's 512-byte floor, so only the effect kind decides which one is compacted.
  const receipt = `RECEIPT-${"r".repeat(800)}`;
  let pages = 0;
  const read = { name: "read-capability", input: { capability_id: "fixture.ledger.page", provider_id: "8125a309-73d7-46f3-91fc-3446e290808a", input: {} } };
  const f = await fixture(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    () => reply({ name: "change-capability", input: { capability_id: "fixture.ledger.post", provider_id: "8125a309-73d7-46f3-91fc-3446e290808a", input: { text: "posted" } } }),
    // Six reads after the change (8 tool turns total): the SDK keeps the last four tool turns whole and steps micro-compaction in batches of four (`stepTurns: 4`), so the change and the first two reads fall behind the cutoff.
    () => reply(read), () => reply(read), () => reply(read), () => reply(read), () => reply(read), () => reply(read),
    () => reply(undefined, "Posted, then read six pages."),
    // Below the default window, where older reads go by turns (`observationRetention`).
  ], { contextTokens: 100_000 });
  f.local.actionRegistry(f.project).registerProvider({ provider: { provider_id: "8125a309-73d7-46f3-91fc-3446e290808a", kind: "plugin", title: "Ledger" }, definitions: [post, page],
    handlers: [{ ...post, handle: () => ({ receipt }) }, { ...page, handle: () => ({ page: `PAGE-${++pages}-${"p".repeat(800)}` }) }] });
  try {
    const sent = await f.service.send({ text: "Post an entry, then read the ledger", request_id: "req-00000611" }, { project_ref: f.project });
    const held = await until(async () => { const v = await f.service.read(sent.work.work_id); return v.reviews.length ? v : undefined; }, "review");
    await f.service.outcomes.decide(sent.work.work_id, { review_id: held.reviews[0]!.review_id, version: held.reviews[0]!.version, decision: "approve" });
    await until(async () => { const v = await f.service.read(sent.work.work_id); return v.work.state === "completed" ? v : undefined; }, "completion");
    // The runtime compacts only reads declared idempotent. It never answers a `read` from an earlier one, so a capability whose answer
    // can change between two calls (here a page counter) is declared too: each of the six identical reads reaches the owner.
    assert.equal(pages, 6, "every read reached the owner: none was replayed from an earlier call in the same run");
    const last = JSON.stringify(f.requests.at(-1));
    assert.ok(last.includes("[observation compacted: read-capability"), "the first read, behind the last four tool turns, was compacted: compaction ran");
    assert.ok(!last.includes(`PAGE-1-${"p".repeat(800)}`), "and its text is gone from the request");
    for (let n = 3; n <= 6; n += 1) assert.ok(last.includes(`PAGE-${n}-${"p".repeat(800)}`), `recent read ${n} is in the request as it was read`);
    assert.ok(last.includes(receipt), "the change's receipt is still there in full: it cannot be fetched again, calling again would do it again");
  } finally { await f.close(); }
});


test("RAC-61/62: an unreadable work keeps its job waiting, storage recovery finishes the same step, and only a missing work has no authority", { timeout: 30_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "molis-job-authority-read-"));
  const database = new DatabaseSync(join(directory, "assistant.db"));
  database.exec("PRAGMA busy_timeout=0");
  const f = await fixture(t, [], { model: false, database });
  const locker = new DatabaseSync(join(directory, "assistant.db"));
  let locked = false;
  try {
    const jobs = jobActions({ value: "completed" });
    f.local.actionRegistry(f.project).registerProvider(jobs.provider);
    const session = await f.adapter.createSession({ project_id: f.project.project_id, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "installed", actor_id: "web-user", title: "Work", role_id: "assistant" });
    const work = f.store.create({ actor_id: "web-user", title: "Work", scope: f.project.project_id, project_ref: f.project, origin: null });
    const works = f.adapter.collaboration!.boards!;
    const { taskboard_id } = await works.open({ session_id: session.session_id, title: "Work" });
    f.store.update("web-user", work.work_id, null, { taskboard_id, session_id: session.session_id });
    const key = `${work.work_id}.0123456789abcdef`, node_id = `job.${key}`;
    let attempts = 0;
    const authority = f.service.jobs.authority.bind(f.service.jobs);
    t.mock.method(f.service.jobs, "authority", async (at: Parameters<typeof authority>[0]) => { attempts++; return authority(at); });
    locker.exec("BEGIN EXCLUSIVE"); locked = true;
    assert.throws(() => f.store.get("web-user", work.work_id), /database is locked/);
    await works.follow({ taskboard_id, key, job_id: "job-1", title: "Research", deadline_ms: 3_600_000, every: { first_ms: 1000, max_ms: 1000 },
      query: { action: { capability_id: "fixture.jobs.status", provider_id: "b3596e29-a4af-47c7-be6f-c26022b0e278" }, input: { id: "job-1" }, path: ["status"], done: ["completed"], failed: ["failed"] } });
    await until(() => attempts > 0, "first authority read");
    // Drain the check after its read: a refused read would end the step immediately, before the next scheduled look.
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal((await works.read(taskboard_id)).find(node => node.node_id === node_id)?.state, "running");
    assert.equal(jobs.looks(), 0, "storage failure cannot call the job owner's query");
    locker.exec("ROLLBACK"); locked = false;
    assert.equal(f.store.get("web-user", work.work_id).work_id, work.work_id);
    await until(async () => (await works.read(taskboard_id)).find(node => node.node_id === node_id)?.state === "succeeded", "same job completes after recovery");
    const steps = (await works.read(taskboard_id)).filter(node => node.job);
    assert.deepEqual(steps.map(node => [node.node_id, node.job?.ended]), [[node_id, "done"]]);
    assert.equal(jobs.looks(), 1, "one successful status query, with no re-execution of the job");
    assert.equal(f.requests.length, 0, "the retry never calls a model");
    assert.equal(await f.service.jobs.authority({ taskboard_id, node_id: "job.missing.0123456789abcdef" }), undefined);
    assert.equal(await f.service.jobs.authority({ taskboard_id: "other-graph", node_id }), undefined);
  } finally {
    if (locked) locker.exec("ROLLBACK");
    locker.close(); await f.close(); database.close(); await rm(directory, { recursive: true, force: true });
  }
});

// Seen 2026-11-13: with input allowed to be any JSON value, models sent a positional array (["kb36be7e"]); the refusal then read as
// "not authorized", and the confirmation card showed the retry key and raw field names.
test("capability inputs keep their declared shape, refusals explain bad input, and the card leaves out only bookkeeping", async () => {
  const { tools, declare, parameterBranches } = prologueActionGateway({ client: { discover: async () => [], offer: async () => ({ offer_id: "o" }), direct: () => true }, operate: true } as never);
  for (const name of ["read-capability", "change-capability", "change-reversible", "suggest-action"]) {
    const { input } = (tools.find(one => one.registration.name === name)!.registration.parameters as { properties: { input: { type?: unknown; anyOf?: unknown } } }).properties;
    // Listing "string" makes MiniMax-M4 send nested input as text; a type of its own would make the runtime refuse text before the gateway can explain it.
    assert.deepEqual([input.type, input.anyOf], [undefined, [{ type: "object" }, { type: "array" }]], `${name} names objects and arrays, and leaves the check to the action's schema`);
  }
  // An empty tuple can omit input. A nonempty tuple keeps its own branch and its argument values.
  const none = { capability_id: "fixture.settings.read", operation: "query", provider: { provider_id: "c34ddc83-ebbe-47c4-89ea-38c7baf49282", kind: "plugin", title: "Settings" },
    action: { ...count.action, input_schema: { type: "array", maxItems: 0 } }, availability: { available: true } } as ActionView;
  const tuple = { ...none, capability_id: "fixture.settings.by-id",
    action: { ...none.action, input_schema: { type: "array", minItems: 1, maxItems: 1, items: [{ type: "string" }], additionalItems: false } } } as ActionView;
  assert.deepEqual(capabilityInput(none, undefined), []);
  assert.deepEqual(capabilityInput(tuple, ["note-1"]), ["note-1"]);
  declare(none);
  declare(tuple);
  assert.deepEqual((parameterBranches("read-capability") as { input: Array<{ title: string; type: string }> }).input.map(one => [one.title, one.type]),
    [["fixture.settings.read", "array"], ["fixture.settings.by-id", "array"]]);
  const view = { ...write, provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, availability: { available: true } } as ActionView;
  declare(view);
  assert.deepEqual((parameterBranches("change-capability") as { input: Array<{ title: string }> }).input.map(one => one.title), ["fixture.notes.write"]);
  const client = { discover: async () => [view], check: async (_ref: unknown, input: unknown) => { if (typeof (input as { text?: unknown })?.text !== "string") throw new ActionError("actions.input_invalid", "输入不符合能力合同：/text type", { text_key: "" }); } };
  assert.match((await gatewayProblem({ client, operate: true } as never, "change-capability", { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: ["会后发纪要"] }))?.why ?? "",
    /^actions\.input_invalid: Invalid input, not a permission problem; nothing ran\. .*you sent array/, "the refusal the model reads leads with its code");
  assert.equal((await gatewayProblem({ client, operate: true } as never, "change-capability", { capability_id: "fixture.notes.write", provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", input: ["会后发纪要"] }))?.code,
    "actions.input_invalid", "and the step records the same code as a field (decision 90)");
  assert.match((await gatewayProblem({ client, operate: true } as never, "change-capability", { capability_id: "fixture.notes.write" }))?.why ?? "", /^actions\.reference_invalid: Invalid input, not a permission problem/);
  // The card: the retry key and the confirmation flag stay in 完整参数 only; every other field is on the card, an unnamed one under its own key,
  // so what the person approves is never hidden (user 2026-11-13, for every plugin's actions).
  const card = inputFields({ type: "object", properties: { text: { type: "string", title: "内容" }, idempotency_key: { type: "string" }, user_confirmed: { type: "boolean" }, x_ref_9: { type: "string" } } },
    { text: "会后发纪要", idempotency_key: "k-1", user_confirmed: true, x_ref_9: "abc", connection_id: null,
      note: "", metadata: {}, recipients: [], settings: { alias: "", user_confirmed: false } });
  assert.deepEqual(card.map(field => field.value), ["会后发纪要", "abc", "null", '""', "{}", "[]", '""']);
  assert.deepEqual(card[0]!.label_text, ["内容"], "the plugin's own title for the field");
  assert.equal(card.some(field => field.value === "k-1" || field.value === "是"), false);
});

test("the memory gateway selects only the receipt for this outcome and never forwards owner diagnostics", async () => {
  const selected: string[] = [];
  const feedback = feedbackFor(part => { selected.push(part.prompt_id); return undefined; });
  const memory: NonNullable<AgentActionClient["memory"]> = { list: async () => ({ items: [] }) };
  const client: AgentActionClient = { discover: async () => [], invoke: async () => assert.fail("no directory call"), memory };
  const run = async (name: string, args: Record<string, unknown>) => {
    selected.length = 0;
    const pack = prologueActionGateway({ client, operate: true, feedback });
    assert.ok(pack.names.includes(name));
    return JSON.parse(String(await pack.executors[name]!({ args } as never)));
  };
  const original = "実際の記録 · 本人的原话";
  for (const [where, note, applies, outcome] of [
    ["here", "memoryDuplicate", /only in this space/i, /already saved and active/i],
    ["here", "memoryDisabled", /only in this space/i, /already saved but disabled/i],
    ["character", "memoryExpired", /character/i, /expired.*renew/i],
  ] as const) {
    memory.remember = async request => {
      assert.equal(request.text, original);
      assert.equal(request.for_character, where === "character" ? true : undefined);
      return { memory_id: "prior", note };
    };
    const result = await run("remember", { ...(where === "character" ? { for_character: true } : {}), text: original, said: original });
    assert.equal(result.memory_id, "prior");
    assert.match(result.applies, applies);
    assert.match(result.note, outcome);
    assert.deepEqual(selected.sort(), [GATEWAY_FEEDBACK[note].prompt_id, `tool.feedback.memory-${where}`].sort());
  }
  memory.propose = async () => ({ candidate_id: "pending", note: "memorySuggested" });
  const proposal = await run("suggest-memory", { text: original, why: "方針", applies: "企画" });
  assert.equal(proposal.candidate_id, "pending");
  assert.match(proposal.note, /only after the person accepts/i);
  assert.deepEqual(selected, ["tool.feedback.memory-suggested"]);
  memory.forget = async () => ({ forgotten: true, note: "memoryForgotten" });
  assert.match((await run("forget-memory", { memory_id: "prior" })).note, /disabled.*put it back/i);
  assert.deepEqual(selected, ["tool.feedback.memory-forgotten"]);
  for (const note of ["memoryErased", "memoryErasedUnrecorded"] as const) {
    memory.erase = async () => ({ erased: true, memory_id: "remaining", ...(note === "memoryErased" ? { text: "保留 ••••" } : {}), note });
    const result = await run("erase-from-memory", { memory_id: "prior", passage: original });
    assert.equal(result.text, note === "memoryErased" ? "保留 ••••" : undefined);
    assert.match(result.note, /without repeating/i);
    assert.equal(/interrupted/i.test(result.note), note === "memoryErasedUnrecorded");
    assert.deepEqual(selected, [GATEWAY_FEEDBACK[note].prompt_id]);
  }
  memory.remember = async () => { throw new ActionError("memory.forbidden", original, { text_key: "", kind: "forbidden" }); };
  await assert.rejects(run("remember", { text: original, said: original }), (error: Error) => {
    assert.match(error.message, /memory\.forbidden.*refused/i);
    assert.ok(!error.message.includes(original));
    return true;
  });
  assert.deepEqual(selected, ["tool.feedback.memory-denied"]);
});

test("SLIM-20-L1g BL-1076 memory lookup returns complete bodies and can resume at any requested page size", async () => {
  const memories = Array.from({ length: 120 }, (_, index) => ({ memory_id: "m" + String(index).padStart(3, "0"), used_in: "everywhere" as const,
    text: index === 0 ? "长".repeat(6_001) : "第 " + index + " 条" }));
  const directory = { cards: [{ card_id: "system.assistant/conversation/notices", category: "Conversation", name: "Writing notices", open_when: "Before writing for others.", count: 3 }], unfiled: 117, places: [] }, asked: unknown[] = [];
  const shown: string[][] = [], { executors } = prologueActionGateway({ client: { discover: async () => [], memory: { shown: (ids: string[]) => { shown.push(ids); }, list: async (_call: unknown, what: { card_id?: string; query?: string }) => { asked.push(what); return { directory, items: what.card_id || what.query ? memories : [] }; } } }, operate: true } as never);
  const read = async (args: Record<string, unknown>) => JSON.parse(String(await executors["list-memories"]!({ args } as never))) as { items: typeof memories; next_cursor: string | null };
  // First the directory; a card, or words to look for, brings the memories.
  assert.deepEqual(await read({}), { ...directory, next_cursor: null });
  const first = await read({ card_id: "unfiled" });
  assert.deepEqual(first.items, memories.slice(0, 40));
  assert.deepEqual(shown, [memories.slice(0, 40).map(one => one.memory_id)], "the round answers for what it was shown, not for the pages it never asked for");
  assert.ok(first.next_cursor);
  assert.deepEqual(await read({ card_id: "unfiled", cursor: first.next_cursor, page_size: 100 }), { items: memories.slice(40), next_cursor: null });
  assert.deepEqual(await read({ query: "条", page_size: memories.length }), { items: memories, next_cursor: null });
  assert.deepEqual(asked, [{}, { card_id: "unfiled" }, { card_id: "unfiled" }, { query: "条" }]);
  // A long directory says how many cards there are, and the rest follow.
  const cards = Array.from({ length: 70 }, (_, index) => ({ ...directory.cards[0]!, card_id: `own/${index}`, name: `Card ${index}` }));
  directory.cards = cards;
  const opening = await read({}) as unknown as { cards: typeof cards; cards_in_all: number; next_cursor: string };
  assert.deepEqual([opening.cards, opening.cards_in_all], [cards.slice(0, 60), 70]);
  assert.deepEqual(await read({ cursor: opening.next_cursor }), { cards: cards.slice(60), next_cursor: null });
});

test("assistantRoundActions discoverOne, check and validate_authority avoid full discover and inspectActions while enforcing live revocation", async t => {
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const project = { project_id: "project", storage_key: "memory:project" };
  let writes = 0, unrelatedAvailability = 0;
  const unrelated: ActionDefinition = { ...count, capability_id: "fixture.notes.unrelated" };
  local.actionRegistry(project).registerProvider({
    provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" },
    definitions: [write, count, unrelated],
    handlers: [
      { ...write, handle: () => ({ saved: ++writes }) },
      { ...count, handle: () => writes },
      { ...unrelated, availability: () => { unrelatedAvailability++; return { available: true }; }, handle: () => 0 },
    ],
  });
  const store = new AssistantStore(new DatabaseSync(":memory:"), undefined, () => local.permissions.service);
  const work = store.create({ actor_id: "web-user", title: "Fast lookup", scope: project.project_id, project_ref: project, origin: null });
  let discoverCalls = 0, inspectActionsCalls = 0;
  const origDiscover = ActionService.prototype.discover;
  const origDiscoverAsync = ActionService.prototype.discoverAsync;
  const origInspectActions = LocalHost.prototype.inspectActions;
  t.mock.method(ActionService.prototype, "discover", function (this: ActionService, ...args: Parameters<ActionService["discover"]>) {
    discoverCalls++; return origDiscover.apply(this, args);
  });
  t.mock.method(ActionService.prototype, "discoverAsync", function (this: ActionService, ...args: Parameters<ActionService["discoverAsync"]>) {
    discoverCalls++; return origDiscoverAsync.apply(this, args);
  });
  t.mock.method(LocalHost.prototype, "inspectActions", function (this: LocalHost<unknown>, ...args: Parameters<LocalHost<unknown>["inspectActions"]>) {
    inspectActionsCalls++; return origInspectActions.apply(this, args);
  });
  try {
    const actions = await assistantRoundActions(local, work).actions!("prologue", { validate: () => {} });
    const writeRef = { capability_id: write.capability_id, provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff" };
    const countRef = { capability_id: count.capability_id, provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff" };

    const gateway = { client: actions, operate: true }, offered = new Set<string>();
    const change = { ...writeRef, input: { text: "valid" } };
    assert.equal(await gatewayProblem(gateway, "read-capability", { ...countRef, input: {} }), null);
    assert.equal(await gatewayProblem(gateway, "change-capability", change, undefined, offered), null);
    assert.equal(discoverCalls, 0, "checking a known provider and capability never lists the directory");
    const found = await actions.discoverOne!(writeRef);
    assert.equal(found?.capability_id, write.capability_id);
    assert.equal(discoverCalls, 0);
    assert.equal(inspectActionsCalls, 0);
    assert.equal(unrelatedAvailability, 0);

    await actions.check!(writeRef, { text: "valid" });
    await assert.rejects(actions.check!(writeRef, { text: 42 }), { code: "actions.input_invalid" });
    assert.equal(discoverCalls, 0, "check uses O(1) discoverOne");
    assert.equal(inspectActionsCalls, 0, "check does not call inspectActions");
    assert.equal(unrelatedAvailability, 0);

    assert.equal(await actions.invoke(countRef, {}), 0);
    assert.equal(discoverCalls, 0, "invoke + validate_authority does not call ActionService.discover");
    assert.equal(inspectActionsCalls, 0, "invoke + validate_authority does not call LocalHost.inspectActions");
    assert.equal(unrelatedAvailability, 0);

    // Gateway tool read-capability also hits discoverOne with zero discover calls.
    const { executors } = prologueActionGateway({ client: actions, operate: true } as never);
    const readOut = await executors["read-capability"]!({ args: { ...countRef, input: {} } } as never);
    assert.equal(JSON.parse(String(readOut)), 0);
    assert.equal(discoverCalls, 0, "prologueActionGateway read-capability hits O(1) discoverOne");
    assert.equal(inspectActionsCalls, 0);

    // Revoking the action immediately blocks discoverOne, check and invoke without full scans.
    store.setActionEnabled("web-user", actionKey(writeRef), false);
    assert.equal((await gatewayProblem(gateway, "change-capability", change, undefined, offered))?.code, "actions.unavailable");
    assert.equal(await actions.discoverOne!(writeRef), undefined);
    await assert.rejects(actions.check!(writeRef, { text: "blocked" }), { code: "assistant.action_revoked" });
    await assert.rejects(actions.invoke(writeRef, { text: "blocked" }), { code: "assistant.action_revoked" });
    assert.equal(writes, 0);
    assert.equal(discoverCalls, 0);
    assert.equal(inspectActionsCalls, 0);
    assert.equal(unrelatedAvailability, 0);
  } finally { await local.close(); }
});

test("decision 61: erase-from-memory runs the person's own memory erase at once, and is offered only where the round was given it", async () => {
  const erased: unknown[] = [];
  const client: AgentActionClient = { discover: async () => [], offer: async () => assert.fail("no card: asking is the consent"),
    invoke: async () => assert.fail("not through the round's directory: the Assistant's memory comes through its own tools"),
    memory: { list: async () => ({ items: [] }), forget: async () => ({ forgotten: true }),
      erase: async input => { erased.push(input); return { erased: true, memory_id: "m-new", text: "路由器密码 ••••" }; } } };
  const gateway = prologueActionGateway({ client, operate: true });
  assert.ok(gateway.names.includes("erase-from-memory"));
  const result = JSON.parse(String(await gateway.executors["erase-from-memory"]!({ args: { memory_id: "m-router", passage: "Tr0ub4dor" } } as never)));
  assert.deepEqual(erased, [{ memory_id: "m-router", passage: "Tr0ub4dor" }]);
  assert.deepEqual([result.erased, result.memory_id, result.text], [true, "m-new", "路由器密码 ••••"], "the reply says which memory it was");
  // A work handed over by another, or a round without memory, has no erase.
  const handed = prologueActionGateway({ client: { ...client, memory: { list: async () => ({ items: [] }) } }, operate: true });
  assert.equal(handed.names.includes("erase-from-memory"), false);
  await assert.rejects(handed.executors["erase-from-memory"]!({ args: { memory_id: "m-router", passage: "Tr0ub4dor" } } as never), /actions\.forbidden: This work has no erase-from-memory tool/);
  assert.equal(erased.length, 1);
});

test("erase-from-memory where the person did not start the round is refused before anybody is asked to approve it", { timeout: 60_000 }, async t => {
  const f = await fixture(t, [() => reply(undefined, "Hello."), () => reply({ name: "erase-from-memory", input: { memory_id: "m-router", passage: "Tr0ub4dor" } }), () => reply(undefined, "Nothing was erased.")]);
  try {
    const authority = f.ports.authority;
    f.ports.authority = async (...scope) => {
      const original = await authority(...scope);
      return { ...original, actions: async (...runtime) => ({ ...await original.actions!(...runtime), memory: { list: async () => ({ items: [] }), forget: async () => ({ forgotten: true }), erase_unasked: true as const } }) };
    };
    const { work } = await f.service.send({ text: "Hello", request_id: "erase-unasked-1" }, { project_ref: f.project });
    await until(async () => (await f.service.read(work.work_id)).work.state === "completed", "the first round");
    await f.service.send({ work_id: work.work_id, text: "Go on", request_id: "erase-unasked-2" }, {});
    await until(async () => { const view = await f.service.read(work.work_id); assert.deepEqual(view.reviews, [], "nobody is asked about it"); return view.rounds.length === 2 && view.work.state === "completed"; }, "the second round");
    assert.ok(JSON.stringify(f.requests.at(-1)).includes("Nothing was erased. This round did not begin with a message the person typed"));
    assert.deepEqual(f.queue.list(f.project.project_id), []);
  } finally { await f.close(); }
});

test("P2-2d: gateway reviews emit structured value_text for oneOf/anyOf and array i18n choices in background context and render in en/ja/zh", async () => {
  const { assistantReviewHtml, renderAgentReviewSurface } = await import("@molis-ai/molis-work-app-workbench");
  const { assistantReviewDisplay, projectAssistantReview } = await import("../horizontal/assistant/dist/assistant-present.js");
  const { reviewPrimitives } = await import("./fixtures/agent-review-row.js");

  // Run outside any UI locale (background agent turn: no active UI locale, so tryUiText returns undefined).
  assert.equal(tryUiText("workbench.assistant-choice.weekly"), undefined);

  // Deliberately put hardcoded Chinese schema `title`s alongside `$comment: "i18n:..."` to prove EN/JA never leak them.
  const schema = {
    type: "object",
    properties: {
      repeat: {
        type: "string",
        title: "Repeat",
        oneOf: [
          { const: "none", title: "写死中文一次", $comment: "i18n:workbench.assistant-choice.once" },
          { const: "weekly", title: "写死中文每周", $comment: "i18n:workbench.assistant-choice.weekly" },
        ],
      },
      mode: {
        anyOf: [
          { const: "pause", title: "写死中文暂停", $comment: "i18n:workbench.notification.quiet-pause" },
          { type: "null" },
        ],
      },
      except: {
        type: "array",
        title: "Exceptions",
        items: {
          type: "string",
          oneOf: [
            { const: "failed", title: "写死中文失败", $comment: "i18n:workbench.notification.kind-stuck" },
            { const: "needs-decision", title: "写死中文待确认", $comment: "i18n:workbench.notification.kind-confirm" },
          ],
        },
      },
      untrusted: {
        type: "string",
        oneOf: [
          { const: "x", title: "Plain X", $comment: "i18n:workbench.agent-review.unreadable" },
        ],
      },
      starred: { type: "boolean" },
    },
  };

  const sent = { repeat: "weekly", mode: "pause", except: ["failed", "needs-decision"], untrusted: "x", starred: true };
  const fields = inputFields(schema, sent);
  const byKey = new Map(fields.map(field => [field.key, field]));

  assert.deepEqual(byKey.get("repeat"), {
    key: "repeat",
    label_text: ["Repeat"],
    value_text: [{ owner: "workbench", key: "workbench.assistant-choice.weekly" }],
  });
  assert.deepEqual(byKey.get("mode"), {
    key: "mode",
    label_text: ["mode"],
    value_text: [{ owner: "workbench", key: "workbench.notification.quiet-pause" }],
  });
  assert.deepEqual(byKey.get("except"), {
    key: "except",
    label_text: ["Exceptions"],
    value_text: [
      { owner: "workbench", key: "workbench.notification.kind-stuck" },
      { owner: "workbench", key: "common.punctuation.clause-separator" },
      { owner: "workbench", key: "workbench.notification.kind-confirm" },
    ],
  });
  // Non-allowlisted $comment key is ignored (keeps plain schema title, no value_text).
  assert.equal(byKey.get("untrusted")?.value_text, undefined);
  assert.equal(byKey.get("untrusted")?.value, "Plain X");
  // Boolean field uses English fallback in background (not hardcoded Chinese) plus structured value_text.
  assert.equal(byKey.get("starred")?.value, "Yes");
  assert.deepEqual(byKey.get("starred")?.value_text, [{ owner: "workbench", key: "common.generated.yes" }]);

  // Build full tool-operation review document in background (`locale === null`) and render in zh / en / ja.
  const view: ActionView = {
    capability_id: "fixture.rules.add",
    provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff",
    operation: "command",
    provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", title: "Assistant", kind: "system" },
    availability: { available: true },
    action: {
      title: "Add rule",
      description: "Add a notification rule",
      kind: "operation",
      scope: "project",
      effect: "local_write",
      audiences: ["agent"],
      permissions: [],
      subject_kinds: [],
      input_schema: schema,
      output_schema: { type: "object" },
    },
  };
  const selection = { summary: "Keep the dates", fragment: { object: { kind: "note", id: "notes/1", title: "Source note" }, granularity: "block", targets: [{ kind: "block", text: "  Original words.  " }] } };
  const proposal = actionToolReview({ ...view, action: { ...view.action, input_schema: FRAGMENT_OFFERS_INPUT_SCHEMA, execution: { cost: "metered" },
    agent_scenario: { id: "fixture", title: "Rule", instructions: "Propose a rule.",
      review: { kind: "rule", title: "Heading fallback", title_text: { key: "common.recurrence.months-1" },
        fields: [{ field: "summary", label: "Label fallback", label_text: { key: "common.recurrence.end-date" } }] } },
  } }, "change-capability", selection);
  assert.deepEqual(JSON.parse(proposal.fields.find(field => field.key === "exact-arguments")!.value!), selection);
  assert.ok(proposal.fields.some(field => field.key === "selected-content" && field.value === "  Original words.  "));
  assert.ok(proposal.fields.some(field => field.key === "cost"));
  assert.ok(!proposal.fields.some(field => field.value === selection.summary));
  const doc = actionToolReview(view, "change-capability", sent);
  const request = {
    review_id: "rev-p2-2d",
    reference: { owner: { kind: "agent-review" as const, project_id: "p", plugin_id: "51356ef3-5972-4da7-acd6-9636384c01ff", install_id: "i" }, id: "rev-p2-2d", version: "v1" },
    project_id: "p",
    plugin_id: "51356ef3-5972-4da7-acd6-9636384c01ff",
    run: { session_id: "s1", run_id: "r1" },
    kind: "tool-operation" as const,
    document: doc,
    requested_at: "2026-12-20T00:00:00.000Z",
  };
  const decisions = { approve: { available: true as const }, reject: { available: true as const } };

  for (const [locale, weekly, pause, failed, needsDecision, sep] of [
    ["zh", "每周", "临时静音", "未能完成", "待确认事项", "，"],
    ["en", "Weekly", "Temporary mute", "Failed or interrupted", "Needs confirmation", ", "],
    ["ja", "毎週", "一時ミュート", "未完了・中断", "確認待ち", "、"],
  ] as const) {
    inAssistantPage(locale, () => {
      const surfaceHtml = renderAgentReviewSurface({ rows: [{ request, decisions }], primitives: reviewPrimitives });
      const review = { ...request, document: proposal };
      const page = renderAgentReviewSurface({ rows: [{ request: review, decisions }], primitives: reviewPrimitives });
      const preview = projectAssistantReview(review, () => null, decisions);
      const embedded = assistantReviewHtml(preview, pageText(locale), assistantReviewDisplay(preview));
      for (const result of [page, embedded]) {
        assert.ok(result.includes(pageText(locale)("common.recurrence.months-1")), result);
        assert.ok(result.includes(pageText(locale)("common.recurrence.end-date")), result);
        // The Assistant keeps fallback words in data attributes for language changes. Check what is rendered.
        assert.ok(result.includes(`>${selection.summary}<`), result);
        assert.doesNotMatch(result, />(?:Heading|Label) fallback</);
        assert.ok(result.includes("Source note") && result.includes("  Original words.  "), result);
      }
      assert.ok(surfaceHtml.includes(weekly), `${locale} surface missing ${weekly}`);
      assert.ok(surfaceHtml.includes(pause), `${locale} surface missing ${pause}`);
      assert.ok(surfaceHtml.includes(`${failed}${sep}${needsDecision}`), `${locale} surface missing joined array choices`);
      assert.ok(!surfaceHtml.includes("写死中文"), `${locale} surface leaked hardcoded Chinese title`);

      const pending = projectAssistantReview(request, () => null, decisions);
      assert.ok(pending.fields.some(field => field.value === weekly), `${locale} pending.fields missing ${weekly}`);
      assert.ok(pending.fields.some(field => field.value === pause), `${locale} pending.fields missing ${pause}`);
      assert.ok(pending.fields.some(field => field.value === `${failed}${sep}${needsDecision}`), `${locale} pending.fields missing array choices`);
      assert.ok(!pending.fields.some(field => field.value.includes("写死中文")), `${locale} pending.fields leaked hardcoded Chinese title`);

      const assistantHtml = assistantReviewHtml(pending, pageText(locale), assistantReviewDisplay(pending));
      assert.ok(assistantHtml.includes(weekly), `${locale} assistant card missing ${weekly}`);
      assert.ok(assistantHtml.includes(pause), `${locale} assistant card missing ${pause}`);
      assert.ok(assistantHtml.includes(failed) && assistantHtml.includes(needsDecision), `${locale} assistant card missing array choices`);
      assert.ok(!assistantHtml.includes("写死中文"), `${locale} assistant card leaked hardcoded Chinese title`);
    });
  }
});
