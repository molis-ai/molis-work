import { openWork, readWork, seedWork, sendBrowser } from "./assistant-send-journey.js";
import type { TestContext } from "node:test";

/** Keep a genuine conversation, host and composer. Only its incoming frames
 * are controlled, so a test can deliver duplicates, gaps or a late receipt. */
export async function replayWork(t: TestContext, page: "chooser" | "project" = "chooser", lang?: "en" | "ja") {
  const browser = await sendBrowser(t);
  if (!browser) return;
  const id = await seedWork(browser, "按材料核验本周进度");
  const view = await readWork(browser, id);
  if (page === "project") {
    await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}${lang ? `/locale?lang=${lang}&next=` : ""}/projects/${browser.projectId}/` }, browser.sessionId));
    await browser.waitFor("document.querySelector('[data-assistant-composer] textarea')");
  }
  await browser.evaluate(`(() => {
    const encoder = new TextEncoder(), target = ${JSON.stringify("/api/assistant/works/" + id + "/stream")};
    window.sample = ${JSON.stringify(view)};
    window.connections = 0;
    window.liveConnections = 0;
    window.molisWorkUiTransport = (input, init) => {
      const path = new URL(input, location.href).pathname;
      if (!path.endsWith(target)) return;
      window.connections++; window.liveConnections++;
      const stream = new ReadableStream({
        start(controller) {
          let sequence = 0;
          window.emitFrame = (payload, offset = 1) => {
            sequence += offset;
            controller.enqueue(encoder.encode("data: " + JSON.stringify({ sequence, ...payload }) + "\\n\\n"));
          };
          window.snapshot = () => emitFrame({ type: "snapshot", view: sample });
          window.roundFrame = (changes, offset) => emitFrame({ type: "round", run_id: sample.rounds.at(-1).run_id, changes }, offset);
          snapshot();
          init.signal.addEventListener('abort', () => {
            window.liveConnections--;
            try { controller.close(); } catch { /* The reader may already have cancelled on a gap. */ }
          }, { once: true });
        }
      });
      return Promise.resolve(new Response(stream, { headers: { "content-type": "text/event-stream" } }));
    };
  })()`);
  await openWork(browser, id);
  await browser.waitFor("window.connections === 1 && document.querySelector('[data-assistant-thread] [data-round]')");
  return { ...browser, workId: id };
}
