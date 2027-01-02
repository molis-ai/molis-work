import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { COMPOSITION_STYLES, ITEM_ROW_STYLES } from "@molis-ai/molis-work-design-system";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { savedListHtml } from "../plugins/native/coding/dist/page/home-list.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { withPageText } from "./fixtures/page-text.js";

test("a saved result can be identified by version before opening it, even where the date and title are the same", async t => {
  const dir = await mkdtemp(join(tmpdir(), "coding-saved-list-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const browser = await ChromeHarness.start(dir, { executable: requiredHeadlessTestBrowser() });
  assert.ok(browser);
  try {
    const page = await browser.page();
    for (const locale of ["zh", "en", "ja"] as const) {
      const title = "Report · <May> & June ".repeat(8).trim();
      const rows = [12, 7].map(version => ({ kind: "report", title, saved_at: "2026-01-14T11:02:00Z", version,
        reference: { version_uuid: version === 7 ? "earlier" : "later" } }));
      const html = withPageText(locale, ["coding"], () => savedListHtml(rows));
      for (const width of [300, 700]) {
        const names = await page.evaluate<Array<{ id: string; prefix: string; full: string; visible: boolean }>>(`(() => {
          document.head.innerHTML = "<style>" + ${JSON.stringify(ITEM_ROW_STYLES + COMPOSITION_STYLES)} + "</style>";
          document.body.style.width = "${width}px";
          document.body.innerHTML = ${JSON.stringify(html)};
          return [...document.querySelectorAll("[data-coding-artifact]")].map(button => {
            const box = document.createRange(), label = button.innerText;
            const start = label.indexOf(${JSON.stringify(title)});
            box.setStart(button.firstChild, 0);
            box.setEnd(button.firstChild, Math.max(0, start));
            const rect = box.getBoundingClientRect(), clip = button.closest("strong").getBoundingClientRect();
            return { id: button.dataset.codingArtifact, prefix: label.slice(0, start), full: label.slice(start),
              visible: rect.width > 0 && rect.left >= clip.left && rect.right <= clip.right };
          });
        })()`);
        assert.equal(names.length, rows.length);
        for (const [index, expected] of rows.entries()) {
          const actual = names[index]!;
          assert.equal(actual.id, expected.reference.version_uuid);
          assert.equal(actual.full, title);
          assert.ok(actual.visible && actual.prefix.includes(String(expected.version)), locale + " " + width + " " + actual.prefix);
        }
      }
    }
  } finally { await browser.close(); }
});
