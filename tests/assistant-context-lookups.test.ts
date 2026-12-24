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
async function reading(t: TestContext, script: Parameters<typeof assistantGateway>[1], options?: Parameters<typeof assistantGateway>[2]) {
  const f = await assistantGateway(t, script, options), served: number[] = [];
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
  const pages = 24;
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

// From the default window (120,000 tokens) up, lookups stay until the round's own compaction, which goes by their size; twelve of these do
// not fill one. A smaller window gives the older ones back by turns.
for (const [window, whole] of [[200_000, 12], [100_000, 4]] as const) test(`twelve lookups in a window of ${window} tokens leave ${whole === 12 ? "every one" : "only the recent ones"} whole`, { timeout: 90_000 }, async t => {
  const pages = 12;
  const f = await reading(t, [...Array.from({ length: pages }, (_, page) => () => reply(read(page))), () => reply(undefined, "All pages are read.")], { contextTokens: window });
  try {
    const sent = await f.service.send({ text: "Read the whole archive, then say so.", request_id: "roomy-0001" }, { project_ref: f.project });
    await until(async () => over((await f.service.read(sent.work.work_id)).work.state), "the round's end");
    const kept = results(f.requests.at(-1)!).filter(result => result.length > PAGE_BYTES);
    assert.equal(kept.length, whole);
    assert.ok(kept.at(-1)!.includes(`page ${pages - 1}. `), "the newest is among them");
    if (whole === pages) for (const [page, result] of kept.entries()) assert.ok(result.includes(`page ${page}. `), `page ${page} is still whole`);
  } finally { await f.close(); }
});

test("the next message of a conversation larger than the window is sent after its history is compacted", { timeout: 90_000 }, async t => {
  const f = await reading(t, [...Array.from({ length: 24 }, (_, page) => () => reply(read(page))), () => reply(undefined, "All pages are read."),
    () => reply(undefined, "Written up.")]);
  try {
    const first = await f.service.send({ text: "Read the whole archive.", request_id: "next-0001" }, { project_ref: f.project });
    await until(async () => over((await f.service.read(first.work.work_id)).work.state), "the first round's end");
    const text = "Now write it up.\n\n  Keep my spacing.";
    await f.service.send({ text, work_id: first.work.work_id, request_id: "next-0002" }, { project_ref: f.project });
    const view = await until(async () => { const value = await f.service.read(first.work.work_id); return over(value.work.state) ? value : undefined; }, "the second round's end");
    assert.match(JSON.stringify(view.rounds.at(-1)?.turns), /Written up\./u);
    const last = f.requests.at(-1)!;
    assert.ok(userBlocks(last).some(block => block.text?.includes(text)), "the person's words go out as written");
    assert.ok(JSON.stringify(last).length < 24 * PAGE_BYTES / 2, "the first round's pages were summarized");
  } finally { await f.close(); }
});

// Compacting the history cannot help in either. The first window is too small for the round's own instructions: the Host refuses it while it
// lays them out. The second holds them but not the person's long message, and the runtime refuses it when it packs the round.
const NOTE = "Now write it up.\n\n  Keep my spacing.";
for (const [window, text] of [[2_000, NOTE], [3_200, NOTE + "\nOne more line.".repeat(800)]] as const) test(`a message that cannot fit a window of ${window} tokens is refused as too long, never as possibly delivered, and stays as the draft`, { timeout: 90_000 }, async t => {
  const f = await reading(t, [() => reply(undefined, "Hello.")]);
  const adapter = f.adapter as { start: (typeof f.adapter)["start"] }, start = adapter.start.bind(f.adapter);
  try {
    const first = await f.service.send({ text: "Hello", request_id: "too-long-0001" }, { project_ref: f.project });
    await until(async () => over((await f.service.read(first.work.work_id)).work.state), "the first reply");
    adapter.start = request => start({ ...request, budget: { ...request.budget, context_window_tokens: window } });
    const sent = f.requests.length;
    const again = () => f.service.send({ text, work_id: first.work.work_id, request_id: "too-long-0002" }, { project_ref: f.project });
    const tooLong = { code: "model_provider.context_overflow", text_key: MODEL_FAILURE_TEXT_KEYS.context_overflow, recovery: "adjust_materials" };
    await assert.rejects(again(), tooLong);
    assert.equal(f.requests.length, sent, "nothing was sent to the model");
    assert.equal((await f.service.read(first.work.work_id)).work.draft, text);
    // Known not to have been sent, so the request is free: the same one is tried again and gets the same answer, not "already handled".
    await assert.rejects(again(), tooLong);
  } finally { adapter.start = start; await f.close(); }
});
