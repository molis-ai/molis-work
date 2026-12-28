/**
 * A round's wait came to nothing and only the person can have it go on: they are told once, by one alone. Real Coding, the Assistant and
 * `/api/attention`; only the model's replies are written here.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import type { PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openCharacters } from "./fixtures/characters-store.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

const CODING = builtinPluginUuid("coding"), SESSIONS = `/api/plugins/${CODING}/sessions`;
type Call = { name: string; input: object };

/** What waits for a file that never comes, for two seconds. */
const waitsInVain = (): Array<string | Call> => [{ name: "board-open", input: { id: "export", title: "Read the export", onFailure: "block-for-human" } },
  { name: "board-wait", input: { on: [{ kind: "external", checker: "molis.file-present", params: { path: "never.txt" } }], onFailure: "block", deadlineMinutes: 0.03, reason: "The export" } }, "Waiting for the export."];

/** One project with Coding: `replies` by a word of the task they answer. */
async function bench(t: TestContext, replies: Record<string, Array<string | Call>>) {
  const f = await codingProductHost(t, async request => {
    const said = JSON.stringify(request.messages), whose = Object.keys(replies).find(word => said.includes(word)), next = request.tools?.length && whose ? replies[whose]!.shift() ?? "Fine." : "{}";
    return typeof next === "string" ? cogniaModelResponse(next) : cogniaScriptedResponse(next);
  }, { memoryExtractAside: true });
  const { project_id } = f.project, call = async <T>(path: string, body?: object) => { const answer = await f.call<T>(project_id, path, body); assert.equal(answer.status, 200, JSON.stringify(answer.body)); return answer.body; };
  const told = async () => (await call<{ notifications: PersonNotifications }>("/api/attention")).notifications.items.map(
    ({ notification_id, from, text, open, work_id }) => ({ notification_id, from, key: "key" in text ? text.key : text, id: open?.id, work_id }));
  return { f, project_id, call,
    session: async () => (await call<{ session: { session_id: string } }>(SESSIONS, {})).session.session_id,
    say: (session: string, task: string) => call(`${SESSIONS}/${session}/runs`, { task, original_input: { input_id: randomUUID(), text: task }, intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" }),
    /** What they are told of it. Coding looks at its conversations every five seconds: nothing is added then. */
    async once() {
      let first = await told();
      for (const end = Date.now() + 60_000; !first.length; first = await told()) {
        assert.ok(Date.now() < end, "nobody told it");
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.equal(first.length, 1, JSON.stringify(first));
      const original = first[0]!;
      assert.ok(original.notification_id);
      let expected = original;
      for (const last = Date.now() + 6_000; Date.now() < last; await new Promise(resolve => setTimeout(resolve, 200))) {
        const current = await told();
        // Coding may finish naming the conversation after the wait. Only its label may advance, once.
        if (expected.key === "workbench.assistant-notice.unnamed-held" && current[0]?.key === "workbench.assistant-notice.held") {
          expected = { ...original, key: "workbench.assistant-notice.held" };
        }
        assert.deepEqual(current, [expected]);
      }
      return original;
    } };
}

test("a wait of a conversation the person has in Coding is told by the platform in Coding's name, once", { timeout: 180_000 }, async t => {
  const b = await bench(t, { READ_THE_EXPORT: waitsInVain() }), id = await b.session();
  await b.say(id, "READ_THE_EXPORT");
  const { from, key, id: opens } = await b.once();
  assert.deepEqual([from, opens], ["Coding", id]);
  assert.match(String(key), /^workbench\.assistant-notice\.(?:unnamed-)?held$/u);
});

test("a wait of work the Assistant gave Coding is told by the Assistant, who said it tells what it asks, once", { timeout: 180_000 }, async t => {
  const b = await bench(t, { READ_THE_EXPORT: waitsInVain() });
  const { work } = await b.call<AssistantSendResult>("/api/assistant/send", { text: "READ_THE_EXPORT", request_id: randomUUID(), scope: b.project_id, executor: { kind: "plugin", plugin_id: CODING } });
  const { key, work_id } = await b.once();
  assert.deepEqual([key, work_id], ["workbench.assistant-notice.held", work.work_id]);
});

test("a wait of a part that Coding's AI handed to a role is told by the platform in Coding's name, once, and opens the conversation that handed it out", { timeout: 180_000 }, async t => {
  const replies: Record<string, Array<string | Call>> = { PREPARE_THE_RELEASE: [], READ_THE_EXPORT: waitsInVain() }, b = await bench(t, replies);
  const people = openCharacters(b.f.home, LOCAL_PERSON_ACTOR_ID), reader = people.service.create({ title: "Reader", instructions: "You read every line.", host_tools: null });
  const { current } = people.service.roles.addMember(b.project_id, reader.character_id);
  people.close();
  replies.PREPARE_THE_RELEASE!.push({ name: "board-open", input: { id: "notes", title: "Read it", onFailure: "block-for-human" } },
    { name: "delegate-work", input: { title: "The export", brief: "READ_THE_EXPORT", acceptance: "It is read.", role: `project:${current.member_id}` } }, "The reader is at it.");
  const id = await b.session();
  await b.say(id, "PREPARE_THE_RELEASE");
  const { from, key, id: opens } = await b.once();
  assert.deepEqual([from, key, opens], ["Coding", "workbench.assistant-notice.held", id]);
});
