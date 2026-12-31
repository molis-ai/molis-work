// 91-2T A: a plugin page follows the task board of its own plugin's conversation; the Host checks the page before every frame.
import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import type { AgentConversationBoardFrame, AgentConversationBoardView, AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { BUILDER_PLUGIN_ID, PLUGIN_STUDIO_INSTALL_ID, studioDraftInstallId } from "@molis-ai/molis-work-plugin-studio";
import { followPluginBoard } from "../apps/local-host/dist/plugin-page-http.js";
import { SharedPageStreams } from "../apps/local-host/dist/plugin-shared-streams.js";

const owner = { project_id: "project-one", plugin_id: "plugin-one", install_id: "install-one", actor_id: "person-one" };
const session = { runtime_id: "prologue", session_id: "s1" };
const board = (version: number, state: AgentConversationBoardView["tasks"][number]["state"] = "running"): AgentConversationBoardView => ({
  session_id: "s1", version, tasks: [{ id: "a", generation: 1, title: "写志愿者提醒", title_from: "ai", state }],
});

function page(over: Partial<Omit<typeof owner, "project_id">> & { project_id?: string | null } = {}) {
  const life = new AbortController();
  let checks = 0;
  return { life, checks: () => checks, page: { ...owner, ...over, signal: life.signal, async beforeEffect() { checks++; life.signal.throwIfAborted(); } } };
}

function fakeAdapter(first: AgentConversationBoardView, sessionOwner: object = owner) {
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

test("S-plugin-shared-streams a stream let go of, or whose window is gone, while it is being admitted is never followed", async () => {
  for (const leave of ["dropped", "closed"]) {
    const streams = new SharedPageStreams(), boards = fakeAdapter(board(1)), grant = page(), window = response(), told = window.frames as unknown as { id: string }[];
    streams.open(window.output);
    const { id } = told[0]!, following = followPluginBoard(grant.page, boards.adapter, session, streams.attach(`${id}:1`));
    if (leave === "dropped") streams.drop(id, 1); else window.output.emit("close");
    await following;
    assert.deepEqual([boards.listening(), told.length], [0, 1], leave);
  }
});

test("a board of another plugin, installation, person or project is refused before anything is sent", async () => {
  for (const other of [{ plugin_id: "plugin-two" }, { install_id: "install-two" }, { actor_id: "person-two" }, { project_id: "project-two" }]) {
    const boards = fakeAdapter(board(1), { ...owner, ...other }), grant = page(), { output, frames } = response();
    await assert.rejects(followPluginBoard(grant.page, boards.adapter, session, output), (error: { code?: string }) => error.code === "actions.forbidden");
    assert.equal(frames.length, 0, "not a frame is sent");
    assert.equal(boards.listening(), 0, "the board is never followed");
  }
});

const studio = { plugin_id: BUILDER_PLUGIN_ID, install_id: PLUGIN_STUDIO_INSTALL_ID, project_id: null, actor_id: LOCAL_PERSON_ACTOR_ID };
const draft = { ...studio, project_id: PERSONAL_SPACE_PROJECT_ID, install_id: studioDraftInstallId("draft-one") };
test("the Studio's own page follows its drafts' conversations, and no plugin's page does", async () => {
  const own = fakeAdapter(board(1), draft), grant = page(studio), shown = response();
  const following = followPluginBoard(grant.page, own.adapter, session, shown.output);
  await setImmediate();
  grant.life.abort();
  await following;
  assert.deepEqual(shown.frames.map(frame => frame.type), ["view"]);
  for (const [asking, held] of [
    [studio, { ...draft, plugin_id: "plugin-one" }], [studio, { ...draft, install_id: "install-one" }], [studio, { ...draft, install_id: PLUGIN_STUDIO_INSTALL_ID }],
    [studio, { ...draft, project_id: "project-one" }], [studio, { ...draft, actor_id: "person-two" }],
    [{ ...studio, install_id: "install-one" }, draft], [{ ...studio, plugin_id: "plugin-one" }, draft], [{}, draft],
  ] as const) {
    const boards = fakeAdapter(board(1), held), { output, frames } = response();
    await assert.rejects(followPluginBoard(page(asking).page, boards.adapter, session, output), (error: { code?: string }) => error.code === "actions.forbidden");
    assert.deepEqual(frames, []);
    assert.equal(boards.listening(), 0);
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
  const { pluginPageRequest, pluginPagesFor } = await import("@molis-ai/molis-work-app-local-host/testing");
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

const { frameBoardFollower }: typeof import("../apps/workbench/src/browser/plugin-frame/streams.js") =
  browserModule("plugin-frame/streams", { AbortController, AbortSignal, URLSearchParams, TextDecoder });

test("a refused board response releases its unread body before reconnecting", async () => {
  let calls = 0, cancelled = 0;
  const received: AgentConversationBoardView[] = [];
  let unreadableCalls = 0;
  const follower = frameBoardFollower("/api/host/plugin-board-stream", async () => {
    if (++calls === 1) return new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode("unavailable")); },
      cancel() { cancelled++; },
    }), { status: 503 });
    return new Response(`data: ${JSON.stringify({ type: "view", view: board(1) })}\n\n`);
  }, new AbortController().signal);
  const next = () => new Promise<void>(resolve => {
    follower.follow(session, v => { received.push(v); }, () => { unreadableCalls++; }, resolve);
  });
  await next();
  assert.equal(cancelled, 1, "an unread 503 response body must be cancelled before reconnect");
  assert.equal(received.length, 0);
  await next();
  assert.deepEqual(structuredClone(received), [board(1)]);
  assert.equal(unreadableCalls, 0);
  assert.equal(calls, 2);
});

test("frameBoardFollower cancels an unread body arriving after abort and does not invoke done when frame lifetime aborts", async () => {
  // 1. A 200 response arriving after unfollow must still cancel its unread body without firing receive or done.
  let resolveLate!: (res: Response) => void;
  let cancelled = 0, lateDone = 0;
  const lateViews: AgentConversationBoardView[] = [];
  const lateFollower = frameBoardFollower("/api/host/plugin-board-stream", () => new Promise<Response>(resolve => {
    resolveLate = resolve;
  }), new AbortController().signal);
  const unfollow = lateFollower.follow(session, v => { lateViews.push(v); }, undefined, () => { lateDone++; });
  unfollow();
  resolveLate(new Response(new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "view", view: board(2) })}\n\n`)); },
    cancel() { cancelled++; },
  }), { status: 200 }));
  await setImmediate();
  assert.equal(cancelled, 1, "an unread response arriving after abort must cancel its body");
  assert.deepEqual(lateViews, []);
  assert.equal(lateDone, 0);

  // 2. Aborting frame lifetime while awaiting fetch/stream must NOT invoke done, and following after abort does not fetch.
  const lifetime = new AbortController();
  let doneCalls = 0, fetchCalls = 0;
  let fetchStarted!: () => void;
  const startedPromise = new Promise<void>(resolve => { fetchStarted = resolve; });
  const follower = frameBoardFollower("/api/host/plugin-board-stream", (_url, init) => {
    fetchCalls++;
    fetchStarted();
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
    });
  }, lifetime.signal);
  follower.follow(session, () => {}, undefined, () => { doneCalls++; });
  await startedPromise;
  lifetime.abort(new Error("frame unmounted"));
  await setImmediate();
  assert.equal(doneCalls, 0, "frame unmount must not fire done on a disposed frame");
  follower.follow(session, () => {}, undefined, () => { doneCalls++; });
  await setImmediate();
  assert.equal(fetchCalls, 1, "following after frame unmount must not open a new stream");
  assert.equal(doneCalls, 0);
});
