import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pageText } from "./fixtures/page-text.js";

interface HomeNotice { label: string; message: string; fits: boolean; recent: string }

test("Home lets the person re-read incomplete sources at both widths", { timeout: 120_000 }, async t => {
  const b = await openGoalBrowser(t, "user", undefined, null);
  if (!b) return;
  // Only the failed source is simulated. Keep the live route, renderer, language pack and refresh handler.
  await b.command("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const read = window.fetch;
    window.fullReads = 0;
    window.fetch = async (url, init) => {
      const response = await read(url, init);
      if (!String(url).endsWith("/api/host/surface-home") || !response.ok || typeof init?.body !== "string") return response;
      const body = JSON.parse(init.body);
      if (body.slice || !body.recent_reader) return response;
      const answer = await response.clone().json();
      const group = answer.groups?.find(row => row.kind === "attention");
      if (!group) return response;
      window.fullReads++;
      group.state = window.recovered ? "ok" : "unreadable";
      if (!window.recovered) {
        answer.recent.events = [];
        answer.recent.issues = [{ owner: "test", partition: null, message: "Source offline" }];
      }
      return Response.json(answer);
    };
  })()` }, b.sessionId);
  const notice = "[data-home-waiting-status]", refresh = notice + ' [data-home-control="refresh"]';
  const text = pageText("zh");
  for (const width of [1440, 390]) {
    await b.setViewport(width, 900, width === 390);
    await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + "/" }, b.sessionId));
    await b.waitFor(`document.querySelector('${refresh}')?.checkVisibility()`, 25_000);
    const read = await b.evaluate<number>("window.fullReads");
    const observed: HomeNotice = await b.evaluate<HomeNotice>(`(() => {
      const row = document.querySelector('${notice}'), rect = row.getBoundingClientRect();
      return { label: row.querySelector("button").textContent, message: row.innerText, fits: rect.left >= 0 && rect.right <= innerWidth && row.scrollWidth <= row.clientWidth + 1,
        recent: document.querySelector('[data-home-group="since"]')?.innerText ?? "" };
    })()`);
    assert.equal(observed.label, text("workbench.home.word.reread"));
    assert.ok(observed.message.includes(text("workbench.home.waiting-incomplete")));
    assert.equal(observed.fits, true);
    assert.ok(!observed.recent.includes(text("workbench.home.recent-empty")));
    await b.evaluate("window.recovered = true");
    await b.click(refresh);
    await b.waitFor(`window.fullReads > ${read} && !document.querySelector('${notice}')`, 25_000);
  }
});
