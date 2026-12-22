import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { MODEL_FAILURE_TEXT_KEYS } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { assistantGateway, until } from "./fixtures/assistant-gateway.js";
import { cogniaScriptedResponse as reply } from "./fixtures/cognia-model-response.js";
import { userBlocks } from "./fixtures/compaction.js";

// A round that looks things up must give its older lookups back when the window fills. The Assistant's model states no window here, so the
// runtime's default of 120,000 tokens applies, as it does for any model a person adds without one.

const ARCHIVE = "7c0f0a52-6f0e-4f0e-9a51-6f3a0a5b9d10";
const PAGE_BYTES = 24_000;
const archive: ActionDefinition = { capability_id: "fixture.archive.read", operation: "query", action: {
  title: "Read the archive", description: "One page of the archive", kind: "query", effect: "read", scope: "project", audiences: ["agent"],
  permissions: ["archive:read"], subject_kinds: [], input_schema: { type: "object", properties: { page: { type: "integer" } }, required: ["page"] } } };
const read = (page: number) => ({ name: "read-capability", input: { capability_id: archive.capability_id, provider_id: ARCHIVE, input: { page } } });

/** The Assistant with an archive whose pages add up to far more than the window. Every page says which one it is and how often it was read. */
async function reading(t: TestContext, script: Parameters<typeof assistantGateway>[1]) {
  const f = await assistantGateway(t, script), served: number[] = [];
  const stop = f.local.actionRegistry(f.project).registerProvider({ provider: { provider_id: ARCHIVE, kind: "plugin", title: "Archive" }, definitions: [archive],
    handlers: [{ ...archive, handle(_context, input) {
      const { page } = input as { page: number };
      served.push(page);
      return { page, reading: served.length, text: `page ${page}. `.repeat(PAGE_BYTES / 8) };
    } }] });
  return { ...f, served, close: async () => { stop(); await f.close(); } };
}

const results = (body: { messages: unknown }) => userBlocks(body).filter(block => block.type === "tool_result").map(block => JSON.stringify(block.content));
const over = (state: string) => state !== "running" && state !== "waiting-review";

test("a round that reads far more than the model's window compacts its older lookups and finishes", { timeout: 90_000 }, async t => {
  const pages = 14;
  const f = await reading(t, [
    () => reply({ name: "find-capabilities", input: {} }),
    ...Array.from({ length: pages }, (_, page) => () => reply(read(page))),
    // The same input again: a read is made again, never answered from the one before.
    () => reply(read(0)),
    () => reply(undefined, "All pages are read."),
  ]);
  try {
    const sent = await f.service.send({ text: "Read the whole archive, then say so.", request_id: "lookups-0001" }, { project_ref: f.project });
    const view = await until(async () => { const value = await f.service.read(sent.work.work_id); return over(value.work.state) ? value : undefined; }, "the round's end");
    assert.notEqual(view.work.state, "failed", JSON.stringify(view.rounds.at(-1)?.turns));
    assert.deepEqual(f.served, [...Array(pages).keys(), 0], "every read ran, the repeated one included");
    assert.match(JSON.stringify(view.rounds.at(-1)?.turns), /All pages are read\./u);
    const last = f.requests.at(-1)!;
    assert.ok(userBlocks(last).some(block => block.text?.includes("Read the whole archive, then say so.")), "the person's words stay as written");
    const kept = results(last);
    assert.match(kept.at(-1)!, new RegExp(`reading[^0-9]+${pages + 1}[^0-9]`, "u"), "the newest read is whole and fresh");
    assert.ok(JSON.stringify(last).length < pages * PAGE_BYTES / 2, "the older pages left the context");
  } finally { await f.close(); }
});

test("a message whose conversation does not fit the window is refused as too long, never as possibly delivered, and stays as the draft", { timeout: 90_000 }, async t => {
  // The runtime replays a finished round's lookups whole and does not compact them before a round starts. When it does, this needs
  // another conversation that cannot fit; what the person is told stays the same.
  const f = await reading(t, [...Array.from({ length: 16 }, (_, page) => () => reply(read(page))), () => reply(undefined, "All pages are read.")]);
  try {
    const first = await f.service.send({ text: "Read the whole archive.", request_id: "too-long-0001" }, { project_ref: f.project });
    await until(async () => over((await f.service.read(first.work.work_id)).work.state), "the first round's end");
    const sent = f.requests.length, text = "Now write it up.\n\n  Keep my spacing.";
    const again = () => f.service.send({ text, work_id: first.work.work_id, request_id: "too-long-0002" }, { project_ref: f.project });
    const tooLong = { code: "model_provider.context_overflow", text_key: MODEL_FAILURE_TEXT_KEYS.context_overflow, recovery: "adjust_materials" };
    await assert.rejects(again(), tooLong);
    assert.equal(f.requests.length, sent, "nothing was sent to the model");
    assert.equal((await f.service.read(first.work.work_id)).work.draft, text);
    // Known not to have been sent, so the request is free: the same one is tried again and gets the same answer, not "already handled".
    await assert.rejects(again(), tooLong);
  } finally { await f.close(); }
});
