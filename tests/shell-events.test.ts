import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { platformChangeReader } from "../apps/workbench/src/browser/shell-event-stream.js";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import type { UiTransferHint } from "@molis-ai/molis-work-contracts/platform/ui-transfer";
import { ShellEvents, type RefreshOwner } from "../apps/local-host/dist/shell-events.js";

const HINT: UiTransferHint = {
  from: { kind: "plugin", plugin_id: "00000000-0000-4000-8000-0000000000a1" },
  to: { kind: "plugin", plugin_id: "00000000-0000-4000-8000-0000000000b2" },
};

const makeOwner = (partition_id: string, plugin_uuid = "00000000-0000-4000-8000-0000000000a1"): RefreshOwner => ({
  plugin_uuid,
  partition_id,
  provider_id: plugin_uuid,
  current: () => true,
});

const flushImmediate = () => new Promise<void>(resolve => setImmediate(resolve));

test("ShellEvents.transferHint delivers to live listeners without advancing cursor, settledCursor, or real event seq", async t => {
  const events = new ShellEvents();
  t.after(() => events.close());

  const live: Array<{ frame: ShellEventFrame; id: string }> = [];
  t.after(events.subscribe(events.cursor, (frame, _current, id) => { live.push({ frame, id }); }));

  // Before any replayable event (seq === 0), transferHint still delivers with a valid frame.seq and matching id.
  const initialCursor = events.cursor;
  assert.equal(initialCursor, `${events.epoch}:0`);
  events.transferHint("proj-1", HINT);
  assert.equal(events.cursor, initialCursor, "transferHint at seq 0 must not advance cursor");
  assert.equal(await events.settledCursor("proj-1"), initialCursor, "settledCursor stays at 0 after transferHint");
  assert.equal(live.length, 1);
  assert.deepEqual(live[0], {
    frame: { kind: "transfer_hint", partition_id: "proj-1", hint: HINT, seq: 0 },
    id: `${events.epoch}:0`,
  });

  // First real invalidation allocates seq 1 (contiguous from 0).
  const owner = makeOwner("proj-1");
  events.invalidate(owner, { topics: ["self"] });
  await flushImmediate();
  assert.equal(events.cursor, `${events.epoch}:1`);
  assert.equal(await events.settledCursor("proj-1"), `${events.epoch}:1`);
  assert.equal(live.at(-1)?.frame.kind, "invalidate");
  assert.equal(live.at(-1)?.frame.seq, 1);

  // Emit multiple transfer hints between real events; cursor and settledCursor must stay pinned at seq 1.
  events.transferHint("proj-1", HINT);
  events.transferHint("proj-1", HINT);
  assert.equal(events.cursor, `${events.epoch}:1`, "repeated transferHint must not advance cursor");
  assert.equal(await events.settledCursor("proj-1"), `${events.epoch}:1`, "settledCursor must remain on last replayable event");
  assert.equal(live.at(-1)?.frame.kind, "transfer_hint");
  assert.equal(live.at(-1)?.frame.seq, 1);
  assert.equal(live.at(-1)?.id, `${events.epoch}:1`);

  // Reconnecting from the pre-hint cursor replays nothing (transfer_hint is never retained in history).
  const replayed: ShellEventFrame[] = [];
  t.after(events.subscribe(`${events.epoch}:1`, frame => replayed.push(frame)));
  assert.deepEqual(replayed, [], "transfer_hint is never replayed to new subscribers");

  // Next real invalidation allocates seq 2 (strictly prev + 1, no gap).
  events.invalidate(owner, { topics: ["self"] });
  await flushImmediate();
  assert.equal(events.cursor, `${events.epoch}:2`);
  assert.equal(await events.settledCursor("proj-1"), `${events.epoch}:2`);
  assert.equal(live.at(-1)?.frame.kind, "invalidate");
  assert.equal(live.at(-1)?.frame.seq, 2);
  assert.equal(live.at(-1)?.id, `${events.epoch}:2`);

  // After close(), transferHint must not deliver.
  const countBeforeClose = live.length;
  events.close();
  events.transferHint("proj-1", HINT);
  assert.equal(live.length, countBeforeClose, "transferHint does nothing after close()");
});

test("follower tab opened after transferHint receives the next real invalidate without a spurious reset", async t => {
  const script = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/shell-event-stream.ts", import.meta.url))],
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    globalName: "Shell",
  }).outputFiles[0]!.text;

  const events = new ShellEvents();
  t.after(() => events.close());

  // Shared BroadcastChannel + localStorage + Web Lock harness for two same-session tabs.
  const session = "a".repeat(32) + "b".repeat(32);
  const storage = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v); },
  };
  const channels = new Map<string, Set<{ onmessage?: (ev: { data: unknown }) => void }>>();
  const makeBroadcastChannel = () => class FakeBroadcastChannel {
    onmessage?: (ev: { data: unknown }) => void;
    private readonly peers: Set<{ onmessage?: (ev: { data: unknown }) => void }>;
    constructor(name: string) {
      let set = channels.get(name);
      if (!set) { set = new Set(); channels.set(name, set); }
      this.peers = set;
      set.add(this);
    }
    postMessage(data: unknown) {
      for (const peer of this.peers) {
        if (peer !== this) peer.onmessage?.({ data: structuredClone(data) });
      }
    }
    close() { this.peers.delete(this); }
  };

  let lockHeld = false;
  const locks = {
    request(_key: string, optionsOrCb: { ifAvailable?: boolean; signal?: AbortSignal } | ((lock: object | null) => Promise<void> | void), maybeCb?: (lock: object | null) => Promise<void> | void) {
      const options = typeof optionsOrCb === "function" ? {} : optionsOrCb;
      const cb = typeof optionsOrCb === "function" ? optionsOrCb : maybeCb!;
      if (!lockHeld) {
        lockHeld = true;
        return Promise.resolve(cb({})).finally(() => { lockHeld = false; });
      }
      if (options.ifAvailable) return Promise.resolve(cb(null));
      return new Promise<void>(resolve => {
        options.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
    },
  };

  // Wire SSE response directly from ShellEvents.subscribe.
  const encoder = new TextEncoder();
  const molisWorkRequest = (_path: string, options: { headers?: Record<string, string>; signal?: AbortSignal }) => {
    const stream = new TransformStream<Uint8Array, Uint8Array>();
    const writer = stream.writable.getWriter();
    const after = options.headers?.["last-event-id"];
    const unsubscribe = events.subscribe(after, (frame, _current, id) => {
      void writer.write(encoder.encode(`id: ${id}\nevent: ${frame.kind}\ndata: ${JSON.stringify(frame)}\n\n`));
    }, options.signal);
    options.signal?.addEventListener("abort", () => {
      unsubscribe();
      void writer.close().catch(() => {});
    }, { once: true });
    return Promise.resolve(new Response(stream.readable, { status: 200, headers: { "content-type": "text/event-stream" } }));
  };

  const openTab = (atRender: string) => {
    const doc = Object.assign(new EventTarget(), {
      hidden: false,
      body: { dataset: { projectId: "proj-1" } },
      querySelector: (selector: string) =>
        selector.includes("event-cursor") ? { content: atRender }
          : selector.includes("page-session") ? { content: `proof.account.${session}` }
          : null,
    });
    const subscribe = runInNewContext(`${script}; Shell.subscribeShellEvents`, {
      document: doc,
      window: new EventTarget(),
      AbortController,
      AbortSignal,
      TextDecoder,
      clearTimeout,
      setTimeout,
      localStorage,
      BroadcastChannel: makeBroadcastChannel(),
      navigator: { locks },
      molisWorkRequest,
    }) as (reader: { frame(frame: ShellEventFrame): void }) => { close(): void };
    const heard: string[] = [];
    const handle = subscribe({ frame: frame => heard.push(`${frame.kind}:${frame.seq}`) });
    t.after(() => handle.close());
    return heard;
  };

  const waitUntil = async (predicate: () => boolean, label: string) => {
    const deadline = Date.now() + 2000;
    while (!predicate()) {
      if (Date.now() > deadline) assert.fail(`timed out waiting for ${label}`);
      await new Promise<void>(resolve => setTimeout(resolve, 5));
    }
  };

  const owner = makeOwner("proj-1");
  // Tab 1 opens at initial cursor (epoch:0) and becomes the SSE leader.
  const leaderHeard = openTab(await events.settledCursor("proj-1"));

  // First real event reaches leader (seq = 1).
  events.invalidate(owner, { topics: ["self"] });
  await flushImmediate();
  await waitUntil(() => leaderHeard.includes("invalidate:1"), "leader invalidate:1");

  // Server emits a transfer hint: leader hears transfer_hint:1 without advancing its cursor.
  events.transferHint("proj-1", HINT);
  await waitUntil(() => leaderHeard.includes("transfer_hint:1"), "leader transfer_hint:1");

  // Tab 2 opens AFTER the transferHint, embedding settledCursor() as atRender.
  const followerAtRender = await events.settledCursor("proj-1");
  assert.equal(followerAtRender, `${events.epoch}:1`);
  const followerHeard = openTab(followerAtRender);

  // Next real event allocates seq = 2 (contiguous with leader's prev = epoch:1 and follower's atRender = epoch:1).
  events.invalidate(owner, { topics: ["self"] });
  await flushImmediate();
  await waitUntil(() => followerHeard.includes("invalidate:2"), "follower invalidate:2");

  assert.deepEqual(leaderHeard, ["invalidate:1", "transfer_hint:1", "invalidate:2"]);
  assert.deepEqual(followerHeard, ["invalidate:2"], "follower must receive the real invalidate without any spurious reset");
});

test("a page reads a platform topic again for its own project and for the Home, not for another project", () => {
  let read = 0;
  const own = platformChangeReader("sessions", () => { read += 1; }, undefined, "a"), frame = (topic: "sessions" | "sync", partition_id: string | null): ShellEventFrame => ({ seq: 1, kind: "platform", topic, partition_id });
  own.frame(frame("sessions", "b")); own.frame(frame("sync", "a"));
  assert.equal(read, 0);
  own.frame(frame("sessions", "a")); own.frame(frame("sessions", null)); own.frame({ seq: 2, kind: "reset" });
  assert.equal(read, 3);
  platformChangeReader("sessions", () => { read += 1; }).frame(frame("sessions", "b"));
  assert.equal(read, 4, "a reader that names no project hears them all");
});
