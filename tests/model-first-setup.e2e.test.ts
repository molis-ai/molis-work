import { copyTabBeside } from "./fixtures/workbench-bar.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import test from "node:test";
import { artifactSubjectId, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const chrome = sharedGoalChrome();
import { saveImageService } from "./fixtures/image-services.js";
import { saveFirstModel, type GoalBrowser } from "./fixtures/first-model-browser.js";
import { sendBarrier } from "./fixtures/assistant-send-journey.js";
import { startModelStandIn } from "./fixtures/model-stand-in.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./fixtures/review-evidence.js";

/**
 * First-time model setup, the way a person meets it: ask the Assistant with no model configured, follow its pointer to
 * the model settings, pick a provider template, save with a key the provider rejects (a clear reason, nothing saved as
 * working), save with the right key (the connection check passes) and land back on the page that sent them there.
 * The provider is a stand-in on 127.0.0.1; the Host's real connectivity check talks to it.
 */

const goodKey = "stand-in-good-key-0123456789";
const wrongKey = "stand-in-wrong-key-0123456789";

async function saveShot(browser: GoalBrowser, name: string) {
  if (!shouldSaveReviewScreenshots()) return;
  const dir = reviewEvidenceUrl("first-model-setup/");
  await mkdir(dir, { recursive: true });
  const picture = await browser.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, browser.sessionId);
  await writeFile(new URL(name, dir), Buffer.from(picture.data, "base64"));
}

test("sending again after leaving model settings unconfigured keeps the failure and a way back", { timeout: 120_000 }, async t => {
  const standIn = await startModelStandIn(goodKey);
  t.after(() => standIn.close());
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, origin, projectId } = browser;
  await browser.setViewport(1440, 960);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/` }, sessionId));
  const input = "[data-assistant-composer] .mw-composer__input";
  const send = "[data-assistant-composer] [data-composer-send]";
  const settings = "[data-assistant-thread] .assistant-problem a[href]";
  const checkRecovery = async () => {
    const layout = await evaluate<{ space: number; gap: number; visible: boolean; contained: boolean }>(`(() => {
      const message = document.querySelector('.assistant-problem p'), text = document.createRange();
      text.selectNodeContents(message.firstChild);
      const action = message.querySelector('a[href]'), copy = message.querySelector('[data-molis-call-id]');
      const a = action.getBoundingClientRect(), c = copy.getBoundingClientRect();
      return { space: a.top - text.getBoundingClientRect().bottom,
        gap: Math.max(c.left - a.right, c.top - a.bottom),
        visible: [action, copy].every(el => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        }), contained: message.scrollWidth <= message.clientWidth };
    })()`);
    assert.ok(layout.space >= 8 && layout.gap >= 8 && layout.visible && layout.contained, JSON.stringify(layout));
  };
  await waitFor(`document.querySelector('${input}')?.checkVisibility()`);
  await click(input);
  await command("Input.insertText", { text: "你好" }, sessionId);
  await click(send);
  await waitFor(`document.querySelector('${settings}')?.checkVisibility()`, 15_000);
  const work = await evaluate<string>("document.querySelector('[data-assistant-head]').dataset.about");
  await checkRecovery();
  await saveShot(browser, "retry-first.png");
  await click(settings);
  await waitFor("document.querySelector('[data-model-template]') && document.querySelector('[data-settings-return-bar] [data-return-bar-back]')", 15_000);
  await click("[data-settings-return-bar] [data-return-bar-back]");
  await waitFor(`!document.querySelector('[data-cover-chip=settings]') && !document.querySelector('${send}').disabled`);
  assert.equal(await evaluate(`document.querySelector('${input}').value`), "你好");

  // Hold the real refusal to observe the pending row in the same conversation.
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Response" }]);
  try {
    await click(send);
    const response = await barrier.next(15_000);
    assert.ok(response.responseStatusCode! >= 400);
    assert.equal(JSON.parse(response.request.postData!).work_id, work);
    await waitFor("document.querySelector('[data-pending] [role=status] .mw-state-ring')?.checkVisibility()");
    for (const width of [1440, 390]) {
      await browser.setViewport(width, width === 390 ? 844 : 960);
      await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
      const [mark, title, note, ring, label] = await evaluate<{ x: number; y: number; left: number }[]>(`(() => {
        const box = selector => {
          const b = document.querySelector(selector).getBoundingClientRect();
          return { x: b.x + b.width / 2, y: b.y + b.height / 2, left: b.left };
        };
        return ['[data-assistant-head-mark] svg', '[data-assistant-head-title]', '[data-assistant-head-note]',
          '[data-pending] .mw-state-ring', '[data-pending] [role=status] > span:last-child'].map(box);
      })()`);
      assert.ok(Math.abs(mark.y - title.y) < 1 && Math.abs(note.y - title.y) < 1, `header at ${width}px`);
      assert.ok(Math.abs(ring.y - label.y) < 1, `sending indicator at ${width}px`);
      assert.ok(Math.abs(mark.x - ring.x) < 1 && Math.abs(title.left - label.left) < 1, `shared columns at ${width}px`);
      await saveShot(browser, `retry-pending-${width}.png`);
    }
    await barrier.release(response);
    await waitFor(`!document.querySelector('[data-assistant-thread] [data-pending]') && !document.querySelector('${send}').disabled`);
  } finally { await barrier.close(); }
  assert.equal(await evaluate("document.querySelector('[data-assistant-head]').dataset.about"), work);
  assert.equal(await evaluate(`document.querySelector('${input}').value`), "你好");
  assert.equal(await evaluate(`document.querySelectorAll('${settings}').length`), 1, "one settings link after the second refusal");
  await checkRecovery();
  assert.match(await evaluate<string>("document.querySelector('[data-assistant-thread] [role=alert]').innerText"), /模型/u);
  assert.ok(await evaluate(`(() => {
    const row = document.querySelector('.assistant-problem .assistant-card-kicker');
    const center = el => { const b = el.getBoundingClientRect(); return b.top + b.height / 2; };
    return row.checkVisibility() && Math.abs(center(row) - center(row.querySelector('.mw-state-ring'))) < 1;
  })()`), "the error mark is centered with its label");
  await saveShot(browser, "retry-after.png");
  await click(settings);
  await waitFor("document.querySelector('[data-settings-return-bar]')");
  await saveFirstModel(browser, standIn.baseUrl, true);
  await waitFor("!document.querySelector('[data-cover-chip=settings]') && !document.querySelector('.assistant-problem')", 15_000);
  assert.equal(await evaluate(`document.querySelector('${input}').value`), "你好");
  assert.equal(standIn.requests.length, 1, "only the connection check ran, the question is still a draft");
});

test("no model → settings → template → a failing check saves nothing → a passing check returns to the page that asked", { timeout: 120_000 }, async t => {
  const standIn = await startModelStandIn(goodKey);
  t.after(() => standIn.close());
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, origin, projectId } = browser;
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("cognia"));
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false }, sessionId);
  await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
  // The page that asks is Cognia: with no text model, words in its search box offer the link to the settings in place of an answer.
  await browser.web.post(`/projects/${projectId}/api/plugins/${builtinPluginUuid("cognia")}/library/materials`, { title: "Note", body: "Text" });
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("cognia")}` }, sessionId));
  await waitFor(`document.body.dataset.desktopSurface === '${builtinPluginUuid("cognia")}'`);
  await child.waitFor("document.querySelector('[data-cognia-search]')?.checkVisibility()");
  assert.equal(await child.evaluate("document.querySelector('[data-cognia-action=model-settings]')"), null, "nothing is said about a model nobody has asked for");
  await child.click("[data-cognia-search]");
  await child.frameCommand("Input.insertText", { text: "Where is it?" });
  await child.waitFor("document.querySelector('[data-cognia-action=model-settings]')?.checkVisibility()");
  const cogniaState = () => child.evaluate<{ link: boolean; ask: boolean; words: string }>(`({ link: Boolean(document.querySelector('[data-cognia-action=model-settings]')),
    ask: Boolean(document.querySelector('[data-cognia-action=query]')), words: document.querySelector('[data-cognia-search]').value })`);
  assert.deepEqual(await cogniaState(), { link: true, ask: false, words: "Where is it?" }, "with no model, Cognia offers the link and asks nothing");
  const providers = async () => (await (await fetch(origin + "/api/settings/models")).json()) as { providers: unknown[]; health: { status: string }[] };
  const setValue = (selector: string, value: string) => evaluate(`(() => { const field = document.querySelector(${JSON.stringify(selector)});
    field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event('input', { bubbles: true })); })()`);

  // 1. Ask with no model: the Assistant keeps the question and points at the model settings.
  await setValue("[data-assistant-composer] .mw-composer__input", "帮我总结一下这个项目目前的进展");
  await click("[data-assistant-composer] [data-composer-send]");
  await waitFor("/模型/.test(document.querySelector('[data-assistant-thread] .assistant-problem')?.textContent || '')", 10_000);
  const asked = await evaluate<{ surface: string; input: string; work: string }>(`({ surface: document.body.dataset.desktopSurface,
    input: document.querySelector('[data-assistant-composer] .mw-composer__input').value, work: document.querySelector('[data-assistant-work-title]')?.textContent || '' })`);
  assert.equal(asked.input, "帮我总结一下这个项目目前的进展", "the question stays in the input");

  assert.equal(await evaluate(`document.querySelectorAll('[data-assistant-thread] .assistant-problem a[href], [data-assistant-composer] [data-composer-status-action]').length`), 1,
    "the settings link belongs to the failure, not a second settings or retry prompt on the composer");

  // 2. The pointer leads to the model settings, which open over the page. With no provider they offer one-click templates.
  await click("[data-assistant-thread] .assistant-problem a");
  await waitFor("document.querySelector('[data-cover-chip=settings]') && document.querySelector('[data-model-settings] [data-model-template]')", 10_000);
  const templates = await evaluate<string[]>("[...document.querySelectorAll('[data-model-settings] [data-model-template]')].map(button => button.dataset.modelTemplate)");
  assert.ok(templates.includes("deepseek") && templates.includes("anthropic") && templates.includes("openai-compatible") && templates.includes("anthropic-compatible"), `templates: ${templates.join(",")}`);
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true, "no horizontal scrolling");
  await saveShot(browser, "1-no-model-templates.png");

  // 3. One click on a template fills the form; the cursor lands on the key, the only thing left to type.
  await click("[data-model-settings] [data-model-template=deepseek]");
  await waitFor("document.querySelector('[data-model-base-url]')?.value === 'https://api.deepseek.com'");
  assert.deepEqual(await evaluate(`({ name: document.querySelector('[data-model-name]').value, format: document.querySelector('[data-model-api-format]').value,
    model: document.querySelector('[data-model-rows] [data-model-id]').value, key: document.querySelector('[data-model-api-key]').value,
    focus: document.activeElement?.hasAttribute('data-model-api-key'), chosen: document.querySelector('[data-model-template=deepseek]').getAttribute('aria-pressed') })`),
  { name: "DeepSeek", format: "openai-chat-completions", model: "deepseek-flash", key: "", focus: true, chosen: "true" });
  await saveShot(browser, "2-template-chosen.png");

  // 4. The stand-in plays the provider: point the template at it and offer a key it rejects.
  await setValue("[data-model-base-url]", standIn.baseUrl);
  await setValue("[data-model-api-key]", wrongKey);
  // When the kept question wraps beside the return control, the settings must scroll clear of the input.
  const edges = await evaluate<{ form: number; input: number }>(`(() => ({
    form: document.querySelector('[data-model-settings]').closest('[data-settings-stage-body]').getBoundingClientRect().bottom,
    input: document.querySelector('[data-assistant-island]').getBoundingClientRect().top
  }))()`);
  assert.ok(edges.form <= edges.input, `the settings end at ${edges.form}, above the input at ${edges.input}`);
  await click("[data-model-save-check]");
  await waitFor("document.querySelector('[data-model-status]')?.hasAttribute('data-failed')", 15_000);
  const failure = await evaluate<{ text: string; live: string | null; visible: boolean; key: string; base: string; open: string | undefined }>(`(() => {
    const line = document.querySelector('[data-model-status]'), box = line.getBoundingClientRect();
    return { text: line.textContent, live: line.getAttribute('aria-live'), visible: box.top >= 0 && box.bottom <= innerHeight,
      key: document.querySelector('[data-model-api-key]').value, base: document.querySelector('[data-model-base-url]').value,
      open: document.querySelector('[data-cover-chip]')?.dataset.coverChip }; })()`);
  // The status line says nothing was saved; why is said under the key itself (plan A, ASC-62).
  assert.match(failure.text, /还未保存，已输入的内容仍保留/);
  const refusal = await evaluate<string>("document.querySelector('[data-model-key-field] [data-model-key-error]')?.textContent || ''");
  assert.match(refusal, /DeepSeek 拒绝了这个密钥/);
  assert.equal(`${failure.text}${refusal}`.includes(wrongKey), false, "the reason never quotes the key");
  assert.equal(failure.live, "assertive");
  assert.equal(failure.visible, true, "the reason is on screen where the person is looking");
  assert.equal(failure.key, wrongKey, "what was typed is still there");
  assert.equal(failure.base, standIn.baseUrl);
  assert.equal(failure.open, "settings", "a failed check keeps the person in the settings");
  const afterFailure = await providers();
  assert.deepEqual(afterFailure.providers, [], "nothing was saved as working");
  assert.deepEqual(await (await fetch(origin + "/api/settings/connectors/connections?service_id=model-api")).json(), { connections: [] }, "the rejected key did not become a connection");
  assert.equal(standIn.requests.length, 1);
  assert.equal(standIn.requests[0]!.offeredKey, wrongKey);
  await saveShot(browser, "3-check-failed.png");

  // 5. The right key: the check passes, the provider is saved, and the settings give way to the page that asked.
  await setValue("[data-model-api-key]", goodKey);
  await click("[data-model-save-check]");
  await waitFor("!document.querySelector('[data-cover-chip]')", 15_000);
  const back = await evaluate<{ surface: string; input: string; work: string; toast: string; leaked: boolean }>(`({ surface: document.body.dataset.desktopSurface,
    input: document.querySelector('[data-assistant-composer] .mw-composer__input').value, work: document.querySelector('[data-assistant-work-title]')?.textContent || '',
    toast: document.querySelector('[data-toast]')?.textContent || '', leaked: document.documentElement.outerHTML.includes(${JSON.stringify(goodKey)}) })`);
  assert.deepEqual({ surface: back.surface, input: back.input, work: back.work }, asked, "the page shows what it showed before settings opened");
  assert.match(back.toast, /模型已连接/);
  // The page the person returns to agrees with the toast: the failed card is gone and Cognia offers its model actions.
  assert.equal(await evaluate("document.querySelector('[data-assistant-thread] .assistant-problem')"), null, "the card that pointed at the settings is gone");
  await child.waitFor("document.querySelector('[data-cognia-action=query]')?.checkVisibility()", 10_000);
  assert.deepEqual(await cogniaState(), { link: false, ask: true, words: "Where is it?" }, "Cognia read the model again, and the words are still there to ask");
  assert.equal(back.leaked, false, "the key is nowhere in the page");
  const saved = await providers();
  assert.equal(saved.providers.length, 1);
  assert.deepEqual(saved.health.map(entry => entry.status), ["ready"]);
  assert.equal(standIn.requests.length, 2, "one check per save");
  assert.equal(standIn.requests[1]!.offeredKey, goodKey);
  assert.equal(standIn.requests[1]!.model, "deepseek-flash");
  await saveShot(browser, "4-back-on-the-page.png");

  // Project changes schedule knowledge.organize on this same Home model. Wait for its real card before the rename so the
  // foreground count cannot pass merely because the background timer has not fired yet (specs/project-knowledge §5).
  const prefix = `/projects/${projectId}`;
  const imported = await browser.web.post<ArtifactReference>(prefix + "/api/artifacts/import", {
    source: "file", filename: "model-setup-background.md", content: "# 模型设置资料\n\n这是隔离项目中供后台整理的合成资料。",
  });
  type States = { states: Array<{ kind: string; id: string; state: string }>; listing: boolean };
  const subjectId = artifactSubjectId(imported);
  let listed = await browser.web.get<States>(prefix + "/api/knowledge/states");
  const card = () => listed.states.find(row => row.kind === "artifact" && row.id === subjectId);
  for (const until = Date.now() + 30_000; Date.now() < until && (listed.listing || !card() || listed.states.some(row => row.state === "pending"));) {
    await new Promise(resolve => setTimeout(resolve, 100));
    listed = await browser.web.get<States>(prefix + "/api/knowledge/states");
  }
  // K01-01: the actual configured provider must receive the background card request.
  assert.equal(card()?.state, "ready", "the Home's real organizer received a valid card from the configured provider");
  assert.equal(standIn.requests.length, 2, "background organization does not consume a connection check");

  // 6. A later visit to the same settings is the ordinary page: the provider is listed, and saving a rename does not call the provider.
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?settings=models` }, sessionId));
  await waitFor("document.querySelector('[data-cover-chip=settings]') && document.querySelector('[data-model-provider]')", 10_000);
  assert.equal(await evaluate("document.querySelector('[data-model-detail-empty]')"), null);
  await click("[data-model-provider]");
  await waitFor("document.querySelector('[data-model-detail]')");
  await click(".model-advanced > summary");
  await setValue("[data-model-name]", "改了名字");
  await click("[data-model-save]");
  await waitFor("/连接检查通过|已保存/.test(document.querySelector('[data-model-status]')?.textContent || '')", 10_000);
  assert.equal(await evaluate("document.querySelector('[data-model-status]').textContent.includes('连接检查通过')"), false, "a rename is not a connection check");
  assert.equal(standIn.requests.length, 2);
  assert.equal(await evaluate("document.querySelector('[data-cover-chip]')?.dataset.coverChip"), "settings", "a second provider or a rename does not send the person anywhere");
});

test("分组选择支持免密钥接入、保留草稿、手动配置、管理和撤销移除", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, origin } = browser;
  const saved = async () => (await (await fetch(origin + "/api/settings/models")).json()).providers;
  const visible = (selector: string) => waitFor(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`, 10_000);
  const shot = async (name: string) => {
    if (!shouldSaveReviewScreenshots()) return;
    const dir = reviewEvidenceUrl("first-model-setup/");
    await mkdir(dir, { recursive: true });
    await writeFile(new URL(name + ".png", dir),
      Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  };
  const resize = (width: number) => command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 500 }, sessionId);
  await resize(1280);
  await navigate(() => command("Page.navigate", { url: origin + "/settings/models" }, sessionId));
  await visible("[data-model-template=ollama]");
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.model-templates')].map(group =>
    [...group.querySelectorAll('[data-model-template]')].map(b => b.dataset.modelTemplate))`),
  [["anthropic", "openai", "deepseek", "minimax", "qwen", "kimi", "glm", "openrouter", "gemini"],
    ["ollama", "lm-studio"], ["anthropic-compatible", "openai-compatible"], ["openai-images", "gemini-images", "compatible-images"]]);
  assert.equal(await evaluate(`[...document.querySelectorAll('.model-option svg[data-brand]')].every(svg =>
    svg.getBBox().width > 0 && getComputedStyle(svg).stroke === 'none')`), true, "brand shapes render without the line icons' outline");
  await shot("grouped");
  const scheme = (value: string) => command("Emulation.setEmulatedMedia", { features: [
    { name: "prefers-color-scheme", value }, { name: "prefers-reduced-motion", value: "reduce" },
  ] }, sessionId);
  await scheme("dark");
  await waitFor("document.documentElement.dataset.resolvedTheme === 'dark'");
  await shot("grouped-dark");
  await scheme("light");
  await waitFor("document.documentElement.dataset.resolvedTheme === 'light'");
  for (const width of [820, 390, 320]) {
    await resize(width);
    assert.equal(await evaluate(`[...document.querySelectorAll('[data-model-template]')].every(b =>
      b.getBoundingClientRect().width >= 44 && b.getBoundingClientRect().height >= 44 && b.scrollWidth <= b.clientWidth + 1)
      && document.documentElement.scrollWidth <= innerWidth`), true, `choices fit at ${width}`);
    if (width === 390) await shot("grouped-phone");
  }
  await resize(1280);
  await evaluate("document.querySelector('[data-model-template=ollama]').focus()");
  const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
  await command("Input.dispatchKeyEvent", { ...enter, type: "keyDown", text: "\r", unmodifiedText: "\r" }, sessionId);
  await command("Input.dispatchKeyEvent", { ...enter, type: "keyUp" }, sessionId);
  await visible("[data-model-id]");
  assert.equal(await evaluate(`document.activeElement.matches('[data-model-id]') &&
    document.querySelector('[data-model-no-key]').checked && !document.querySelector('[data-model-api-key]').checkVisibility()`), true);
  await shot("local");
  const localModelId = "qwen3:8b-R&D";
  await evaluate(`(() => { const field = document.querySelector('[data-model-id]'); field.value = ${JSON.stringify(localModelId)};
    field.dispatchEvent(new Event('input', { bubbles:true })); })()`);
  await click("[data-model-add]");
  await visible("[data-model-row]:nth-child(2) [data-model-id]");
  assert.equal(await evaluate("document.activeElement.matches('[data-model-row]:nth-child(2) [data-model-id]')"), true);
  await click("[data-model-row]:nth-child(2) [data-model-options-toggle]");
  await click("[data-model-row]:nth-child(2) [data-model-remove]");
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('[data-model-rows] [data-model-id]'), field => field.value)"), [localModelId]);
  assert.equal(await evaluate("document.activeElement === document.querySelector('[data-model-id]')"), true, "focus returns to the remaining model");
  await click("[data-model-choose]");
  await visible("[data-model-resume]");
  assert.equal(await evaluate("document.activeElement.dataset.modelTemplate"), "ollama");
  await click("[data-model-resume]");
  await click("[data-model-choose]");
  await click("[data-model-template=openai]");
  await visible("[data-model-status][data-failed]");
  assert.equal(await evaluate("document.querySelector('[data-model-id]').value"), localModelId, "switching does not silently lose the draft");
  assert.deepEqual(await saved(), []);
  await click("[data-model-save]");
  await visible("[data-model-provider]");
  const [local] = await saved();
  assert.equal(local.auth_mode, "none");
  assert.equal(local.models[0].model_id, localModelId);
  assert.equal(await evaluate("document.querySelector('[data-model-provider] .model-provider-name small').textContent"),
    localModelId, "the list displays the saved model ID verbatim, including the ampersand");
  assert.match(await evaluate<string>("document.querySelector('[data-model-provider]').textContent"), /Ollama[\s\S]*qwen3:8b[\s\S]*未检查/);
  await shot("configured");
  await click("[data-model-choose]");
  await click("[data-model-add-provider]");
  await visible("[data-model-name]");
  assert.equal(await evaluate("document.activeElement.matches('[data-model-name]')"), true);
  assert.deepEqual(await evaluate("Array.from(document.querySelector('[data-model-api-format]').options, o => o.value)"),
    ["anthropic-messages", "openai-chat-completions", "openai-images", "gemini-images", "openai-transcriptions", "typesafe"]);
  await shot("manual");
  await click("[data-model-discard]");
  await visible("[data-model-provider]");
  assert.deepEqual(await saved(), [local], "cancelling a new provider leaves the saved one unchanged");
  await click("[data-model-provider]");
  await visible("[data-model-back]");
  await click("[data-model-back]");
  await visible("[data-model-provider]");
  assert.equal(await evaluate("document.activeElement.dataset.modelProvider"), local.provider_id);
  await click("[data-model-provider]");
  await visible("[data-model-provider-remove]");
  await click("[data-model-provider-remove]");
  await visible("[data-model-undo-remove]");
  assert.deepEqual(await saved(), []);
  await click("[data-model-undo-remove]");
  await visible("[data-model-detail]");
  const [restored] = await saved();
  assert.equal(restored.provider_id, local.provider_id);
  assert.equal(restored.auth_mode, "none");
  assert.deepEqual(restored.models, local.models);

  // Manual TypeSafe connections can use the service default without adding a model.
  await click("[data-model-back]");
  await visible("[data-model-choose]");
  await click("[data-model-choose]");
  await click("[data-model-add-provider]");
  await visible("[data-model-name]");
  const manualId = await evaluate<string>("document.querySelector('[data-model-detail]').dataset.modelDetail");
  await evaluate(`(() => {
    for (const [name, value] of Object.entries({name:"判定服务", "base-url":"https://judge.example.test/v1",
      "api-format":"typesafe", "api-key":"stand-in-judge-key"})) {
      const field = document.querySelector('[data-model-' + name + ']');
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles:true }));
      field.dispatchEvent(new Event('change', { bubbles:true }));
    }
  })()`);
  await click("[data-model-save]");
  await visible(`[data-model-provider="${manualId}"]`);
  const manual = (await saved()).find((entry: { provider_id: string }) => entry.provider_id === manualId);
  assert.equal(manual.api_format, "typesafe");
  assert.deepEqual(manual.models, [], "the Host can resolve its default without a fabricated ID");
  await click(`[data-model-provider="${manualId}"]`);
  await visible("[data-model-add]");
  assert.equal(await evaluate("document.querySelector('[data-model-api-format]').value"), "typesafe");
  assert.equal(await evaluate("document.querySelector('[data-model-rows] [data-model-id]')"), null);
  assert.equal(await evaluate("document.documentElement.outerHTML.includes('stand-in-judge-key')"), false);
});

test("decision 126: 生图 is a line of the model settings: with no image service it leads to adding one, then the one in use is picked there and taken back", { timeout: 90_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, origin, homeDirectory } = browser;
  await command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await saveImageService(homeDirectory, { provider_id: "text-only", name: "Text only", api_format: "openai-chat-completions", base_url: "https://text.example.com/v1", model: "text-1", key: "fixture-text-key" });
  const open = async () => { await navigate(() => command("Page.navigate", { url: origin + "/settings/models" }, sessionId)); await waitFor("document.querySelector('[data-model-image]')?.checkVisibility()", 15_000); };
  await open();
  const add = "[data-model-image] [data-model-choose=image]";
  assert.equal(await evaluate("document.querySelector('[data-model-image] select')"), null);
  await click(add);
  // The step it leads to starts at the image services, not at the first text one.
  await waitFor("document.activeElement?.dataset.modelTemplate === 'openai-images'");
  await click("[data-model-template=openai-images]");
  await waitFor("document.querySelector('[data-model-id]')?.checkVisibility()");
  assert.deepEqual(await evaluate("[document.querySelector('[data-model-api-format]').value, document.querySelector('[data-model-base-url]').value]"), ["openai-images", "https://api.openai.com/v1"]);
  await evaluate(`(() => { const field = document.querySelector('[data-model-api-key]'); field.value = 'fixture-image-line-key'; field.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click("[data-model-save]");
  const line = "[data-model-image-choice]", now = () => evaluate<string>("document.querySelector('[data-model-image] [data-mw-select-label]')?.textContent ?? ''");
  await waitFor(`!!document.querySelector(${JSON.stringify(line)})`, 15_000);
  const first = await now();
  assert.match(first, /gpt-image-1\.5/, "the service just saved makes the pictures");
  const { model } = await saveImageService(homeDirectory, { provider_id: "zz-studio", name: "Studio", base_url: "https://studio.example.com/v1", model: "draw", key: "fixture-studio-key" });
  await open();
  assert.equal(await now(), first, "another service does not take over by itself");
  const pick = () => evaluate(`(() => { const select = document.querySelector(${JSON.stringify(line)}); select.value = ${JSON.stringify(JSON.stringify([model.provider_id, model.model_id]))}; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await pick();
  await waitFor("/生图已改用 Studio/.test(document.querySelector('.mw-toast')?.textContent ?? '')");
  await click(".mw-toast .mw-toast__action");
  await waitFor(`document.querySelector(${JSON.stringify(line)})?.selectedOptions[0].textContent === ${JSON.stringify(first)}`);
  await pick();
  await waitFor(`document.querySelector(${JSON.stringify(line + ":not(:disabled)")})?.selectedOptions[0].textContent === "Studio · draw"`);
  await open();
  assert.equal(await now(), "Studio · draw", "kept after the page is read again");
  if (shouldSaveReviewScreenshots()) {
    const dir = reviewEvidenceUrl("first-model-setup/"); await mkdir(dir, { recursive: true });
    await writeFile(new URL("image-line.png", dir), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  }
});

test("the templates fit a phone: they wrap, nothing scrolls sideways, and a chosen template fills the form", { timeout: 60_000 }, async t => {
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, click, origin, projectId } = browser;
  await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, sessionId);
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?settings=models` }, sessionId));
  await waitFor("document.querySelector('[data-model-settings] [data-model-template]')", 15_000);
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  const small = await evaluate<number>("Math.min(...[...document.querySelectorAll('[data-model-template]')].map(button => button.getBoundingClientRect().height))");
  assert.ok(small >= 44, `touch targets are at least 44px, the smallest is ${small}`);
  await click("[data-model-template=openai-compatible]");
  await waitFor("document.querySelector('[data-model-template=openai-compatible]')?.getAttribute('aria-pressed') === 'true'");
  assert.equal(await evaluate("document.querySelector('[data-model-api-format]').value"), "openai-chat-completions");
  assert.equal(await evaluate("document.querySelector('[data-model-base-url]').value"), "", "a generic format leaves the address to the person");
  assert.equal(await evaluate("document.activeElement.hasAttribute('data-model-base-url')"), true);
  assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
  if (shouldSaveReviewScreenshots()) {
    const shot = reviewEvidenceUrl("first-model-setup/"); await mkdir(shot, { recursive: true });
    await writeFile(new URL("5-phone-template.png", shot), Buffer.from((await command<{ data: string }>("Page.captureScreenshot", { format: "png" }, sessionId)).data, "base64"));
  }
});

test("Cognia in a pane beside the page: its settings link opens the settings over the panes, and the first model reaches the pane and the page", { timeout: 120_000 }, async t => {
  const standIn = await startModelStandIn(goodKey);
  t.after(() => standIn.close());
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, origin, projectId } = browser;
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("cognia"), undefined, `[data-tab-pane]:nth-of-type(1) iframe[data-plugin-frame="${builtinPluginUuid("cognia")}"]`);
  const paneView = await pluginFrameBrowser(t, browser, builtinPluginUuid("cognia"), undefined, `[data-tab-pane]:nth-of-type(2) iframe[data-plugin-frame="${builtinPluginUuid("cognia")}"]`);
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false }, sessionId);
  const { material } = await browser.web.post<{ material: { id: string } }>(`/projects/${projectId}/api/plugins/${builtinPluginUuid("cognia")}/library/materials`, { title: "Note", body: "Text" });
  await navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${builtinPluginUuid("cognia")}` }, sessionId));
  await child.waitFor("document.querySelector('[data-cognia-search]')?.checkVisibility()");
  await copyTabBeside(browser);
  const offered = "document.querySelector('[data-cognia-ask-slot] [data-cognia-action]')?.dataset.cogniaAction ?? null";
  for (const view of [child, paneView]) {
    await view.waitFor("document.querySelector('[data-cognia-search]')?.checkVisibility()", 20_000);
    if (await view.evaluate("!document.querySelector('[data-cognia-search]').value")) { await view.click("[data-cognia-search]"); await view.frameCommand("Input.insertText", { text: "Where?" }); }
    await view.waitFor(`(${offered}) === 'model-settings'`, 20_000);
  }
  const both = async () => ({ page: await child.evaluate<string | null>(offered), pane: await paneView.evaluate<string | null>(offered) });
  assert.deepEqual(await both(), { page: "model-settings", pane: "model-settings" });

  // The pane's own link is relayed to the page, which opens the settings over the panes.
  await paneView.click("[data-cognia-action=model-settings]");
  await waitFor("document.body.dataset.desktopSurface === 'settings'", 10_000);
  await saveFirstModel(browser, standIn.baseUrl);
  await waitFor("document.body.dataset.desktopSurface !== 'settings'", 15_000);
  assert.match(await evaluate<string>("document.querySelector('[data-toast]')?.textContent || ''"), /模型已连接/, "the pane's link was a page's way of sending the person: the settings give way to the panes");
  await paneView.waitFor(`(${offered}) === 'query'`, 10_000);
  await child.waitFor(`(${offered}) === 'query'`, 10_000);
  assert.deepEqual(await both(), { page: "query", pane: "query" }, "the pane in its own frame and the page both read the model again");
  await paneView.evaluate("document.querySelector('[data-cognia-search]').select()");
  await paneView.frameCommand("Input.insertText", { text: "Text" });
  await paneView.waitFor(`document.querySelector('[data-cognia-select="${material.id}"]')?.checkVisibility()`);
  await paneView.click(`[data-cognia-select="${material.id}"]`);
  assert.equal(await paneView.evaluate("document.querySelector('[data-cognia-action=synthesize]').disabled"), false);
});

test("settings reached by address (a new tab from onboarding) stay where they are after the first model: no page here sent the person", { timeout: 120_000 }, async t => {
  const standIn = await startModelStandIn(goodKey);
  t.after(() => standIn.close());
  const browser = await openGoalBrowser(t, "seeded", undefined, undefined, undefined, undefined, { chrome });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, navigate, origin } = browser;
  await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false }, sessionId);
  // A link that opens in a new tab is a plain address; with a project it lands in that project's workbench with the settings open.
  await navigate(() => command("Page.navigate", { url: `${origin}/settings/models` }, sessionId));
  await waitFor("document.querySelector('[data-cover-chip=settings]') && document.querySelector('[data-model-settings] [data-model-template]')", 15_000);
  await saveFirstModel(browser, standIn.baseUrl);
  await waitFor("/已保存/.test(document.querySelector('[data-model-status]')?.textContent || '') && !document.querySelector('[data-model-settings] button[type=submit]')?.disabled", 15_000);
  await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.deepEqual(await evaluate(`({ cover: document.querySelector('[data-cover-chip]')?.dataset.coverChip, toast: document.querySelector('[data-toast]')?.textContent || '' })`),
    { cover: "settings", toast: "" }, "the cover is still open and says nothing about carrying on: the page that waits is in the other tab");
  assert.equal(((await (await fetch(origin + "/api/settings/models")).json()) as { providers: unknown[] }).providers.length, 1);
});
