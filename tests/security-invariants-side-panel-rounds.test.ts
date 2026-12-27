// S-surface-round, the rounds a plugin's session goes on with: only what the person started, or what goes on from it, gets the side panel.
import assert from "node:assert/strict";
import test from "node:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { wasSetOffByItself } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { boardWait, externalChecks, openStep, until, type OfferedTool } from "./fixtures/external-checks.js";

/** A page of the side panel, and whether each round was offered it, by the task it was started with. */
const panel = () => {
  const page: HostSurfaceDriver = { kind: "browser", project_id: null, async identity() { return "page"; }, async scope() { return "about:blank"; },
    async observe() { return new Uint8Array(); }, async perform() {}, async close() {}, masked: () => false };
  return { surfaces: { driverFor: () => page }, given: (tools: readonly OfferedTool[]) => tools.some(tool => tool.name === "surface-observe") };
};

test("S-surface-round a round that goes on by itself is given no more of the side panel than the one that waited had", { timeout: 60_000 }, async t => {
  const files = ["one.txt", "two.txt", "three.txt"], began: number[] = [], given: boolean[] = [], side = panel();
  // Each round waits for the next file, then ends.
  const f = await externalChecks(t, (turn, _messages, tools) => {
    const round = began.length - 1, asked = turn - began[round]!;
    if (asked === 0) given[round] = side.given(tools);
    if (round === 0 && asked === 0) return openStep();
    return asked === (round === 0 ? 1 : 0) && files[round] ? boardWait("molis.file-present", { path: files[round] }) : { text: "在等。" };
  }, undefined, { surfaces: side.surfaces });
  const round = (task: string) => { began.push(f.requests.length + 1); return f.start(task); };
  // As the Host has a plugin's session go on: in a job of the plugin's.
  const serve = () => f.adapter.collaboration!.serveStarts(async () => {
    Object.assign(f.authority, { sidePanel: () => true, startedBy: "job" });
    return { run: (await round("继续")).ref };
  });
  // A scheduled request handed over: the Host gives it no panel.
  await round("等第一个文件");
  const stop = serve();
  await writeFile(join(f.root, files[0]!), "1");
  await until("the round goes on by itself and waits again", async () => began.length === 2 && (await f.wait())?.state === "waiting");
  stop();
  await writeFile(join(f.root, files[1]!), "2");
  await until("the second wait is over", async () => (await f.continuation())?.state === "eligible");
  // The person starts this one, so they are there, and for what goes on from it as well.
  delete f.authority.startedBy;
  await round("现在开始");
  t.after(serve());
  await writeFile(join(f.root, files[2]!), "3");
  await until("it goes on by itself once more", () => given.length === 4);
  assert.deepEqual(given, [false, false, true, true]);
});

test("S-surface-round a round a plugin's own job starts gets no side panel, whatever the job is named", { timeout: 60_000 }, async t => {
  const side = panel(), given: boolean[] = [];
  const f = await externalChecks(t, (_turn, _messages, tools) => { given.push(side.given(tools)); return { text: "好的。" }; }, undefined, { surfaces: side.surfaces });
  f.authority.sidePanel = () => true;
  await f.start("本人开始的一轮");
  // The platform is not having this session go on: there is no wait, and nobody there.
  f.authority.startedBy = "job";
  await f.start("插件自己的后台任务开始的一轮");
  assert.deepEqual(given, [true, false]);
});

test("S-agent-undo a round a plugin's own job starts is on record as one nobody was there to have done, also when it says it goes on from the person's", { timeout: 60_000 }, async t => {
  const f = await externalChecks(t, () => ({ text: "好的。" })), { ref } = await f.start("本人开始的一轮");
  Object.assign(f.authority, { startedBy: "job", nobody_there: true });
  await f.start("插件自己的后台任务开始的一轮");
  await f.start("它说是接着本人那一轮", { continued_from: ref });
  const { rounds } = f.adapter.collaboration!.boards!.handouts.session(ref.session_id)!;
  assert.deepEqual(rounds.map(round => wasSetOffByItself(round.pieces_of_work)), [false, true, true]);
});

test("S-surface-round while the platform has one session go on, a round the plugin starts in another gets no side panel", { timeout: 60_000 }, async t => {
  const side = panel(), given = new Map<string, boolean>(); let task = "";
  const f = await externalChecks(t, (turn, _messages, tools) => {
    if (!given.has(task)) given.set(task, side.given(tools));
    return turn === 1 ? openStep() : turn === 2 ? boardWait("molis.file-present", { path: "one.txt" }) : { text: "好的。" };
  }, undefined, { surfaces: side.surfaces });
  const start = (name: string, extra: object = {}) => { task = name; return f.start(name, extra); };
  f.authority.sidePanel = () => true;
  await start("本人开始，等文件");
  const other = await f.adapter.createSession({ project_id: "p", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "i", actor_id: "user", title: "Another session" });
  f.authority.startedBy = "job";
  t.after(f.adapter.collaboration!.serveStarts(async () => {
    await start("别的对话", { session: other });
    return { run: (await start("继续")).ref };
  }));
  await writeFile(join(f.root, "one.txt"), "1");
  await until("the session goes on", () => given.size === 3);
  assert.deepEqual([...given], [["本人开始，等文件", true], ["别的对话", false], ["继续", true]]);
});
