// Templates and the Word export (batch 123-3b), from a project to My Workbench and back.
import assert from "node:assert/strict";
import { sendBarrier } from "./fixtures/assistant-send-journey.js";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { seedBoard } from "./fixtures/goal-application.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

const chrome = sharedGoalChrome(), PAGES = builtinPluginUuid("pages");

test("Pages names the same destination as the workbench chooser in every language", () => {
  for (const locale of ["zh", "en", "ja"] as const) {
    const words = pageText(locale, "pages");
    const destination = words("workbench.chooser.personal-space");
    for (const key of ["pages.template.manage", "pages.template.save-lead", "pages.template.move",
      "pages.template.move-lead", "pages.template.saved-note", "pages.cap.placement-export.description"] as const) {
      assert.ok(words(key).includes(destination), `${locale} ${key} should point to ${destination}`);
    }
  }
});

/** Every look at the clock is four seconds after the one before: whatever the page does next was slow. */
const SLOW = "(() => { const now = performance.now.bind(performance); let looks = 0; performance.now = () => now() + 4_000 * looks++; })()";

async function pages(t: test.TestContext) {
  const b = await openGoalBrowser(t, "user", seedBoard, null, undefined, undefined, { chrome, projectPlugins: ["pages"] });
  if (!b) return null;
  await b.setViewport(1280, 860);
  const frame = await pluginFrameBrowser(t, b, PAGES), river = `/projects/${b.projectId}`, personal = "/projects/personal";
  const api = (space: string, tail = "") => `${space}/api/plugins/${PAGES}/pages${tail}`;
  const open = async (space: string, id = "") => {
    await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}${space}/?openPlugin=${PAGES}${id && `&openItem=${id}`}` }, b.sessionId));
    await frame.clientReady();
    if (id) await frame.waitFor("document.querySelector('.ProseMirror')?.textContent && !document.querySelector('[data-pages-stage-workspace]').closest('[inert]')");
  };
  const text = (selector: string) => frame.evaluate<string>(`document.querySelector(${JSON.stringify(selector)})?.innerText.replace(/\\s+/gu, " ").trim() ?? ""`);
  /** The window as it is, and narrow and dark, when a run is asked for pictures. */
  const shot = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    const folder = reviewEvidenceUrl("pages-templates/");
    await mkdir(folder, { recursive: true });
    const save = async (file: string) => {
      await new Promise(resolve => setTimeout(resolve, 400));
      const { data } = await b.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, b.sessionId);
      await writeFile(new URL(`${file}.png`, folder), Buffer.from(data, "base64"));
    };
    await save(name);
    await b.setViewport(390, 780);
    await b.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] }, b.sessionId);
    await save(`${name}-narrow-dark`);
    await b.command("Emulation.setEmulatedMedia", { features: [] }, b.sessionId);
    await b.setViewport(1280, 860);
  };
  return { ...b, frame, river, personal, api, open, text, shot };
}

test("Word export starts from the menu's newest version or the comparison's later one, and saves a first version when there is none", { timeout: 180_000 }, async t => {
  const b = await pages(t);
  if (!b) return;
  const { frame, web, river, api, open, text, shot } = b;
  const { document } = await web.post<{ document: { id: string } }>(api(river), { title: "Guide", markdown: "South gate opens at 19:00.\n\n- Bring water" });
  await b.evaluate("0");
  await open(river, document.id);
  const listenForFile = () => b.evaluate(`(() => {
    window.savedFile = null;
    document.addEventListener("click", event => {
      const file = event.target.closest?.("a[download]");
      if (!file) return;
      event.preventDefault();
      window.savedFile = file.download;
    }, true);
  })()`);

  await frame.click("[data-pages-more]");
  await shot("menu");
  await frame.click("[data-pages-word]");
  await frame.waitFor("document.querySelector('[data-pages-word-pin]')?.checkVisibility()");
  await shot("word-no-version");
  await frame.click("[data-pages-word-pin]");
  await frame.waitFor("document.querySelector('[data-pages-word-preview]')?.checkVisibility() && !document.querySelector('[data-pages-word-export]').disabled");
  assert.equal(await text("[data-pages-word-preview]"), "Guide South gate opens at 19:00. Bring water");
  await frame.evaluate("document.querySelector('[data-pages-word-dialog]').close()");

  await web.post(api(river, `/${document.id}`), { markdown: "East gate opens at 18:30.\n\n- Bring water\n\nIf it rains, use the hall." });
  await web.post(api(river, `/${document.id}/pin`), {});
  await open(river, document.id);
  await frame.click("[data-pages-compare-versions]");
  await frame.waitFor("!document.querySelector('[data-pages-version-word]').disabled && document.querySelector('[data-pages-version-result] li')");
  assert.deepEqual(await frame.evaluate("[...document.querySelectorAll('.pages-version-block')].map(block => [...block.children].map(part => part.textContent))"),
    [["第 1 段 · 修改", "South gate opens at 19:00.", "East gate opens at 18:30."], ["第 3 段 · 新增", "If it rains, use the hall."]], "what stayed is only counted");
  await shot("compare");
  // The comparison turned round: the file is of what it calls 「对比后」, not of the newest version.
  await frame.evaluate(`(() => {
    const [before, after] = ["before", "after"].map(name => document.querySelector("[data-pages-version-" + name + "]")), older = before.value;
    before.value = after.value; after.value = older;
    after.dispatchEvent(new Event("change"));
  })()`);
  await frame.waitFor("!document.querySelector('[data-pages-version-word]').disabled");
  await frame.click("[data-pages-version-word]");
  await frame.waitFor("document.querySelector('[data-pages-word-preview]')?.innerText.includes('South gate')");
  await shot("word");
  await listenForFile();
  await frame.click("[data-pages-word-export]");
  await b.waitFor("window.savedFile");
  assert.equal(await b.evaluate("window.savedFile"), "Guide · 第 1 版.docx");
  assert.equal(await frame.evaluate("document.querySelector('[data-pages-version-diff]').open"), true, "only the export closes; the comparison is still there");
  await frame.evaluate("document.querySelector('[data-pages-version-diff]').close()");
  await frame.click("[data-pages-more]");
  await frame.click("[data-pages-word]");
  await frame.waitFor("document.querySelector('[data-pages-word-preview]')?.innerText.includes('East gate')");
  // A file that took longer than the workbench remembers a press for is not lost: the workbench asks for one more press on its own card.
  await b.evaluate(`(() => {
    const send = window.fetch;
    window.fetch = async (...request) => {
      const answer = await send(...request);
      if (String(request[0]?.url ?? request[0]).includes("/versions/docx")) await new Promise(done => setTimeout(done, 5_500));
      return answer;
    };
  })()`);
  await listenForFile();
  await frame.click("[data-pages-word-export]");
  await b.waitFor("document.querySelector('.placement-toast--stay button')?.checkVisibility()", 20_000);
  assert.equal(await b.evaluate("window.savedFile"), null);
  assert.match(await b.evaluate<string>("document.querySelector('.placement-toast--stay').innerText"), /「Guide · 第 2 版\.docx」/u);
  assert.equal(await frame.evaluate("document.querySelector('[data-pages-word-dialog]').open"), true, "the page does not call it exported yet");
  await shot("word-waits");
  await b.click(".placement-toast--stay button");
  await b.waitFor("window.savedFile");
  await frame.waitFor("!document.querySelector('[data-pages-word-dialog]').open");
  assert.equal(await b.evaluate("window.savedFile"), "Guide · 第 2 版.docx");
});

test("a personal template kept from a project is published back to it, and starts the person's new documents", { timeout: 240_000 }, async t => {
  const b = await pages(t);
  if (!b) return;
  const { frame, web, river, personal, api, open, text, shot } = b;
  const zh = pageText("zh", "pages");
  const { document } = await web.post<{ document: { id: string } }>(api(river), { title: "Screening", markdown: "## Doors\n\nEast gate, 18:30." });
  await open(river, document.id);
  const save = async (title: string) => {
    await frame.click("[data-pages-more]");
    await frame.click("[data-pages-save-template]");
    await frame.waitFor("document.querySelector('[data-pages-template-save]').open && document.activeElement.matches('[data-template-name]')");
    assert.equal(await frame.evaluate("document.activeElement.value"), "Screening");
    assert.ok((await text("[data-template-lead]")).includes(zh("workbench.chooser.personal-space")));
    await frame.evaluate(`document.activeElement.value = ${JSON.stringify(title)}`);
  };
  // Saying no to turning Pages on leaves the template where it was made, and says so.
  await save("Not yet");
  await frame.click("[data-template-store]");
  await b.waitFor("document.querySelector('.placement-dialog [data-placement-confirm]')", 20_000);
  await b.click(".placement-dialog footer button:first-child");
  const notKept = zh("workbench.placement.not-kept-personally", { title: "Not yet" });
  await b.waitFor(`document.body.innerText.includes(${JSON.stringify(notKept)})`);
  const { items: [left] } = await web.get<{ items: { id: string; title: string }[] }>(api(river, "/templates"));
  assert.equal(left!.title, "Not yet");
  await web.post(api(river, `/${left!.id}/delete`), {});
  await save("Guide");
  await shot("save-template");
  await frame.click("[data-template-store]");
  // The workbench asks before enabling Pages at the destination.
  await b.waitFor("document.querySelector('.placement-dialog [data-placement-confirm]')", 20_000);
  await shot("turn-on-pages");
  await b.click(".placement-dialog [data-placement-confirm]");
  await b.waitFor("!document.querySelector('.placement-dialog')", 30_000);
  await shot("saved");
  await frame.waitFor("![...document.querySelectorAll('[data-pages-rows] strong')].some(row => row.textContent === 'Guide')", 20_000);

  await open(personal);
  await frame.waitFor("document.querySelector('[data-folder-id=templates] button[data-page-id]')");
  await frame.click("[data-pages-create-more]");
  await frame.click("[data-pages-create-menu] [data-pages-templates]");
  await frame.waitFor("document.querySelector('[data-template-default]')");
  assert.match(await text(".pages-template-group"), /^个人模板 Guide Doors East gate, 18:30\. /u);
  await frame.click(".pages-template-group [data-template-default]");
  await frame.waitFor("document.querySelector('.pages-template-row[data-default]')");
  await shot("templates-personal");
  await frame.click("[data-template-publish]");
  await b.waitFor(`document.querySelector('[data-bar-panel=publish] [data-publish-project="${b.projectId}"]')`, 20_000);
  await shot("publish");
  await b.click(`[data-publish-project="${b.projectId}"]`);
  await b.click("[data-publish=send]");
  await b.waitFor("document.querySelector('[data-publish=done]')", 30_000);

  await open(river);
  await frame.waitFor("document.querySelector('[data-pages-new]')");
  await frame.click("[data-pages-create-more]");
  await frame.click("[data-pages-create-menu] [data-pages-templates]");
  await frame.waitFor("document.querySelector('.pages-template-row[data-default]')");
  assert.match(await text(".pages-template-group"), /^已发布到本项目的模板 Guide 第 1 版 · Doors East gate, 18:30\. 默认 /u);
  assert.equal(await frame.evaluate("document.querySelectorAll('[data-template-publish], [data-template-edit]').length"), 0, "a published version is only used here");
  assert.ok((await text(".pages-template-manage a")).includes(zh("workbench.chooser.personal-space")));
  assert.equal(await frame.evaluate("document.querySelector('.pages-template-manage a').getAttribute('href')"), `${personal}/?openPlugin=${PAGES}`);
  await shot("templates-project");
  await frame.evaluate("document.querySelector('[data-pages-template-dialog]').close()");
  await frame.click("[data-pages-new]");
  await frame.waitFor("document.querySelector('.ProseMirror')?.textContent === 'DoorsEast gate, 18:30.'", 20_000);
  assert.equal(await frame.evaluate("document.querySelector('[data-pages-title]').value"), "Guide");
  assert.equal(await frame.evaluate("document.querySelector('[data-pages-is-template]').hidden"), true, "an ordinary document of the project");

  // With a default set, a blank one is in the menu at once, also right after the page is opened again.
  await open(river);
  await frame.click("[data-pages-create-more]");
  await frame.click("[data-pages-new-blank]");
  await frame.waitFor("document.querySelector('[data-pages-stage-workspace]')?.checkVisibility() && document.querySelector('.ProseMirror')?.textContent === ''");
  assert.equal(await frame.evaluate("document.querySelector('[data-pages-title]').value"), "");

  // A save slower than the workbench remembers a press for asks for another one, and says where the template is meanwhile.
  await open(river, document.id);
  await frame.click("[data-pages-more]");
  await frame.click("[data-pages-save-template]");
  await frame.waitFor("document.activeElement.matches('[data-template-name]')");
  await frame.evaluate("document.activeElement.value = 'Slow'");
  await frame.evaluate(SLOW);
  const gate = await sendBarrier(b, [{ urlPattern: "*/pages/*/template", requestStage: "Request" }], "POST");
  try {
    await frame.click("[data-template-store]");
    const saving = await gate.next();
    assert.equal(await text("[data-template-lead]"), zh("pages.status.saving"));
    for (let press = 0; press < 2; press++) {
      for (const type of ["rawKeyDown", "keyUp"]) await b.command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, b.sessionId);
    }
    assert.equal(await frame.evaluate("document.querySelector('[data-pages-template-save]').open && document.querySelector('[data-template-store]').disabled"), true);
    await gate.release(saving);
  } finally { await gate.close(); }
  await frame.waitFor(`document.querySelector('[data-template-store]:enabled')?.textContent === ${JSON.stringify(zh("pages.template.move"))}`);
  assert.equal(await text("[data-template-lead]"), zh("pages.template.move-lead"));
  assert.ok((await text("[data-template-store]")).includes(zh("workbench.chooser.personal-space")));
  const templates = async (space: string) => (await web.get<{ items: { title: string; source: string }[] }>(api(space, "/templates"))).items.filter(item => item.source === "saved").map(item => item.title);
  assert.deepEqual(await templates(river), ["Slow"]);
  await frame.click("[data-template-store]");
  // The workbench says it once the move is done; the page closes its own dialog before that.
  const movedTitle = `${zh("workbench.placement.verb-title", { verb: "", title: "Slow" }).trim()} · `;
  await b.waitFor(`document.body.innerText.includes(${JSON.stringify(movedTitle)})`, 20_000);
  assert.deepEqual([(await templates(personal)).toSorted(), await templates(river)], [["Guide", "Slow"], []]);
});
