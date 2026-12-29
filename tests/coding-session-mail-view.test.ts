import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInContext } from "node:vm";
import { codingModule } from "./coding-piece.js";
import { codingPageView } from "./fixtures/coding-page-view.js";

const code = codingModule("session-mail");

async function page(locale = "zh") {
  const { ctx, lifetime, words, q } = codingPageView(locale);
  const mail = q("[data-coding-mail]"), background = q("[data-coding-background]");
  const reply = Promise.withResolvers<{ stopped: boolean }>(), cancel = Promise.withResolvers<{ cancelled: boolean }>();
  const reads: string[] = [], posts: string[] = [], notices: unknown[] = [];
  const task = { task_id: "task/1", summary: "Example", state: "running", started_at_ms: 5000 };
  const message = { message_id: "msg/1", kind: "request", state: "queued", outgoing: true, body: "Here", sent_at_ms: 6000 };
  let current = "first", wait: Promise<void> | undefined;
  const client = runInContext(code, ctx).sessionMail({
    q, lifetime, current: () => current, status: (value: unknown) => notices.push(value),
    api: async (path: string, method = "GET") => {
      const base = "/sessions/" + current;
      if (method === "POST") {
        posts.push(path);
        if (path === base + "/background/task%2F1/stop") return reply.promise;
        if (path === base + "/messages/msg%2F1/cancel") return cancel.promise;
      } else if (method === "GET") {
        reads.push(path);
        await wait;
        if (path === base + "/messages") return { messages: [message] };
        if (path === base + "/background") return { commands: [task] };
      }
      throw new Error("Unexpected " + method + " " + path);
    },
  });
  const refresh = async () => client.refresh(true);
  await refresh();
  return { posts, reads, notices, reply, cancel, task, message, background, refresh, words,
    stop: () => background.querySelector("button")!, withdraw: () => mail.querySelector("button")!,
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
  assert.equal(p.stop(), null);
  assert.ok(p.background.querySelectorAll("span").some(item => item.textContent === p.words("coding.background.succeeded")));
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
  assert.equal(p.withdraw(), null);
  assert.ok(p.stop().disabled);
  p.task.state = "stopped";
  p.reply.resolve({ stopped: true });
  await setImmediate();
  assert.equal(p.stop(), null);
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
  assert.equal(p.stop(), null);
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
