import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { openConversation } from "./fixtures/coding-conversation.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";

// 91-4 CUI-11 in Coding: two same-named reviews and one more file attached to a round whose answer cites the first two.
const FILES = {
  "复盘/2026-11/上线复盘.md": "# 上线复盘（11 月）\n\n- 实际：推迟到 11 月 21 日（周五）上线。\n- 原因：支付回归测试未通过。\n",
  "复盘/2026-12/上线复盘.md": "# 上线复盘（12 月）\n\n- 实际：按期上线，没有延期。\n",
  "复盘/附录.md": "# 附录\n\n客服公告的原文。\n",
};
/** This send's address of each attached text, in the order they travel. */
const addresses = (request: unknown) => [...JSON.stringify(request).matchAll(/\\+"first_line\\+":\\+"(#ref-[0-9a-f]+-\d+)-L1/g)].map(([, anchor]) => anchor!);

test("CUI-11: Coding's markers tell same-named sources apart, preview the cited line, lead from the list to each claim and open the original at it", { timeout: 240_000 }, async t => {
  const { home, page, frame, start, another, id } = await openConversation(t, request => {
    const [nov, dec] = addresses(request);
    return cogniaModelResponse(nov ? `11 月那次[推迟到周五](${nov}-L3)，因为[支付回归未通过](${nov}-L4)；12 月[按期上线](${dec}-L3)。另见[附录](https://example.com)。` : "好");
  });
  const picks = [];
  for (const [path, text] of Object.entries(FILES)) {
    await mkdir(dirname(join(home.directory, path)), { recursive: true }); await writeFile(join(home.directory, path), text);
    picks.push({ ref: { subject: { kind: "workspace_file", id: `${home.workspaceId}:${path}` }, pin: { mode: "current", read_revision: createHash("sha256").update(text).digest("hex") } }, title: path.split("/").at(-1)! });
  }
  const ref = await start("哪次延期了？为什么？", "discuss", { materials: picks });
  assert.equal((await home.ended(ref)).phase, "completed");
  const run = `document.querySelector('[data-run="${ref.run_id}"]')`, markers = `[...${run}.querySelectorAll('.mw-citation[data-mw-source]')]`;
  await frame.waitFor(`${run}?.querySelector('.coding-sources') && ${markers}.length === 3`, 60_000);

  // Each marker names its own file: the two reviews by the folder that tells them apart, with the line.
  const labels = await frame.evaluate<string[]>(`${markers}.map(marker => marker.getAttribute('aria-label'))`);
  assert.equal(labels[0]!.includes("2026-11/上线复盘.md"), true, labels[0]); assert.equal(labels[2]!.includes("2026-12/上线复盘.md"), true, labels[2]);
  assert.notEqual(labels[0], labels[1], "two lines of one source are two places");
  assert.equal(await frame.evaluate(`${run}.querySelector('a[href="https://example.com/"]')?.textContent`), "附录", "an ordinary link stays a link");

  // A marker previews the very line it cites, read again through the round.
  await frame.click(`[data-run="${ref.run_id}"] .mw-citation[data-source-line="4"]`, 1, "center", 30_000);
  await frame.waitFor(`document.querySelector('.mw-source-preview[role=dialog] > p')?.textContent === '- 原因：支付回归测试未通过。'`, 30_000);

  // 「打开原件」 shows the whole file beside the conversation at that line, with the panel's way back to the sentence in focus.
  await frame.click(".mw-source-preview[role=dialog] > button:last-child", 1, "center", 30_000);
  await page.wait(`document.querySelector('[data-side-files-preview]')?.checkVisibility() && document.querySelector('[data-side-files-body] mark[data-mw-highlight]')?.textContent === '- 原因：支付回归测试未通过。'`, { timeoutMs: 30_000 });
  await page.wait(`document.activeElement?.matches('[data-side-files-action="back"]')`, { timeoutMs: 30_000 });

  // A new round arrives while the original is read; 返回 brings the sentence back where it was and focus back to its marker.
  const marker = `document.querySelector('[data-run="${ref.run_id}"] .mw-citation[data-source-line="4"]')`;
  const place = async () => frame.evaluate<number>(`Math.round(${marker}.getBoundingClientRect().top)`);
  const was = await place();
  const later = await start("还有别的吗？", "discuss");
  await home.ended(later);
  await frame.waitFor(`document.querySelector('[data-run="${later.run_id}"] [data-kind=assistant]')`, 60_000);
  await page.evaluate(`document.querySelector('[data-side-files-action="back"]').click()`);
  await frame.waitFor(`document.activeElement === ${marker}`, 30_000);
  assert.ok(Math.abs(await place() - was) <= 2, "the sentence is where the person left it");
  assert.equal(await page.evaluate(`document.querySelector('[data-side-files-preview]').hidden`), true);

  // In a 600px split the same way out and back.
  const openAndRead = async () => {
    await frame.evaluate(`${marker}.scrollIntoView({ block: "center" })`);
    await frame.click(`[data-run="${ref.run_id}"] .mw-citation[data-source-line="4"]`, 1, "center", 30_000);
    await frame.click(".mw-source-preview[role=dialog] > button:last-child", 1, "center", 30_000);
    await page.wait(`document.querySelector('[data-side-files-body] mark[data-mw-highlight]')?.checkVisibility()`, { timeoutMs: 30_000 });
  };
  await page.viewport(600, 900);
  await openAndRead();
  await page.evaluate(`document.querySelector('[data-side-files-action="back"]').click()`);
  await frame.waitFor(`document.activeElement === ${marker}`, 30_000);
  await page.viewport(1440, 900);

  // Moving to another conversation takes the original out of the panel.
  await openAndRead();
  const other = await another("别的会话");
  await frame.click(`[data-coding-session="${other}"]`, 1, "center", 30_000);
  await page.wait(`!document.querySelector('[data-side-files-body] mark[data-mw-highlight]')`, { timeoutMs: 30_000 });
  await frame.click(`[data-coding-session="${id}"]`, 1, "center", 30_000);
  await frame.waitFor(`${run}?.querySelector('.coding-sources')`, 60_000);

  // The list leads to each claim of a source in turn; the file only attached is listed apart and previews when chosen.
  const list = `[data-run="${ref.run_id}"] .coding-sources`;
  await frame.click(`${list} > summary`, 1, "center", 30_000);
  assert.equal(await frame.evaluate(`document.querySelectorAll('${list} > .mw-cite-sources__item').length`), 2, "both reviews are cited");
  assert.equal(await frame.evaluate(`document.querySelectorAll('${list} .mw-cite-sources__attached > .mw-cite-sources__item').length`), 1, "the appendix is only attached");
  await frame.click(`${list} > .mw-cite-sources__item`, 1, "center", 30_000);
  assert.equal(await frame.evaluate(`document.activeElement?.dataset.sourceLine`), "3");
  await frame.click(`${list} > .mw-cite-sources__item`, 1, "center", 30_000);
  assert.equal(await frame.evaluate(`document.activeElement?.dataset.sourceLine`), "4", "the second claim of the same source next");
  assert.equal(await frame.evaluate(`${run}.querySelectorAll('[data-mw-claim][data-mw-highlight]').length >= 1`), true);

  // A changed original says so in the preview instead of showing other words under the answer's line number.
  await writeFile(join(home.directory, "复盘/2026-12/上线复盘.md"), "# 改写\n");
  await frame.evaluate("document.activeElement?.blur()");
  await frame.click(`[data-run="${ref.run_id}"] .mw-citation[data-source-index="1"]`, 1, "center", 30_000);
  await frame.waitFor(`document.querySelector('.mw-source-preview[role=dialog] > p[data-problem]')?.textContent.length > 0`, 30_000);
  assert.equal(await frame.evaluate(`document.querySelector('.mw-source-preview[role=dialog]').textContent.includes('按期上线')`), false);
});
