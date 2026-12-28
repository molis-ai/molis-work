import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import test, { type TestContext } from "node:test";
import { WebSocket } from "ws";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import type { VoiceServerMessage, VoiceSettings } from "@molis-ai/molis-work-contracts/services/voice";
import type { VoiceHelperPort } from "@molis-ai/molis-work-service-voice";
import { deferred, person, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { observed } from "./fixtures/observation-block.js";
import { untilSetup } from "./fixtures/connector-assistant-model.js";
import { readRecords } from "@molis-ai/molis-work-service-observation";

// S-voice-input: who can start a recording, where it may go, and what is left of it. The microphone is a stand-in; the page connection, the
// person's choice, the permission page, the model runtime and the transcription request are the product's own.

const RECORDING = Buffer.from("\0\0\0\u001cftypM4A \0\0\0\0M4A mp42isom" + "sound".repeat(200), "latin1");

function standIn() {
  const asked: string[] = [], listeners = new Set<(event: never) => void>();
  const helper = {
    problemBefore: () => null, recognizes: () => true, ready: true,
    on: (listener: (event: never) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    call: async (op: string, params: Record<string, number> = {}) => {
      asked.push(op);
      if (op === "recognize") return { text: "heard here" };
      return op === "read" ? { total: RECORDING.length, bytes: RECORDING.subarray(params.offset, params.offset! + params.length!).toString("base64") } : {};
    },
  } as unknown as VoiceHelperPort;
  return { helper, asked };
}

/** A transcription service on this machine; `hold` keeps its answer back. */
async function service(t: TestContext) {
  const got: { path: string; body: string }[] = [];
  let hold: Promise<void> | undefined, arrived = deferred();
  const server = createServer((request: IncomingMessage, response: ServerResponse) => void (async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    got.push({ path: request.url ?? "", body: Buffer.concat(chunks).toString("latin1") });
    arrived.resolve();
    await hold;
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ text: "written by the service", usage: { type: "tokens", input_tokens: 14, output_tokens: 5, total_tokens: 19 } }));
  })());
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  return { got, base: `http://127.0.0.1:${address.port}/v1`, origin: `http://127.0.0.1:${address.port}`,
    holdNext: (until: Promise<void>) => { hold = until; arrived = deferred(); return () => arrived.promise; } };
}

async function open(t: TestContext) {
  const mic = standIn(), f = await serveHomeRuntime(t, {}, { voiceHelper: mic.helper }), page = await fetch(f.origin + "/"), html = await page.text();
  const proof = /<meta name="molis-work-page-session" content="([^"]+)"/.exec(html)?.[1] ?? "", cookie = page.headers.getSetCookie().find(value => value.startsWith("molis-work-web-"))?.split(";")[0] ?? "";
  const sockets: WebSocket[] = [];
  t.after(() => { for (const socket of sockets) socket.terminate(); });
  const connect = async (token = proof) => {
    const socket = new WebSocket(f.origin.replace("http:", "ws:") + "/voice", { origin: f.origin, headers: { cookie } }), said: VoiceServerMessage[] = [];
    sockets.push(socket);
    socket.on("message", raw => { said.push(JSON.parse(String(raw)) as VoiceServerMessage); socket.emit("said"); });
    await once(socket, "open");
    const send = (message: unknown) => socket.send(JSON.stringify(message));
    const until = async <T extends VoiceServerMessage["type"]>(type: T) => {
      for (;;) { const found = said.findLast(one => one.type === type); if (found) return found as Extract<VoiceServerMessage, { type: T }>; await once(socket, "said"); }
    };
    send({ type: "auth", token });
    return { socket, said, send, until };
  };
  const settings = () => f.web.get<VoiceSettings>("/api/voice/settings"), choose = (service: unknown) => f.web.post<VoiceSettings>("/api/voice/settings", { service });
  const provide = (base: string, over: object = {}) => f.web.post("/api/settings/models/studio", { display_name: "Studio", base_url: base, api_format: "openai-transcriptions", auth_mode: "none", enabled: true,
    models: [{ model_id: "whisper-1", enabled: true }], ...over });
  return { f, mic, connect, settings, choose, provide };
}

test("S-voice-input: only an authenticated page of the person reaches the microphone, and a page that goes away lets the recording go", { timeout: 60_000 }, async t => {
  const c = await open(t);
  const stranger = await c.connect("not-the-page");
  stranger.socket.send("null");
  assert.equal((await stranger.until("failed")).retry, false);
  if (stranger.socket.readyState !== WebSocket.CLOSED) await once(stranger.socket, "close");
  assert.deepEqual(c.mic.asked, []);
  const page = await c.connect();
  assert.deepEqual((await page.until("ready")).availability, { available: true, route: { kind: "device" } });
  page.send({ type: "start", language: "en" });
  await page.until("recording");
  page.socket.close(); await once(page.socket, "close");
  while (c.mic.asked.at(-1) !== "discard") await new Promise(setImmediate);
  assert.deepEqual(c.mic.asked, ["prepare", "start", "discard"], "nothing was recognized or read");
});

test("S-voice-input: the action directory says whether voice input can be used and offers no way to start it", { timeout: 60_000 }, async t => {
  const c = await open(t), project = await c.f.project("听写");
  const seen = async (audience: "user" | "agent" | "workflow" | "mcp") => (await c.f.host.inspectActions({ ...person([], project.project_id), audience }, project.reference)).filter(view => view.provider.provider_id === "system.voice");
  const [status, ...more] = await seen("user");
  assert.deepEqual([status?.capability_id, status?.action.effect, status?.action.audiences, more.length], ["voice.status.read", "read", ["user", "plugin"], 0]);
  for (const audience of ["agent", "workflow", "mcp"] as const) assert.deepEqual(await seen(audience), [], audience);
  assert.deepEqual(c.mic.asked, []);
});

test("S-voice-input: a recording goes to a service only at the address the person agreed to, and withdrawing it stops one on its way", { timeout: 60_000 }, async t => {
  const c = await open(t), studio = await service(t);
  await c.provide(studio.base);
  const offered = await c.settings();
  assert.deepEqual([offered.chosen, offered.services], [null, [{ provider_id: "studio", model_id: "whisper-1", title: "Studio · whisper-1", origin: studio.origin }]], "a configured service is offered, not used");
  await assert.rejects(c.choose({ ...offered.services[0], origin: "https://elsewhere.example" }), { code: "voice.service_unavailable" });
  assert.equal((await c.settings()).chosen, null);
  assert.deepEqual((await c.choose(offered.services[0])).availability, { available: true, route: { kind: "service", title: "Studio · whisper-1", host: new URL(studio.origin).host } });

  const page = await c.connect();
  page.send({ type: "start", language: "zh-CN" });
  await page.until("recording");
  page.send({ type: "finish" });
  assert.equal((await page.until("text")).text, "written by the service");
  const [request] = studio.got;
  assert.equal(request?.path, "/v1/audio/transcriptions");
  assert.ok(request.body.includes(RECORDING.toString("latin1")), "the whole recording");
  assert.match(request.body, /name="model"\r\n\r\nwhisper-1\r\n/);
  assert.match(request.body, /name="language"\r\n\r\nzh\r\n/);
  assert.equal(c.mic.asked.includes("recognize"), false);
  assert.equal(c.mic.asked.at(-1), "discard");
  // What it used is on the usage record, once, as the service said it; the recording and its text are not.
  const used = () => {
    const { layer } = c.f.host.observation!;
    layer.flush();
    return observed(layer, db => readRecords(db, { fact: "agent.usage" }))!.value;
  };
  assert.deepEqual(used().map(row => [row.outcome, row.conditions.model?.model_id, row.detail.input_tokens, row.detail.output_tokens]), [["succeeded", "whisper-1", 14, 5]]);
  assert.ok(!JSON.stringify(used()).includes("written by the service"));

  // Withdrawn on the permission page while the service still holds the request.
  const release = deferred(), arrived = studio.holdNext(release.promise), second = await c.connect();
  t.after(() => release.resolve());
  second.send({ type: "start", language: "zh" });
  await second.until("recording");
  second.send({ type: "finish" });
  await arrived();
  const listed = await (await c.f.request("/api/settings/authorizations")).json() as { entries: { owner: string; id: string; expected: string; scope: string[] }[] };
  const row = listed.entries.find(entry => entry.owner === "voice-transcription");
  assert.deepEqual(row?.scope, [studio.origin]);
  await c.f.web.post("/api/settings/authorizations", { owner: row!.owner, id: row!.id, expected: row!.expected, kind: "revoke" });
  const failed = await second.until("failed");
  assert.equal(failed.code, "voice.service_unavailable");
  assert.equal(failed.retry, false);
  assert.match(failed.message, /可能已发送至该服务|may have been sent to it/u);
  assert.equal(c.mic.asked.at(-1), "discard", "withdrawing releases the held recording at once");
  assert.deepEqual((await untilSetup(async () => used().length > 1 ? used() : undefined, "the withdrawn one is recorded")).map(row => row.outcome), ["succeeded", "failed"], "one that was sent and given up is counted too");
  release.resolve();
  assert.deepEqual([(await c.settings()).chosen, (await c.settings()).availability], [null, { available: true, route: { kind: "device" } }], "the choice was that permission and nothing else");
  assert.equal(second.said.some(message => message.type === "text"), false);
  second.said.length = 0;
  second.send({ type: "retry" });
  const third = await c.connect();
  third.send({ type: "start", language: "en" });
  await third.until("recording");
  third.send({ type: "finish" });
  assert.equal((await third.until("text")).text, "heard here", "another input can dictate without voice.busy after revocation");
  assert.equal(studio.got.length, 2, "another try sends nothing either");
  assert.equal(second.said.length, 0, "a released take ignores retry and never takes back what was said");
});

test("S-voice-input: a service that moved or was switched off is not the one the person agreed to, and nothing stands in for it", { timeout: 60_000 }, async t => {
  const c = await open(t), studio = await service(t), other = await service(t);
  await c.provide(studio.base);
  await c.choose((await c.settings()).services[0]);
  for (const change of [() => c.provide(other.base), () => c.provide(studio.base, { enabled: false })]) {
    await change();
    assert.deepEqual((await c.settings()).availability, { available: false, problem: "service_unavailable" });
    const page = await c.connect();
    page.send({ type: "start", language: "en" });
    assert.equal((await page.until("failed")).code, "voice.service_unavailable");
  }
  assert.deepEqual([c.mic.asked, studio.got, other.got], [[], [], []], "no microphone, no request, no fallback to this computer");
});

test("S-voice-input: what a service heard is not used when it was switched off meanwhile, and the recording can be sent again once it is back", { timeout: 60_000 }, async t => {
  const c = await open(t), studio = await service(t);
  await c.provide(studio.base);
  await c.choose((await c.settings()).services[0]);
  const release = deferred(), arrived = studio.holdNext(release.promise), page = await c.connect();
  t.after(() => release.resolve());
  page.send({ type: "start", language: "en" });
  await page.until("recording");
  page.send({ type: "finish" });
  await arrived();
  await c.provide(studio.base, { enabled: false });
  release.resolve();
  const failed = await page.until("failed");
  assert.equal(failed.code, "voice.service_unavailable");
  assert.equal(failed.retry, true);
  assert.match(failed.message, /可能已发送至该服务|may have been sent to it/u, "the person is not told that nothing was sent");
  assert.equal(page.said.some(message => message.type === "text"), false);
  page.said.length = 0;
  page.send({ type: "retry" });
  assert.match((await page.until("failed")).message, /可能已发送至该服务|may have been sent to it/u, "another try does not take back what was said about the first");
  assert.equal(studio.got.length, 1, "another try sends nothing while the service is still off");
  await c.provide(studio.base);
  page.send({ type: "retry" });
  assert.equal((await page.until("text")).text, "written by the service");
  assert.equal(studio.got.length, 2);
});

test("S-voice-input: a recording begun for one service is never sent to another chosen meanwhile", { timeout: 60_000 }, async t => {
  const c = await open(t), studio = await service(t), other = await service(t);
  await c.provide(studio.base);
  await c.f.web.post("/api/settings/models/other", { display_name: "Other", base_url: other.base, api_format: "openai-transcriptions", auth_mode: "none", enabled: true, models: [{ model_id: "whisper-1", enabled: true }] });
  const choose = async (id: string) => c.choose((await c.settings()).services.find(one => one.provider_id === id));
  await choose("studio");
  const page = await c.connect();
  page.send({ type: "start", language: "en" });
  await page.until("recording");
  await choose("other");
  page.send({ type: "finish" });
  const failed = await page.until("failed");
  assert.equal(failed.code, "voice.service_unavailable");
  assert.equal(failed.retry, false);
  assert.equal(c.mic.asked.at(-1), "discard", "switching service releases the held recording at once");
  page.said.length = 0;
  page.send({ type: "retry" });
  const next = await c.connect();
  next.send({ type: "start", language: "en" });
  await next.until("recording");
  next.send({ type: "finish" });
  assert.equal((await next.until("text")).text, "written by the service", "another input can dictate with the newly chosen service without voice.busy");
  assert.deepEqual([studio.got.length, other.got.length], [0, 1]);
  assert.equal(page.said.length, 0);
});

test("a transcription costs what the person's price for its model says, and one served on this machine without a key costs nothing", { timeout: 60_000 }, async t => {
  const c = await open(t), studio = await service(t), said = async () => {
    const [offered] = (await c.settings()).services;
    await c.choose(offered);
    const page = await c.connect();
    page.send({ type: "start", language: "en" });
    await page.until("recording");
    page.send({ type: "finish" });
    await page.until("text");
    const { layer } = c.f.host.observation!, client = c.f.host.homeActionClient(), caller = await c.f.host.localPersonContext();
    layer.flush();
    const { totals } = await client.invoke(caller, observationActions.recordsSummarize, { group_by: "model" }) as { totals: { model: { cost: { by_currency: readonly { currency: string; amount: number }[]; unknown: number; local: number } } } };
    return totals.model.cost;
  };
  await c.provide(studio.base);
  assert.deepEqual(await said(), { by_currency: [], unknown: 0, local: 1 });
  await c.provide(studio.base, { auth_mode: "key", api_key: "fixture-key", models: [{ model_id: "whisper-1", enabled: true, price: { currency: "USD", input: 10, output: 20 } }] });
  assert.deepEqual((await said()).by_currency.map(({ currency, amount }) => [currency, amount]), [["USD", (14 * 10 + 5 * 20) / 1e6]]);
});

test("S-voice-input: a paired page cannot start after another window changes the transcription destination", { timeout: 60_000 }, async t => {
  const c = await open(t), studio = await service(t);
  await c.provide(studio.base);
  const [remote] = (await c.settings()).services;
  assert.ok(remote);
  for (const [before, after] of [[null, remote], [remote, null]] as const) {
    const page = await c.connect();
    const offer = await page.until("ready");
    await c.choose(after);
    const answered = once(page.socket, "said");
    page.send({ type: "start", language: "en" });
    await answered;
    const response = page.said.at(-1);
    assert.equal(response?.type, "failed", "the microphone must not even be prepared");
    assert.equal(response.code, "voice.choice_changed");
    assert.equal(response.retry, false);
    assert.deepEqual(offer.chosen, before);
    assert.deepEqual([c.mic.asked, studio.got], [[], []]);
    page.socket.close();
  }
  const fresh = await c.connect();
  await fresh.until("ready");
  fresh.send({ type: "start", language: "en" });
  await fresh.until("recording");
  fresh.send({ type: "finish" });
  assert.equal((await fresh.until("text")).text, "heard here");
  assert.deepEqual(studio.got, []);
});
