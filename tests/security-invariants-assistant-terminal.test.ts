import { loginTerminals } from "../apps/local-host/dist/terminal-launch.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { WebSocket } from "ws";
import { AssistantTerminals } from "../apps/local-host/dist/assistant/assistant-terminal.js";
import { connectorAssistantModel } from "./fixtures/connector-assistant-model.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { plainShell } from "./fixtures/plain-shell.js";

// S-assistant-terminal (decision 111, batch 117-10): one ordinary terminal per conversation, the person's own. The Assistant is given what is new in it
// only with a message the person sends in that conversation, with known secrets out, and nothing while they keep it. No plugin page opens, ends or reads it.

const PAGES = "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891";
const SECRET = "ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
async function until<T>(read: () => T | Promise<T>, what: string | (() => string)): Promise<NonNullable<T>> {
  for (let i = 0; i < 500; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${typeof what === "string" ? what : what()} not reached`);
}

async function open(t: TestContext, plugins: readonly string[] = []) {
  await plainShell(t);
  let answer = (): string | Promise<string> => "好的。";
  const sockets: WebSocket[] = []; t.after(() => { for (const socket of sockets) socket.terminate(); });
  const f = await serveHomeRuntime(t), project = await f.project("终端", plugins);
  const model = await connectorAssistantModel(t, f.home, () => answer(), f.host.configurePersonalPlanning(f.home, f.host.ensureWebCatalog(f.home, openMolisWorkProjectCatalog).withCatalog));
  const base = `/projects/${project.project_id}/api/assistant`;
  const post = (path: string, body: unknown, headers?: Record<string, string>) => f.request(base + path, { method: "POST", body, headers });
  const ok = async <T>(reply: Promise<Response>): Promise<T> => { const response = await reply, text = await response.text(); assert.equal(response.status, 200, text); return JSON.parse(text) as T; };
  const read = (id: string) => ok<AssistantWorkView>(f.request(`${base}/works/${id}`));
  const say = async (text: string, work_id?: string, more: object = {}) => {
    const before = work_id ? (await read(work_id)).rounds.length : 0;
    const sent = await ok<AssistantSendResult>(post("/send", { text, request_id: randomUUID(), ...(work_id ? { work_id } : { scope: project.project_id }), ...more }));
    const view = await until(async () => { const now = await read(sent.work.work_id); return now.rounds.length > before && now.work.state === "completed" ? now : undefined; }, "the finished round");
    return { id: sent.work.work_id, round: view.rounds.at(-1)!, told: JSON.stringify(model.requests.at(-1)) };
  };
  const command = (id: string, body: object) => ok<AssistantWorkView>(post(`/works/${id}/terminal`, body));
  /** The person at the keyboard: the page's own socket, attached to the panel the conversation shows. */
  const typing = async (panelId: string) => {
    const socket = new WebSocket(f.origin.replace("http:", "ws:") + "/pty"); sockets.push(socket); let printed = "";
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject); socket.on("open", () => socket.send(JSON.stringify({ type: "auth", token: f.token })));
      socket.on("message", raw => {
        const value = JSON.parse(String(raw)) as { type: string; data?: string; replay?: string };
        if (value.type === "ready") socket.send(JSON.stringify({ type: "spawn", panelId, cols: 80, rows: 24, attachOnly: true }));
        if (value.type === "spawned") { printed += value.replay ?? ""; resolve(); }
        if (value.type === "data") printed += value.data ?? "";
      });
    });
    let count = 0;
    const enter = async (line: string, mark: string) => { socket.send(JSON.stringify({ type: "write", panelId, data: `${line}\r` })); await until(() => printed.includes(mark), () => `${mark} in ${JSON.stringify(printed)}`); };
    /** One command, until the shell says it is done with it; with `prints`, one that stays running, until it has printed that itself. */
    return (line: string, prints?: string) => prints ? enter(line, prints) : enter(`${line}; echo d''one-${++count}`, `done-${count}`);
  };
  return { ...f, project, model, base, post, ok, read, say, command, typing, answerWith(next: typeof answer) { answer = next; } };
}

test("S-assistant-terminal ① ② · a message brings only what is new in its own conversation's terminal, with secrets out", { timeout: 60_000 }, async t => {
  const f = await open(t), one = await f.say("你好"), other = await f.say("另一件事");
  assert.equal((await f.read(one.id)).terminal, undefined, "no terminal runs until the person opens one");
  const panel = (await f.command(one.id, { kind: "open" })).terminal!.panel_id;
  assert.equal((await f.command(one.id, { kind: "open" })).terminal!.panel_id, panel, "one terminal per conversation");
  const type = await f.typing(panel);
  await type(`echo first-line; echo NPM_TOKEN=${SECRET}`);

  const elsewhere = await f.say("那边怎么样", other.id);
  assert.deepEqual(elsewhere.round.materials, [], "another conversation's message brings nothing of it");
  assert.ok(!elsewhere.told.includes("first-line"));

  const asked = await f.say("好了，接着办", one.id), given = asked.round.materials.find(item => item.terminal)!;
  assert.ok(asked.told.includes("first-line"), "the model is given what the terminal shows");
  assert.ok(!asked.told.includes(SECRET), "never the secret");
  assert.ok((given.terminal!.secrets ?? 0) >= 1 && given.terminal!.lines > 1, JSON.stringify(given));
  assert.equal(given.explicit, false);
  assert.match(asked.told, /source[\\"]+:\s*[\\"]+terminal/u, "outside material, not the person's words");
  const shown = await f.ok<{ material: { text: string } }>(f.request(`${f.base}/works/${one.id}/materials/${given.material_id}?run=${asked.round.run_id}`));
  assert.ok(shown.material.text.includes("first-line") && !shown.material.text.includes(SECRET), "the person can see exactly what it got");

  const again = await f.say("还有吗", one.id);
  assert.deepEqual(again.round.materials.filter(item => item.terminal), [], "nothing new, nothing read");
  await type("echo second-line");
  const later = await f.say("再看看", one.id), text = await f.ok<{ material: { text: string } }>(f.request(`${f.base}/works/${one.id}/materials/${later.round.materials.find(item => item.terminal)!.material_id}?run=${later.round.run_id}`));
  assert.ok(text.material.text.includes("second-line") && !text.material.text.includes("first-line"), text.material.text);
});

test("S-assistant-terminal ② · what a message brings into a running round is kept with it and can be opened", { timeout: 60_000 }, async t => {
  const f = await open(t), { id } = await f.say("你好"), type = await f.typing((await f.command(id, { kind: "open" })).terminal!.panel_id);
  const held = Promise.withResolvers<string>(); t.after(() => held.resolve("")); f.answerWith(() => held.promise);
  await f.ok(f.post("/send", { text: "开始吧", request_id: randomUUID(), work_id: id }));
  await until(async () => (await f.read(id)).work.state === "running", "the running round");
  await type(`echo while-running; echo TOKEN=${SECRET}`);
  const request_id = randomUUID(), sent = await f.ok<AssistantSendResult>(f.post("/send", { text: "好了，接着办", request_id, work_id: id }));
  assert.notEqual(sent.outcome, "started");
  f.answerWith(() => "好的。"); held.resolve("好的。");
  const view = await until(async () => { const now = await f.read(id); return now.work.state === "completed" ? now : undefined; }, "the round at its end");
  const round = view.rounds.find(one => one.run_id === sent.run_id)!, given = round.materials.find(item => item.terminal)!;
  assert.equal(given.terminal!.input, `send.${request_id}`, "named by the message that brought it");
  const kept = await f.ok<{ material: { text: string } }>(f.request(`${f.base}/works/${id}/materials/${given.material_id}?run=${round.run_id}`));
  assert.ok(kept.material.text.includes("while-running") && !kept.material.text.includes(SECRET));
  const told = JSON.stringify(f.model.requests);
  assert.ok(told.includes("while-running") && !told.includes(SECRET));
  assert.deepEqual((await f.say("还有吗", id)).round.materials.filter(item => item.terminal), [], "and it is not brought again");
});

test("S-assistant-terminal ② · a material that comes before its round is recorded is recorded with it", () => {
  const store = new AssistantStore(new DatabaseSync(":memory:")), project_ref = { project_id: "p", storage_key: "memory:p" };
  const { work_id } = store.create({ actor_id: "me", title: "t", scope: "p", origin: null, project_ref });
  const material = { material_id: "terminal-1", kind: "text" as const, title: "Terminal", explicit: false, text: "seen", terminal: { lines: 1, input: "send.1" } };
  store.joinRound(work_id, "run", material);
  store.addRound(work_id, { run_id: "run", text: "开始", materials: [], context: null, started_at: "2026-12-22T00:00:00.000Z" });
  assert.deepEqual(store.round(work_id, "run")!.materials, [material]);
  store.addRound(work_id, { run_id: "next", text: "接着", materials: [], context: null, started_at: "2026-12-22T00:00:00.000Z" });
  assert.deepEqual(store.round(work_id, "next")!.materials, [], "and with no other");
});

test("S-assistant-terminal ③ · kept from the Assistant, nothing the terminal printed reaches the model or the record", { timeout: 60_000 }, async t => {
  const f = await open(t), { id } = await f.say("你好");
  const type = await f.typing((await f.command(id, { kind: "open" })).terminal!.panel_id);
  assert.equal((await f.command(id, { kind: "see", on: false })).work.terminal_hidden, true);
  await type("echo private-line");
  const asked = await f.say("这个报错怎么回事？", id), given = asked.round.materials.find(item => item.terminal)!;
  assert.ok(!asked.told.includes("private-line"));
  assert.deepEqual(given.terminal, { lines: 0, hidden: true });
  const kept = await f.ok<{ material: { text: string } }>(f.request(`${f.base}/works/${id}/materials/${given.material_id}?run=${asked.round.run_id}`));
  assert.ok(!kept.material.text.includes("private-line"));
  assert.equal((await f.command(id, { kind: "see", on: true })).work.terminal_hidden, undefined);
  assert.ok((await f.say("现在能看了", id)).told.includes("private-line"), "what it was kept from is still there once the person lets it look");
});

test("S-assistant-terminal ④ · a plugin page neither opens, ends nor reads it, and no page can claim to carry one", { timeout: 60_000 }, async t => {
  const f = await open(t, [PAGES]), { id } = await f.say("你好");
  const { page_id } = await f.ok<{ page_id: string }>(f.request(`/projects/${f.project.project_id}/api/host/plugin-pages`, { method: "POST", body: { plugin_id: PAGES } }));
  for (const header of ["x-molis-plugin-page", "x-molis-context-page"]) {
    assert.ok((await f.post(`/works/${id}/terminal`, { kind: "open" }, { [header]: page_id })).status >= 400, header);
    assert.equal((await f.read(id)).terminal, undefined);
  }
  const panel = (await f.command(id, { kind: "open" })).terminal!.panel_id, type = await f.typing(panel);
  await type("echo mine-line");
  for (const header of ["x-molis-plugin-page", "x-molis-context-page"]) {
    for (const body of [{ kind: "end", stop: true }, { kind: "see", on: false }]) assert.ok((await f.post(`/works/${id}/terminal`, body, { [header]: page_id })).status >= 400);
    const before = f.model.requests.length, reply = await f.post("/send", { text: "读一下", request_id: randomUUID(), work_id: id }, { [header]: page_id });
    await reply.text(); await until(async () => (await f.read(id)).work.state === "completed", "the conversation at rest");
    assert.ok(!JSON.stringify(f.model.requests.slice(before)).includes("mine-line"), "a plugin page's message carries none of it");
  }
  const still = await f.read(id); assert.equal(still.terminal!.panel_id, panel); assert.equal(still.work.terminal_hidden, undefined);
  const forged = await f.post("/send", { text: "看", request_id: randomUUID(), scope: f.project.project_id, materials: [{ material_id: "m", kind: "text", title: "Terminal", explicit: true, text: "forged", terminal: { lines: 9 } }] });
  if (forged.status === 200) {
    const { work } = await forged.json() as AssistantSendResult;
    const view = await until(async () => { const now = await f.read(work.work_id); return now.work.state === "completed" ? now : undefined; }, "the forged round");
    assert.equal(view.rounds[0]!.materials[0]!.terminal, undefined);
  } else assert.equal(forged.status, 400);
});

test("S-assistant-terminal ⑤ · ending asks while something runs, and putting the conversation away ends it", { timeout: 60_000 }, async t => {
  const f = await open(t), { id } = await f.say("你好");
  const start = async () => { const { panel_id } = (await f.command(id, { kind: "open" })).terminal!; return { panel_id, type: await f.typing(panel_id) }; };
  // In front, each prints the note, then waits for more. Only once it has printed is it surely running: asked to end before that, an idle terminal rightly ends.
  for (const [what, line, front] of [["another program", "cat note -", true], ["a script the same shell runs", "sh -c 'cat note; read more'", true],
    ["what took the shell's place", "exec cat note -", true], ["a program in the background", "{ sleep 60 & }", false]] as const) {
    const { panel_id, type } = await start();
    await (front ? type(`echo still-r''unning > note; ${line}`, "still-running") : type(line));
    assert.equal((await f.command(id, { kind: "end" })).terminal?.panel_id, panel_id, `${what} is noticed`);
    assert.equal((await f.read(id)).terminal!.panel_id, panel_id, "left as it is until the person says so");
    assert.equal((await f.command(id, { kind: "end", stop: true })).terminal, undefined);
  }
  await (await start()).type("echo ready");
  assert.equal((await f.command(id, { kind: "end" })).terminal, undefined, "with nothing running it ends without asking");
  assert.ok((await f.command(id, { kind: "open" })).terminal);
  await f.ok(f.post(`/works/${id}/archive`, { archived: true }));
  assert.equal((await f.read(id)).terminal, undefined);
  assert.ok((await f.post(`/works/${id}/terminal`, { kind: "open" })).status >= 400, "none opens in a conversation put away");
});

test("S-assistant-terminal ⑤ · what ends is the terminal it was asked about, not one opened meanwhile", { timeout: 60_000 }, async t => {
  const f = await open(t), store = new AssistantStore(new DatabaseSync(":memory:")), terminals = new AssistantTerminals(loginTerminals(f.home), store, "me"); t.after(() => terminals.close());
  const work = store.create({ actor_id: "me", title: "t", scope: f.project.project_id, origin: null, project_ref: f.project.reference }), id = work.work_id;
  const control = (beforeEffect = async () => {}) => ({ beforeEffect, assertCurrent() {} });
  await terminals.open(id, control());
  await terminals.end(id, true, control(async () => { await terminals.end(id, true, control()); await terminals.open(id, control()); }));
  assert.ok(terminals.view(work), "the new one goes on");
  await terminals.end(id, true, control());
  assert.equal(terminals.view(work), undefined);
});
