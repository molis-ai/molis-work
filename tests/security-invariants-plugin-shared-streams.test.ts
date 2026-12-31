// 115-5: two conversations side by side hold four streams; a browser opens six connections to one address. A window's pages share one.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import type { ReadableStream as WebStream } from "node:stream/web";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codingPage } from "./fixtures/coding-page.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { untilPasses as passes } from "./fixtures/until-passes.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

const untilPasses = (check: () => void) => passes(check, { timeout: 15_000 });
type Frame = { id?: string; n?: number; text?: string; end?: true };

test("S-plugin-shared-streams a stream carried on the window's connection is admitted by its page's own grant, is cut with the page, and no page opens or names that connection", { timeout: 120_000 }, async t => {
  const c = await codingPage(t, () => cogniaModelResponse("好了。")), id = await c.make();
  await c.round(id, "看一眼");
  const session = (await c.read(id)).session.runtime_session_id!, { origin, controlToken, project: { project_id } } = c.f, host = `${origin}/projects/${project_id}/api/host`;
  const headers = { origin, "content-type": "application/json", "x-molis-work-control-token": controlToken };
  const open = async (plugin: string) => (await (await fetch(`${host}/plugin-pages`, { method: "POST", headers: { ...headers, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify({ plugin_id: builtinPluginUuid(plugin) }) })).json() as { page_id: string }).page_id;
  const page = await open("coding"), other = await open("git"), left = new AbortController(), frames: Frame[] = [];
  t.after(() => left.abort());
  const line = await fetch(`${origin}/api/host/plugin-streams`, { headers, signal: left.signal });
  assert.equal(line.status, 200);
  void (async () => { for await (const row of createInterface({ input: Readable.fromWeb(line.body as WebStream<Uint8Array>) })) if (row.startsWith("data: ")) frames.push(JSON.parse(row.slice(6)) as Frame); })().catch(() => undefined);
  await untilPasses(() => assert.ok(frames[0]?.id));
  const name = frames[0]!.id!, follow = (as: string, n: number | string, to = name) => fetch(`${host}/plugin-board-stream?runtime=prologue&session=${session}`, { headers: { ...headers, "x-molis-plugin-page": as, "x-molis-plugin-stream": `${to}:${n}` } });
  const heard = (n: number) => frames.filter(frame => frame.n === n);

  assert.equal((await follow(page, 1)).status, 204, "answered at once: the request holds no connection");
  await untilPasses(() => assert.match(heard(1)[0]?.text ?? "", /^data: \{"type":"view"/u));
  // Another plugin's page is refused as it would be on a connection of its own, and hears nothing.
  assert.equal((await follow(other, 2)).status, 403);
  // A name is one stream's, and a connection that is not there carries none.
  for (const refused of [await follow(page, 1), await follow(page, 3, randomUUID()), await follow(page, "x")]) assert.notEqual(refused.status, 204);
  for (const as of ["x-molis-plugin-page", "x-molis-context-page"]) assert.equal((await fetch(`${origin}/api/host/plugin-streams`, { headers: { ...headers, [as]: page } })).status, 403, "the connection is the workbench's own");
  assert.notEqual((await fetch(`${origin}/api/host/plugin-streams`, { headers: { origin } })).status, 200);

  // One the page lets go of ends alone; the page's own end ends the rest.
  assert.equal((await follow(page, 4)).status, 204);
  await untilPasses(() => assert.ok(heard(4).length));
  assert.equal((await fetch(`${origin}/api/host/plugin-streams`, { method: "POST", headers: { ...headers, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify({ id: name, drop: 1 }) })).status, 200);
  assert.equal((await follow(page, 1)).status, 204, "its number is free again");
  assert.equal((await fetch(`${host}/plugin-pages/${page}`, { method: "DELETE", headers: { ...headers, "x-molis-work-idempotency-key": randomUUID() } })).ok, true);
  const before = frames.length;
  await c.round(id, "再看一眼");
  assert.deepEqual([heard(2), frames.slice(before).filter(frame => frame.text)], [[], []], "a page that is gone is sent nothing more");
});

test("S-plugin-shared-streams a page reads its stream as from a connection of its own; one that falls behind or whose connection is lost is told so", async () => {
  const sent: string[] = [], heldUp: string[] = [];
  let push!: (frame: Frame) => void, cut!: () => void, answer = 204;
  const request = async (url: string, options: { method?: string; body?: unknown; headers?: Record<string, string>; waitOnQuit?: boolean }) => {
    sent.push([options.method ?? "GET", url, options.headers?.["x-molis-plugin-stream"] ?? JSON.stringify(options.body ?? null)].join(" "));
    if (url !== "/api/host/plugin-streams") return new Response(null, { status: answer });
    if (options.method === "POST") { if (options.waitOnQuit !== false) heldUp.push(url); return {}; }
    return new Response(new ReadableStream<Uint8Array>({ start(out) {
      push = frame => out.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`));
      cut = () => out.close();
      push({ id: "line" });
    } }));
  };
  const { createSharedStreams, sharedStream }: typeof import("../apps/workbench/src/browser/plugin-frame/shared-streams.js") = browserModule("plugin-frame/shared-streams",
    { AbortController, Response, ReadableStream, TextDecoder, TextEncoder, setTimeout: (run: () => void, ms: number) => setTimeout(run, ms).unref(), clearTimeout, molisWorkRequest: request });
  const streams = createSharedStreams(), signal = () => new AbortController().signal, ask = (path: string, over = signal()) => sharedStream(path, { "x-molis-plugin-page": "p" }, over, streams);
  const [first, second] = [await ask("/a"), await ask("/b")].map(one => one.body!.getReader()), text = async (from: typeof first) => new TextDecoder().decode((await from!.read()).value);
  assert.deepEqual(sent, ["GET /api/host/plugin-streams null", "GET /a line:1", "GET /b line:2"], "both on one connection");
  push({ n: 2, text: "data: b\n\n" }); push({ n: 1, text: "data: a\n\n" });
  assert.deepEqual([await text(first), await text(second)], ["data: a\n\n", "data: b\n\n"]);
  push({ n: 1, end: true });
  assert.equal((await first!.read()).done, true);

  // Refused, the page gets the refusal itself.
  answer = 403;
  assert.equal((await ask("/c")).status, 403);
  answer = 204;
  // Let go of, the server is told; what still comes for it goes nowhere.
  const over = new AbortController(), third = (await ask("/d", over.signal)).body!.getReader();
  over.abort(new Error("page left"));
  await assert.rejects(third.read(), /page left/u);
  assert.equal(sent.at(-1), 'POST /api/host/plugin-streams {"id":"line","drop":4}');
  push({ n: 4, text: "data: late\n\n" });

  const slow = (await ask("/e")).body!.getReader();
  for (let n = 0; n <= 256; n++) push({ n: 5, text: `data: ${n}\n\n` });
  await untilPasses(() => assert.equal(sent.at(-1), 'POST /api/host/plugin-streams {"id":"line","drop":5}'));
  await assert.rejects(slow.read(), /fell behind/u);
  assert.deepEqual(heldUp, [], "quitting waits for what the person saves, not for a stream to be given up");

  cut();
  await assert.rejects(second!.read(), /Stream lost/u);
  assert.equal((await ask("/f")).status, 200, "the next one opens a new connection");
  assert.equal(sent.filter(one => one.startsWith("GET /api/host/plugin-streams")).length, 2);
});
