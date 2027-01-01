import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { after, type TestContext } from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

// Dictation in the Assistant's input of a real Workbench page (120-2, docs/design/whole-product `mic-first`…`voice-fail`). The page's port to the
// Host is replaced by one the test speaks for, so no microphone is opened; the service behind it is tests/voice-input.test.ts's.

const EVIDENCE = resolve(".impeccable/qa/review/voice-120-2");
let shared: Promise<{ dir: string; harness: ChromeHarness | null }> | undefined;
const chrome = async () => (await (shared ??= (async () => {
  const dir = await mkdtemp(join(tmpdir(), "voice-e2e-chrome-"));
  return { dir, harness: await ChromeHarness.start(dir, { describe: "document.querySelector('.mw-voice')?.outerHTML ?? 'no dictation'" }) };
})())).harness;
after(async () => { const run = await shared?.catch(() => undefined); if (run) { await run.harness?.close(); await rm(run.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } });

const DEVICE = { kind: "device" }, SERVICE = { provider_id: "p", model_id: "whisper", title: "Studio · whisper", origin: "https://voice.example.org" };
const READY = { availability: { available: true, route: DEVICE }, device: true, services: [SERVICE], chosen: null };

async function open(t: TestContext, options: { locale?: "zh" | "en" | "ja"; settings?: unknown; introduced?: boolean; place?: "project" | "personal" } = {}) {
  const browser = await chrome();
  if (!browser) { t.skip("Chrome is required for the unified input"); return null; }
  const context = await browser.context();
  t.after(() => context.close());
  const f = await serveHomeRuntime(t, {}), project = options.place === "personal" ? await f.personal() : await f.project("放映会"), page = await context.page();
  await page.command("Page.enable");
  await page.viewport(1280, 800);
  await Promise.all([
    browser.event("Page.loadEventFired", (_, sessionId) => sessionId === page.sessionId),
    page.command("Page.navigate", { url: `${f.origin}/locale?lang=${options.locale ?? "zh"}&next=${encodeURIComponent(`/projects/${encodeURIComponent(project.project_id)}/`)}` }),
  ]);
  await page.wait("globalThis.molisVoicePort && globalThis.molisComposerProgram && document.querySelector('[data-assistant-composer] [data-composer-voice]')");
  assert.equal(await page.evaluate("globalThis.molisVoicePort.settings().then(now => typeof now.availability.available)"), "boolean", "the page's own port reaches the Host from a project's page");
  await page.evaluate(`(() => {
    ${options.introduced === false ? "localStorage.removeItem('molis:voice-introduced')" : "localStorage.setItem('molis:voice-introduced', '1')"};
    const voice = globalThis.voice = { settings: ${JSON.stringify(options.settings ?? READY)}, chosen: [], sent: [], open: 0 };
    Object.assign(globalThis.molisVoicePort, {
      settings: async () => voice.settings,
      choose: async service => { voice.chosen.push(service); return voice.settings = { ...voice.settings, chosen: service, availability: { available: true, route: service ? { kind: "service", title: service.title, host: "voice.example.org" } : ${JSON.stringify(DEVICE)} } }; },
      open: tell => { voice.open++; voice.tell = tell; queueMicrotask(() => tell({ type: "ready", availability: voice.settings.availability, chosen: voice.settings.chosen })); return { send: message => voice.sent.push(message), close: () => { voice.open--; } }; },
      openModelSettings: () => { voice.settingsOpened = true; },
    });
  })()`);
  const field = "[data-assistant-composer] textarea", act = (name: string) => page.click(`[data-voice-act="${name}"]`);
  const tell = (message: unknown) => page.evaluate(`voice.tell(${JSON.stringify(message)})`);
  const text = () => page.evaluate<string>(`document.querySelector(${JSON.stringify(field)}).value`);
  const type = async (words: string) => { await page.click(field); await page.command("Input.insertText", { text: words }); };
  const caret = (at: number) => page.evaluate(`document.querySelector(${JSON.stringify(field)}).setSelectionRange(${at}, ${at})`);
  const mic = () => page.click("[data-assistant-composer] [data-composer-voice]");
  const sent = () => page.evaluate<Array<{ type: string; language?: string }>>("voice.sent");
  const sendable = () => page.evaluate<boolean>("[...document.querySelectorAll('[data-assistant-composer] [data-composer-send]')].some(one => !one.disabled)");
  const record = async () => { await mic(); await page.wait("voice.sent?.some(one => one.type === 'start')"); await tell({ type: "recording", route: DEVICE, seconds: 2, level: 0.6 }); await page.wait("document.querySelector('[data-voice-act=finish]')"); };
  const shot = async (name: string) => { await mkdir(EVIDENCE, { recursive: true }); await page.screenshot?.(join(EVIDENCE, `${name}.png`)); };
  return { page, act, tell, text, type, caret, mic, sent, sendable, record, field, shot };
}

test("VOICE-01: the first press says what happens; then the words go where the caret was, and nothing is sent", { timeout: 120_000 }, async t => {
  const c = await open(t, { introduced: false }); if (!c) return;
  await c.type("发给志愿者。");
  await c.caret(0);
  await c.mic();
  await c.page.wait("document.querySelector('.mw-voice--card [data-voice-act=begin]')");
  assert.match(await c.page.evaluate<string>("document.querySelector('.mw-voice--card').textContent"), /在这台 Mac 上听写.*录音不会写入磁盘，转写完成后自动删除/s);
  assert.deepEqual(await c.sent(), [], "nothing listens before the person agreed");
  await c.shot("first");
  await c.act("begin");
  await c.page.wait("voice.sent.length");
  assert.deepEqual(await c.sent(), [{ type: "start", language: "zh-CN" }], "in the language of the page");
  for (const [index, level] of [0.2, 0.9, 0.5, 0.7].entries()) await c.tell({ type: "recording", route: DEVICE, seconds: index, level });
  await c.page.wait("document.querySelector('[data-voice-time]')?.textContent === '00:03'");
  assert.equal(await c.sendable(), false, "a half-said message cannot be sent");
  assert.equal(await c.page.evaluate("document.activeElement?.dataset.voiceAct"), "finish", "the keyboard is on what comes next");
  await c.shot("recording");
  await c.act("finish");
  assert.deepEqual((await c.sent()).at(-1), { type: "finish" });
  await c.tell({ type: "transcribing", route: DEVICE });
  assert.equal(await c.page.evaluate("document.querySelector('[data-assistant-composer] [data-composer-voice]').checkVisibility()"), false, "one recording at a time");
  await c.shot("transcribing");
  await c.tell({ type: "text", text: "周六提前半小时开门。" });
  await c.page.wait("!document.querySelector('.mw-voice')");
  assert.equal(await c.text(), "周六提前半小时开门。发给志愿者。");
  assert.equal(await c.page.evaluate("voice.open"), 0, "the connection is let go");
  assert.equal(await c.sendable(), true, "the person sends it themself");
  await c.record();
  assert.equal(await c.page.evaluate("Boolean(document.querySelector('.mw-voice--card'))"), false, "it is said once");
});

test("VOICE-02: words that come back to a changed draft wait for the person, and never overwrite it", { timeout: 120_000 }, async t => {
  const c = await open(t); if (!c) return;
  await c.type("甲");
  await c.record();
  await c.act("finish");
  await c.tell({ type: "transcribing", route: DEVICE });
  await c.type("乙");
  await c.tell({ type: "text", text: "<b>说的话</b>" });
  await c.page.wait("document.querySelector('[data-voice-act=insert]')");
  assert.equal(await c.text(), "甲乙");
  assert.equal(await c.page.evaluate("document.querySelector('.mw-voice__state').textContent"), "<b>说的话</b>", "shown as it was said");
  assert.equal(await c.sendable(), false);
  await c.shot("ready");
  await c.page.evaluate(`document.querySelector(${JSON.stringify(c.field)}).setSelectionRange(1, 2, 'backward')`);
  await c.act("insert");
  assert.equal(await c.text(), "甲<b>说的话</b>乙");
});

test("manual insertion keeps every selected word at either end of a selection", { timeout: 120_000 }, async t => {
  const c = await open(t); if (!c) return;
  await c.type("周末看展");
  for (const direction of ["backward", "forward"] as const) {
    const before = await c.text();
    await c.page.evaluate("voice.sent.length = 0");
    await c.record(); await c.act("finish");
    await c.tell({ type: "transcribing", route: DEVICE });
    await c.type("。");
    const edited = await c.text();
    assert.equal(edited.length, before.length + 1);
    await c.tell({ type: "text", text: "一起" });
    await c.page.wait("document.querySelector('[data-voice-act=insert]')");
    await c.page.evaluate(`document.querySelector(${JSON.stringify(c.field)}).setSelectionRange(2, 4, "${direction}")`);
    await c.act("insert");
    const at = direction === "backward" ? 2 : 4;
    assert.equal(await c.text(), edited.slice(0, at) + "一起" + edited.slice(at));
    assert.equal(await c.page.evaluate("voice.open"), 0);
    assert.equal(await c.sendable(), true);
  }
});

test("VOICE-03: a failure keeps the recording for another try; Escape lets everything go and leaves the draft", { timeout: 120_000 }, async t => {
  const c = await open(t); if (!c) return;
  await c.type("原稿");
  await c.record();
  await c.act("finish");
  await c.tell({ type: "transcribing", route: DEVICE });
  await c.tell({ type: "failed", code: "voice.not_transcribed", text_key: "", message: "没转成文字。", retry: true });
  await c.page.wait("document.querySelector('[data-voice-act=retry]')");
  await c.shot("failed");
  await c.act("retry");
  assert.deepEqual((await c.sent()).at(-1), { type: "retry" });
  await c.tell({ type: "transcribing", route: DEVICE });
  await c.page.click(c.field);
  await c.page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await c.page.wait("!document.querySelector('.mw-voice')");
  assert.equal(await c.page.evaluate("voice.open"), 0, "the connection closed, which lets the recording go");
  await c.tell({ type: "text", text: "迟到的字" });
  assert.equal(await c.text(), "原稿");
});

test("VOICE-04: a recording that ended by itself is not put in without the person", { timeout: 120_000 }, async t => {
  const c = await open(t); if (!c) return;
  await c.record();
  await c.tell({ type: "recording", route: { kind: "service", title: "S", host: "voice.example.org" }, seconds: 6000, level: 0, seconds_left: 12 });
  await c.page.wait("/剩余 12 秒/.test(document.querySelector('.mw-voice__note')?.textContent)");
  await c.tell({ type: "transcribing", route: DEVICE });
  await c.tell({ type: "text", text: "说到一半" });
  await c.page.wait("document.querySelector('[data-voice-act=insert]')");
  assert.equal(await c.text(), "");
});

test("VOICE-05: another service is chosen only where its address is shown, and a refused microphone says where to allow it", { timeout: 120_000 }, async t => {
  const c = await open(t, { introduced: false }); if (!c) return;
  await c.mic();
  await c.page.wait("document.querySelector('[data-voice-act=services]')");
  await c.act("services");
  await c.act("service:0");
  assert.match(await c.page.evaluate<string>("document.querySelector('.mw-voice--card').textContent"), /voice\.example\.org/);
  await c.shot("service");
  assert.deepEqual(await c.page.evaluate("voice.chosen"), []);
  await c.act("agree");
  await c.page.wait("voice.sent.length");
  assert.deepEqual(await c.page.evaluate("voice.chosen"), [SERVICE]);
  await c.tell({ type: "failed", code: "voice.microphone_denied", text_key: "", message: "麦克风没有开启。", retry: false });
  await c.page.wait("document.querySelector('[data-voice-act=allow]')");
  await c.shot("denied");
  await c.act("allow");
  await c.page.wait("voice.sent.some(one => one.type === 'open_settings')");
  await c.act("dismiss");
  assert.equal(await c.page.evaluate(`document.activeElement === document.querySelector(${JSON.stringify(c.field)})`), true, "back to typing");
});

test("VOICE-06: an older system says what it needs and where to get it, in three languages and on a phone", { timeout: 180_000 }, async t => {
  for (const [locale, needs] of [["zh", /macOS 26/], ["en", /macOS 26/], ["ja", /macOS 26/]] as const) {
    await t.test(locale, async sub => {
      const c = await open(sub, { locale, settings: { availability: { available: false, problem: "service_required" }, device: false, services: [], chosen: null } }); if (!c) return;
      await c.page.viewport(390, 780);
      await c.mic();
      await c.page.wait("document.querySelector('.mw-voice--card')");
      assert.match(await c.page.evaluate<string>("document.querySelector('.mw-voice--card').textContent"), needs);
      const inside = await c.page.evaluate<boolean>("(() => { const at = document.querySelector('.mw-voice--card').getBoundingClientRect(); return at.left >= 0 && at.right <= innerWidth && at.top >= 0; })()");
      assert.equal(inside, true, `${locale}: the card is inside the window`);
      await c.shot(`older-${locale}`);
      await c.act("settings");
      assert.equal(await c.page.evaluate("voice.settingsOpened"), true);
    });
  }
});

test("VOICE-07: when the chosen service cannot be used, this Mac is one press away and nothing was recorded", { timeout: 120_000 }, async t => {
  const c = await open(t, { settings: { availability: { available: false, problem: "service_unavailable" }, device: true, services: [], chosen: null } }); if (!c) return;
  await c.mic();
  await c.page.wait("document.querySelector('.mw-voice--card [data-voice-act=device]')");
  assert.deepEqual(await c.sent(), []);
  await c.act("device");
  await c.page.wait("voice.sent.some(one => one.type === 'start')");
  assert.deepEqual(await c.page.evaluate("voice.chosen"), [null]);
});

test("VOICE-08: a page that takes the input while recording lets the recording go and has room to type in", { timeout: 120_000 }, async t => {
  const c = await open(t); if (!c) return;
  await c.record();
  // The registry comes with whichever page takes words first.
  await c.page.evaluate("globalThis.molisBarReceivers || new Promise((done, failed) => { const script = document.createElement('script'); script.src = '/assets/molis-work-plugin-frame.js'; script.onload = () => done(); script.onerror = failed; document.head.append(script); }).then(() => undefined)");
  await c.page.evaluate(`(() => {
    const pane = document.querySelector(".tab-workspace-panes > [data-tab-pane].is-focused:not([hidden])"), root = (pane ?? document.body).appendChild(document.createElement("div"));
    let words = "";
    globalThis.molisBarReceivers.offer({ key: "probe:1", placeholder: "写给这一页", root, itemTabId: () => null, visible: () => true, bind: () => {}, options: {
      kind: "ai", entry: "probe", labels: { input: "写给这一页" }, receiver: () => ({ label: "这一页" }), submit: async () => ({ state: "sent" }),
      draft: { adapter: { read: async () => words, write: async next => { words = next; } } },
    } });
  })()`);
  await c.page.wait("document.querySelector('[data-assistant-island]').dataset.receiver === 'page' && voice.open === 0 && !document.querySelector('.mw-voice')");
  assert.equal(await c.page.evaluate(`document.querySelector(${JSON.stringify(c.field)}).checkVisibility()`), true);
  await c.type("新的一句");
  assert.equal(await c.text(), "新的一句");
});

test("VOICE-09: the words go where the caret was when the recording began, not when the card opened", { timeout: 120_000 }, async t => {
  const c = await open(t, { introduced: false }); if (!c) return;
  await c.type("甲乙丁");
  await c.caret(0);
  await c.mic();
  await c.page.wait("document.querySelector('.mw-voice--card [data-voice-act=begin]')");
  await c.page.evaluate(`document.querySelector(${JSON.stringify(c.field)}).setSelectionRange(1, 2, 'forward')`);
  await c.act("begin");
  await c.page.wait("voice.sent.some(one => one.type === 'start')");
  await c.tell({ type: "recording", route: DEVICE, seconds: 1, level: 0.5 });
  await c.act("finish");
  await c.tell({ type: "text", text: "丙" });
  await c.page.wait("!document.querySelector('.mw-voice')");
  assert.equal(await c.text(), "甲乙丙丁");
});

test("VOICE-10: while the person speaks the bar is one row with what they can do next", { timeout: 120_000 }, async t => {
  const shownOf = (page: NonNullable<Awaited<ReturnType<typeof open>>>["page"]) =>
    page.evaluate<string[]>("[...document.querySelectorAll('.work-line-slot button')].filter(one => one.checkVisibility({ visibilityProperty: true })).map(one => one.dataset.voiceAct ?? (one.dataset.workState === undefined ? one.className : 'state'))");
  const boxHeight = (page: NonNullable<Awaited<ReturnType<typeof open>>>["page"]) =>
    page.evaluate<number>("document.querySelector('[data-assistant-composer] .mw-composer__box').getBoundingClientRect().height");
  // In the bottom bar (personal space never enters empty-project centered home-start): one row at rest and while dictating.
  const bar = await open(t, { place: "personal" }); if (!bar) return;
  const rest = await boxHeight(bar.page);
  await bar.record();
  assert.deepEqual(await shownOf(bar.page), ["cancel", "finish", "state"]);
  assert.equal(await boxHeight(bar.page), rest, "the bar keeps its one row");
  await bar.shot("bar-recording");

  // On an empty project's centered home-start input (decision 147), start offers hide during dictation and return on cancel.
  const empty = await open(t); if (!empty) return;
  await empty.page.wait("document.body.hasAttribute('data-home-start') && [...document.querySelectorAll('.work-line-slot .home-offer')].some(one => one.checkVisibility({ visibilityProperty: true }))");
  const tall = await boxHeight(empty.page);
  await empty.record();
  assert.deepEqual(await shownOf(empty.page), ["cancel", "finish", "state"]);
  assert.ok(await boxHeight(empty.page) < tall, "dictation collapses the two-row opening box to a single row");
  await empty.act("cancel");
  await empty.page.wait("!document.querySelector('.mw-voice') && [...document.querySelectorAll('.work-line-slot .home-offer')].some(one => one.checkVisibility({ visibilityProperty: true }))");
});

test("Voice settings can be cancelled with Escape before they arrive", { timeout: 120_000 }, async t => {
  const c = await open(t); if (!c) return;
  await c.type("周六的安排");
  await c.page.evaluate("globalThis.molisVoicePort.settings = () => new Promise(resolve => { voice.proceed = () => resolve(voice.settings) })");
  await c.mic();
  await c.page.wait("!!voice.proceed");
  await c.page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await c.page.evaluate("voice.proceed()");
  await c.page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.equal(await c.page.evaluate("voice.open"), 0);
  assert.deepEqual(await c.sent(), []);
  assert.equal(await c.text(), "周六的安排");
  assert.equal(await c.sendable(), true);
});

test("a first-use card for this Mac cannot start dictating to a service chosen in another window", { timeout: 180_000 }, async t => {
  if (!await chrome()) return t.skip("Chrome is required for the unified input");
  const messages = new Set<string>();
  for (const locale of ["zh", "en", "ja"] as const) {
    await t.test(locale, async sub => {
      const c = await open(sub, { locale, introduced: false }); if (!c) return;
      await c.page.viewport(390, 780);
      await c.mic();
      await c.page.wait("document.querySelector('.mw-voice--card [data-voice-act=begin]')");
      await c.page.evaluate("globalThis.molisVoicePort.choose(voice.settings.services[0])");
      await c.act("begin");
      assert.deepEqual(await c.sent(), [], locale);
      await c.page.wait("!!document.querySelector('.mw-voice [role=alert]')");
      const text = await c.page.evaluate<string>("document.querySelector('.mw-voice [role=alert]').textContent");
      assert.ok(text && !text.includes("common.voice."), locale);
      messages.add(text);
      assert.equal(await c.page.evaluate("voice.open"), 0);
      await c.shot(`choice-changed-${locale}`);
      await c.act("dismiss");
      await c.mic();
      await c.page.wait("document.querySelector('.mw-voice--card [data-voice-act=begin]')");
      assert.ok(await c.page.evaluate("document.querySelector('.mw-voice--card').textContent.includes('voice.example.org')"));
      await c.act("begin");
      await c.page.wait("voice.sent.some(one => one.type === 'start')");
    });
  }
  assert.equal(messages.size, 3);
});

test("a first-use card stays available if the voice settings change before the microphone opens", { timeout: 120_000 }, async t => {
  const c = await open(t, { introduced: false }); if (!c) return;
  await c.mic();
  await c.act("begin");
  await c.page.wait("voice.sent.some(one => one.type === 'start')");
  await c.page.evaluate("globalThis.molisVoicePort.choose(voice.settings.services[0])");
  await c.tell({ type: "failed", code: "voice.choice_changed", text_key: "common.voice.choice-changed", message: "转写方式已更改。", retry: false });
  await c.act("dismiss");
  await c.mic();
  await c.page.evaluate("new Promise(resolve => requestAnimationFrame(resolve))");
  assert.deepEqual(await c.sent(), [{ type: "start", language: "zh-CN" }]);
  assert.ok(await c.page.evaluate("document.querySelector('.mw-voice--card')?.textContent.includes('voice.example.org')"));
});

test("only a real press on the composer microphone can start a take", { timeout: 120_000 }, async t => {
  const c = await open(t); if (!c) return;
  await c.page.evaluate("document.querySelector('[data-assistant-composer] [data-composer-voice]').click()");
  await c.page.evaluate("new Promise(resolve => requestAnimationFrame(resolve))");
  assert.deepEqual(await c.sent(), []);
  assert.equal(await c.page.evaluate("voice.open"), 0);
  for (const [key, code, windowsVirtualKeyCode] of [["Enter", "Enter", 13], [" ", "Space", 32]] as const) {
    await c.page.evaluate("document.querySelector('[data-assistant-composer] [data-composer-voice]').focus()");
    for (const type of ["keyDown", "keyUp"]) {
      await c.page.command("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode,
        ...(type === "keyDown" ? { text: code === "Enter" ? "\r" : " " } : {}) });
    }
    await c.page.wait("voice.sent.some(one => one.type === 'start')");
    assert.equal((await c.sent()).length, 1, code);
    await c.act("cancel");
    await c.page.wait("voice.open === 0 && !document.querySelector('.mw-voice')");
    await c.page.evaluate("voice.sent.length = 0");
  }
});

test("dictation starts only in a field that can receive the words", { timeout: 120_000 }, async t => {
  const c = await open(t); if (!c) return;
  await c.page.evaluate(`(() => {
    const probe = document.body.appendChild(document.createElement('div'));
    probe.style.cssText = 'position:fixed;left:30px;top:100px;z-index:2147483000;background:white';
    probe.innerHTML = '<fieldset disabled><textarea id="locked"></textarea></fieldset><input type="number" id="numeric"><textarea id="draft">AB</textarea><button id="dictate">Speak</button>';
    const target = document.querySelector('#draft');
    target.setSelectionRange(1, 1);
    document.querySelector('#dictate').onclick = () => window.molisDictate(document.querySelector(window.destination));
  })()`);
  for (const selector of ["#locked", "#numeric"]) {
    await c.page.evaluate("window.destination = " + JSON.stringify(selector));
    await c.page.click("#dictate");
    await c.page.evaluate("new Promise(resolve => requestAnimationFrame(resolve))");
    assert.deepEqual(await c.sent(), [], selector);
    assert.equal(await c.page.evaluate("voice.open"), 0);
  }
  await c.page.evaluate("window.destination = '#draft'");
  await c.page.click("#dictate");
  await c.page.wait("voice.sent.some(one => one.type === 'start')");
  await c.tell({ type: "recording", route: DEVICE, seconds: 1, level: 0.5 });
  await c.page.click(".mw-voice--strip [data-voice-act=finish]");
  await c.tell({ type: "text", text: "X" });
  await c.page.wait("!document.querySelector('.mw-voice--strip')");
  assert.equal(await c.page.evaluate("document.querySelector('#draft').value"), "AXB");
  assert.equal(await c.page.evaluate("voice.open"), 0);
});

test("words never overwrite a draft that has become read-only", { timeout: 120_000 }, async t => {
  const c = await open(t); if (!c) return;
  await c.type("周六");
  await c.record();
  await c.act("finish");
  await c.tell({ type: "transcribing", route: DEVICE });
  const setLocked = (value: boolean) => c.page.evaluate(`document.querySelector(${JSON.stringify(c.field)}).readOnly = ${value}`);
  await setLocked(true);
  await c.tell({ type: "text", text: "上午" });
  assert.equal(await c.text(), "周六");
  await c.page.wait("!!document.querySelector('[data-voice-act=insert]')");
  await c.act("insert");
  assert.equal(await c.text(), "周六");
  await setLocked(false);
  await c.act("insert");
  await c.page.wait("!document.querySelector('.mw-voice')");
  assert.equal(await c.text(), "周六上午");
});
