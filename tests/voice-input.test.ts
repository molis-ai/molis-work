import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { VoiceHelperConnection, VoiceInput, voiceErrors, type VoiceChoice, type VoiceHelperPort, type VoiceProgress, type VoiceTranscriptionService } from "@molis-ai/molis-work-service-voice";

type Answer = (params: Record<string, unknown>) => unknown;

/** A helper that answers from a table and remembers what it was asked; `event` is what the real one would say by itself. */
function fakeHelper(answers: Record<string, Answer> = {}, options: { problem?: "unsupported" | "missing"; recognizes?: boolean; ready?: boolean; starting?: Promise<void> } = {}) {
  const asked: string[] = [], listeners = new Set<(event: never) => void>();
  let ready = options.ready ?? !options.starting;
  const helper = {
    problemBefore: () => options.problem ?? null,
    recognizes: () => options.recognizes ?? true,
    get ready() { return ready; },
    on: (listener: (event: never) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    call: async (op: string, params: Record<string, unknown> = {}, _timeoutMs?: number, assertCurrent?: () => void) => {
      if (options.starting) { await options.starting; ready = true; }
      assertCurrent?.();
      asked.push(op);
      return await answers[op]?.(params) ?? {};
    },
  } as unknown as VoiceHelperPort;
  return { helper, asked, event: (event: unknown) => { for (const listener of listeners) listener(event as never); } };
}

const service = (over: Partial<VoiceTranscriptionService> = {}): VoiceTranscriptionService => ({ choice: { provider_id: "studio", model_id: "whisper", title: "Studio · whisper", origin: "https://voice.example.org" }, max_bytes: 25 * 1024 * 1024, transcribe: async () => "words", ...over });

function dictate(helper: VoiceHelperPort, choice: VoiceChoice = "device") {
  const voice = new VoiceInput({ helper, choice: () => choice }), said: VoiceProgress[] = [];
  let waiting: { type: string; resolve(progress: VoiceProgress): void } | null = null;
  const dictation = voice.open(progress => { said.push(progress); if (waiting?.type === progress.type) { const { resolve } = waiting; waiting = null; resolve(progress); } });
  const until = <T extends VoiceProgress["type"]>(type: T) => {
    const found = said.findLast(one => one.type === type);
    return (found ? Promise.resolve(found) : new Promise<VoiceProgress>(resolve => { waiting = { type, resolve }; })) as Promise<Extract<VoiceProgress, { type: T }>>;
  };
  return { voice, dictation, said, until, forget: () => { said.length = 0; } };
}

test("a dictation on this computer gives its words and leaves no recording behind", async () => {
  const f = fakeHelper({ recognize: ({ language }) => ({ text: `  heard in ${String(language)} ` }) }), page = dictate(f.helper);
  page.dictation.start("zh", page.voice.selection());
  await page.until("recording");
  f.event({ event: "level", seconds: 1.5, level: 0.4, bytes: 0 });
  assert.deepEqual(page.said.at(-1), { type: "recording", route: { kind: "device" }, seconds: 1.5, level: 0.4 });
  page.dictation.finish();
  assert.deepEqual(await page.until("text"), { type: "text", text: "heard in zh" });
  assert.deepEqual(f.asked, ["prepare", "start", "stop", "recognize", "discard"]);
});

test("a second input is told the microphone is in use, and can dictate once the first let go", async () => {
  const f = fakeHelper(), voice = new VoiceInput({ helper: f.helper, choice: () => "device" });
  const first = voice.open(() => undefined), told: VoiceProgress[] = [], second = voice.open(progress => told.push(progress));
  first.start("en", voice.selection());
  second.start("en", voice.selection());
  assert.ok(told[0]?.type === "failed" && told[0].error.code === "voice.busy");
  first.cancel();
  second.start("en", voice.selection());
  assert.equal(told.at(-1)?.type, "preparing");
});

test("letting go while the system asks about the microphone opens no microphone", async () => {
  const allowed = Promise.withResolvers<unknown>(), f = fakeHelper({ prepare: () => allowed.promise }), page = dictate(f.helper);
  page.dictation.start("en", page.voice.selection());
  page.dictation.cancel();
  allowed.resolve({});
  await allowed.promise; await new Promise(setImmediate);
  assert.equal(f.asked.includes("start"), false);
  assert.deepEqual(page.said.map(one => one.type), ["preparing"]);
});

test("words that come back after the person let go are dropped", async () => {
  const heard = Promise.withResolvers<unknown>(), f = fakeHelper({ recognize: () => heard.promise }), page = dictate(f.helper);
  page.dictation.start("en", page.voice.selection());
  await page.until("recording");
  page.dictation.finish();
  await page.until("transcribing"); await new Promise(setImmediate);
  page.dictation.cancel();
  heard.resolve({ text: "too late" });
  await heard.promise; await new Promise(setImmediate);
  assert.equal(page.said.some(one => one.type === "text"), false);
});

test("a service that fails keeps the recording for another try, and the try sends the same recording", async () => {
  const bytes = Buffer.from("m4a".repeat(400_000)), sent: Buffer[] = [];
  const f = fakeHelper({ read: ({ offset, length }) => ({ total: bytes.length, bytes: bytes.subarray(Number(offset), Number(offset) + Number(length)).toString("base64") }) });
  const page = dictate(f.helper, service({ transcribe: async recording => { sent.push(Buffer.from(recording)); if (sent.length === 1) throw new Error("500"); return "second time"; } }));
  page.dictation.start("ja", page.voice.selection());
  await page.until("recording");
  page.dictation.finish();
  const failed = await page.until("failed");
  assert.equal(failed.retry, true);
  assert.equal(failed.error.code, "voice.not_transcribed");
  assert.equal(f.asked.includes("discard"), false);
  page.dictation.retry();
  assert.equal((await page.until("text")).text, "second time");
  assert.ok(sent.every(one => one.equals(bytes)), "both sends carry the whole recording");
  assert.equal(f.asked.at(-1), "discard");
});

test("a chosen service that cannot be used is said, and neither this computer nor the microphone stands in for it", () => {
  const f = fakeHelper(), page = dictate(f.helper, "unavailable");
  assert.deepEqual(page.voice.availability(), { available: false, problem: "service_unavailable" });
  page.dictation.start("en", page.voice.selection());
  assert.ok(page.said[0]?.type === "failed" && page.said[0].error.code === "voice.service_unavailable");
  assert.deepEqual(f.asked, []);
});

test("an older macOS records only for a service", () => {
  const old = fakeHelper({}, { recognizes: false });
  assert.deepEqual(dictate(old.helper).voice.availability(), { available: false, problem: "service_required" });
  assert.deepEqual(dictate(old.helper, service()).voice.availability(), { available: true, route: { kind: "service", title: "Studio · whisper", host: "voice.example.org" } });
  assert.deepEqual(dictate(fakeHelper({}, { problem: "unsupported" }).helper, service()).voice.availability(), { available: false, problem: "unsupported" });
});

test("what a service can take is said a minute ahead, and what was said until then is turned into text", async () => {
  const f = fakeHelper({ read: () => ({ total: 3, bytes: Buffer.from("m4a").toString("base64") }) }), page = dictate(f.helper, service({ max_bytes: 400_000 }));
  page.dictation.start("en", page.voice.selection());
  await page.until("recording");
  f.event({ event: "level", seconds: 20, level: 0, bytes: 80_000 });
  assert.equal(page.said.at(-1)?.type === "recording" && "seconds_left" in page.said.at(-1)!, false);
  f.event({ event: "level", seconds: 50, level: 0, bytes: 200_000 });
  assert.equal((page.said.at(-1) as { seconds_left?: number }).seconds_left, 47);
  f.event({ event: "level", seconds: 97.5, level: 0, bytes: 390_000 });
  assert.equal((await page.until("text")).text, "words");
});

test("a microphone that is refused names the permission, and silence is not kept for another try", async () => {
  const refused = dictate(fakeHelper({ prepare: () => { throw voiceErrors.microphone_denied("no", { key: "workbench.voice.error.microphone_denied" }); } }).helper);
  refused.dictation.start("en", refused.voice.selection());
  const failure = await refused.until("failed");
  assert.ok(failure.error instanceof ActionError && failure.error.code === "voice.microphone_denied" && !failure.retry);
  const silent = dictate(fakeHelper({ recognize: () => ({ text: " " }) }).helper);
  silent.dictation.start("en", silent.voice.selection());
  await silent.until("recording");
  silent.dictation.finish();
  const nothing = await silent.until("failed");
  assert.equal(nothing.error.code, "voice.nothing_heard");
  assert.equal(nothing.retry, false);
});

test("letting go while the microphone opens ends it, and the next dictation is left alone", async () => {
  const opened = Promise.withResolvers<unknown>(), f = fakeHelper({ start: () => opened.promise }), page = dictate(f.helper);
  page.dictation.start("en", page.voice.selection());
  await new Promise(setImmediate);
  page.dictation.cancel();
  page.dictation.start("en", page.voice.selection());
  opened.resolve({});
  await page.until("recording"); await new Promise(setImmediate);
  assert.deepEqual(f.asked, ["prepare", "start", "discard", "prepare", "start"], "one discard, before the next recording");
});

test("a microphone that goes away while it is only opening ends the recording like one that goes away later", async () => {
  const opened = Promise.withResolvers<unknown>(), f = fakeHelper({ start: () => opened.promise, recognize: () => ({ text: "half a word" }) }), page = dictate(f.helper);
  page.dictation.start("en", page.voice.selection());
  await new Promise(setImmediate);
  f.event({ event: "interrupted" });
  opened.resolve({});
  assert.equal((await page.until("text")).text, "half a word");
});

test("a helper that is gone is not started again to be told to let go", async () => {
  const f = fakeHelper({}, { ready: false }), page = dictate(f.helper);
  page.dictation.start("en", page.voice.selection());
  await page.until("recording");
  f.event({ event: "closed", unexpected: true });
  assert.equal((await page.until("failed")).error.code, "voice.recorder_failed");
  assert.equal(f.asked.includes("discard"), false);
});

test("cancelling while a cold helper is still starting dispatches neither prepare nor start", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-cold-cancel-")), appPath = path.join(dir, "VoiceHelper.app");
  fs.writeFileSync(appPath, "");
  const launched = Promise.withResolvers<{ socketPath: string; token: string }>();
  const helper = new VoiceHelperConnection({
    appPath,
    platform: { os: "darwin", darwinMajor: 25 },
    launch: (_app, args) => {
      const socketPath = args[args.indexOf("--socket") + 1]!, token = args[args.indexOf("--token") + 1]!;
      launched.resolve({ socketPath, token });
    },
  });
  let client: net.Socket | undefined;
  t.after(async () => { client?.destroy(); await helper.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const page = dictate(helper);
  page.dictation.start("en", page.voice.selection());
  const { socketPath, token } = await launched.promise;
  assert.equal(helper.ready, false);
  page.dictation.cancel();

  const received: string[] = [];
  client = net.createConnection(socketPath);
  client.setEncoding("utf8");
  let buffer = "";
  client.on("data", (chunk: string) => {
    buffer += chunk;
    for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
      const message = JSON.parse(buffer.slice(0, nl)) as { id: number; op: string };
      buffer = buffer.slice(nl + 1);
      received.push(message.op);
      client!.write(`${JSON.stringify({ id: message.id, ok: true, result: {} })}\n`);
    }
  });
  await new Promise<void>((resolve, reject) => { client!.once("connect", resolve); client!.once("error", reject); });
  client.write(`${JSON.stringify({ event: "hello", token, status: { version: "1", pid: 1, device_recognition: true } })}\n`);
  while (!helper.ready) await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.deepEqual(received, [], "no prepare or start RPC is dispatched for the cancelled dictation");
  assert.deepEqual(page.said.map(one => one.type), ["preparing"]);

  // A new dictation on the now-ready helper works cleanly.
  page.dictation.start("en", page.voice.selection());
  await page.until("recording");
  assert.deepEqual(received, ["prepare", "start"]);
  page.dictation.cancel();
});

test("a service that is no longer available releases the take and lets another input dictate", async () => {
  const f = fakeHelper({ read: () => ({ total: 3, bytes: Buffer.from("m4a").toString("base64") }) });
  let currentChoice: VoiceChoice = service({ transcribe: async () => { throw voiceErrors.service_unavailable("gone", { key: "common.voice.problem-service-unavailable" }); } });
  const voice = new VoiceInput({ helper: f.helper, choice: () => currentChoice }), firstSaid: VoiceProgress[] = [], secondSaid: VoiceProgress[] = [];
  const first = voice.open(progress => firstSaid.push(progress)), second = voice.open(progress => secondSaid.push(progress));
  first.start("en", voice.selection());
  while (firstSaid.at(-1)?.type !== "recording") await new Promise(setImmediate);
  first.finish();
  while (firstSaid.at(-1)?.type !== "failed") await new Promise(setImmediate);
  const failure = firstSaid.at(-1);
  assert.ok(failure?.type === "failed" && failure.error.code === "voice.service_unavailable" && failure.retry === false);
  assert.equal(f.asked.at(-1), "discard");

  currentChoice = "device";
  second.start("en", voice.selection());
  while (secondSaid.at(-1)?.type !== "recording") await new Promise(setImmediate);
  assert.equal(secondSaid.some(one => one.type === "failed" && one.error.code === "voice.busy"), false);
  second.cancel();
});

test("a kept recording whose agreement ended is released when another input starts", async () => {
  const f = fakeHelper({ read: () => ({ total: 3, bytes: Buffer.from("m4a").toString("base64") }) });
  let stillAgreed = true, currentChoice: VoiceChoice = service({
    stillAgreed: () => stillAgreed,
    transcribe: async () => { throw voiceErrors.service_unavailable("off", { key: "common.voice.problem-service-unavailable" }); },
  });
  const voice = new VoiceInput({ helper: f.helper, choice: () => currentChoice }), firstSaid: VoiceProgress[] = [], secondSaid: VoiceProgress[] = [];
  const first = voice.open(progress => firstSaid.push(progress)), second = voice.open(progress => secondSaid.push(progress));
  first.start("en", voice.selection());
  while (firstSaid.at(-1)?.type !== "recording") await new Promise(setImmediate);
  first.finish();
  while (firstSaid.at(-1)?.type !== "failed") await new Promise(setImmediate);
  const failure = firstSaid.at(-1);
  assert.ok(failure?.type === "failed" && failure.retry === true, "recording stays retryable while agreement still stands");
  assert.equal(f.asked.includes("discard"), false);

  stillAgreed = false;
  currentChoice = "device";
  second.start("en", voice.selection());
  while (secondSaid.at(-1)?.type !== "recording") await new Promise(setImmediate);
  assert.equal(f.asked.includes("discard"), true);
  assert.equal(secondSaid.some(one => one.type === "failed" && one.error.code === "voice.busy"), false);
  second.cancel();
});

test("a change of transcription destination between the offer and start leaves the microphone closed", () => {
  const f = fakeHelper(), local: VoiceChoice = "device", initial = service();
  const cases: ReadonlyArray<readonly [VoiceChoice, VoiceChoice]> = [
    [local, initial], [initial, local],
    ...[{ provider_id: "another" }, { model_id: "other" }, { origin: "https://other.example.org" }].map(change =>
      [initial, service({ choice: { ...initial.choice, ...change } })] as const),
  ];
  for (const [from, to] of cases) {
    let choice = from;
    const voice = new VoiceInput({ helper: f.helper, choice: () => choice });
    const offered = voice.selection(), said: VoiceProgress[] = [];
    const line = voice.open(progress => said.push(progress));
    choice = to;
    line.start("ja", offered);
    assert.equal(said.length, 1);
    const [failure] = said;
    assert.ok(failure?.type === "failed" && !failure.retry);
    assert.equal(failure.error.code, "voice.choice_changed");
    assert.equal(failure.error.text_key, "common.voice.choice-changed");
    voice.close();
  }
  assert.deepEqual(f.asked, []);
});

test("a choice changed or withdrawn during microphone preparation stops the take before recording", async () => {
  for (const change of ["choose service", "withdraw then allow again"]) {
    const prepared = Promise.withResolvers<unknown>();
    const f = fakeHelper({ prepare: () => prepared.promise });
    let valid = true;
    let choice: VoiceChoice = change === "choose service" ? "device" : service({ stillAgreed: () => valid });
    const voice = new VoiceInput({ helper: f.helper, choice: () => choice }), said: VoiceProgress[] = [];
    const line = voice.open(progress => said.push(progress));
    line.start("zh", voice.selection());
    assert.deepEqual(f.asked, ["prepare"]);
    choice = service(); valid = false;
    prepared.resolve({});
    await new Promise(setImmediate);
    const result = said.at(-1);
    assert.ok(result?.type === "failed" && result.error.code === "voice.choice_changed" && !result.retry, change);
    assert.deepEqual(f.asked, ["prepare", "discard"]);
    line.start("zh", voice.selection());
    await new Promise(setImmediate);
    assert.equal(said.at(-1)?.type, "recording", "the next deliberate press uses the new selection");
    line.cancel();
    voice.close();
  }
});
