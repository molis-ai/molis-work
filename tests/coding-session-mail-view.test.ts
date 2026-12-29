import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import { codingModule } from "./coding-piece.js";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const code = codingModule("session-mail");

class Node extends EventTarget {
  constructor(readonly tag: string) { super(); }
  children: Node[] = [];
  dataset = {};
  textContent = "";
  disabled = false;
  click() { if (!this.disabled) this.dispatchEvent(new Event("click")); }
  append(...children: Node[]) { this.children.push(...children); }
  replaceChildren(...children: Node[]) { this.children = children; }
  contains(node: Node): boolean { return node === this || this.children.some(child => child.contains(node)); }
  find(tag: string): Node[] { return this.children.flatMap(child => child.tag === tag ? [child] : child.find(tag)); }
}

async function page(locale = "zh") {
  const mail = new Node("section"), background = new Node("section");
  const document = { documentElement: {}, createElement: (tag: string) => new Node(tag), createTextNode: () => new Node("text") };
  const ctx = createContext({ document, window: {} });
  const packs = ["workbench", "coding"].map(prefix => shippedPagePack(prefix, locale));
  runInContext(pageTextScriptForPacks(locale, packs), ctx);
  const words = pageTextForPacks(locale, packs);
  const reply = Promise.withResolvers<{ stopped: boolean }>(), cancel = Promise.withResolvers<{ cancelled: boolean }>();
  const reads: string[] = [], posts: string[] = [], notices: unknown[] = [];
  const task = { task_id: "task/1", summary: "Example", state: "running", started_at_ms: 5000 };
  const message = { message_id: "msg/1", kind: "request", state: "queued", outgoing: true, body: "Here", sent_at_ms: 6000 };
  const lifetime = { alive: true, listen: (node: Node, type: string, fn: EventListener) => node.addEventListener(type, fn) };
  let current = "first", wait: Promise<void> | undefined;
  const client = runInContext(code, ctx).sessionMail({
    lifetime, current: () => current, status: (value: unknown) => notices.push(value),
    q: (selector: string) => selector === "[data-coding-mail]" ? mail : background,
    api: async (path: string, method: string) => {
      if (method === "POST") {
        posts.push(path);
        return path.endsWith("/stop") ? reply.promise : cancel.promise;
      }
      reads.push(path);
      await wait;
      return path.endsWith("/messages") ? { messages: [message] } : { commands: [task] };
    },
  });
  const refresh = async () => client.refresh(true);
  await refresh();
  return { posts, reads, notices, reply, cancel, task, message, background, refresh, words,
    stop: () => background.find("button")[0]!, withdraw: () => mail.find("button")[0]!,
    hold: (p: Promise<void>) => { wait = p; },
    open: (id: string) => { client.reset(); current = id; return refresh(); } };
}

for (const locale of ["zh", "en", "ja"]) test("Coding B8: an unsuccessful stop reads back the command's actual result — " + locale, async () => {
  const p = await page(locale);
  p.stop().click();
  p.task.state = "succeeded";
  p.reply.resolve({ stopped: false });
  await setImmediate();
  assert.deepEqual(p.posts, ["/sessions/first/background/task%2F1/stop"]);
  assert.equal(p.stop(), undefined);
  assert.ok(p.background.find("span").some(item => item.textContent === p.words("coding.background.succeeded")));
  assert.notEqual(p.notices[0], p.words("coding.background.stopped"));
  assert.deepEqual(p.notices, [p.words("coding.background.stop-unconfirmed")]);
});

test("Coding B8: a stop and a withdrawal stay separate through redraws and delayed reads", async () => {
  const p = await page();
  p.stop().click();
  p.stop().click();
  await p.refresh();
  p.stop().click();
  p.withdraw().click();
  p.withdraw().click();
  assert.deepEqual(p.posts, ["/sessions/first/background/task%2F1/stop", "/sessions/first/messages/msg%2F1/cancel"]);
  const read = Promise.withResolvers<void>();
  p.hold(read.promise);
  p.cancel.resolve({ cancelled: true });
  await setImmediate();
  p.withdraw().click();
  assert.equal(p.posts.length, 2);
  p.message.state = "cancelled";
  read.resolve();
  await setImmediate();
  assert.equal(p.withdraw(), undefined);
  assert.ok(p.stop().disabled);
  p.task.state = "stopped";
  p.reply.resolve({ stopped: true });
  await setImmediate();
  assert.equal(p.stop(), undefined);
  assert.deepEqual(p.notices, [p.words("coding.mail.withdrawn"), p.words("coding.background.stopped")]);
});

for (const failed of [false, true]) test("Coding B8: switching conversations leaves old actions and replies behind, failed=" + failed, async () => {
  const p = await page(), old = p.withdraw();
  old.click();
  await p.open("second");
  assert.equal(p.withdraw().disabled, false);
  const reads = [...p.reads];
  if (failed) p.cancel.reject(new Error("offline")); else p.cancel.resolve({ cancelled: true });
  await setImmediate();
  assert.deepEqual(p.notices, []);
  assert.deepEqual(p.reads, reads);
  old.click();
  assert.deepEqual(p.posts, ["/sessions/first/messages/msg%2F1/cancel"]);
});

test("Coding B8: returning to the original conversation only refreshes its own result", async () => {
  const p = await page();
  p.stop().click();
  await p.open("second");
  await p.open("first");
  assert.ok(p.stop().disabled);
  p.task.state = "stopped";
  p.reply.resolve({ stopped: true });
  await setImmediate();
  assert.equal(p.stop(), undefined);
  assert.deepEqual(p.notices, []);
});

test("Coding B8: an operation that failed leaves a new attempt up to the person", async () => {
  const p = await page();
  p.stop().click();
  p.reply.reject(new Error("offline"));
  await setImmediate();
  assert.equal(p.notices.length, 1);
  assert.equal(p.posts.length, 1);
  assert.equal(p.stop().disabled, false);
  p.stop().click();
  await setImmediate();
  assert.equal(p.posts.length, 2);
});
