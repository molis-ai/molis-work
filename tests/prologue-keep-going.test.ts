import { compactionAnswer } from "./fixtures/compaction.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { resolvedPrompt } from "./fixtures/agent-prompts.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

/**
 * A long piece of work stays in one conversation (decision 118): what a full window gives up is kept by the runtime, a later round opens
 * from there, the person can ask for it at any time, and a step that was reduced can be read back by its call id.
 */
const owner = { project_id: "test", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "test", actor_id: "test" };
const compaction = { prompt: "Keep verification results.", above_tokens: 9_000 };
/** Only in the middle of a file, where no excerpt reaches. */
const inside = (n: number) => `MIDDLE-${n}.`;
type Step = { name: string; input: object };

const toolUse = (id: string, { name, input }: Step): Response => new Response([
  { type: "message_start", message: { id: "m", type: "message", role: "assistant", content: [], usage: { input_tokens: 30, output_tokens: 1 } } },
  { type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name, input: {} } },
  { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } },
  { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 8 } }, { type: "message_stop" },
].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });

async function lab(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "molis-keep-going-"));
  const filler = "row of the sample table. ".repeat(110);
  for (let n = 1; n <= 8; n++) await writeFile(join(root, `part-${n}.txt`), `part ${n}\n${filler}\n${inside(n)}\n${filler}\nend of part ${n}\n`);
  const main: string[] = [], sides: string[] = [];
  let steps: Step[] = [], ids = 0, onRequest: ((n: number) => void) | undefined;
  const endpoint = await loopbackModel(t, async (_url, init) => {
    if (compactionAnswer(JSON.parse(init.body)) !== undefined) { sides.push(init.body); return cogniaModelResponse(`Snapshot number ${sides.length}.`); }
    main.push(init.body);
    onRequest?.(main.length);
    const step = steps.shift();
    return step ? toolUse(`call-${++ids}`, step) : cogniaModelResponse("Done.");
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, reviewQueue: queue, boardPermission: sameProjectBoards,
    app: { appId: "io.molis.keep-going-test", appVersion: "1.0.0" }, storageRoot: join(root, "sdk"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "first", credential_ref: "first", context_tokens: 64_000, max_output_tokens: 2_000 }),
    resolveCredential: () => "test" });
  t.after(async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); });
  const session = await adapter.createSession({ ...owner, title: "Long work" });
  const round = async (task: string, wanted: Step[], above_tokens = compaction.above_tokens, live?: (n: number) => void, commands = false) => {
    steps = [...wanted]; onRequest = live;
    const handle = await adapter.start({ ...owner, session, directory: { canonical_path: root, realpath_verified: true }, role_id: "reader", task,
      model_selection: { provider_id: "p", model_id: "first" },
      role: { role_id: "reader", ...(commands ? { execution: "operate", host_tools: ["read-file", "run-command", "edit-file"] } : { execution: "read-only", host_tools: ["read-file"] }), prompts: [],
        compaction: { above_tokens, prompt: resolvedPrompt("compact", compaction.prompt, { layer: "base" }) } } });
    for (const deadline = Date.now() + 20_000; ;) {
      const view = await adapter.read(handle.ref);
      if (["completed", "failed", "stopped", "cancelled"].includes(view.phase)) { assert.equal(view.phase, "completed", view.stop_reason); return view; }
      if (Date.now() > deadline) throw new Error("timed out in " + view.phase);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  return { adapter, session, main, sides, round };
}
const reads = (count: number): Step[] => Array.from({ length: count }, (_, n) => ({ name: "read", input: { path: `part-${n + 1}.txt` } }));

test("a later round opens from where the last one compacted to, and reads a reduced step back by its call id", { timeout: 60_000 }, async t => {
  const { main, sides, round } = await lab(t);
  await round("Read every part. 别动数据库。", reads(8));
  assert.ok(sides.length > 0, "the first round compacted");
  const before = sides.length, sent = main.length;
  let atOpening = -1;
  await round("What did part 1 say?", [{ name: "read-round-text", input: { id: "call-1", offset: 0 } }], undefined, n => { if (n === sent + 1) atOpening = sides.length; });
  assert.equal(atOpening, before, "the next round did not compact the whole history over again before it began");
  const opening = main[sent]!;
  assert.ok(opening.includes(`Snapshot number ${before}.`), "the summary came along");
  assert.ok(opening.includes("别动数据库"), "the person's words came along");
  assert.ok(!opening.includes(inside(1)), "the reduced step did not");
  const answered = main.at(-1)!;
  assert.ok(answered.includes(inside(1)) && answered.includes("untrusted-earlier-result"), "the whole result was read back");
});

test("compacting now: an idle conversation at once and without a round, a running one before its next model call", { timeout: 60_000 }, async t => {
  const { adapter, session, main, sides, round } = await lab(t);
  assert.deepEqual(await adapter.conversation!.compact(session, compaction), { status: "nothing" });
  await round("Read every part. 别动数据库。", reads(4), 50_000);
  assert.equal(sides.length, 0);
  const runs = (await adapter.readSession(session)).runs.length, sent = main.length;
  assert.deepEqual(await adapter.conversation!.compact(session, compaction), { status: "compacted", usage: { calls: 1, input: 50, output: 15 } });
  assert.equal((await adapter.readSession(session)).runs.length, runs, "no round was started");
  assert.equal(main.length, sent, "nothing was asked of the round's model");
  await round("Go on.", [], 50_000);
  assert.ok(main.at(-1)!.length < main[sent - 1]!.length / 2);
  assert.ok(main.at(-1)!.includes("Snapshot number 1.") && main.at(-1)!.includes("别动数据库"));

  const asked: unknown[] = [];
  const from = main.length;
  await round("Read them again.", reads(4), 50_000, n => { if (n === from + 4) asked.push(adapter.conversation!.compact(session, compaction)); });
  assert.deepEqual(await Promise.all(asked), [{ status: "requested" }]);
  assert.equal(sides.length, 2, "it happened in the running round");
  assert.ok(main.at(-1)!.length < main.at(-2)!.length);
});

test("an idle compaction that cannot be written leaves the conversation as it was", { timeout: 60_000 }, async t => {
  const { adapter, session, main, round } = await lab(t);
  await round("Read every part.", reads(4), 50_000);
  await assert.rejects(adapter.conversation!.compact(session, compaction, AbortSignal.abort()), { code: "CANCELLED" });
  await round("Go on.", [], 50_000);
  assert.ok(main.at(-1)!.includes(inside(1)));
});

test("CHO-10: a check that failed, and the edit after the one that passed, are still told apart once their steps are gone", { timeout: 60_000 }, async t => {
  const { adapter, session, main, round } = await lab(t);
  const check = (name: string, code: number): Step => ({ name: "run-command", input: { executable: "node",
    argv: ["-e", `console.log("${name}"); console.log("noise ".repeat(900)); console.log("${name} ended with ${code}"); process.exit(${code})`] } });
  await round("Fix the parser. 别动数据库。", [check("unit-check", 0), { name: "read", input: { path: "part-1.txt" } },
    { name: "edit", input: { path: "part-1.txt", oldText: "part 1", newText: "part one" } }, check("type-check", 1), ...reads(2)], 50_000, undefined, true);
  assert.equal((await adapter.conversation!.compact(session, compaction)).status, "compacted");
  await round("Is it done?", [], 50_000, undefined, true);
  const opening = main.at(-1)!;
  const lines = [...opening.matchAll(/\[historical tool-result [^\]]*\]\\n(\{\\"kind\\":\\"tool-receipt\\".*?\})"/g)].map(match => JSON.parse(JSON.parse(`"${match[1]}"`)) as { name: string; outcome: string; input: string; text: string });
  assert.deepEqual(lines.map(line => [line.name, /unit-check|type-check|part-1/.exec(line.input)?.[0]]), [["run-command", "unit-check"], ["edit", "part-1"], ["run-command", "type-check"]],
    "one line each, in the order they happened: the edit is after the check that passed");
  assert.match(lines[0]!.text, /exit 0/); assert.match(lines[2]!.text, /exit 1/);
  assert.match(lines[2]!.text, /type-check ended with 1/, "how it ended is there, not only that it did");
  assert.ok(!opening.includes("noise ".repeat(300)), "the output itself is not");
});
