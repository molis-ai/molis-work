import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PlatformShellTopic } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";

installHostUiText();

// P1-11 / localhost-02: Assistant work live-following uses the shared `/api/events` SSE stream (`platform` topic `"assistant"`)
// instead of 20s/25s long-polling routes (`/wait`) or hidden-tab timers.
test("Assistant work updates flow over /api/events SSE (`assistant` topic), retire /wait long-polling, and stay silent when idle", { timeout: 60_000 }, async t => {
  const answer = Promise.withResolvers<void>();
  t.after(() => answer.resolve());
  let calls = 0;
  const home = await mkdtemp(join(tmpdir(), "assistant-sse-"));
  await recordingTextModel(t, home, async () => {
    calls += 1;
    if (calls === 1) await answer.promise;
    return "会议纪要已整理好。";
  });
  // node:test runs after hooks in registration order. Finish reading before the fixture closes the HTTP connections.
  const controller = new AbortController();
  let reading: Promise<unknown> | undefined;
  t.after(async () => {
    controller.abort();
    const error = await reading;
    if (error !== undefined && error !== controller.signal.reason) throw error;
  });
  const env = await serveHomeRuntime(t, { homeDirectory: home });

  const topics: PlatformShellTopic[] = [];
  const response = await env.request("/api/events", { signal: controller.signal, headers: { accept: "text/event-stream" } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type")?.split(";")[0], "text/event-stream");
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  reading = (async () => {
    let buffered = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        assert.ok(controller.signal.aborted, "the event stream must stay open until the client disconnects");
        return;
      }
      const lines = (buffered + value).split(/\r?\n/);
      buffered = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const frame = JSON.parse(line.slice(6));
        if (frame.kind === "platform") topics.push(frame.topic);
      }
    }
  })().catch((error: unknown) => error);

  // Start a live Assistant work through the real HTTP door.
  const sentRes = await env.request("/api/assistant/send", {
    method: "POST",
    body: { text: "整理一下会议纪要", scope: PERSONAL_SPACE_PROJECT_ID, request_id: randomUUID() },
  });
  assert.equal(sentRes.status, 200);
  const sent = await sentRes.json() as { work: { work_id: string } };
  const workId = sent.work.work_id;

  // Retired long-polling routes are gone (404).
  const workWait = await env.request(`/api/assistant/works/${encodeURIComponent(workId)}/wait?timeout=0`);
  assert.equal(workWait.status, 404, "legacy /works/:id/wait long-polling route must be removed");
  const subWait = await env.request(`/api/assistant/works/${encodeURIComponent(workId)}/sdk-subtasks/run-1/child-1/wait?timeout=0`);
  assert.equal(subWait.status, 404, "legacy /sdk-subtasks/.../wait long-polling route must be removed");

  for (let i = 0; i < 300 && calls < 1; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls, 1, "model call reached the scripted endpoint");

  // Wait for initial creation debounce to flush, then confirm zero spurious SSE notifications while nothing changes.
  await new Promise(resolve => setTimeout(resolve, 120));
  const quietCount = topics.filter(topic => topic === "assistant").length;
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(topics.filter(topic => topic === "assistant").length, quietCount, "no timer-driven SSE frames while quiet");

  // Resolving the live run emits an `"assistant"` platform SSE frame without polling.
  answer.resolve();
  for (let i = 0; i < 200; i++) {
    if (topics.filter(topic => topic === "assistant").length > quietCount) {
      const view = await (await env.request(`/api/assistant/works/${encodeURIComponent(workId)}`)).json() as { work: { state: string } };
      if (view.work.state === "completed") break;
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  const afterRun = topics.filter(topic => topic === "assistant").length;
  assert.ok(afterRun > quietCount, "completed live run must publish an assistant SSE event");
  const completed = await (await env.request(`/api/assistant/works/${encodeURIComponent(workId)}`)).json() as { work: { state: string } };
  assert.equal(completed.work.state, "completed");

  // A stored change (draft save) also publishes an `"assistant"` SSE frame.
  await new Promise(resolve => setTimeout(resolve, 120));
  const beforeDraft = topics.filter(topic => topic === "assistant").length;
  const draftRes = await env.request(`/api/assistant/works/${encodeURIComponent(workId)}/draft`, {
    method: "POST",
    body: { draft: "下周再看" },
  });
  assert.equal(draftRes.status, 200);
  for (let i = 0; i < 80 && topics.filter(topic => topic === "assistant").length === beforeDraft; i++) {
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.ok(topics.filter(topic => topic === "assistant").length > beforeDraft, "draft change must publish an assistant SSE event");
});
