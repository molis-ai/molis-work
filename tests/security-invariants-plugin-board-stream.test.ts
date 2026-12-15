// 91-2T A: a plugin page follows the task board of its own plugin's conversation; the Host checks the page before every frame.
import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import type { AgentConversationBoardFrame, AgentConversationBoardView, AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { followPluginBoard } from "../apps/local-host/dist/plugin-board-stream.js";

const owner = { project_id: "project-one", plugin_id: "plugin-one", install_id: "install-one", actor_id: "person-one" };
const session = { runtime_id: "prologue", session_id: "s1" };
const board = (version: number, state: AgentConversationBoardView["tasks"][number]["state"] = "running"): AgentConversationBoardView => ({
  session_id: "s1", version, tasks: [{ id: "a", generation: 1, title: "写志愿者提醒", title_from: "ai", state }],
});

function page(over: Partial<typeof owner> = {}) {
  const life = new AbortController();
  let checks = 0;
  return { life, checks: () => checks, page: { ...owner, ...over, signal: life.signal, async beforeEffect() { checks++; life.signal.throwIfAborted(); } } };
}

function fakeAdapter(first: AgentConversationBoardView, sessionOwner = owner) {
  const listeners = new Set<{ view: (view: AgentConversationBoardView) => void; failed: (error: unknown) => void }>();
  let current = first;
  const adapter = {
    readSession: async () => ({ owner: sessionOwner, runs: [] }),
    conversationBoard: {
      read: async () => current,
      observe: (_session: unknown, view: (view: AgentConversationBoardView) => void, failed: (error: unknown) => void) => {
        const entry = { view, failed };
        listeners.add(entry); view(current);
        return () => listeners.delete(entry);
      },
    },
  } as unknown as AgentRuntimeAdapter;
  return {
    adapter, listening: () => listeners.size,
    publish(next: AgentConversationBoardView) { current = next; for (const entry of listeners) entry.view(next); },
    fail() { for (const entry of listeners) entry.failed(new Error("board store unreadable")); },
  };
}

function response(write: (data: string) => boolean = () => true) {
  const output = new ServerResponse(new IncomingMessage(new Socket()));
  const frames: AgentConversationBoardFrame[] = [];
  output.write = ((data: string) => { frames.push(JSON.parse(data.slice("data: ".length))); return write(data); }) as typeof output.write;
  output.flushHeaders = () => {};
  return { output, frames };
}

test("a page follows its own conversation's board: the whole board each time it changes; every frame is checked first", async () => {
  const boards = fakeAdapter(board(3)), grant = page(), { output, frames } = response();
  const following = followPluginBoard(grant.page, boards.adapter, session, output);
  await setImmediate();
  boards.publish(board(4, "waiting"));
  await setImmediate();
  boards.publish(board(5, "done"));
  await setImmediate();
  grant.life.abort();
  await following;
  assert.deepEqual(frames.map(frame => frame.type === "view" ? frame.view.version : frame.type), [3, 4, 5]);
  assert.deepEqual(frames.at(-1), { type: "view", view: board(5, "done") });
  assert.ok(grant.checks() >= 4, "the page's grant is checked before it opens and before each frame");
  assert.equal(boards.listening(), 0, "the board is no longer followed once the page is gone");
});

test("a board of another plugin, installation, person or project is refused before anything is sent", async () => {
  for (const other of [{ plugin_id: "plugin-two" }, { install_id: "install-two" }, { actor_id: "person-two" }, { project_id: "project-two" }]) {
    const boards = fakeAdapter(board(1), { ...owner, ...other }), grant = page(), { output, frames } = response();
    await assert.rejects(followPluginBoard(grant.page, boards.adapter, session, output), (error: { code?: string }) => error.code === "actions.forbidden");
    assert.equal(frames.length, 0, "not a frame is sent");
    assert.equal(boards.listening(), 0, "the board is never followed");
  }
});

test("a withdrawn page ends the stream, and a slow page gets the newest board only", async () => {
  let drained: (() => void) | undefined;
  const boards = fakeAdapter(board(1)), grant = page();
  const { output, frames } = response(() => frames.length > 1);
  output.once = ((event: string, listener: () => void) => { if (event === "drain") drained = listener; return output; }) as typeof output.once;
  const following = followPluginBoard(grant.page, boards.adapter, session, output);
  await setImmediate();
  boards.publish(board(2));
  boards.publish(board(3));
  boards.publish(board(4));
  await setImmediate();
  grant.life.abort();
  drained?.();
  await following;
  assert.ok(!frames.some(frame => frame.type === "view" && frame.view.version === 2), "a board the page never read is not queued for it");
  assert.equal(boards.listening(), 0);
});

test("a board that cannot be read says so instead of sending an empty board", async () => {
  const boards = fakeAdapter(board(7)), grant = page(), { output, frames } = response();
  const following = followPluginBoard(grant.page, boards.adapter, session, output);
  await setImmediate();
  boards.fail();
  await setImmediate();
  boards.publish(board(8));
  await setImmediate();
  grant.life.abort();
  await following;
  assert.deepEqual(frames.map(frame => frame.type === "view" ? frame.view.version : frame.type), [7, "unreadable", 8]);
  assert.ok(!frames.some(frame => frame.type === "view" && frame.view.tasks.length === 0), "never an empty board in its place");
});

// The page's own transport guard lets it ask for its board stream: only a GET of that one path, only from a page that is open. Which
// conversation it may follow is the stream's own check above.
test("the plugin page guard admits the board stream request of an open page and nothing else on that path", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { pluginPageRequest, pluginPagesFor } = await import("@molis-ai/molis-work-app-local-host");
  const home = mkdtempSync(join(tmpdir(), "molis-work-board-stream-guard-"));
  try {
    const authority = pluginPagesFor(home), plugin = "5a2626f9-f7d8-48cb-9601-e71483954f68";
    authority.connect({ manifest: { plugin_uuid: plugin, ui: {}, actions: [], routes: [] } as never, install_id: "install-one", project_id: null, actor_id: "web-user", assertCurrent() {} });
    const opened = authority.open(plugin, null, "web-user");
    const request = (pageId: string, method: string) => ({ headers: { "x-molis-plugin-page": pageId }, method }) as unknown as IncomingMessage;
    const url = new URL("http://127.0.0.1/api/host/plugin-board-stream?runtime=prologue&session=s1");
    const admitted = request(opened.page_id, "GET");
    await authority.bind(admitted, url);
    assert.ok(pluginPageRequest(admitted), "the open page's board request is bound to that page");
    await assert.rejects(authority.bind(request(opened.page_id, "POST"), url), { code: "actions.forbidden" });
    await assert.rejects(authority.bind(request("not-an-open-page", "GET"), url), { code: "actions.forbidden" });
    await authority.finish(opened.page_id, undefined);
    await assert.rejects(authority.bind(request(opened.page_id, "GET"), url), { code: "actions.forbidden" }, "a closed page has no board stream");
  } finally { rmSync(home, { recursive: true, force: true }); }
});
