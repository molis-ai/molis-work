import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { AgentCheckRun, AgentRunRef, AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { createLandedLook, leftStanding, isProtectedWorkspacePath, symbolReplies } from "@molis-ai/molis-work-service-agent-host/testing";
import { createCodeIntelligence } from "@molis-ai/molis-work-service-code-intelligence";
import { languageServersFrom } from "@molis-ai/molis-work-service-code-intelligence/testing";
import { LIMIT } from "./fixtures/after-write-round.ts";
import { asideReply } from "./fixtures/background-calls.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

// 115-7: what the language server finds once everything one reply changed is on disk. The server is a real process that calls a line with BAD an
// error, and a line `NEEDS x` one while no open file has a line `HAS x`.

const fake = join(fileURLToPath(new URL(".", import.meta.url)), "fixtures/fake-format-lsp-server.mjs");
const typescript = join(fileURLToPath(new URL(".", import.meta.url)), "fixtures/typescript-lsp-server.mjs");
const TYPESCRIPT = [{ extensions: [".ts"], command: process.execPath, args: [typescript], languageId: "typescript" }];
const SERVERS = [{ extensions: [".go"], command: process.execPath, args: [fake], languageId: "go" }];

function folder(t: TestContext, env: Record<string, string> = {}, entries: readonly object[] = SERVERS) {
  const root = mkdtempSync(join(tmpdir(), "molis-landed-"));
  mkdirSync(join(root, "src"));
  const log = join(root, "server.log");
  env = { ...env, FAKE_LSP_LOG: log };
  Object.assign(process.env, env);
  const intelligence = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram: name => name, servers: languageServersFrom({ servers: entries }), rootPath: root });
  t.after(async () => {
    await intelligence.close(); rmSync(root, { recursive: true, force: true });
    for (const key of Object.keys(env)) delete process.env[key];
  });
  const disk = new Map<string, string>();
  /** A write as the round makes it: looked at before it is made, then made. */
  const write = async (path: string, text: string) => {
    const checked = await intelligence.checkWrite({ path, before: disk.get(path), after: text });
    disk.set(path, checked.text);
    writeFileSync(join(root, path), checked.text);
    return checked.checks.diagnostics;
  };
  /** How often the server has answered this so far. */
  const asked = (method: string) => existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(line => line === method).length : 0;
  return { root, intelligence, write, asked, had(path: string, text: string) { disk.set(path, text); writeFileSync(join(root, path), text); } };
}
const found = (files: Awaited<ReturnType<ReturnType<typeof createCodeIntelligence>["checkLanded"]>>) =>
  files?.map(({ path, diagnostics }) => [path, diagnostics.state === "errors" ? diagnostics.errors.map(one => `${one.line} ${one.text}`) : diagnostics.state]);

test("what one file lacked while it was written is no error once the other one is there, and what is left is told against the file before the round", async t => {
  const { intelligence, write, had } = folder(t);
  had("src/a.go", "BAD old\n");
  assert.equal((await write("src/a.go", "BAD old\nNEEDS b\n")).state, "errors", "b is not there yet");
  assert.equal((await write("src/b.go", "HAS b\nBAD new\n")).state, "errors");
  assert.deepEqual(found(await intelligence.checkLanded()), [["src/a.go", "clean"], ["src/b.go", ["2 bad line"]]]);
  // By its second write a file has the error of the first: it is still one of this round's.
  assert.equal((await write("src/b.go", "HAS b\nBAD new\nmore\n")).state, "clean");
  assert.deepEqual(found(await intelligence.checkLanded()), [["src/a.go", "clean"], ["src/b.go", ["2 bad line"]]]);
});

test("an error one change brings to another file is the round's own, in whichever order the two were written; what was wrong before is not", async t => {
  const greet = (extra: string) => `export function greet(name: string${extra}): string { return name; }\n`;
  const calls = (...args: readonly string[]) => `import { greet } from "./b";\nconst old: number = "was wrong";\n${args.map(one => `greet(${one});`).join("\n")}\nexport { old };\n`;
  for (const order of [["b", "a"], ["a", "b"]] as const) {
    const { intelligence, write, had } = folder(t, {}, TYPESCRIPT);
    had("src/b.ts", greet("")); had("src/a.ts", calls('"x"', '"y"', '"z"'));
    const change = { b: () => write("src/b.ts", greet(", loud: boolean")), a: () => write("src/a.ts", calls('"x", true', '"y", true', '"z"')) };
    for (const one of order) await change[one]();
    const files = new Map(found(await intelligence.checkLanded())?.map(([name, what]) => [name, what]));
    assert.deepEqual([files.get("src/b.ts"), files.get("src/a.ts")], ["clean", ["5 Expected 2 arguments, but got 1."]], order.join());
    await write("src/a.ts", calls('"x", true', '"y", true', '"z", false'));
    assert.deepEqual(found(await intelligence.checkLanded())?.map(([, what]) => what), ["clean", "clean"]);
  }
});

test("many files are asked about one at a time: a server that answers slowly is not cut off, and neither the next write nor a lookup waits for all of them", { timeout: 60_000 }, async t => {
  const { root, intelligence, write, asked } = folder(t, { FAKE_LSP_PULL: "1", FAKE_LSP_SLOW: "100" });
  // The first one written is the last one asked about, past the time one answer may take.
  for (let at = 0; at < 45; at++) await write(`src/f${at}.go`, at ? "fine\n" : "BAD first\n");
  const all = found(await intelligence.checkLanded())!;
  assert.deepEqual([all.length, all[0]], [45, ["src/f0.go", ["1 bad line"]]]);
  /** What the server had been asked of the look by the time the other answer came. */
  const meanwhile = async (work: () => Promise<unknown>) => { const from = asked("textDocument/diagnostic"); await work(); return asked("textDocument/diagnostic") - from; };
  let look = intelligence.checkLanded();
  writeFileSync(join(root, "src/other.go"), "fine\n");
  assert.ok(await meanwhile(() => intelligence.symbolIndex({ args: { path: "src/other.go" } } as never)) < 10);
  assert.equal(found(await look)?.length, 45, "the look began again after the lookup");
  look = intelligence.checkLanded();
  assert.ok(await meanwhile(async () => assert.equal((await write("src/next.go", "BAD next\n")).state, "errors")) < 10);
  assert.equal(await look, undefined);
});

test("a lookup goes by the files as they are, also while a look shows the server what they were", { timeout: 60_000 }, async t => {
  const { root, intelligence, write, had } = folder(t, { TS_LSP_SLOW: "300" }, TYPESCRIPT);
  had("src/b.ts", "export const greet = 1;\n"); had("src/a.ts", "export const a = 1;\n");
  writeFileSync(join(root, "src/c.ts"), "import { greet } from \"./b\";\nexport const c = greet;\n");
  await write("src/b.ts", "// one\n// two\n// three\nexport const greet = 1;\n"); await write("src/a.ts", "export const a = 2;\n");
  const where = async () => /definition: ([^"\s]+)/.exec(await intelligence.symbolIndex({ args: { path: "src/c.ts", symbol: "greet" } } as never))?.[1];
  assert.equal(await where(), "src/b.ts:4:14");
  const look = intelligence.checkLanded();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(await where(), "src/b.ts:4:14");
  assert.deepEqual(found(await look)?.map(([, what]) => what), ["clean", "clean"]);
});

test("a look goes by what a command has changed since a lookup, and by a written file that is gone", { timeout: 60_000 }, async t => {
  const { root, intelligence, write, had } = folder(t, {}, TYPESCRIPT), call = (args: string) => `import { greet } from "./b";\ngreet(${args});\n`;
  had("src/b.ts", "export const greet = (name: string) => name;\n"); had("src/a.ts", call('"x"'));
  await intelligence.symbolIndex({ args: { path: "src/b.ts", symbol: "greet" } } as never);
  writeFileSync(join(root, "src/b.ts"), "export const greet = (name: string, loud: boolean) => [name, loud];\n");
  await write("src/a.ts", call('"x", true'));
  assert.deepEqual(found(await intelligence.checkLanded()), [["src/a.ts", "clean"]], "not by what the lookup was shown");
  const moved = folder(t, {}, TYPESCRIPT);
  moved.had("src/b.ts", "export const greet = (name: string) => name;\n"); moved.had("src/a.ts", call('"x"'));
  await moved.write("src/b.ts", "export const greet = (name: string) => name + 1;\n");
  renameSync(join(moved.root, "src/b.ts"), join(moved.root, "src/k.ts"));
  await moved.write("src/a.ts", call('"y"'));
  assert.deepEqual(found(await moved.intelligence.checkLanded()), [["src/a.ts", ["1 Cannot find module './b' or its corresponding type declarations."]]]);
});

test("a file the server takes too long over keeps nothing of the others from being told, now or the next time", { timeout: 90_000 }, async t => {
  const { intelligence, write, had } = folder(t, { FAKE_LSP_PULL: "1" });
  had("src/light.go", "fine\n"); had("src/heavy.go", "SLOW 4600\n");
  await write("src/light.go", "fine\nBAD light\n"); await write("src/new.go", "BAD new\n"); await write("src/heavy.go", "SLOW 4600\nmore\n");
  const told = [["src/light.go", ["2 bad line"]], ["src/new.go", ["1 bad line"]], ["src/heavy.go", "unchecked"]];
  assert.deepEqual(found(await intelligence.checkLanded()), told);
  assert.deepEqual(found(await intelligence.checkLanded()), told);
});

test("files past what a server may hold open count as not looked at; a look starts no server, and goes by the one the next write started", { timeout: 60_000 }, async t => {
  const { intelligence, write } = folder(t, { FAKE_LSP_PULL: "1" });
  for (let at = 0; at < 65; at++) await write(`src/f${at}.go`, at ? "fine\n" : "BAD first\n");
  assert.deepEqual(found(await intelligence.checkLanded())![0], ["src/f0.go", "unchecked"], "not one that nothing was found in");
  // Written again it is among the newest, and still told against what was there before the round.
  await write("src/f0.go", "BAD first\nmore\n");
  assert.deepEqual(found(await intelligence.checkLanded())!.at(-1), ["src/f0.go", ["1 bad line"]]);
  const gone = folder(t, { FAKE_LSP_PULL: "1", FAKE_LSP_EXIT: "DIE" });
  await gone.write("src/a.go", "BAD a\n");
  // It dies of a write that is never made.
  await gone.intelligence.checkWrite({ path: "src/b.go", before: undefined, after: "DIE\n" });
  assert.deepEqual([found(await gone.intelligence.checkLanded()), gone.asked("initialize")], [[["src/a.go", "unchecked"]], 1]);
  await gone.write("src/c.go", "fine\n");
  assert.deepEqual([found(await gone.intelligence.checkLanded()), gone.asked("initialize")], [[["src/a.go", ["1 bad line"]], ["src/c.go", "clean"]], 2]);
});

test("a file taken away, or made a link that leads out of the folder, is not looked at; the next write ends a look and waits for none", async t => {
  const { root, intelligence, write } = folder(t), outside = mkdtempSync(join(tmpdir(), "molis-landed-outside-"));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  for (const name of ["gone", "link", "kept"]) await write(`src/${name}.go`, "fine\n");
  writeFileSync(join(outside, "secret.go"), "BAD secret\n");
  unlinkSync(join(root, "src/gone.go")); unlinkSync(join(root, "src/link.go")); symlinkSync(join(outside, "secret.go"), join(root, "src/link.go"));
  assert.deepEqual(found(await intelligence.checkLanded()), [["src/kept.go", "clean"]]);
  const look = intelligence.checkLanded();
  assert.equal((await write("src/next.go", "BAD next\n")).state, "errors");
  assert.equal(await look, undefined, "it says nothing of a folder that has changed");
  assert.deepEqual(found(await intelligence.checkLanded()), [["src/kept.go", "clean"], ["src/next.go", ["1 bad line"]]]);
});

type Landed = NonNullable<Awaited<ReturnType<ReturnType<typeof createCodeIntelligence>["checkLanded"]>>>[number];
/** One file as a look finds it: clean, or with these errors. */
const at = (path: string, ...lines: readonly (readonly [line: number, text: string])[]): Landed => ({ path, diagnostics: lines.length ? { state: "errors", source: "gopls", more: 0, errors: lines.map(([line, text]) => ({ line, text, code: "E1" })) } : { state: "clean", source: "gopls" }, standing: new Map(lines.map(([, text]) => [text, 1])) });
/** Nothing was left by the work before. */
const alone = { left: async () => ({ all: new Map(), piece: new Map(), told: [] }), keep: async () => {} };
test("a look says something only once there is an error, then also that it is gone; each error is told once, wherever it has moved to", async () => {
  const errors = (...lines: Parameters<typeof at> extends [string, ...infer Lines] ? Lines : never) => [at("src/a.go", ...lines)];
  const clean = [at("src/a.go")], silent: Landed[] = [{ ...at("src/a.go"), diagnostics: { state: "unchecked", cause: "silent", reason: "" } }];
  const runs: AgentCheckRun[] = [], told: string[][] = [];
  let next: Landed[] = clean;
  const kept: unknown[] = [], look = createLandedLook({ ...alone, keep: async now => { kept.push([Object.values(now.standing).flatMap(one => one.tally.map(([mark]) => mark)), now.told.length]); }, lookOf: () => async () => next, record: async run => { runs.push(run); }, tell: async facts => { told.push(facts.errors.map(one => `${one.line} ${one.text}`)); } }, "s");
  const land = async (what: Landed[]) => { next = what; look.landed("call"); look.look(); return look.settled(); };
  assert.equal(await land(clean), false);
  assert.equal(await land(silent), false);
  assert.deepEqual([runs, told], [[], []], "nothing was wrong so far, and a server that says nothing is no news");
  assert.equal(await land(errors([3, "x is missing"])), true);
  assert.equal(await land(errors([9, "x is missing"])), false, "the same one, further down");
  assert.equal(await land(errors([9, "x is missing"], [1, "y is missing"])), true);
  await land(silent); await land(clean);
  assert.deepEqual(told, [["3 x is missing"], ["1 y is missing"]]);
  assert.deepEqual(runs.map(({ state, reason, output }) => [state, reason ?? output]), [["failed", "src/a.go:3 x is missing (E1)"], ["failed", "src/a.go:9 x is missing (E1)"], ["failed", "src/a.go:9 x is missing (E1)\nsrc/a.go:1 y is missing (E1)"], ["not-run", "timed-out"], ["passed", undefined]]);
  assert.ok(runs.every(run => run.origin === "platform" && run.call_id === "call" && run.endings?.join() === ".go"));
  const x = ["x is missing"], both = [...x, "y is missing"];
  assert.deepEqual(kept, [[x, 0], [x, 1], [x, 1], [both, 1], [both, 2], [both, 2], [[], 2]], "what stands is kept for the round that goes on from here, as long as nobody could say that it is gone; what was told, only once it was");
});

test("an error the work before this round left standing is still its own, and one that was there before any of it is not", async t => {
  const { intelligence, write, had } = folder(t);
  had("src/a.go", "BAD old\nBAD new\n");
  await write("src/a.go", "BAD old\nBAD new\nmore\n");
  const first = await intelligence.checkLanded();
  assert.deepEqual([found(first), first![0]!.standing.size], [[["src/a.go", "clean"]], 0]);
  const other = folder(t);
  await other.write("src/a.go", "BAD one\n");
  const [mark] = [...(await other.intelligence.checkLanded())![0]!.standing.keys()];
  assert.deepEqual(found(await intelligence.checkLanded(new Map([["src/a.go", new Map([[mark!, 1]])]]))), [["src/a.go", ["2 bad line"]]], "one of the two");
});

test("a look that a write cut short is made before the round may end, and one of an ended round says nothing", async () => {
  const told: unknown[] = [], waits = Promise.withResolvers<undefined>();
  let looks = 0;
  const error = [at("a.go", [1, "x"])];
  const look = createLandedLook({ ...alone, lookOf: () => async () => ++looks === 1 ? undefined : looks === 2 ? error : waits.promise.then(() => error), record: async () => {}, tell: async facts => { told.push(facts); } }, "s");
  look.landed("call"); look.look();
  assert.equal(await look.settled(), true);
  assert.deepEqual([looks, told.length], [2, 1]);
  look.landed("call"); look.look(); look.close(); waits.resolve(undefined);
  await look.settled();
  assert.equal(told.length, 1);
});

test("an error is told once though another look ends while it is being told, and is the next round's to tell where this one ended before it was", async () => {
  const told: unknown[] = [], kept: (readonly string[])[] = [], sending = Promise.withResolvers<void>(), sent = Promise.withResolvers<void>();
  const look = createLandedLook({ ...alone, keep: async now => { kept.push(now.told); }, lookOf: () => async () => [at("a.go", [1, "x"])], record: async () => {}, tell: async facts => { told.push(facts); sending.resolve(); await sent.promise; } }, "s");
  look.landed("one"); look.look(); await sending.promise;
  look.landed("two"); look.look(); await look.settled();
  assert.deepEqual([told.length, kept.map(one => one.length)], [1, [0, 0]], "nobody has it yet");
  sent.resolve(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([told.length, kept.at(-1)?.length], [1, 1]);
});

test("what a reply changed while the one before was being looked at is looked at too, once nothing of it changes files any more", async () => {
  const first = Promise.withResolvers<[]>(), runs: AgentCheckRun[] = [];
  let looks = 0;
  const error = [at("a.go", [1, "x"])];
  const look = createLandedLook({ ...alone, lookOf: () => async () => ++looks === 1 ? first.promise : error, record: async run => { runs.push(run); }, tell: async () => {} }, "s");
  look.landed("one"); look.look();
  look.landed("two");
  first.resolve([]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(looks, 1, "the person's checks of the second still run");
  look.look();
  await look.settled();
  assert.deepEqual([looks, runs.map(run => run.call_id)], [2, ["two"]]);
});

/** The rounds of a conversation, each with a server of its own over the same files, as the Host has them: what one left is on its record for the next. */
function conversation(t: TestContext, entries: readonly object[] = SERVERS) {
  process.env.FAKE_LSP_PULL = "1";
  t.after(() => { delete process.env.FAKE_LSP_PULL; });
  const root = mkdtempSync(join(tmpdir(), "molis-piece-")), record: NonNullable<Parameters<typeof leftStanding>[0][number]>[] = [];
  mkdirSync(join(root, "src"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  /** `goes_on`: the platform went on by itself. `meanwhile`: what a command did before the look. `looks`: how many replies it has. */
  return async (files: Record<string, string>, { goes_on = false, meanwhile = (_root: string) => {}, looks = 1 } = {}) => {
    const intelligence = createCodeIntelligence({ protectedPath: isProtectedWorkspacePath, say: symbolReplies(), findProgram: name => name, servers: languageServersFrom({ servers: entries }), rootPath: root });
    const run_id = `r${record.length}`, runs: AgentCheckRun[] = [], told: string[] = [], round: { -readonly [Key in keyof typeof record[number]]: typeof record[number][Key] } = { run_id, ...(goes_on ? { by_itself: true } : {}), frozen: { directory: { canonical_path: root } } };
    record.push(round);
    const look = createLandedLook({ lookOf: () => intelligence.checkLanded, left: async () => leftStanding(JSON.parse(JSON.stringify(record)), run_id, root), keep: async now => { round.looked_at = now; }, record: async run => { runs.push(run); }, tell: async facts => { told.push(...facts.errors.map(one => `${one.path} ${one.text}`)); } }, "s");
    for (const [path, text] of Object.entries(files)) {
      await intelligence.checkWrite({ path, before: existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined, after: text });
      writeFileSync(join(root, path), text);
    }
    meanwhile(root);
    let held = false;
    for (let reply = 0; reply < looks; reply++) { look.landed("call"); look.look(); held = await look.settled() || held; }
    const last = runs.at(-1);
    await intelligence.close();
    return { told, held, said: last && [last.state, last.errors?.count ?? 0, last.errors?.first.path] };
  };
}
const bad = (from: number, to: number) => Array.from({ length: to - from }, (_, n) => `BAD ${from + n}\n`).join("");

test("what a piece of work left in one file is still said after a look at another, and told to the model once; mended through that other one, it is gone", { timeout: 240_000 }, async t => {
  const round = conversation(t);
  assert.deepEqual(await round({ "src/a.go": "NEEDS b\n" }), { told: ["src/a.go b is nowhere"], held: true, said: ["failed", 1, "src/a.go"] });
  assert.deepEqual(await round({ "src/c.go": "fine\n" }, { goes_on: true }), { told: [], held: false, said: ["failed", 1, "src/a.go"] });
  assert.deepEqual(await round({ "src/c.go": "BAD\n" }, { goes_on: true }), { told: ["src/c.go bad line"], held: true, said: ["failed", 2, "src/a.go"] });
  assert.deepEqual(await round({ "src/b.go": "HAS b\n", "src/c.go": "fine\n" }, { goes_on: true }), { told: [], held: false, said: ["passed", 0, undefined] });
  // A round of the person's is asked about what it wrote, and hears again of what it left there.
  await round({ "src/d.go": "BAD\n" });
  assert.equal((await round({ "src/c.go": "fine still\n" })).said, undefined);
  assert.deepEqual(await round({ "src/d.go": "BAD\nmore\n" }), { told: ["src/d.go bad line"], held: true, said: ["failed", 1, "src/d.go"] });
  assert.deepEqual(await round({ "src/c.go": "fine too\n" }, { goes_on: true, meanwhile: root => rmSync(join(root, "src/d.go")) }), { told: [], held: false, said: ["passed", 0, undefined] }, "a file that is gone has nothing wrong with it");
});

test("a file whose server does not run in a later round of the piece is as it was left", { timeout: 90_000 }, async t => {
  const round = conversation(t, [...SERVERS, { extensions: [".rs"], command: process.execPath, args: [fake, "rust"], languageId: "rust" }]);
  await round({ "src/a.go": "BAD\n" });
  assert.deepEqual(await round({ "src/b.rs": "fine\n" }, { goes_on: true }), { told: [], held: false, said: ["failed", 1, "src/a.go"] });
});

test("a file that is there and cannot be looked at is as it was left; one that is written by another way to it keeps what was left in it", { timeout: 240_000 }, async t => {
  const left = { told: [], held: false, said: ["failed", 1, "src/a.go"] };
  const hidden = conversation(t);
  await hidden({ "src/a.go": "BAD\n" });
  assert.deepEqual(await hidden({ "src/c.go": "fine\n" }, { goes_on: true, meanwhile: root => writeFileSync(join(root, "src/a.go"), `BAD\n${"x".repeat(2_000_001)}`) }), left);
  if (process.getuid?.()) assert.deepEqual(await hidden({ "src/c.go": "fine too\n" }, { goes_on: true, meanwhile: root => { writeFileSync(join(root, "src/a.go"), "BAD\n"); chmodSync(join(root, "src/a.go"), 0); } }), left);
  const linked = conversation(t);
  await linked({ "src/a.go": "BAD\n" }, { meanwhile: root => symlinkSync(join(root, "src"), join(root, "also")) });
  assert.deepEqual((await linked({ "also/a.go": "BAD\nmore\n" }, { goes_on: true, looks: 2 })).said, ["failed", 1, "also/a.go"], "at every look of the round");
});

test("more errors than are told of are all still the work's own in the next round: mended but for a few, those are left", { timeout: 240_000 }, async t => {
  const round = conversation(t), one = (n: number) => bad(0, n);
  assert.deepEqual((await round({ "src/a.go": one(25) })).said, ["failed", 25, "src/a.go"]);
  assert.deepEqual((await round({ "src/a.go": one(5) })).said, ["failed", 5, "src/a.go"]);
  const many = Object.fromEntries(Array.from({ length: 9 }, (_, n) => [`src/f${n}.go`, one(20)]));
  assert.equal((await round(many)).said?.[1], 180);
  assert.equal((await round({ "src/f8.go": `${one(20)}more\n` })).said?.[1], 20, "past what one check may say, too");
  await round(many);
  const { told: [first], said } = await round({ "src/new.go": "NEEDS b\n" }, { goes_on: true });
  assert.deepEqual([first, said], ["src/new.go b is nowhere", ["failed", 181, "src/f0.go"]], "what is new is told, however many older ones there are");
});

/** A round of Coding on the real Host, its model a script. `looked`: it answers once the record has this many results of the look, which goes on beside it. */
async function round(t: TestContext, script: (string | { name: string; input: object; looked?: number })[], files: Record<string, string> = {}, before?: (f: Awaited<ReturnType<typeof codingProductHost>>) => Promise<void>) {
  let seen: () => Promise<number> = async () => 0;
  const f = await codingProductHost(t, async request => {
    const aside = asideReply(JSON.stringify(request));
    if (aside) return cogniaModelResponse(aside);
    const step = script.shift() ?? "Nothing left.";
    if (typeof step === "string") return cogniaModelResponse(step);
    for (const end = Date.now() + 20_000; await seen() < (step.looked ?? 0); await new Promise(resolve => setTimeout(resolve, 20))) assert.ok(Date.now() < end, "the look came to a result");
    return cogniaScriptedResponse({ name: step.name, input: step.input });
  }, { memoryExtractAside: true, languageServers: SERVERS });
  for (const [path, text] of Object.entries(files)) await writeFile(join(f.directory, path), text);
  await before?.(f);
  const project = f.project.project_id, api = `/api/plugins/${CODING_PLUGIN_ID}`;
  const { body: { session } } = await f.call<{ session: { session_id: string } }>(project, `${api}/sessions`, {});
  const ask = async (task: string) => {
    const started = await f.call<{ run: { ref: AgentRunRef } }>(project, `${api}/sessions/${session.session_id}/runs`, { task, intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const adapter = ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue");
    seen = async () => (await adapter.read(started.body.run.ref)).checks?.runs.length ?? 0;
    const view = await f.ended(started.body.run.ref);
    assert.equal(view.phase, "completed", view.stop_reason);
    return view;
  };
  return { view: await ask("Write them."), script, heard: f.requests.map(request => JSON.stringify(request.messages)), /** Another round of the same conversation. */ ask };
}
const write = (path: string, text: string) => ({ name: "write", input: { path, text } });
const looked = (view: AgentRunView) => (view.checks?.runs ?? []).map(({ origin, state, files }) => [origin, state, files]);
const times = (text: string, what: string) => text.split(what).length - 1;
const NOTE = "the language server of this folder has looked again";

test("the model goes on while what it wrote is looked at, hears of the error once, and the record says when it is gone", { timeout: 90_000 }, async t => {
  const { view, script, heard } = await round(t, [write("a.go", "BAD one\n"), { name: "read", input: { path: "a.go" }, looked: 1 }, write("a.go", "good\n"), "Fixed.", "Fixed. Nothing was run on it."]);
  assert.equal(script.length, 0);
  assert.ok(!heard[1]!.includes(NOTE), "the next step waited for nothing");
  const note = heard.findIndex(one => one.includes(NOTE));
  assert.ok(note > 0 && /bad line/.test(heard[note]!) && times(heard.at(-1)!, NOTE) === 1, JSON.stringify(heard.map(one => times(one, NOTE))));
  assert.deepEqual(looked(view), [["platform", "failed", ["a.go"]], ["platform", "passed", ["a.go"]]]);
  // That its types hold is no check of the person's and no command: the round still hears that nothing has looked at what the change does.
  assert.deepEqual(view.turns.flatMap(turn => turn.reminder?.kind === "unsettled" ? turn.reminder.items : []), [{ what: "unchecked", files: 1 }]);
});

test("a round that is done right after a change does not end before it has heard of the error, and what was wrong before it is left alone", { timeout: 90_000 }, async t => {
  const { view, script, heard } = await round(t, [{ name: "read", input: { path: "old.go" } }, write("old.go", "BAD old\nmore\n"), write("new.go", "BAD new\n"), "Done.", "It is a word of the format, and no error."], { "old.go": "BAD old\n" });
  assert.equal(script.length, 0);
  assert.ok(!heard[3]!.includes(NOTE) && times(heard[4]!, NOTE) === 1, JSON.stringify(heard.map(one => times(one, NOTE))));
  const said = heard[4]!.slice(heard[4]!.indexOf(NOTE));
  assert.ok(said.includes("new.go") && !said.slice(0, said.indexOf("You are about to end")).includes("old.go"), said);
  assert.deepEqual(looked(view), [["platform", "failed", ["old.go", "new.go"]]]);
  assert.equal(view.turns.filter(turn => turn.kind === "assistant").at(-1)?.text, "It is a word of the format, and no error.");
});

test("a check of the person's that mends what was written is waited for: nothing is told of an error that is gone", { timeout: 90_000, skip: LIMIT.skip }, async t => {
  const { view, script, heard } = await round(t, [write("a.go", "BAD one\n"), { name: "read", input: { path: "a.go" } }, "Done."], {}, async f => {
    await f.web.post(`/projects/${f.project.project_id}/api/agent/checks`, { save: { display_name: "Mend", when: "after-changes", pace: "file", command: "sed -i.bak s/BAD/fine/ {file} && rm {file}.bak" }, shared: false });
  });
  assert.equal(script.length, 0);
  assert.deepEqual(looked(view), [["own", "passed", ["a.go"]]]);
  assert.ok(heard.every(one => !one.includes(NOTE)));
});

test("an error a round left is its work's own in the next one too, which hears of it again while it stands", { timeout: 240_000 }, async t => {
  const { view, script, ask } = await round(t, [{ name: "read", input: { path: "a.go" } }, write("a.go", "BAD old\nBAD one\n"), "Left.", "Left as it is."], { "a.go": "BAD old\n" });
  assert.deepEqual(view.checks?.runs.at(-1)?.errors?.count, 1);
  script.push({ name: "read", input: { path: "a.go" } }, write("a.go", "BAD old\nBAD one\nmore\n"), "Done.", "It still stands.");
  const next = await ask("Put it right.");
  assert.deepEqual([looked(next), next.checks?.runs.at(-1)?.errors?.count], [[["platform", "failed", ["a.go"]]], 1], "and the one from before any of it is not");
  script.push({ name: "read", input: { path: "a.go" } }, write("a.go", "BAD old\n"), "Done.", "Nothing to run.");
  assert.deepEqual(looked(await ask("Put it right.")), [["platform", "passed", ["a.go"]]], "it is said that it is gone");
});
