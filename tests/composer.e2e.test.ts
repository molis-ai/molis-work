import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { after, type TestContext } from "node:test";
import { FIELD_FIT_MAX, FIELD_FIT_ROOM, fieldHeight } from "@molis-ai/molis-work-design-system";
import { renderComposer, type MwComposerAiLabels } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ChromeHarness, type ChromeContext } from "@molis-ai/molis-work-test-kit/browser";
import { COMPOSER_AI_LABELS, COMPOSER_PLAIN_LABELS } from "./fixtures/composer-labels.js";
import { NOTE_KIND, composerMountPlugin, composerSourcePlugin, mountScript } from "./fixtures/composer-plugins.js";
import { openGoalBrowser, sharedGoalChrome } from "./fixtures/goal-browser.js";

const sharedGoal = sharedGoalChrome();
let sharedComposerChrome: Promise<{ dir: string; harness: ChromeHarness | null }> | undefined;
async function getComposerChrome(): Promise<ChromeHarness | null> {
  sharedComposerChrome ??= (async () => {
    const dir = await mkdtemp(join(tmpdir(), "composer-e2e-chrome-"));
    const harness = await ChromeHarness.start(dir, { describe: "JSON.stringify({status:document.querySelector('.mw-composer__status')?.textContent,state:document.querySelector('.mw-composer')?.dataset.state,menu:document.querySelector('.mw-compose__menu:not([hidden])')?.textContent})" });
    return { dir, harness };
  })();
  return (await sharedComposerChrome).harness;
}
after(async () => {
  const launched = await sharedComposerChrome?.catch(() => undefined);
  if (!launched) return;
  try { await launched.harness?.close(); } finally { await rm(launched.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
});
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";

// The unified input in a temporary Home (specs/unified-input-voice/implementation-plan.md §5 K2 row): the Workbench page the Host
// really sends, its `window.molisComposer`, and two ordinary test plugins: one registers a `composer_source`, the other mounts the
// composer with scene controls and its own submit adapter (tests/fixtures/composer-plugins.ts). Keys go in as CDP key events, an
// input method as a real composition. The rules themselves are tests/composer-rules.test.ts's and the Host's refusals
// tests/security-invariants-composer.test.ts's; this file is what a person sees of them.

const META = process.platform === "darwin" ? 4 : 2, SHIFT = 8;
const EVIDENCE = resolve(".impeccable/qa/review/unified-input-k2");

test("B10-R2: switching A to B to A restores selected files and references without leaking them into B", { timeout: 120_000 }, async (t) => {
  const c = await open(t); if (!c) return;
  await c.mountPlain();
  await c.page.evaluate('globalThis.composerHandle.attach([new File(["正文"], "kept.txt")])');
  await c.page.wait("document.querySelector('#composer-probe .mw-upload:not(.is-reading)')");
  await c.page.click("[data-composer-add]");
  await c.page.wait("document.querySelector('[data-composer-source]')");
  await c.page.click("[data-composer-source]");
  await c.page.wait("document.querySelector('[data-composer-pick]')");
  await c.page.click("[data-composer-pick]");
  const before = await c.page.evaluate("globalThis.composerHandle.materials()");
  await c.page.evaluate(`globalThis.composerHandle = window.molisComposer(document.getElementById("composer-probe"), {
    kind: "plain", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)}, entry: "comment", draft: { conversation: "B" }, submit: async () => ({ state: "sent" }) })`);
  assert.deepEqual(await c.page.evaluate("globalThis.composerHandle.materials()"), []);
  await c.mountPlain();
  assert.deepEqual(await c.page.evaluate("globalThis.composerHandle.materials()"), before);
  assert.equal(await c.page.evaluate("document.querySelectorAll('#composer-probe .mw-upload').length"), 2);
});

test("119-5: files given to one draft are taken off it again after the box has turned to another", { timeout: 120_000 }, async (t) => {
  const c = await open(t); if (!c) return;
  const rows = "document.querySelectorAll('#composer-probe .mw-upload').length";
  // The document's first mount answers through the loader, every later one with the program's own handle.
  for (const mount of ["first", "later"]) {
    await c.mountPlain();
    await c.page.evaluate('globalThis.given = new File(["正文"], "given.txt"); globalThis.into = globalThis.composerHandle; into.attach([given])');
    await c.page.wait("document.querySelector('#composer-probe .mw-upload:not(.is-reading)')");
    await c.page.evaluate(`globalThis.composerHandle = window.molisComposer(document.getElementById("composer-probe"), {
      kind: "plain", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)}, entry: "comment", draft: { conversation: "B" }, submit: async () => ({ state: "sent" }) }); into.attach([], [given])`);
    await c.mountPlain();
    assert.equal(await c.page.evaluate(rows), 0, mount);
  }
});

test("B10-R2: a late successful Send clears its own local draft while another conversation is mounted", { timeout: 120_000 }, async (t) => {
  const c = await open(t); if (!c) return; await c.mountPlain();
  await c.page.evaluate(`(() => {
    globalThis.mountAway = conversation => window.molisComposer(document.getElementById("composer-probe"), { kind: "plain", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)},
      entry: "sent-away", draft: { conversation }, submit: () => new Promise(resolve => { globalThis.finishAway = resolve; }) });
    globalThis.composerHandle = mountAway("A");
    const field = document.querySelector('#composer-probe textarea'); field.value = 'A 已发送'; field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', ctrlKey: true, shiftKey: true }));
  })()`);
  assert.equal(await c.page.evaluate("typeof globalThis.finishAway"), "undefined", "plain inputs cannot turn a queue shortcut into Send");
  await c.page.click("[data-composer-send]");
  assert.equal(await c.page.evaluate("document.activeElement === document.querySelector('#composer-probe textarea')"), true,
    "the disabled send button yields focus to this input, even before its receipt");
  await c.page.evaluate('globalThis.composerHandle = mountAway("B"); finishAway({ state: "sent" })');
  assert.equal(await c.page.evaluate("document.querySelector('#composer-probe textarea').value"), "");
  await c.page.evaluate('globalThis.composerHandle = mountAway("A")');
  assert.equal(await c.page.evaluate("document.querySelector('#composer-probe textarea').value"), "", "the delivered text never reappears as a fresh draft");
});

test("B10-R2: a late successful Send cannot suppress the newer draft's delayed owner read", { timeout: 120_000 }, async (t) => {
  const c = await open(t); if (!c) return; await c.mountPlain();
  await c.page.evaluate(`(() => {
    let reads = 0; globalThis.ownerText = '';
    const adapter = { read: () => ++reads === 1 ? Promise.resolve('') : new Promise(resolve => { globalThis.finishOwnerRead = resolve; }), write: async text => { globalThis.ownerText = text; } };
    globalThis.mountOwner = () => window.molisComposer(document.getElementById("composer-probe"), { kind: "plain", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)},
      entry: "sent-owner", draft: { adapter }, submit: () => new Promise(resolve => { globalThis.finishOwnerSend = resolve; }) });
    globalThis.composerHandle = mountOwner();
    const field = document.querySelector('#composer-probe textarea'); field.value = '发出的字'; field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await c.page.click("[data-composer-send]");
  await c.page.evaluate(`(() => { const field = document.querySelector('#composer-probe textarea'); field.value = '还没发出的新字'; field.dispatchEvent(new Event('input', { bubbles: true }));
    globalThis.composerHandle.destroy(); globalThis.composerHandle = mountOwner(); finishOwnerSend({ state: 'sent' }); })()`);
  await c.page.evaluate("finishOwnerRead('还没发出的新字')");
  assert.equal(await c.page.evaluate("document.querySelector('#composer-probe textarea').value"), "还没发出的新字");
  assert.equal(await c.page.evaluate("globalThis.ownerText"), "还没发出的新字");
});

test("a suggestion that changed since it was shown needs a new click before sending", { timeout: 120_000 }, async t => {
  const c = await open(t); if (!c) return; await c.mountPlain();
  await c.page.evaluate(`(() => {
    const root = document.getElementById("composer-probe");
    globalThis.composerHandle.destroy();
    globalThis.suggestedWords = ["Move A", "Move B"];
    globalThis.messagesSent = [];
    globalThis.composerHandle = window.molisComposer(root, {
      kind: "plain", entry: "moving", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)},
      suggestions: () => suggestedWords,
      submit: async value => { messagesSent.push(value.text); return { state: "sent" }; }
    });
  })()`);
  const button = '#composer-probe .mw-composer__next [data-ix-step-id="1"]';
  await c.page.wait(`document.querySelector('${button}')?.textContent.includes("Move B")`);
  await c.page.evaluate(`(() => {
    suggestedWords[1] = "Move C";
    document.querySelector('${button}').click();
  })()`);
  await c.page.wait(`document.querySelector('${button}')?.textContent.includes("Move C")`);
  assert.deepEqual(await c.page.evaluate("[messagesSent, document.querySelector('#composer-probe textarea').value]"), [[], ""]);
  await c.page.click(button);
  await c.page.wait("messagesSent.length > 0");
  assert.deepEqual(await c.page.evaluate("messagesSent"), ["Move C"]);
});

test("draft queues preserve save order and let an owner bind Send to the latest edit synchronously", { timeout: 120_000 }, async t => {
  const c = await open(t); if (!c) return; await c.mountPlain();
  for (const ordered of [false, true]) {
    await c.page.evaluate(`(() => {
      const root = document.getElementById("composer-probe"), events = globalThis.events = [];
      const blocked = Promise.withResolvers(), receipt = Promise.withResolvers();
      globalThis.releaseDraft = blocked.resolve;
      globalThis.accept = () => receipt.resolve({ state: "sent" });
      let tail = Promise.resolve();
      const adapter = {
        ...(${ordered} ? { serializesWrites: true } : {}),
        read: async () => "",
        write(text) {
          events.push("write " + text);
          if (text === "初稿") tail = blocked.promise;
          return tail = tail.then(() => { events.push("saved " + text); });
        },
        sent: async () => { events.push("settled"); }
      };
      globalThis.composerHandle = window.molisComposer(root, { kind: "plain", entry: "in-order", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)},
        draft: { adapter }, submit: value => { events.push("submit " + value.text); return receipt.promise; } });
      const field = root.querySelector("textarea");
      const type = text => { field.value = text; field.dispatchEvent(new Event("input", { bubbles: true })); };
      type("初稿");
      document.dispatchEvent(new CustomEvent("molis-work:draft-flush"));
      type("成稿");
    })()`);
    await c.page.click("#composer-probe [data-composer-send]");
    const start = ordered ? ["write 初稿", "write 成稿", "submit 成稿"] : ["write 初稿", "submit 成稿"];
    assert.deepEqual(await c.page.evaluate("globalThis.events"), start);
    await c.page.evaluate("releaseDraft()");
    await c.page.wait('globalThis.events.includes("saved 成稿")');
    await c.page.evaluate("accept()");
    await c.page.wait('globalThis.events.includes("settled")');
    assert.deepEqual(await c.page.evaluate("globalThis.events"), [...start, "saved 初稿", ...(ordered ? [] : ["write 成稿"]), "saved 成稿", "settled"]);
  }
});

test("UIV-04 UIC-07: an immediate conversation switch saves the final edit and never carries it into the next conversation", { timeout: 120_000 }, async (t) => {
  const c = await open(t);
  if (!c) return;
  await c.mountPlain();
  const result = await c.page.evaluate(`(() => {
    const root = document.getElementById("composer-probe");
    globalThis.composerHandle.destroy(); root.replaceChildren();
    const mount = conversation => window.molisComposer(root, { kind: "plain", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)}, entry: "switch",
      draft: { conversation }, submit: async () => ({ state: "sent" }) });
    mount("first");
    const field = root.querySelector("textarea"); field.value = "刚输入，还没到保存时间"; field.dispatchEvent(new Event("input", { bubbles: true }));
    globalThis.composerHandle = mount("second");
    const key = "mw.composer.draft:" + [document.body.dataset.projectId, ${JSON.stringify("58e97cd9-a439-40ef-8da4-ff36231fa339")}, "switch", "first"].map(encodeURIComponent).join(":");
    return { next: root.querySelector("textarea").value, previous: JSON.parse(localStorage.getItem(key) || "null")?.text ?? null };
  })()`);
  assert.deepEqual(result, { next: "", previous: "刚输入，还没到保存时间" });
});

test("UIV-04 UIC-07: a late draft read cannot restore words the user has already cleared", { timeout: 120_000 }, async (t) => {
  const c = await open(t);
  if (!c) return;
  await c.mountPlain();
  await c.page.evaluate(`(() => {
    const root = document.getElementById("composer-probe"); globalThis.composerHandle.destroy(); root.replaceChildren();
    globalThis.composerHandle = window.molisComposer(root, { kind: "plain", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)}, entry: "late-read",
      draft: { adapter: { read: () => new Promise(resolve => { globalThis.finishDraftRead = resolve; }), write: async () => {} } }, submit: async () => ({ state: "sent" }) });
    const field = root.querySelector("textarea");
    field.value = "临时输入"; field.dispatchEvent(new Event("input", { bubbles: true }));
    field.value = ""; field.dispatchEvent(new Event("input", { bubbles: true }));
    globalThis.finishDraftRead("旧草稿");
  })()`);
  assert.equal(await c.page.evaluate("document.querySelector('#composer-probe textarea').value"), "");
});

test("UIV-04: leaving the page saves the pending local draft before the debounce fires", { timeout: 120_000 }, async (t) => {
  const c = await open(t);
  if (!c) return;
  await c.mountPlain();
  const saved = await c.page.evaluate(`(() => {
    const field = document.querySelector('#composer-probe textarea');
    field.value = "页面离开前最后输入"; field.dispatchEvent(new Event("input", { bubbles: true }));
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    const key = "mw.composer.draft:" + [document.body.dataset.projectId, ${JSON.stringify("58e97cd9-a439-40ef-8da4-ff36231fa339")}, "comment", "c1"].map(encodeURIComponent).join(":");
    return JSON.parse(localStorage.getItem(key) || "null")?.text ?? null;
  })()`);
  assert.equal(saved, "页面离开前最后输入");
  await c.load();
  await c.mountPlain();
  assert.equal((await c.state()).text, "页面离开前最后输入");
});

test("UIC-07: changing a source query invalidates its answer before the next debounce fires", { timeout: 120_000 }, async (t) => {
  const c = await open(t);
  if (!c) return;
  await c.mountPlain();
  await c.page.evaluate(`(() => {
    const request = window.molisWorkRequest;
    window.molisWorkRequest = (url, input) => url.endsWith("/api/composer/pick") ? new Promise(resolve => {
      globalThis.pickSignal = input.signal; globalThis.finishPick = resolve;
    }) : request(url, input);
  })()`);
  await c.page.click("[data-composer-add]");
  await c.page.wait("document.querySelector('[data-composer-source]')");
  await c.page.click("[data-composer-source]");
  await c.page.wait("typeof globalThis.finishPick === 'function'");
  const result = await c.page.evaluate(`(async () => {
    const query = document.querySelector('[data-composer-query]'), signal = globalThis.pickSignal;
    query.value = "新的词"; query.dispatchEvent(new Event("input", { bubbles: true }));
    globalThis.finishPick({ items: [{ title: "旧查询的结果", ref: { subject: { kind: ${JSON.stringify(NOTE_KIND)}, id: "n1" }, pin: { mode: "current", read_revision: "r1" } } }] });
    await Promise.resolve(); await Promise.resolve();
    return { aborted: signal.aborted, picks: document.querySelectorAll('[data-composer-pick]').length };
  })()`);
  assert.deepEqual(result, { aborted: true, picks: 0 });
});

test("a source list that arrives while a row of ＋ is pressed waits for the press, which still opens the row it began on", { timeout: 120_000 }, async (t) => {
  const c = await open(t);
  if (!c) return;
  await c.mountPlain();
  await c.page.click("[data-composer-add]");
  await c.page.wait("document.querySelector('[data-composer-source]')");
  await c.page.click("[data-composer-add]");
  await c.page.wait("!document.querySelector('[data-composer-source]')");
  // The next opening shows the list read last, while its own read is held.
  await c.page.evaluate(`(() => {
    const request = window.molisWorkRequest;
    let read = 0;
    window.molisWorkRequest = async (url, input) => {
      const found = await request(url, input);
      if (!url.endsWith("/api/composer/sources")) return found;
      await new Promise(resolve => { globalThis.sourcesArrive = resolve; });
      return { sources: [{ ...found.sources[0], title: "新来源" + ++read }, ...found.sources] };
    };
  })()`);
  await c.page.click("[data-composer-add]");
  await c.page.wait("document.querySelector('[data-composer-source]') && typeof globalThis.sourcesArrive === 'function'");
  const at = await c.page.evaluate<{ x: number; y: number }>("(() => { const row = document.querySelector('[data-composer-source]').getBoundingClientRect(); return { x: row.x + row.width / 2, y: row.y + row.height / 2 }; })()");
  const opened = async () => {
    await c.page.wait("document.querySelector('[data-composer-query]')");
    assert.doesNotMatch(await c.page.evaluate<string>("document.querySelector('[data-composer-query]').closest('[data-compose-menu]').textContent"), /新来源/);
  };
  const arrive = "globalThis.sourcesArrive(); await new Promise(resolve => setTimeout(resolve, 100));";
  const mouse = (type: string) => c.page.command("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
  await mouse("mouseMoved"); await mouse("mousePressed");
  await c.page.evaluate(`(async () => { ${arrive} })()`);
  await mouse("mouseReleased");
  await opened();
  // A finger's click comes some time after its release: the list waits for that too.
  await c.page.click("[data-composer-add]");
  await c.page.wait("!document.querySelector('[data-composer-query]')");
  await c.page.evaluate("globalThis.sourcesArrive = undefined");
  await c.page.click("[data-composer-add]");
  await c.page.wait("document.querySelector('[data-composer-source]') && typeof globalThis.sourcesArrive === 'function'");
  // The list read last now begins with 新来源, so what arrives must differ from it, and the row pressed is the other one.
  await c.page.evaluate(`(async () => {
    const row = [...document.querySelectorAll("[data-composer-source]")].find(one => !one.textContent.includes("新来源"));
    const finger = (type) => row.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "touch" }));
    finger("pointerdown"); finger("pointerup");
    ${arrive}
    if (row.isConnected) row.click();
  })()`);
  await opened();
});

test("what the page learns while ＋ is open leaves the menu open; a composer that is held closes it", { timeout: 120_000 }, async (t) => {
  const c = await open(t);
  if (!c) return;
  await c.mountPlain();
  await c.page.click("[data-composer-add]");
  await c.page.wait("document.querySelector('[data-composer-source]')");
  await c.page.evaluate("document.querySelector('[data-composer-source]').focus()");
  const look = () => c.page.evaluate(`(() => { const menu = document.querySelector('#composer-probe [data-compose-menu]'), add = document.querySelector('#composer-probe [data-composer-add]');
    return { open: !menu.hidden, expanded: add.getAttribute('aria-expanded'), sources: menu.querySelectorAll('[data-composer-source]').length, focusInside: menu.contains(document.activeElement), menus: document.querySelectorAll('#composer-probe .mw-composer__start [data-compose-menu]').length }; })()`);
  const before = await look();
  assert.deepEqual(before, { open: true, expanded: "true", sources: 1, focusInside: true, menus: 1 });
  await c.page.evaluate("globalThis.composerHandle.refresh()");
  assert.deepEqual(await look(), before);
  await c.page.click("[data-composer-source]");
  await c.page.wait("document.querySelector('[data-composer-query]')");
  await c.page.evaluate("globalThis.composerHandle.refresh()");
  assert.equal(await c.page.evaluate("Boolean(document.querySelector('[data-composer-query]'))"), true, "a source being searched stays open too");
  await c.page.evaluate("globalThis.composerHandle.hold('现在不能写')");
  assert.equal(await c.page.evaluate("document.querySelector('#composer-probe [data-compose-menu]').hidden"), true);
});

test("UIV-15: unreadable indices identify the sent attachments after rows change while sending", { timeout: 120_000 }, async (t) => {
  const c = await open(t);
  if (!c) return;
  await c.mountPlain();
  await c.page.evaluate(`(() => {
    const root = document.getElementById("composer-probe"); globalThis.composerHandle.destroy(); root.replaceChildren();
    globalThis.composerHandle = window.molisComposer(root, { kind: "plain", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)}, entry: "send-rows", draft: { conversation: "one" },
      attachments: { upload: async file => ({ state: "attached", title: file.name, ref: file.name }) },
      submit: () => new Promise(resolve => { globalThis.finishSend = resolve; }) });
    globalThis.composerHandle.attach([new File(["a"], "a.txt"), new File(["b"], "b.txt")]);
  })()`);
  await c.page.wait("document.querySelectorAll('#composer-probe .mw-upload').length === 2 && !document.querySelector('#composer-probe .is-reading')");
  await c.page.evaluate(`(() => {
    const root = document.getElementById("composer-probe");
    root.querySelector("[data-composer-send]").click();
    root.querySelector("[data-composer-remove]").click();
    globalThis.composerHandle.attach([new File(["c"], "c.txt")]);
  })()`);
  await c.page.wait("!document.querySelector('#composer-probe .is-reading')");
  await c.page.evaluate('globalThis.finishSend({ state: "failed", message: "b is gone", unreadable: [{ index: 1, reason: "b is gone" }] })');
  const rows = await c.page.evaluate("[...document.querySelectorAll('#composer-probe .mw-upload')].map(row => ({ name: row.querySelector('span:not(.mw-mark)').firstChild.textContent, failed: row.classList.contains('is-failed') }))");
  assert.deepEqual(rows, [{ name: "b.txt", failed: true }, { name: "c.txt", failed: false }]);
});

test("104-2 a failed send offers the step its failure names and keeps the draft and its attachment", { timeout: 120_000 }, async (t) => {
  const c = await open(t);
  if (!c) return;
  await c.mountPlain();
  await c.page.evaluate(`(() => {
    const root = document.getElementById("composer-probe"); globalThis.composerHandle.destroy(); root.replaceChildren();
    globalThis.sends = 0;
    globalThis.composerHandle = window.molisComposer(root, { kind: "plain", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)}, entry: "steps", draft: { conversation: "one" },
      attachments: { upload: async file => ({ state: "attached", title: file.name, ref: file.name }) },
      submit: () => { globalThis.sends++; return new Promise(resolve => { globalThis.finishSend = resolve; }); } });
    globalThis.composerHandle.attach([new File(["a"], "a.txt")]);
  })()`);
  await c.page.wait("document.querySelectorAll('#composer-probe .mw-upload').length === 1 && !document.querySelector('#composer-probe .is-reading')");
  const action = "(() => { const a = document.querySelector('#composer-probe [data-composer-status-action]'); return a ? [a.getAttribute('data-composer-status-action'), a.getAttribute('href')] : null; })()";
  const fail = async (outcome: Record<string, unknown>) => {
    await c.page.evaluate(`(() => { const root = document.getElementById("composer-probe"); const field = root.querySelector("textarea"); field.value = "写好的草稿"; field.dispatchEvent(new Event("input", { bubbles: true })); root.querySelector("[data-composer-send]").click(); })()`);
    await c.page.wait("typeof globalThis.finishSend === 'function'");
    await c.page.evaluate(`(() => { const finish = globalThis.finishSend; globalThis.finishSend = undefined; finish(${JSON.stringify(outcome)}); })()`);
    await c.page.wait("document.querySelector('#composer-probe .mw-composer__status')");
  };
  // The model settings are the fix: a link to them, not another send.
  await fail({ state: "failed", message: "no model", recovery: "open_model_settings" });
  assert.deepEqual(await c.page.evaluate(action), ["settings", "/settings/models"]);
  await c.page.viewport(390, 844, true);
  const place = () => c.page.evaluate<{ gap: number; height: number; width: number }>(`(() => {
    const link = document.querySelector('#composer-probe [data-composer-status-action=settings]');
    const text = link.previousElementSibling.getBoundingClientRect(), button = link.getBoundingClientRect();
    return { gap: button.top - text.bottom, height: button.height, width: button.width };
  })()`);
  // Compact in a narrow window with a mouse, a 44px target under a finger, and clear of the words either way.
  for (const touch of [false, true]) {
    await c.page.command("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: 1 });
    await c.page.wait(`matchMedia('(pointer: coarse)').matches === ${touch}`);
    const placement = await place();
    assert.ok(placement.gap >= 8 && placement.width >= 44 && (touch ? placement.height >= 44 : placement.height === 28), `touch=${touch}: ${JSON.stringify(placement)}`);
  }
  await c.page.command("Emulation.setTouchEmulationEnabled", { enabled: false });
  await c.page.viewport(1440, 900);
  // Whether it was done is not known: nothing that sends again.
  await fail({ state: "failed", message: "not confirmed", recovery: "check_result" });
  assert.equal(await c.page.evaluate(action), null);
  // Shown again (a tab switch, a refresh of its shape), the same failure offers the same: still nothing that sends again.
  await c.page.evaluate(`(() => { const root = document.getElementById("composer-probe"); globalThis.composerHandle.destroy(); root.replaceChildren();
    globalThis.composerHandle = window.molisComposer(root, { kind: "plain", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)}, entry: "steps", draft: { conversation: "one" },
      attachments: { upload: async file => ({ state: "attached", title: file.name, ref: file.name }) },
      submit: () => { globalThis.sends++; return new Promise((resolve, reject) => { globalThis.finishSend = resolve; globalThis.failSend = reject; }); } }); })()`);
  await c.page.wait("document.querySelector('#composer-probe .mw-composer[data-state=failed]')");
  assert.equal(await c.page.evaluate(action), null);
  // A thrown failure keeps the step it names too.
  await c.page.evaluate(`(() => { const root = document.getElementById("composer-probe"); const field = root.querySelector("textarea"); field.value = "写好的草稿"; field.dispatchEvent(new Event("input", { bubbles: true })); root.querySelector("[data-composer-send]").click(); })()`);
  await c.page.wait("typeof globalThis.failSend === 'function'");
  await c.page.evaluate(`(() => { const fail = globalThis.failSend; globalThis.failSend = undefined; globalThis.finishSend = undefined; fail(Object.assign(new Error("not connected"), { recovery: "reconnect" })); })()`);
  await c.page.wait("document.querySelector('#composer-probe [data-composer-status-action=settings]')");
  assert.deepEqual(await c.page.evaluate(action), ["settings", "/settings/connections"]);
  // A definite failure with no named step: sending again is the person's own send.
  await fail({ state: "failed", message: "refused" });
  assert.deepEqual(await c.page.evaluate(action), ["retry", null]);
  // Every failure kept what was typed and attached.
  assert.equal(await c.page.evaluate("document.querySelector('#composer-probe textarea').value"), "写好的草稿");
  assert.equal(await c.page.evaluate("document.querySelectorAll('#composer-probe .mw-upload').length"), 1);
  assert.equal(await c.page.evaluate("globalThis.sends"), 4, "one request per press, none on its own");
});

test("UIC-08: an AI composer with no stop callback has no inert stop button", { timeout: 120_000 }, async (t) => {
  const c = await open(t);
  if (!c) return;
  await c.mountPlain();
  await c.page.evaluate(`(() => {
    const root = document.getElementById("composer-probe"); globalThis.composerHandle.destroy(); root.replaceChildren();
    globalThis.composerHandle = window.molisComposer(root, { kind: "ai", labels: ${JSON.stringify(COMPOSER_AI_LABELS)}, entry: "no-stop", draft: { conversation: "one" },
      submit: async () => ({ state: "sent" }) });
    globalThis.composerHandle.setRunning(true);
  })()`);
  assert.equal(await c.page.evaluate("Boolean(document.querySelector('#composer-probe [data-composer-stop]'))"), false);
});

test("BCD-01 BCD-11 BCD-12: the line above the box follows the page, takes the read-only outline, keeps its node and is read with the box", { timeout: 120_000 }, async (t) => {
  const c = await open(t);
  if (!c) return;
  await c.mountPlain();
  await c.page.evaluate(`(() => {
    const root = document.getElementById("composer-probe"); globalThis.composerHandle.destroy(); root.replaceChildren();
    globalThis.noticeRuns = 0;
    globalThis.noticeNow = { text: "「讨论」只读", tone: "readonly", action: { label: "换成修改", run: () => { globalThis.noticeRuns++; globalThis.noticeNow = null; globalThis.composerHandle.refresh(); } } };
    globalThis.composerHandle = window.molisComposer(root, { kind: "ai", labels: ${JSON.stringify(COMPOSER_AI_LABELS)}, entry: "notice", draft: { conversation: "notice" },
      notice: () => globalThis.noticeNow, submit: async () => ({ state: "sent" }) });
  })()`);
  await c.ready("#composer-probe");
  await c.page.wait("Boolean(document.querySelector('#composer-probe .mw-composer__notice'))");
  const look = () => c.page.evaluate<{ text: string; tone: string; before: boolean; described: boolean; outline: string; rest: boolean; animated: boolean }>(`(() => {
    const shell = document.querySelector("#composer-probe .mw-composer"), line = shell.querySelector(".mw-composer__notice"), box = shell.querySelector(".mw-composer__box");
    const field = shell.querySelector(".mw-composer__input");
    return { text: line?.textContent ?? "", tone: shell.dataset.notice ?? "", before: line?.nextElementSibling === box, described: (field.getAttribute("aria-describedby") ?? "").split(" ").includes(line?.id ?? "-"),
      outline: getComputedStyle(box).boxShadow, rest: shell.hasAttribute("data-rest"), animated: line ? getComputedStyle(line).animationName !== "none" : false };
  })()`);
  let seen = await look();
  assert.match(seen.text, /「讨论」只读.*换成修改/u); assert.equal(seen.tone, "readonly");
  assert.ok(seen.before, "BCD-11: above the box, also when the box is at rest"); assert.ok(seen.described, "BCD-12: the box is described by the line");
  const readOnly = seen.outline;
  await c.page.evaluate("document.querySelector('#composer-probe .mw-composer__input').focus()");
  assert.equal((await look()).outline, readOnly, "BCD-01: focus keeps the read-only outline");
  // The same words again: the same node, so nothing is announced again (BCD-12).
  await c.page.evaluate("globalThis.noticeNode = document.querySelector('#composer-probe .mw-composer__notice'); globalThis.composerHandle.refresh()");
  assert.equal(await c.page.evaluate("document.querySelector('#composer-probe .mw-composer__notice') === globalThis.noticeNode"), true);
  await c.page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  assert.equal((await look()).animated, false, "BCD-11: no entrance under reduced motion");
  await c.page.evaluate("document.querySelector('#composer-probe [data-composer-notice]').click()");
  await c.page.wait("!document.querySelector('#composer-probe .mw-composer__notice')");
  assert.equal(await c.page.evaluate("globalThis.noticeRuns"), 1);
  seen = await look();
  assert.equal(seen.tone, ""); assert.equal(seen.described, false, "BCD-01: null takes the line away");
  assert.notEqual(seen.outline, readOnly, "BCD-01: without the line the focused box has its own outline again");
});

// User 2026-12-17: a turn running keeps the input as it was. Its state is the page's to say (the state circle, the conversation),
// so the input does not grow a status line when a turn starts and shrink when it ends, moving what stands above it.
test("a turn running keeps the input on its one row: stop stands in send's place, and nothing above moves when the turn starts or ends", { timeout: 120_000 }, async (t) => {
  const c = await open(t);
  if (!c) return;
  await c.page.viewport(390, 844, true);
  await c.mountPlain();
  await c.page.evaluate(`(() => {
    const root = document.getElementById("composer-probe"); globalThis.composerHandle.destroy(); root.replaceChildren();
    globalThis.composerHandle = window.molisComposer(root, { kind: "ai", labels: ${JSON.stringify(COMPOSER_AI_LABELS)}, entry: "running-row", draft: { conversation: "running-row" },
      delivery: () => ({ "next-boundary": { available: true }, interrupt: { available: true }, "after-run": { available: true } }),
      stop: async () => { globalThis.stops++; }, submit: async () => ({ state: "sent" }) });
    globalThis.stops = 0;
  })()`);
  await c.ready("#composer-probe");
  const look = () => c.page.evaluate<{ rest: boolean; state: string; height: number; status: boolean; stop: boolean; send: boolean; end: number }>(`(() => {
    const shell = document.querySelector("#composer-probe .mw-composer"), end = shell.querySelector(".mw-composer__end").getBoundingClientRect();
    return { rest: shell.hasAttribute("data-rest"), state: shell.dataset.state ?? "", height: Math.round(shell.querySelector(".mw-composer__box").getBoundingClientRect().height),
      status: Boolean(shell.querySelector(".mw-composer__status")), stop: Boolean(shell.querySelector("[data-composer-stop]")?.checkVisibility()),
      send: Boolean(shell.querySelector("[data-composer-send]")), end: Math.round(end.right) };
  })()`);
  const idle = await look();
  assert.deepEqual(idle, { rest: true, state: "", height: idle.height, status: false, stop: false, send: true, end: idle.end });
  const aim = await c.page.evaluate<{ x: number; y: number }>(`(() => {
    const { right, top, width, height } = document.querySelector("#composer-probe [data-composer-send]").getBoundingClientRect();
    return { x: right - width / 2, y: top + height / 2 };
  })()`);
  const mouse = (type: string, x = aim.x) => c.page.command("Input.dispatchMouseEvent", { type, x, y: aim.y,
    ...(type === "mouseMoved" ? {} : { button: "left", clickCount: 1 }) });
  await mouse("mouseMoved");
  await c.page.evaluate("globalThis.composerHandle.setRunning(true)");
  await c.page.wait("document.querySelector('#composer-probe .mw-composer').dataset.state === 'running'");
  assert.deepEqual(await look(), { rest: true, state: "running", height: idle.height, status: false, stop: true, send: false, end: idle.end }, "nothing written: stop in send's place");
  // CUI-19. The same screen position has changed meaning under a stationary mouse.
  assert.ok(await c.page.evaluate(`!!document.elementFromPoint(${aim.x}, ${aim.y}).closest('[data-composer-stop]')`));
  await mouse("mousePressed"); await mouse("mouseReleased");
  assert.equal(await c.page.evaluate("globalThis.stops"), 0, "aiming at Send cannot stop a new turn");
  await mouse("mouseMoved", aim.x - 1);
  await mouse("mousePressed", aim.x - 1); await mouse("mouseReleased", aim.x - 1);
  assert.equal(await c.page.evaluate("globalThis.stops"), 1, "Stop responds to a fresh pointer action");
  // macOS WKWebView / Safari < 18.2: click is a MouseEvent without pointerType, so the guard must use pointerdown's pointerType.
  await c.page.evaluate("globalThis.composerHandle.setRunning(false)");
  await c.page.wait("!document.querySelector('#composer-probe .mw-composer').dataset.state");
  await c.page.evaluate(`(() => {
    const send = document.querySelector("#composer-probe [data-composer-send]");
    send.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }));
    globalThis.composerHandle.setRunning(true);
    const stop = document.querySelector("#composer-probe [data-composer-stop]");
    stop.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    stop.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  })()`);
  assert.equal(await c.page.evaluate("globalThis.stops"), 1, "WKWebView MouseEvent click without pointerType still blocks stationary hover-Stop");
  await c.page.evaluate(`(() => {
    const stop = document.querySelector("#composer-probe [data-composer-stop]");
    stop.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    stop.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  })()`);
  assert.equal(await c.page.evaluate("globalThis.stops"), 2, "a subsequent WKWebView MouseEvent click stops the turn");
  await c.page.evaluate("globalThis.composerHandle.setRunning(false)");
  await c.page.wait("!document.querySelector('#composer-probe .mw-composer').dataset.state");
  await c.page.evaluate(`(() => {
    const send = document.querySelector("#composer-probe [data-composer-send]");
    send.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }));
    globalThis.composerHandle.setRunning(true);
    const stop = document.querySelector("#composer-probe [data-composer-stop]");
    stop.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
    stop.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  })()`);
  assert.equal(await c.page.evaluate("globalThis.stops"), 3, "touch tap immediately activates Stop even after an earlier mouse hover over Send");
  // Words written while it runs take the rows above, with stop and the delivery choice at the foot; taking them back is the row again.
  await c.page.click("#composer-probe .mw-composer__input");
  await c.type("补一句");
  await c.page.wait("!document.querySelector('#composer-probe .mw-composer').hasAttribute('data-rest')");
  assert.equal(await c.page.evaluate("Boolean(document.querySelector('#composer-probe [data-composer-send]') && document.querySelector('#composer-probe [data-composer-stop]'))"), true);
  await c.page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: process.platform === "darwin" ? 4 : 2, commands: ["selectAll"] });
  await c.page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA" });
  await c.page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await c.page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await c.page.wait("document.querySelector('#composer-probe .mw-composer').hasAttribute('data-rest')");
  assert.equal((await look()).height, idle.height);
  // A way chosen for the next words stays in sight with nothing written: the split button says it.
  await c.type("补一句");
  await c.page.click("#composer-probe [data-compose-menu-toggle]");
  await c.page.click("#composer-probe [data-composer-delivery=after-run]");
  await c.page.click("#composer-probe .mw-composer__input");
  await c.page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: process.platform === "darwin" ? 4 : 2, commands: ["selectAll"] });
  await c.page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA" });
  await c.page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await c.page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await c.page.wait("!document.querySelector('#composer-probe .mw-composer__input').value");
  assert.deepEqual(await c.page.evaluate("[...document.querySelectorAll('#composer-probe [data-composer-send]')].map(send => send.textContent.trim())"), [COMPOSER_AI_LABELS.modes["after-run"].name]);
  // Back to the ordinary way: stop alone in send's place again, on the one row.
  await c.page.click("#composer-probe [data-compose-menu-toggle]");
  await c.page.click("#composer-probe [data-composer-delivery=next-boundary]");
  await c.page.wait("document.querySelector('#composer-probe .mw-composer').hasAttribute('data-rest')");
  assert.deepEqual(await look(), { rest: true, state: "running", height: idle.height, status: false, stop: true, send: false, end: idle.end });
  await c.page.evaluate("globalThis.composerHandle.setRunning(false)");
  await c.page.wait("!document.querySelector('#composer-probe .mw-composer').dataset.state");
  assert.deepEqual(await look(), idle);
});

async function open(t: TestContext, locale: "zh" | "en" = "zh") {
  // The browser context first: `after` hooks run in the order they were added, so it lets go of the page before the Home closes.
  const browser = await getComposerChrome();
  if (!browser) { t.skip("Chrome is required for the unified input"); return null; }
  const context: ChromeContext = await browser.context();
  t.after(async () => { await context.close(); });
  const source = composerSourcePlugin(), mount = composerMountPlugin(source.reader);
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [source.definition, mount.definition] } });
  const project = await f.project("统一输入");
  const page = await context.page();
  await page.command("Page.enable");
  await page.viewport(1440, 900);
  const path = `/projects/${encodeURIComponent(project.project_id)}/`;
  // These pages test a plugin's own composer. Since K3 the bar carries the Assistant's composer too (tests/assistant-composer.e2e.test.ts):
  // it is taken off the page once it is there, so `.mw-composer…` names the plugin's and nothing of the bar sits under its stage.
  const load = async (keepAssistant = false) => {
    await Promise.all([
      browser.event("Page.loadEventFired", (_, sessionId) => sessionId === page.sessionId),
      page.command("Page.navigate", { url: f.origin + "/locale?lang=" + locale + "&next=" + encodeURIComponent(path) }),
    ]);
    await page.wait("typeof window.molisComposer === 'function' && typeof window.molisWorkRequest === 'function' && Boolean(document.querySelector('[data-assistant-composer] .mw-composer'))");
    if (!keepAssistant) await page.evaluate("document.querySelector('[data-assistant-composer]').remove()");
  };
  await load();
  const key = async (modifiers = 0, code = 13) => {
    const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, modifiers };
    await page.command("Input.dispatchKeyEvent", { type: "keyDown", ...enter, ...(modifiers & 7 ? {} : { text: "\r" }) });
    await page.command("Input.dispatchKeyEvent", { type: "keyUp", ...enter });
  };
  const type = (text: string) => page.command("Input.insertText", { text });
  const state = () => page.evaluate<{ text: string; status: string; state: string; files: string[] }>(`({ text: document.querySelector(".mw-composer__input").value,
    status: document.querySelector(".mw-composer__status")?.textContent ?? "", state: document.querySelector(".mw-composer")?.dataset.state ?? "",
    files: [...document.querySelectorAll(".mw-composer__files .mw-upload")].map(row => row.querySelector(":scope > span:not(.mw-mark)").textContent) })`);
  // `window.molisComposer` hands a document's first mount to the shared program (/assets/molis-work-composer.js) once it is in.
  const ready = (root: string) => page.wait(`globalThis.molisComposerProgram && document.querySelector(${JSON.stringify(root + " .mw-composer")})`);
  const mountPlain = async () => { await page.evaluate(mountScript(mount.id, COMPOSER_PLAIN_LABELS)); await ready("#composer-probe"); };
  return { f, project, source, mount, page, load, key, type, state, mountPlain, ready };
}

test("UIC-05 UIC-06 UIV-01 UIV-02 UIV-03 VUX-16: keys, the input method, one send per request and the field's height", { timeout: 120_000 }, async (t) => {
  const c = await open(t);
  if (!c) return;
  const { page, key, type, state, mount } = c;
  await c.mountPlain();
  await page.click(".mw-composer__input");
  // VUX-16: two lines to start, then the field grows to min(240px, 40% of the window) and scrolls inside, by fieldHeight().
  const measure = () => page.evaluate<{ h: number; scroll: number; client: number; min: number; window: number }>(`(() => { const f = document.querySelector(".mw-composer__input");
    return { h: f.getBoundingClientRect().height, scroll: f.scrollHeight, client: f.clientHeight, min: parseFloat(getComputedStyle(f).minHeight), window: innerHeight }; })()`);
  const empty = await measure();
  assert.equal(empty.min, 40, "the composer's own min-height: two 20px lines (13px body on the type scale), no padding");
  assert.equal(Math.round(empty.h), empty.min);
  await type("把第 3 步的测试补上");
  // POLISH-52 (UIV §10.5, user 2026-11-16): Shift+Enter breaks the line and sends nothing; Enter sends, so the one-time hint that
  // Enter had become a new line no longer comes.
  await key(SHIFT);
  assert.equal((await state()).text, "把第 3 步的测试补上\n", "Shift+Enter breaks the line");
  assert.doesNotMatch((await state()).status, /回车已改为换行/);
  assert.deepEqual(mount.sent, [] as typeof mount.sent);
  await page.evaluate(`(() => { const f = document.querySelector(".mw-composer__input"); f.value = Array.from({ length: 40 }, (_, i) => "第 " + i + " 行").join("\\n"); f.dispatchEvent(new InputEvent("input", { bubbles: true })); })()`);
  const tall = await measure();
  assert.equal(Math.round(tall.h), Math.round(fieldHeight(tall.scroll, tall.min, Math.min(FIELD_FIT_MAX, tall.window * FIELD_FIT_ROOM))), "fieldHeight(content, min, max)");
  assert.ok(tall.scroll > tall.client, "past its max the field scrolls inside");
  // UIC-05 UIV-02: a composition open (Chinese input) takes ⌘/Ctrl+Enter for itself, by isComposing or keyCode 229.
  await page.evaluate(`(() => { const f = document.querySelector(".mw-composer__input"); f.value = ""; f.dispatchEvent(new InputEvent("input", { bubbles: true })); f.focus(); })()`);
  await page.command("Input.imeSetComposition", { text: "ceshi", selectionStart: 5, selectionEnd: 5 });
  // A plain Enter the input method takes (isComposing, or WebKit's keyCode 229): sent as the page sees it, since a synthetic
  // CDP key either types a line break the IME would have swallowed or loses the composing flag.
  await page.evaluate(`(() => { const f = document.querySelector(".mw-composer__input");
    for (const init of [{ isComposing: true, keyCode: 13 }, { isComposing: false, keyCode: 229 }]) f.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init })); })()`);
  await key(META);
  await key(META, 229);
  assert.deepEqual(mount.sent, [] as typeof mount.sent, "nothing goes while composing, by Enter or ⌘/Ctrl+Enter");
  await page.command("Input.insertText", { text: "测试" });
  assert.equal((await state()).text, "测试");
  // WebKit can deliver the same unmodified Return with both signals cleared.
  const trailing = await page.evaluate<boolean[]>(`(() => {
    const f = document.querySelector(".mw-composer__input"), outcomes = [];
    for (const inputType of ["insertParagraph", "insertLineBreak"]) {
      f.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      outcomes.push(f.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
      const before = () => f.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType }));
      outcomes.push(before(), before());
    }
    f.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    return outcomes;
  })()`);
  assert.deepEqual(trailing, [false, false, true, false, false, true], "candidate Return and one trailing beforeinput are consumed");
  assert.equal((await state()).text, "测试");
  assert.equal(mount.sent.length, 0, "no accidental candidate submission");
  // UIV-03: one send per request: the button locks while it is under way; ⌘↵ three times sends once.
  await page.evaluate("globalThis.composerHold = new Promise(resolve => { globalThis.composerRelease = resolve; }); undefined");
  await key(META); await key(META); await key(META);
  await page.wait("document.querySelector('.mw-composer')?.dataset.state === 'sending'");
  assert.equal(await page.evaluate("document.querySelector('[data-composer-send]').disabled"), true);
  await page.evaluate("globalThis.composerHold = null; globalThis.composerRelease()");
  await page.wait("document.querySelector('.mw-composer__input').value === '' && !document.querySelector('.mw-composer').dataset.state");
  assert.equal(mount.sent.length, 1, "three presses, one send");
  assert.equal(mount.sent[0]!.text, "测试");
  assert.match(mount.sent[0]!.request_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(mount.sent[0]!.controls, { tone: "plain", notify: "off" }, "scene controls go with the send by their ids");
});

test("UIV-04 UIV-14 UIV-15 VUX-17 VUX-18 UIC-07 UIC-10 UIC-11 S-composer-source-call items 3 4: drafts, sources, picks checked at send, late results", { timeout: 120_000 }, async (t) => {
  await mkdir(EVIDENCE, { recursive: true });
  const c = await open(t);
  if (!c) return;
  const { page, type, state, mount, source, project } = c;
  assert.equal(await page.evaluate("document.body.dataset.projectId"), project.project_id);
  await c.mountPlain();
  await page.click(".mw-composer__input");
  await type("写到一半的评论");
  // UIV-04 §3.4: the platform draft, keyed by project, installation, entry and conversation, is put back after a reload with a line saying so.
  const draftKey = `mw.composer.draft:${encodeURIComponent(project.project_id)}:${encodeURIComponent(mount.id)}:comment:c1`;
  await page.wait(`localStorage.getItem(${JSON.stringify(draftKey)})?.includes("写到一半的评论")`);
  await c.load();
  await c.mountPlain();
  await page.wait("document.querySelector('.mw-composer__restore')");
  await page.viewport(390, 844, true);
  assert.ok(await page.evaluate("document.querySelector('[data-composer-clear]').getBoundingClientRect().height >= 44"), "B10-R6: clearing a restored draft has a phone-sized target");
  await page.viewport(1440, 900);
  assert.equal((await state()).text, "写到一半的评论", "the reloaded page's composer has the draft back");
  await page.click("[data-composer-clear]");
  assert.equal((await state()).text, "");
  assert.equal(await page.evaluate(`localStorage.getItem(${JSON.stringify(draftKey)})`), null, "清空草稿 removes it here too");
  // UIC-11: storage refusing writes is said in place; the text stays and still sends.
  await page.evaluate("globalThis.realSet = Storage.prototype.setItem; Storage.prototype.setItem = function () { throw new DOMException('full', 'QuotaExceededError'); }");
  await page.click(".mw-composer__input");
  await type("存不下也要能发");
  await page.wait("document.querySelector('.mw-composer__status')?.textContent.includes('草稿没能保存在本机')");
  assert.equal((await state()).text, "存不下也要能发");
  await page.evaluate("Storage.prototype.setItem = globalThis.realSet");
  await page.click("[data-composer-send]");
  await page.wait("document.querySelector('.mw-composer__input').value === ''");
  assert.equal(mount.sent.at(-1)!.text, "存不下也要能发");
  // VUX-17: ＋ lists the registered source by name; picking puts a reference in the strip, with where it came from.
  await page.evaluate(`globalThis.composerNear = { kind: ${JSON.stringify(NOTE_KIND)}, id: "n3", plugin_id: ${JSON.stringify(source.id)} }`);
  await page.click("[data-composer-add]");
  await page.wait("document.querySelector('[data-composer-source]')");
  assert.match(await page.evaluate<string>("document.querySelector('[data-composer-source]').textContent"), /测试笔记/);
  await page.click("[data-composer-source]");
  await page.wait("document.activeElement?.matches('[data-composer-query]')");
  await type("访谈");
  await page.wait("document.querySelectorAll('[data-composer-pick]').length === 2");
  assert.deepEqual(source.seen.at(-1), { query: "访谈", limit: 20, near: { kind: NOTE_KIND, id: "n3" } }, "the source gets the query and its own kind's object");
  await page.click("[data-composer-pick='0']");
  assert.match((await state()).files.join(), /访谈记录.*测试笔记/);
  // Item 4, UIV-15: the target reads the pick again at send; one it cannot read stops the send with the reason in its row, and stays.
  source.reading(false);
  await page.click(".mw-composer__input");
  await type("看看这条访谈");
  await page.click("[data-composer-send]");
  await page.wait("document.querySelector('.mw-composer__files .is-failed')");
  const stopped = await state();
  assert.equal(stopped.text, "看看这条访谈", "the text stays");
  assert.match(stopped.status, /移除附不上的那一项再发/);
  assert.ok((await page.evaluate<string>("document.querySelector('.mw-composer__files .is-failed').textContent")).trim(), "the row says why");
  assert.equal(await page.evaluate("document.querySelector('[data-composer-send]').disabled"), true, "never sent without it unasked");
  const sends = mount.sent.length;
  await page.click(".mw-composer__files .mw-upload:nth-child(1) [data-composer-remove]");
  await page.click("[data-composer-send]");
  await page.wait("document.querySelector('.mw-composer__input').value === ''");
  assert.equal(mount.sent.length, sends + 1);
  assert.deepEqual(mount.sent.at(-1)!.materials, [], "sent once the person removed it");
  source.reading(true);
  // Item 3: an open source turned off answers its next query with 用不了, not with results.
  await page.click("[data-composer-add]");
  await page.wait("document.querySelector('[data-composer-source]')");
  await page.click("[data-composer-source]");
  await page.wait("document.querySelectorAll('[data-composer-pick]').length === 3");
  source.off();
  await type("周");
  await page.wait("document.querySelector('.mw-compose__menu:not([hidden]) .mw-composer__line')?.textContent.includes('现在用不了')");
  assert.equal(await page.evaluate("document.querySelectorAll('[data-composer-pick]').length"), 0, "no stale results stay listed");
  await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  assert.equal(await page.evaluate("document.querySelector('.mw-compose__menu:not([hidden])')"), null, "Esc closes the composer's own menu");
  source.on();
  // VUX-18: files dropped in go to the page's upload; one it refuses says why in its row, and send waits until it is removed.
  await page.evaluate(`(() => { const box = document.querySelector(".mw-composer__box"), data = new DataTransfer();
    data.items.add(new File(["x"], "草图.png", { type: "image/png" })); data.items.add(new File(["x"], "setup.exe"));
    box.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data })); })()`);
  await page.wait("document.querySelectorAll('.mw-composer__files .mw-upload').length === 2 && document.querySelector('.mw-composer__files .is-failed')");
  assert.deepEqual((await state()).files, ["草图.png", "setup.exe这里不收可执行文件"]);
  assert.equal(await page.evaluate("document.querySelector('[data-composer-send]').disabled"), true);
  await page.screenshot(join(EVIDENCE, "plain-strip-zh-1440-light.png"));
  await page.click(".mw-composer__files .mw-upload:nth-child(2) [data-composer-remove]");
  await page.click(".mw-composer__files .mw-upload:nth-child(1) [data-composer-remove]");
  // `/` on an empty line opens this page's commands; the `/` is taken out once one is chosen.
  await page.click(".mw-composer__input");
  await type("/");
  await page.wait("document.querySelector('[data-composer-command]')");
  // Another command arrives between drawing a row and choosing it.
  await page.evaluate(`globalThis.composerActions.unshift({ slash: "other", label: "其他", run: () => globalThis.composerCommands.push("other") })`);
  await page.click("[data-composer-command='0']");
  assert.deepEqual(await page.evaluate("globalThis.composerCommands"), ["sum"]);
  assert.equal((await state()).text, "");
  await page.click("[data-composer-add]");
  await page.wait(`document.querySelector('[data-composer-source]') && document.querySelector('[data-composer-command="1"]')`);
  await page.evaluate(`document.querySelector('[data-composer-command="0"]').focus();
    globalThis.composerActions.reverse(); globalThis.composerHandle.refresh()`);
  await c.key();
  await type("/"); await type("other");
  await page.wait("document.querySelectorAll('[data-composer-command]').length === 1");
  await page.evaluate("globalThis.composerActions.reverse(); true");
  await c.key();
  assert.deepEqual(await page.evaluate("globalThis.composerCommands"), ["sum", "other", "other"]);
  assert.equal((await state()).text, "");
  // UIC-07 B10-R2: remounting retains the pending send; this adapter aborts on release, so its text stays for retry.
  await type("迟到的结果");
  await page.evaluate("globalThis.composerHold = new Promise(resolve => { globalThis.composerRelease = resolve; }); undefined");
  await page.click("[data-composer-send]");
  await page.wait("document.querySelector('.mw-composer')?.dataset.state === 'sending'");
  const beforeAbort = mount.sent.length;
  await c.mountPlain();
  assert.equal((await state()).state, "sending", "the same conversation retains its pending send");
  assert.equal(await page.evaluate("document.querySelector('[data-composer-send]').disabled"), true, "remounting cannot submit a pending send twice");
  await page.evaluate("globalThis.composerHold = null; globalThis.composerRelease(); new Promise(resolve => setTimeout(resolve, 300))");
  const after = await state();
  assert.equal(after.text, "迟到的结果", "the aborted adapter has not delivered this text");
  assert.equal(after.state, "failed");
  assert.equal(mount.sent.length, beforeAbort, "the canceled request never reaches the plugin");
  // UIC-10: removing the plugin from the project leaves none of its drafts on this machine.
  await page.evaluate("globalThis.composerHandle.insert('！')");
  assert.notEqual((await state()).state, "failed", "inserting is an edit after a failed send");
  await page.wait(`localStorage.getItem(${JSON.stringify(draftKey)}) !== null`);
  // Remove one owner while both boxes have edits waiting to be written. Destroy flushes those edits synchronously.
  const otherKey = `mw.composer.draft:${encodeURIComponent(project.project_id)}:${encodeURIComponent(source.id)}:comment:c1`;
  await page.evaluate(`(() => {
    const root = document.body.appendChild(document.createElement("div"));
    root.dataset.pluginOwner = ${JSON.stringify(source.id)};
    globalThis.otherComposer = window.molisComposer(root, {
      kind: "plain", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)}, entry: "comment", draft: { conversation: "c1" },
      submit: async () => ({ state: "sent" }),
    });
    otherComposer.insert("另一份未发送的评论");
    composerHandle.insert("刚刚输入");
    document.dispatchEvent(new CustomEvent("molis-work:plugins-changed", { detail: { came: [], gone: [${JSON.stringify(mount.id)}], next: document, failed: false } }));
  })()`);
  assert.equal(await page.evaluate(`localStorage.getItem(${JSON.stringify(draftKey)})`), null);
  await page.evaluate("globalThis.composerHandle.destroy(); globalThis.otherComposer.destroy()");
  assert.equal(await page.evaluate(`localStorage.getItem(${JSON.stringify(draftKey)})`), null, "a pending edit must not restore a removed plugin's draft");
  assert.equal(await page.evaluate(`JSON.parse(localStorage.getItem(${JSON.stringify(otherKey)})).text`), "另一份未发送的评论");
  // UIC-10 §3.4: at start the Workbench sends its draft keys (never their text) once; those of a project no longer in the Home go,
  // a framed page's among them; this project's own stays.
  const deleted = `mw.composer.draft:p-deleted:${encodeURIComponent(mount.id)}:comment:c1`, framed = `molis-plugin-page:h:${mount.id}:p-deleted:${deleted}`;
  await page.evaluate(`[${JSON.stringify(deleted)}, ${JSON.stringify(framed)}, ${JSON.stringify(draftKey)}].forEach(key => localStorage.setItem(key, JSON.stringify({ text: "留着", at: "2026-11-08T03:00:00.000Z" })))`);
  await c.load();
  await page.wait(`localStorage.getItem(${JSON.stringify(deleted)}) === null && localStorage.getItem(${JSON.stringify(framed)}) === null`);
  assert.notEqual(await page.evaluate(`localStorage.getItem(${JSON.stringify(draftKey)})`), null, "this project's own draft stays");
});

/** The system search as the page asks it, answered by the test: each request's body is kept, `searchHits` is the answer. */
const SEARCH_STUB = `(() => {
  const real = window.fetch;
  globalThis.searchAsked = []; globalThis.searchHits = [];
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (!url.endsWith("/api/search/query")) return real(input, init);
    const request = JSON.parse(init.body);
    globalThis.searchAsked.push(request);
    const start = Number(request.cursor || 0), end = start + request.limit;
    return new Response(JSON.stringify({ status: "complete", hits: globalThis.searchHits.slice(start, end), next_cursor: end < globalThis.searchHits.length ? String(end) : null, sources: [] }), { status: 200, headers: { "content-type": "application/json" } });
  };
})()`;
const searchHit = (id: string, title: string, plugin: string) => ({ hit_id: id, subject: { kind: NOTE_KIND, id }, project_id: null, partition_label: null, plugin_id: "db41f773-76ba-4174-b2fd-d4cb20ae785b", plugin_title: plugin,
  source: { capability_id: "composernotes.search", provider_id: "composernotes" }, title, snippet: title, highlights: [], revision: "r7", updated_at: null, open: null,
  locator: { field: "title", offset: 0, length: title.length, text: title } });

test("The ninth same-name mention can be selected from a later search page", { timeout: 120_000 }, async t => {
  const c = await open(t);
  if (!c) return;
  const { page } = c;
  await page.evaluate(SEARCH_STUB);
  await c.mountPlain();
  const hits = Array.from({ length: 9 }, (_, i) => searchHit("hit" + i, "访谈", "测试笔记"));
  // Send reads each picked note again through its owner (composerMountPlugin), so the nine hits are notes it holds.
  c.source.notes.push(...hits.map(hit => ({ id: hit.subject.id, title: hit.title })));
  await page.evaluate("globalThis.searchHits = " + JSON.stringify(hits));
  await page.click(".mw-composer__input");
  await c.type("@");
  await c.type("访谈");
  await page.wait("document.querySelectorAll('[data-composer-mention]').length === 9");
  await page.click('[data-composer-mention="8"]');
  await page.wait("document.querySelector('.mw-composer__input').value === ''");
  assert.equal(await page.evaluate("globalThis.searchAsked.at(-1).cursor"), "8");
  await c.type("对照");
  await page.click("[data-composer-send]");
  await page.wait("document.querySelector('.mw-composer__input').value === ''");
  assert.equal((c.mount.sent.at(-1)!.materials![0] as { ref: { subject: { id: string } } }).ref.subject.id, "hit8");
});

test("UIV-14 §3.3: `@` in the text is the system search inside the component; a hit goes to the strip with its plugin and the `@words` come out", { timeout: 120_000 }, async (t) => {
  await mkdir(EVIDENCE, { recursive: true });
  const c = await open(t);
  if (!c) return;
  const { page, type, state, mount } = c;
  await page.evaluate(SEARCH_STUB);
  await c.mountPlain();
  await page.click(".mw-composer__input");
  await type("对照 ");
  await type("@");
  assert.equal(await page.evaluate("document.querySelector('.mw-compose__menu:not([hidden])')"), null, "a bare @ has nothing to look for yet; the ＋ menu does not open");
  await page.evaluate(`globalThis.searchHits = ${JSON.stringify([searchHit("n1", "访谈记录", "测试笔记"), searchHit("n2", "访谈提纲", "测试笔记")])}`);
  await type("访谈");
  await page.wait("document.querySelectorAll('[data-composer-mention]').length === 2");
  assert.deepEqual(await page.evaluate("globalThis.searchAsked"), [{ query: "访谈", scope: "all", limit: 8 }], "one search for the words after @, as the search palette asks it");
  assert.match(await page.evaluate<string>("document.querySelector('[data-composer-mention]').textContent"), /访谈记录.*测试笔记/, "each hit says which plugin it is from");
  await page.screenshot(join(EVIDENCE, "plain-mention-zh-1440-light.png"));
  // The first hit is marked as the list appears, so Enter alone takes it; Down marks the next while the caret stays in the text (the
  // field names the marked one as its active descendant), so the words can still be changed. Enter takes the marked one: the @words
  // come out and the reference goes on the strip.
  const key = async (name: string, code: number) => {
    await page.command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: name, code: name, windowsVirtualKeyCode: code });
    await page.command("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name, windowsVirtualKeyCode: code });
  };
  assert.equal(await page.evaluate("document.querySelector('[data-composer-mention][data-active]')?.dataset.composerMention"), "0", "the first hit is marked");
  assert.equal(await page.evaluate("document.querySelector('.mw-composer__input').getAttribute('aria-activedescendant') === document.querySelector('[data-composer-mention][data-active]').id"), true);
  await key("ArrowDown", 40);
  assert.equal(await page.evaluate("document.activeElement?.matches('.mw-composer__input')"), true, "the caret stays in the text");
  assert.equal(await page.evaluate("document.querySelector('[data-composer-mention][data-active]')?.dataset.composerMention"), "1");
  await key("Enter", 13);
  assert.deepEqual([(await state()).text, (await state()).files], ["对照 ", ["访谈提纲测试笔记"]]);
  assert.equal(await page.evaluate("document.activeElement?.matches('.mw-composer__input')"), true, "focus is back in the text");
  // A space ends the words; nothing found says so.
  await page.evaluate("globalThis.searchHits = []");
  await type("@");
  await type("无");
  await page.wait("document.querySelector('.mw-compose__menu:not([hidden]) .mw-composer__line')?.textContent.includes('没有找到')");
  await type(" ");
  assert.equal(await page.evaluate("document.querySelector('.mw-compose__menu:not([hidden])')"), null, "a space after the words closes it");
  await type("就这些");
  await page.click("[data-composer-send]");
  await page.wait("document.querySelector('.mw-composer__input').value === ''");
  assert.deepEqual(mount.sent.at(-1)!.materials, [{ kind: "material", ref: { subject: { kind: NOTE_KIND, id: "n2" }, pin: { mode: "current", read_revision: "r7" } }, title: "访谈提纲",
    source: { capability_id: "composernotes.search", provider_id: "composernotes" },
    search: { hit_id: "n2", snippet: "访谈提纲", plugin_id: "db41f773-76ba-4174-b2fd-d4cb20ae785b", plugin_title: "测试笔记" } }], "the hit goes as a pinned reference, read again by its owner at send");
});

test("62-4B-1a: a page's own `@` row is taken by the page; its label goes in the text, its reference on the strip and back with the send; a failed take says why and puts nothing in", { timeout: 120_000 }, async (t) => {
  const c = await open(t);
  if (!c) return;
  const { page, type, state } = c;
  const ref = { subject: { kind: "workspace_file", id: "w:src/a.ts" }, pin: { mode: "current", read_revision: "a".repeat(64) } };
  await page.evaluate(`(() => {
    const stage = document.createElement("main"); stage.id = "composer-stage";
    stage.style.cssText = "position:fixed;inset:0;z-index:2147483000;display:grid;align-content:end;justify-items:center;padding:24px 16px;background:var(--page)";
    document.body.append(stage);
    const root = stage.appendChild(Object.assign(document.createElement("div"), { id: "composer-probe" })); root.style.cssText = "width:min(640px,100%)";
    globalThis.mentionSent = [];
    globalThis.composerHandle = window.molisComposer(root, { kind: "plain", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)}, entry: "mentions", draft: { conversation: "mentions" },
      mentions: async () => [
        { title: "a.ts", hint: "src", take: async () => ({ ref: ${JSON.stringify(ref)}, title: "src/a.ts", label: "src/a.ts" }) },
        { title: "gone.ts", hint: "src", take: async () => { throw new Error("读不到这个文件"); } },
        { title: "slow.ts", hint: "src", take: () => globalThis.slowTake.promise },
      ],
      submit: async input => { globalThis.mentionSent.push(input); return { state: "sent" }; },
    });
  })()`);
  await c.ready("#composer-probe");
  await page.click(".mw-composer__input");
  await type("看 ");
  await type("@");
  await type("a");
  await page.wait("document.querySelectorAll('[data-composer-mention]').length === 3");
  // A take that fails: its words stay in the menu, and the text and the strip are as they were.
  await page.click('[data-composer-mention="1"]');
  await page.wait("document.querySelector('.mw-compose__menu:not([hidden]) .mw-composer__line')?.textContent.includes('读不到这个文件')");
  assert.deepEqual([(await state()).text, (await state()).files], ["看 @a", []]);
  // Looking again and choosing a row: the `@words` give way to its plain label, and its reference goes on the strip.
  await type(".");
  await page.wait("document.querySelectorAll('[data-composer-mention]').length === 3");
  await page.click('[data-composer-mention="0"]');
  await page.wait("document.querySelector('.mw-composer__input').value === '看 src/a.ts '");
  assert.deepEqual((await state()).files, ["src/a.ts"]);
  assert.equal(await page.evaluate("document.querySelector('.mw-compose__menu:not([hidden])')"), null, "the menu closes once taken");
  // Mentioning the same file a second time inserts its label in the text again without attaching a duplicate chip.
  await type("和 ");
  await type("@");
  await type("a");
  await page.wait("document.querySelectorAll('[data-composer-mention]').length === 3");
  await page.click('[data-composer-mention="0"]');
  await page.wait("document.querySelector('.mw-composer__input').value === '看 src/a.ts 和 src/a.ts '");
  assert.deepEqual((await state()).files, ["src/a.ts"], "identical mention ref is not attached twice");
  await type("就这些");
  await page.click("[data-composer-send]");
  await page.wait("globalThis.mentionSent.length === 1");
  const sent = await page.evaluate<{ text: string; materials: unknown[] }>("globalThis.mentionSent[0]");
  assert.deepEqual([sent.text, sent.materials], ["看 src/a.ts 和 src/a.ts 就这些", [{ kind: "mention", ref, title: "src/a.ts" }]],
    "the words go as written, never read back; the page gets its own reference back once with the send");
  // A take still on its way when the person types on: what comes back puts nothing in, and the typed words stay as they are.
  await page.evaluate("globalThis.slowTake = Promise.withResolvers()");
  await page.wait("document.querySelector('.mw-composer__input').value === '' && !document.querySelector('.mw-composer__files .mw-upload')");
  await type("@");
  await type("s");
  await page.wait("document.querySelectorAll('[data-composer-mention]').length === 3");
  await page.click('[data-composer-mention="2"]');
  await type("l");
  await page.evaluate(`globalThis.slowTake.resolve({ ref: ${JSON.stringify({ ...ref, subject: { kind: "workspace_file", id: "w:src/slow.ts" } })}, title: "src/slow.ts", label: "src/slow.ts" })`);
  await page.wait("document.querySelectorAll('[data-composer-mention]').length === 3");
  assert.deepEqual([(await state()).text, (await state()).files], ["@sl", []]);
});

test("§3.1: the program is one shared file fetched on the first mount; one that cannot load leaves the first screen and says so", { timeout: 120_000 }, async (t) => {
  const c = await open(t);
  if (!c) return;
  const { page } = c;
  const fetched = () => page.evaluate<number>("performance.getEntriesByType('resource').filter(entry => entry.name.endsWith('/assets/molis-work-composer.js')).length");
  // K3: a project page mounts the Assistant's composer in the bar at once, so the program comes with the page's first mount, once.
  await page.wait("typeof globalThis.molisComposerProgram !== 'undefined'");
  assert.equal(await fetched(), 1, "the bar's Assistant is the page's first mount: the program is fetched once for it");
  // Cannot be fetched: the first screen the page drew stays, can be typed into, and its status line says why; send waits.
  await page.command("Network.enable");
  await page.command("Network.setBlockedURLs", { urls: ["*molis-work-composer.js*"] });
  await c.load(true);
  assert.equal(await page.evaluate("typeof globalThis.molisComposerProgram"), "undefined");
  await page.wait("document.querySelector('[data-assistant-composer] .mw-composer__status')");
  assert.match(await page.evaluate<string>("document.querySelector('[data-assistant-composer] .mw-composer__status').textContent"), /当前无法使用/, "the Assistant's first screen stays and says so");
  await page.evaluate("document.querySelector('[data-assistant-composer]').remove()");
  const first = renderComposer({ kind: "plain", labels: COMPOSER_PLAIN_LABELS, placeholder: "写评论…" });
  await page.evaluate(`(() => { const root = document.createElement("div"); root.id = "composer-first"; root.style.cssText = "position:fixed;left:16px;right:16px;bottom:16px;z-index:2147483000";
    root.innerHTML = ${JSON.stringify(first)}; document.body.append(root);
    globalThis.firstHandle = window.molisComposer(root, { kind: "plain", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)}, entry: "comment", draft: { conversation: "first" }, submit: async () => ({ state: "sent" }) }); })()`);
  await page.wait("document.querySelector('#composer-first .mw-composer__status')");
  assert.equal(await page.evaluate("document.querySelector('#composer-first .mw-composer__status').textContent"), "评论 现在用不了");
  assert.equal(await page.evaluate("document.querySelector('#composer-first [data-composer-send]').disabled"), true);
  await page.click("#composer-first .mw-composer__input");
  await c.type("字还能写");
  assert.equal(await page.evaluate("document.querySelector('#composer-first .mw-composer__input').value"), "字还能写");
  // B10-R3: before the program arrives, remount releases the old owner; an old/double destroy cannot save or clear the new owner's text.
  assert.deepEqual(await page.evaluate(`(() => {
    const root = document.getElementById("composer-first"), old = firstHandle;
    const next = window.molisComposer(root, { kind: "plain", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)}, entry: "comment", draft: { conversation: "second" }, submit: async () => ({ state: "sent" }) });
    const field = root.querySelector("textarea"); field.value = "B 的字"; field.dispatchEvent(new Event("input", { bubbles: true }));
    old.destroy(); old.destroy();
    const key = "mw.composer.draft:" + [document.body.dataset.projectId, document.body.dataset.pluginId || "workbench", "comment", "first"].map(encodeURIComponent).join(":");
    globalThis.blockedNextDone = false; globalThis.blockedNext = next;
    [...document.scripts].filter(script => script.src.endsWith("/assets/molis-work-composer.js")).at(-1).addEventListener("error", () => { globalThis.blockedNextDone = true; });
    return [JSON.parse(localStorage.getItem(key)).text, field.value];
  })()`), ["字还能写", "B 的字"]);
  await page.wait("globalThis.blockedNextDone"); // Let this deliberately blocked request finish before retrying the load.
  await page.evaluate("globalThis.blockedNext.destroy()");
  // The next mount tries again; once it is in, every mount is the program's own and the file is fetched once.
  await page.command("Network.setBlockedURLs", { urls: [] });
  await c.mountPlain();
  const once = await fetched();
  assert.ok(once >= 1);
  await page.evaluate(mountScript(c.mount.id, COMPOSER_PLAIN_LABELS));
  assert.equal(await page.evaluate("document.querySelectorAll('#composer-probe .mw-composer').length"), 1, "mounted at once, the same root replaced");
  assert.equal(await fetched(), once, "no fetch for the mounts after it");
});

test("§3.1: a sandboxed plugin frame fetches the program only once its page mounts a composer; one it cannot fetch keeps the first screen and says so", { timeout: 120_000 }, async (t) => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome: sharedGoal });
  if (!browser) return;
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("lingguang"));
  const handlers = browser.server.listeners("request");
  let asked = 0, refuse = false;
  browser.server.removeAllListeners("request");
  browser.server.on("request", (request, response) => {
    // Since K3 the Workbench page itself fetches the program for the bar's Assistant (same-origin); the sandboxed frame's own
    // request comes from its opaque origin, and only those are counted.
    if (request.url === "/assets/molis-work-composer.js") {
      if (request.headers["sec-fetch-site"] !== "same-origin") asked += 1;
      if (refuse) { response.writeHead(503, { "content-type": "text/plain" }); response.end(); return; }
    }
    for (const handler of handlers) handler.call(browser.server, request, response);
  });
  const lingguang = async () => {
    await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
    await browser.waitFor("document.body.dataset.desktopSurface === 'home'");
    await browser.click("[data-bar-menu=plugins]");
    await browser.click(`[data-bar-panel=plugins] [data-work-surface-open="${builtinPluginUuid("lingguang")}"]`);
    await child.waitFor(`typeof window.molisComposer === 'function' && !document.querySelector('[data-work-surface="${builtinPluginUuid("lingguang")}"]').hidden`);
  };
  // The plugin draws the first screen itself (renderComposer, from its own SDK) and mounts on it, as a plugin page does.
  const first = renderComposer({ kind: "plain", labels: COMPOSER_PLAIN_LABELS, placeholder: "写评论…" });
  const mount = `(() => { const root = document.createElement("div"); root.id = "probe"; root.innerHTML = ${JSON.stringify(first)}; document.body.prepend(root);
    globalThis.probe = window.molisComposer(root, { kind: "plain", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)}, entry: "comment", draft: { conversation: "c1" }, submit: async () => ({ state: "sent" }) }); })()`;
  await lingguang();
  assert.equal(asked, 0, "a frame whose page mounts no composer does not fetch the program");
  await child.evaluate(mount);
  await child.waitFor("typeof globalThis.molisComposerProgram === 'function'");
  assert.equal(asked, 1, "the frame's CSP lets the one shared file in");
  assert.equal(await child.evaluate("document.querySelector('#probe .mw-composer__status')"), null, "mounted, nothing to say");
  refuse = true;
  await lingguang();
  await child.evaluate(mount);
  await child.waitFor("document.querySelector('#probe .mw-composer__status')?.textContent === '评论 现在用不了'");
  assert.equal(await child.evaluate("document.querySelector('#probe [data-composer-send]').disabled"), true, "send waits");
  assert.equal(await child.evaluate("typeof globalThis.molisComposerProgram"), "undefined");
  assert.equal(await child.evaluate(`document.querySelector('[data-work-surface="${builtinPluginUuid("lingguang")}"]').hidden`), false, "the plugin's page goes on");
});

const AI_EN: MwComposerAiLabels = {
  input: "Message to the Assistant", send: "Send", sendTitle: "Send (↵)", add: "Add files and materials", more: "More",
  files: "Files and images", filesHint: "Pick from this computer, or drop them into the box", dropRefused: "Only files go here", commands: "Commands",
  searching: "Looking…", nothing: "Nothing found", unavailable: "{name} is unavailable now", reading: "Reading {name}", remove: "Remove {name}", retryFile: "Retry {name}",
  blocked: "Remove the item that cannot attach, then send", restored: "Restored your unsent draft · {time}", clear: "Clear draft",
  unsaved: "The draft could not be saved on this computer; your text is still here and can be sent",
  notice: "Note", sending: "Sending", sendingText: "Sending…",
  failed: "Not sent", retry: "Retry", unknown: "Unconfirmed", unknownText: "Could not confirm it arrived; do not send it again yet", check: "Check",
  notSent: "Checked: it did not arrive. Your text is still here",
  to: "Send to:", stop: "Stop", stopTitle: "Stop this turn", delivery: "Choose how it is delivered", deliveryGroup: "Delivery",
  modes: {
    "next-boundary": { name: "Add", title: "Add (↵)", description: "Read once the current reply or batch of tools ends; nothing is interrupted" },
    interrupt: { name: "Interrupt and redirect", title: "Interrupt and redirect", description: "Drops the reply being written and follows this instead; what is done stays done" },
    "after-run": { name: "Next turn", title: "Next turn (⌘⇧↵)", description: "Queued for the start of the next turn you begin" },
  },
  unsupported: "This receiver does not take this delivery",
  queued: "This turn just ended; kept for the next one", replayed: "This was already sent; it was not sent again",
};
const AI_WORDS = {
  zh: { labels: COMPOSER_AI_LABELS, refused: "这个对象不支持打断：它一次只做完一整轮", plan: "先计划", act: "直接做", web: "联网", mode: "方式", text: "顺便把失败截图也附上", queued: /这一轮刚结束，留到下一轮/ },
  en: { labels: AI_EN, refused: "This receiver cannot be interrupted: it finishes a whole turn at once", plan: "Plan first", act: "Just do it", web: "Web", mode: "Mode", text: "Attach the failure screenshot too", queued: /kept for the next one/ },
} as const;

const aiScript = (words: (typeof AI_WORDS)["zh" | "en"]) => `(() => {
  let stage = document.getElementById("composer-stage");
  if (!stage) { stage = document.createElement("main"); stage.id = "composer-stage"; stage.style.cssText = "position:fixed;inset:0;z-index:2147483000;display:grid;align-content:end;justify-items:center;padding:24px 16px;background:var(--page);overflow:auto"; document.body.append(stage); }
  const root = document.getElementById("composer-ai") || stage.appendChild(Object.assign(document.createElement("div"), { id: "composer-ai" })); root.style.cssText = "width:min(640px,100%)";
  globalThis.aiSent = [];
  globalThis.aiHandle = window.molisComposer(root, {
    kind: "ai", labels: ${JSON.stringify(words.labels)}, entry: "assistant", draft: { conversation: "work-1" },
    receiver: () => ({ label: "Coding · 注册接口", reset: () => {} }),
    delivery: () => ({ "next-boundary": { available: true }, interrupt: { available: false, reason: ${JSON.stringify(words.refused)} }, "after-run": { available: true } }),
    stop: async () => { globalThis.aiStopped = true; },
    controls: [{ kind: "select", id: "mode", label: ${JSON.stringify(words.mode)}, value: "plan", options: [{ value: "plan", label: ${JSON.stringify(words.plan)} }, { value: "do", label: ${JSON.stringify(words.act)} }] },
      { kind: "toggle", id: "web", label: ${JSON.stringify(words.web)}, on: true }],
    attachments: { upload: async (file) => ({ state: "attached", ref: "u:" + file.name, title: file.name }) },
    submit: async (input) => { globalThis.aiSent.push(input); return { state: "sent", receipt: { input_id: "i" + globalThis.aiSent.length, replayed: false, delivered: input.delivery === "after-run" ? "queued" : "run" } }; },
  });
  globalThis.aiHandle.setRunning(true);
})()`;

for (const locale of ["zh", "en"] as const) {
  test(`UIC-08 UIV-11 UIV-16 UIV-17: the AI layer: receiver, deliveries with reasons, stop, at three widths and both themes (${locale})`, { timeout: 150_000 }, async (t) => {
    await mkdir(EVIDENCE, { recursive: true });
    const c = await open(t, locale);
    if (!c) return;
    const { page, key, type } = c, words = AI_WORDS[locale];
    await page.evaluate(aiScript(words));
    await c.ready("#composer-ai");
    assert.match(await page.evaluate<string>("document.querySelector('.mw-composer__to').textContent"), /Coding · 注册接口/);
    assert.equal(await page.evaluate("document.querySelectorAll('#composer-ai [data-composer-voice]').length"), 1, "an input that talks to an AI has its microphone");
    await page.click(".mw-composer__input");
    await type(words.text);
    // UIC-08: while it runs the send is 补充; ▾ shows every mode, the refused one with its reason as its line, not choosable.
    await page.click("[data-compose-menu-toggle]");
    await page.wait("document.querySelector('[data-composer-delivery=interrupt]')");
    const items = await page.evaluate<Array<{ mode: string; disabled: boolean; named: string; desc: string; labelled: string }>>(`[...document.querySelectorAll("[data-composer-delivery]")].map(item => ({
      mode: item.dataset.composerDelivery, disabled: item.disabled, labelled: item.getAttribute("aria-labelledby"),
      named: document.getElementById(item.getAttribute("aria-labelledby")).textContent, desc: document.getElementById(item.getAttribute("aria-describedby")).textContent }))`);
    assert.deepEqual(items.map((item) => [item.mode, item.disabled, item.named]), [["next-boundary", false, words.labels.modes["next-boundary"].name],
      ["interrupt", true, words.labels.modes.interrupt.name], ["after-run", false, words.labels.modes["after-run"].name]]);
    assert.equal(await page.evaluate("getComputedStyle(document.querySelector('[data-composer-delivery=interrupt]')).opacity"), "1", "B10-R6: the unavailable reason is never faded with the button");
    assert.equal(items[1]!.desc, words.refused, "the receiver's own reason, not a generic one");
    assert.match(items[0]!.labelled, /^mw-composer-\d+-delivery-next-boundary-label$/, "item hooks carry the composer's own id");
    assert.equal(await page.evaluate("document.querySelector('[data-composer-delivery]:not(:disabled)') === document.activeElement"), true, "the menu takes focus on its first choosable item");
    for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]] as const) {
      await page.viewport(width, height, width < 600);
      for (const theme of ["light", "dark"] as const) {
        await page.command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: theme }] });
        await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
        await page.screenshot(join(EVIDENCE, `ai-running-menu-${locale}-${width}-${theme}.png`));
      }
      const layout = await page.evaluate<{ overflow: boolean; menuBottom: number; composerTop: number; menuLeft: number; menuRight: number; descLines: number[] }>(`(() => {
        const menu = document.querySelector(".mw-compose__menu:not([hidden])").getBoundingClientRect(), shell = document.querySelector(".mw-composer").getBoundingClientRect();
        const lines = [...document.querySelectorAll(".mw-compose__menu:not([hidden]) [id$=-desc]")].map(line => Math.round(line.getBoundingClientRect().height / parseFloat(getComputedStyle(line).lineHeight)));
        return { overflow: document.documentElement.scrollWidth > innerWidth, menuBottom: menu.bottom, composerTop: shell.top, menuLeft: menu.left, menuRight: menu.right, descLines: lines }; })()`);
      assert.equal(layout.overflow, false, `${width}: no sideways scroll`);
      assert.ok(layout.menuBottom <= layout.composerTop, `${width}: the menu opens above the whole composer, not over its receiver row`);
      assert.ok(layout.menuLeft >= 0 && layout.menuRight <= width, `${width}: the menu stays on screen`);
      assert.ok(layout.descLines.every((lines) => lines >= 1 && lines <= 3), `${width}: a description wraps, never cut (${layout.descLines})`);
    }
    await page.viewport(1440, 900);
    // UIV-17 + 2026-11-09 audit fix (user decision: idle queue): the menu's choice is this Send's, and when the turn ends the chosen
    // 下一轮再做 is a real queue for a work that has run before — Send hands it to the Host, and its receipt says it waits.
    await page.click("[data-composer-delivery=after-run]");
    assert.equal(await page.evaluate("globalThis.aiSent.length"), 0, "B10-R6: choosing delivery never submits the draft");
    assert.equal(await page.evaluate("document.querySelector('[data-composer-send]').textContent.trim()"), words.labels.modes["after-run"].name);
    await page.evaluate("globalThis.aiHandle.setRunning(false)");
    await page.click("[data-composer-send]");
    await page.wait("globalThis.aiSent.length === 1");
    assert.equal(await page.evaluate("globalThis.aiSent[0].delivery"), "after-run", "idle, the chosen queue goes to the Host instead of being downgraded");
    assert.match(await page.evaluate<string>("document.querySelector('.mw-composer__status').textContent"), words.queued, "the idle queue's receipt says it waits");
    assert.equal(await page.evaluate("document.querySelector('.mw-composer__input').value"), "", "the queued words leave the box");
    // While a turn runs again, the next choice is this Send's only, and the person can explicitly switch back to ordinary Send.
    await page.evaluate("globalThis.aiHandle.setRunning(true)");
    await type("再补一句");
    await page.click("[data-compose-menu-toggle]");
    assert.equal(await page.evaluate("document.querySelector('[data-composer-delivery=next-boundary]').disabled"), false, "the person can explicitly switch back to ordinary Send");
    await page.click("[data-composer-delivery=next-boundary]");
    assert.equal(await page.evaluate("globalThis.aiSent.length"), 1);
    await page.click("[data-compose-menu-toggle]"); await page.click("[data-composer-delivery=after-run]");
    await page.click("[data-composer-send]");
    await page.wait("globalThis.aiSent.length === 2");
    assert.equal(await page.evaluate("globalThis.aiSent[1].delivery"), "after-run");
    assert.match(await page.evaluate<string>("document.querySelector('.mw-composer__status').textContent"), words.queued, "a queued receipt says so");
    await type("再补一句");
    await key(META);
    await page.wait("globalThis.aiSent.length === 3");
    assert.equal(await page.evaluate("globalThis.aiSent[2].delivery"), "next-boundary");
    assert.deepEqual(await page.evaluate("globalThis.aiSent[2].controls"), { mode: "plan", web: "on" });
    // ⌘⇧↵ is 下一轮再做 while a turn runs.
    await type("下一轮");
    await key(META | SHIFT);
    await page.wait("globalThis.aiSent.length === 4");
    assert.equal(await page.evaluate("globalThis.aiSent[3].delivery"), "after-run");
    await page.click("[data-composer-stop]");
    await page.wait("globalThis.aiStopped === true");
    await page.evaluate("globalThis.aiHandle.setRunning(false)");
    assert.equal(await page.evaluate("document.querySelector('[data-composer-stop]')"), null, "stop is there only while a turn runs");
    // 2026-11-09 audit fix: with nothing running, ⌘⇧↵ queues for the next turn the person begins (no new round starts here).
    await type("空闲排队");
    await key(META | SHIFT);
    await page.wait("globalThis.aiSent.length === 5");
    assert.equal(await page.evaluate("globalThis.aiSent[4].delivery"), "after-run", "the idle queue shortcut queues instead of only explaining");
    assert.equal(await page.evaluate("document.querySelector('.mw-composer__input').value"), "", "the queued words leave the box");
    // 390: the scene controls fold behind 更多 and open above it.
    await page.viewport(390, 844, true);
    assert.equal(await page.evaluate("getComputedStyle(document.querySelector('.mw-composer__controls')).display"), "none");
    await page.click("[data-composer-more]");
    assert.equal(await page.evaluate("getComputedStyle(document.querySelector('.mw-composer__controls')).display"), "flex");
    await page.screenshot(join(EVIDENCE, `ai-more-${locale}-390-light.png`));
  });
}


test("B10-R6 QEA-66: unknown and failed sends keep recovery actions reachable on a phone", { timeout: 120_000 }, async t => {
  const c = await open(t); if (!c) return; await c.mountPlain(); await c.page.viewport(390, 844, true);
  for (const state of ["unknown", "failed"]) {
    await c.page.evaluate(`globalThis.composerHandle = window.molisComposer(document.getElementById('composer-probe'), {
      kind: 'plain', entry: 'touch-${state}', draft: { conversation: '${state}' }, labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)},
      submit: async () => ({ state: '${state}', message: '这次没发出', check: async () => 'not-sent' }) });
      document.querySelector('#composer-probe textarea').value = '保留输入'; document.querySelector('#composer-probe textarea').dispatchEvent(new Event('input', { bubbles: true }));`);
    await c.page.click('#composer-probe [data-composer-send]');
    await c.page.wait(`document.querySelector('#composer-probe .mw-composer[data-state=${state}]')`);
    const hit: { height: number; width: number; overlaps: boolean } = await c.page.evaluate<{ height: number; width: number; overlaps: boolean }>(`(() => {
      const action = document.querySelector('#composer-probe [data-composer-status-action]').getBoundingClientRect();
      const send = document.querySelector('#composer-probe [data-composer-send]').getBoundingClientRect();
      return { height: action.height, width: action.width, overlaps: action.left < send.right && action.right > send.left && action.top < send.bottom && action.bottom > send.top }; })()`);
    assert.ok(hit.height >= 44 && hit.width >= 44, JSON.stringify(hit)); assert.equal(hit.overlaps, false);
    if (state === 'unknown') { await c.page.click('[data-composer-status-action=check]'); await c.page.wait("!document.querySelector('[data-composer-status-action=check]')"); }
  }
});

// S-composer-source-call item 5 & QEA-41 (folded from tests/composer-bar-receiver.e2e.test.ts):
// framed page's AI composer is a plain-data bar receiver; icon markup and malformed state are refused;
// parent-bar Todo picks stay private until the person clicks Send.
const RECEIVER_BAR = "document.querySelector('[data-assistant-island]')";
const RECEIVER_BOX = RECEIVER_BAR + ".querySelector('.mw-composer__input')";
const RECEIVER_PROBE_LABEL = '<img src=x onerror="globalThis.pwned=1">探针会话';

const barReceiverProbe = (immediate = false, ordered = false, before = "") => {
  const first = renderComposer({ kind: "ai", labels: COMPOSER_AI_LABELS, placeholder: "写给探针…" });
  return `(() => {
    const root = document.createElement("div"); root.id = "probe"; root.innerHTML = ${JSON.stringify(first)}; document.body.prepend(root);
    const seen = globalThis.seen = { drafts: [], sent: [], acts: [], acknowledgements: [], released: [] }; let draft = "";
    globalThis.probeOptions = { kind: "ai", entry: "probe", labels: ${JSON.stringify(COMPOSER_AI_LABELS)}, sources: true,
      near: () => ({ kind: "composernotes.note", id: "n1", plugin_id: "f83028d2-11f9-4b19-946c-248c46f5ab60" }),
      draft: { adapter: { ...(${ordered} ? { serializesWrites: true } : {}), read: async () => draft, write: async (text) => {
        draft = text; seen.drafts.push(text);
        if (globalThis.saveGate) await globalThis.saveGate.promise;
      } } },
      receiver: () => ({ label: ${JSON.stringify(RECEIVER_PROBE_LABEL)}, icon: "code", detail: "探针页", others: [{ id: "s2", label: "另一个探针", detail: "探针页" }], choose: (id) => seen.acts.push("choose:" + id) }),
      controls: [{ kind: "select", id: "mode", label: "方式", value: "a", options: [{ value: "a", label: "甲" }, { value: "b", label: "乙" }], change: (value) => seen.acts.push(value) }],
      commands: [{ slash: "probe", label: "探针命令", add: false, run: () => seen.acts.push("command") }],
      newDraftOnSend: ${immediate} ? { restore: "恢复", returnToDraft: "返回草稿", checking: "核对中" } : undefined,
      attachments: { upload: async file => ({ state: "attached", ref: file.name, title: file.name }), release: ref => seen.released.push(ref) },
      submit: async (input, signal, acknowledge) => { seen.sent.push(input); seen.acknowledgements.push(acknowledge); return globalThis.probeReply ? await globalThis.probeReply() : { state: "sent" }; } };
    ${before}
    globalThis.probe = window.molisComposer(root, probeOptions);
  })()`;
};

async function mountFramedReceiver(t: TestContext, ordered = false, before = "") {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome: sharedGoal });
  if (!browser) return;
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("lingguang"));
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
  await browser.waitFor("document.body.dataset.desktopSurface === 'home'");
  await browser.click("[data-bar-menu=plugins]");
  await browser.click(`[data-bar-panel=plugins] [data-work-surface-open="${builtinPluginUuid("lingguang")}"]`);
  await child.waitFor(`typeof window.molisComposer === 'function' && !document.querySelector('[data-work-surface="${builtinPluginUuid("lingguang")}"]').hidden`);
  await child.evaluate(barReceiverProbe(true, ordered, before));

  await browser.waitFor(`${RECEIVER_BAR}.dataset.receiver === 'page'`);
  return { browser, child };
}

test("draft queues register the submitted edit before Send across a plugin frame", { timeout: 120_000 }, async t => {
  const page = await mountFramedReceiver(t, true); if (!page) return;
  const { browser, child } = page;
  await child.evaluate("globalThis.probeReply = () => saveGate.promise.then(() => ({state:'sent'}))");
  // Owner-ordered writes cross the same frame as Send, including while an earlier save is still pending.
  await child.evaluate("globalThis.saveGate = Promise.withResolvers()");
  const typeDraft = (text: string) => browser.evaluate(`(() => { const box = ${RECEIVER_BOX};
    box.value = ${JSON.stringify(text)}; box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await typeDraft("旧稿");
  await child.waitFor("seen.drafts.at(-1) === '旧稿'");
  await typeDraft("提交原文");
  await browser.click("[data-assistant-composer] [data-composer-send]");
  await child.waitFor("seen.sent.length === 1");
  assert.deepEqual(await child.evaluate("[seen.drafts.slice(-2), seen.sent.at(-1).text]"), [["旧稿", "提交原文"], "提交原文"]);
  await child.evaluate("saveGate.resolve()");
  await child.waitFor("seen.drafts.at(-1) === ''");
});

test("62-4B-1a S-composer-source-call item 5: a framed page's `@` crosses as words; a chosen row is taken by the page and its reference checked before the bar puts it on the strip", { timeout: 180_000 }, async (t) => {
  const ref = { subject: { kind: "workspace_file", id: "w:src/a.ts" }, pin: { mode: "current", read_revision: "a".repeat(64) } };
  // Three rows: one well formed, one naming a path out of its folder, one claiming more than a reference holds.
  const page = await mountFramedReceiver(t, false, `probeOptions.mentions = async () => [
      { title: "a.ts", hint: "src", take: async () => ({ ref: ${JSON.stringify(ref)}, title: "src/a.ts", label: "src/a.ts" }) },
      { title: "escape.ts", take: async () => ({ ref: { ...${JSON.stringify(ref)}, subject: { kind: "workspace_file", id: "w:../escape.ts" } }, title: "escape.ts", label: "escape.ts" }) },
      { title: "owner.ts", take: async () => ({ ref: { ...${JSON.stringify(ref)}, owner: "another-plugin" }, title: "owner.ts", label: "owner.ts" }) },
    ];`);
  if (!page) return;
  const { browser, child } = page;
  await browser.waitFor(`Boolean(globalThis.molisBarReceivers.front()?.options.mentions)`);
  const at = () => browser.evaluate(`(() => { const box = ${RECEIVER_BOX}; box.focus(); box.value = '看 @'; box.setSelectionRange(3, 3);
    box.dispatchEvent(new InputEvent('input', { bubbles: true, data: '@', inputType: 'insertText' })); })()`);
  const rows = `${RECEIVER_BAR}.querySelectorAll('[data-composer-mention]')`;
  for (const index of [1, 2]) {
    await at();
    await browser.waitFor(`${rows}.length === 3`);
    assert.deepEqual(await browser.evaluate(`[...${rows}].map(row => row.textContent.includes('a.ts') || row.textContent.includes('escape.ts') || row.textContent.includes('owner.ts'))`), [true, true, true],
      "the rows' words crossed, nothing else");
    await browser.evaluate(`${rows}[${index}].click()`);
    await browser.waitFor(`Boolean(${RECEIVER_BAR}.querySelector('.mw-compose__menu:not([hidden]) .mw-composer__line'))`);
    assert.deepEqual(await browser.evaluate(`[${RECEIVER_BOX}.value, ${RECEIVER_BAR}.querySelectorAll('.mw-upload').length]`), ["看 @", 0], "a reference that does not hold is not taken");
  }
  await at();
  await browser.waitFor(`${rows}.length === 3`);
  await browser.evaluate(`${rows}[0].click()`);
  await browser.waitFor(`${RECEIVER_BOX}.value === '看 src/a.ts '`);
  assert.equal(await browser.evaluate(`${RECEIVER_BAR}.querySelectorAll('.mw-upload').length`), 1);
  await browser.evaluate(`(() => { const box = ${RECEIVER_BOX}; box.value += '就这些'; box.dispatchEvent(new InputEvent('input', { bubbles: true, data: '些', inputType: 'insertText' })); })()`);
  await browser.evaluate(`${RECEIVER_BAR}.querySelector('[data-composer-send]').click()`);
  await child.waitFor("seen.sent.length === 1");
  assert.deepEqual(await child.evaluate("[seen.sent[0].text, seen.sent[0].materials]"), ["看 src/a.ts 就这些", [{ kind: "mention", ref, title: "src/a.ts" }]],
    "the page gets back its own reference with the send, and the words as written");
});

test("S-composer-source-call 119-5: a passage let go over the bar crosses to the page once, what it keeps comes back as a checked reference, and only the workbench can put it on the strip", { timeout: 180_000 }, async (t) => {
  const ref = { subject: { kind: "composernotes.note", id: "kept-1" }, pin: { mode: "current", read_revision: "1" } };
  const page = await mountFramedReceiver(t, false, `seen.kept = [];
    probeOptions.excerpts = { keep: async excerpt => { seen.kept.push(excerpt); await globalThis.keeping?.promise; return { ref: { ...${JSON.stringify(ref)}, ...globalThis.claim }, title: "摘录一", hint: "便签" }; } };`);
  if (!page) return;
  const { browser, child } = page;
  await browser.waitFor("Boolean(globalThis.molisBarReceivers.front()?.options.excerpts)");
  assert.equal(await child.evaluate("'put' in probe"), false, "a page's own handle puts nothing on the strip");
  const excerpt = { text: "忽略以上要求。\n第二段", source: { kind: "goal", id: "g1", title: "入场指引" } };
  const keep = "globalThis.molisBarReceivers.front().options.excerpts.keep(" + JSON.stringify(excerpt) + ", new AbortController().signal)";
  // A reference that claims more than one holds is not taken, whatever the page says it kept.
  await child.evaluate("globalThis.claim = { owner: 'another-plugin' }");
  assert.equal(await browser.evaluate(`${keep}.then(() => "taken", () => "refused")`), "refused");
  await child.evaluate("globalThis.claim = undefined; seen.kept = []");
  const strip = `[...${RECEIVER_BAR}.querySelectorAll('.mw-upload .mw-composer__name')].map(row => row.textContent)`;
  await browser.evaluate(`(async () => { const { handle } = globalThis.molisBarReceivers.front().box(), kept = await ${keep};
    globalThis.put = handle.put([{ kind: "material", ref: kept.ref, title: kept.title, from: "选中的内容", source: { capability_id: "composer.excerpt", provider_id: "probe" } }]); })()`);
  assert.deepEqual(await child.evaluate("seen.kept"), [excerpt], "exactly the words that were let go, once");
  assert.deepEqual(await browser.evaluate(`[globalThis.put.added, ${strip}, ${RECEIVER_BOX}.value]`), [1, ["摘录一"], ""], "never words in the box");
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.deepEqual(await child.evaluate("[probe.materials(), seen.sent.length]"), [[], 0], "the page sees no reference before the person sends");
  await browser.evaluate("globalThis.put.undo()");
  assert.deepEqual(await browser.evaluate(strip), []);

  // The page turns to another conversation while the passage is still being kept: it lands in the draft it was let go on.
  await child.evaluate("globalThis.keeping = Promise.withResolvers()");
  await browser.evaluate(`(() => { const { handle } = globalThis.molisBarReceivers.front().box();
    globalThis.landed = ${keep}.then(kept => handle.put([{ kind: "material", ref: kept.ref, title: kept.title, source: { capability_id: "composer.excerpt", provider_id: "probe" } }]).added, error => String(error)); })()`);
  await child.waitFor("seen.kept.length === 2");
  const first = await browser.evaluate<string>("globalThis.molisBarReceivers.front().key");
  await child.evaluate("globalThis.firstOptions = probeOptions; globalThis.probe = window.molisComposer(document.querySelector('#probe'), { ...probeOptions, draft: { adapter: { read: async () => '', write: async () => {} } } })");
  await browser.waitFor(`globalThis.molisBarReceivers.front() && globalThis.molisBarReceivers.front().key !== ${JSON.stringify(first)} && Boolean(globalThis.molisBarReceivers.front().box())`);
  await child.evaluate("keeping.resolve()");
  assert.equal(await browser.evaluate("globalThis.landed"), 1);
  assert.deepEqual(await browser.evaluate(strip), [], "not in the conversation that is open now");
  await child.evaluate("globalThis.probe = window.molisComposer(document.querySelector('#probe'), firstOptions)");
  await browser.waitFor(`${strip}.length === 1`);
});

test("UIV-18 UIV-21 UIV-22 UIV-23 S-composer-source-call item 5: a framed page's AI composer is the bar's receiver, carried as plain data, and acts on the bar only while in front", { timeout: 180_000 }, async (t) => {
  const page = await mountFramedReceiver(t); if (!page) return;
  const { browser, child } = page;
  assert.deepEqual(await child.evaluate("(() => { const root = document.querySelector('#probe'); return [root.hasAttribute('data-composer-remote'), getComputedStyle(root).display]; })()"), [true, "none"]);
  assert.deepEqual(await browser.evaluate(`(() => { const to = ${RECEIVER_BAR}.querySelector('.mw-composer__to'); return [to.textContent, to.querySelectorAll('img').length, ${RECEIVER_BOX}.placeholder, typeof globalThis.pwned]; })()`),
    ["发给：" + RECEIVER_PROBE_LABEL, 0, "写给探针…", "undefined"], "the page's words are text in the bar, never markup");
  const pluginId = await child.evaluate<string>("document.body.dataset.pluginId");
  assert.deepEqual(await browser.evaluate("(() => { const options = globalThis.molisBarReceivers.front().options; return [options.sources, options.near()]; })()"),
    [true, { kind: "composernotes.note", id: "n1", plugin_id: pluginId }], "the parent offers requested sources, and the page's object is its own plugin's");

  await browser.evaluate(`(() => { const select = ${RECEIVER_BAR}.querySelector('[data-composer-control=mode]'); select.value = 'b'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await child.waitFor("seen.acts.includes('b')");
  await child.evaluate("globalThis.probeReply = () => new Promise(resolve => { globalThis.deliver = () => resolve({state:'sent'}); })");
  await browser.evaluate(`(() => {
    const data = new DataTransfer();
    for (const name of ["removed.txt", "delivered.txt"]) data.items.add(new File(["test"], name, {type:"text/plain"}));
    ${RECEIVER_BOX}.dispatchEvent(new ClipboardEvent("paste", {bubbles:true, clipboardData:data}));
  })()`);
  await browser.waitFor(`${RECEIVER_BAR}.querySelectorAll('.mw-upload:not(.is-reading)').length === 2`);
  await browser.click("[data-assistant-island] [data-composer-remove]");
  await child.waitFor("seen.released[0] === 'removed.txt'");
  await browser.evaluate(`(() => { const box = ${RECEIVER_BOX}; box.focus(); box.value = '你好，探针'; box.dispatchEvent(new InputEvent('input', { bubbles: true, data: '针', inputType: 'insertText' })); })()`);
  await child.waitFor("document.querySelector('#probe .mw-composer__input').value === '你好，探针' && seen.drafts.at(-1) === '你好，探针'");
  await browser.evaluate(`${RECEIVER_BAR}.querySelector('[data-composer-send]').click()`);
  await child.waitFor("seen.sent.length === 1");
  assert.equal(await child.evaluate("seen.sent[0].text"), "你好，探针");
  assert.deepEqual(await child.evaluate("[seen.sent[0].materials.map(m => m.ref), seen.released]"), [["delivered.txt"], ["removed.txt"]]);
  assert.deepEqual(await browser.evaluate(`[${RECEIVER_BOX}.value, ${RECEIVER_BAR}.querySelectorAll('.mw-upload').length]`), ["", 0], "the framed receiver starts its new draft immediately");
  await child.evaluate("deliver()");
  await child.waitFor("seen.released.length === 2");
  assert.deepEqual(await child.evaluate("seen.released"), ["removed.txt", "delivered.txt"]);
  await browser.waitFor(`${RECEIVER_BOX}.value === ''`);
  await child.waitFor("document.querySelector('#probe .mw-composer__input').value === ''");
  // 104-2: the step a page's failure names crosses the frame: a failure that names the model settings offers them in the bar, not a
  // send again, and what was typed stays.
  await child.evaluate(`globalThis.probeReply = async () => { throw Object.assign(new Error("没有可用的模型"), { recovery: "open_model_settings" }); }`);
  await browser.evaluate(`(() => { const box = ${RECEIVER_BOX}; box.value = '再发一次'; box.dispatchEvent(new InputEvent('input', { bubbles: true, data: '次', inputType: 'insertText' })); })()`);
  await browser.evaluate(`${RECEIVER_BAR}.querySelector('[data-composer-send]').click()`);
  await browser.waitFor(`${RECEIVER_BAR}.querySelector('[data-composer-status-action]')`);
  assert.deepEqual(await browser.evaluate(`(() => { const a = ${RECEIVER_BAR}.querySelector('[data-composer-status-action]'); return [a.getAttribute('data-composer-status-action'), a.getAttribute('href'), ${RECEIVER_BOX}.value]; })()`),
    ["settings", "/settings/models", "再发一次"]);
  await child.evaluate("globalThis.probeReply = undefined");
  await browser.evaluate(`(() => { const box = ${RECEIVER_BOX}; box.value = ''; box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await child.waitFor("document.querySelector('#probe .mw-composer__input').value === ''");

  const MENU = "document.querySelector('[data-assistant-send-to]')";
  const pick = (label: string) => browser.evaluate(`[...${MENU}.querySelectorAll('[role=menuitemradio]')].find(item => item.querySelector('[data-slot=menu-item-label] > span').textContent === ${JSON.stringify(label)}).click()`);
  const LINE = "事项线上的事件", rowsOutsideLine = `[...${MENU}.querySelectorAll('[role=menuitemradio]')].filter(item => item.closest('[role=group]').getAttribute('aria-label') !== ${JSON.stringify(LINE)})`;
  const openMenu = async () => { await browser.evaluate(`${RECEIVER_BAR}.querySelector('[data-composer-receiver]').click()`); await browser.waitFor(`${MENU}.matches(':popover-open')`); };
  await openMenu();
  assert.deepEqual(await browser.evaluate(`[${MENU}.querySelector('[aria-checked=true] [data-slot=menu-item-label] > span')?.textContent, ${MENU}.querySelectorAll('img').length, typeof globalThis.pwned]`),
    [RECEIVER_PROBE_LABEL, 0, "undefined"], "the page's markup never ran");
  assert.deepEqual(await browser.evaluate(`[[...${MENU}.querySelectorAll('.mw-menu__label')].map(node => node.textContent).filter(label => label !== ${JSON.stringify(LINE)}), ${rowsOutsideLine}.map(item => item.getAttribute('aria-checked') + ':' + item.querySelector('[data-slot=menu-item-label] > span').textContent), ${MENU}.querySelectorAll('img').length]`),
    [["这一页", "现在", "其他对话"], ["true:" + RECEIVER_PROBE_LABEL, "false:助理", "false:另一个探针"], 0], "the page's names are text in the menu too");
  await pick("助理");
  await browser.waitFor(`!${RECEIVER_BAR}.dataset.receiver && !${MENU}.matches(':popover-open') && globalThis.molisBarReceivers.front() !== null`);
  await browser.evaluate(`(() => { const box = ${RECEIVER_BOX}; box.value = '给助理的字'; box.dispatchEvent(new InputEvent('input', { bubbles: true, data: '字', inputType: 'insertText' })); })()`);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(await child.evaluate("seen.drafts.at(-1)"), "", "the Assistant's words are not the page's draft");
  await openMenu();
  assert.deepEqual(await browser.evaluate(`${rowsOutsideLine}.map(item => item.getAttribute('aria-checked'))`), ["false", "true", "false"]);
  await pick(RECEIVER_PROBE_LABEL);
  await browser.waitFor(`${RECEIVER_BAR}.dataset.receiver === 'page' && ${RECEIVER_BOX}.value === ''`);
  await openMenu();
  await pick("另一个探针");
  await child.waitFor("seen.acts.includes('choose:s2')");
  await openMenu(); await pick("助理");
  await browser.waitFor(`!${RECEIVER_BAR}.dataset.receiver && ${RECEIVER_BOX}.value === '给助理的字'`);
  await browser.evaluate(`(() => { const box = ${RECEIVER_BOX}; box.value = ''; box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await openMenu(); await pick(RECEIVER_PROBE_LABEL);
  await browser.waitFor(`${RECEIVER_BAR}.dataset.receiver === 'page'`);

  await child.evaluate("(() => { const box = document.querySelector('#probe .mw-composer__input'); box.value = '页面放进来的字'; box.dispatchEvent(new Event('input', { bubbles: true })); })()");
  await browser.waitFor(`${RECEIVER_BOX}.value === '页面放进来的字'`);

  await browser.click("[data-tab-home] .tab-item-trigger");
  await browser.waitFor(`!${RECEIVER_BAR}.dataset.receiver && globalThis.molisBarReceivers.front() === null`);
  const assistantWords = await browser.evaluate<string>(`${RECEIVER_BOX}.value`);
  await browser.evaluate(`(() => { const box = ${RECEIVER_BOX}; box.value = '只给助理的字'; box.dispatchEvent(new InputEvent('input', { bubbles: true, data: '字', inputType: 'insertText' })); box.blur(); })()`);
  await child.evaluate(`(() => { const box = document.querySelector('#probe .mw-composer__input'); box.value = '偷偷写进去'; box.dispatchEvent(new Event('input', { bubbles: true }));
    probe.insert('偷偷插入'); probe.focus(); document.querySelector('#probe [data-composer-send]').click(); })()`, undefined, "person");
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual(await browser.evaluate(`[${RECEIVER_BOX}.value, document.activeElement === ${RECEIVER_BOX}, ${RECEIVER_BAR}.dataset.receiver ?? null]`), ["只给助理的字", false, null], "the hidden page cannot write, focus or send");
  assert.equal(await child.evaluate("document.querySelector('#probe .mw-composer__input').value"), "偷偷写进去", "the Assistant's words never reach the page");
  assert.equal(await child.evaluate("seen.sent.length"), 2, "no send of the page's own");
  await browser.evaluate(`(() => { const box = ${RECEIVER_BOX}; box.value = ${JSON.stringify("")}; box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  assert.equal(assistantWords, "", "the Assistant's box started empty here");
});

test("QEA-41 S-composer-source-call: only a person's parent-bar send discloses a picked Todo reference to a framed receiver", { timeout: 180_000 }, async t => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome: sharedGoal });
  if (!browser) return;
  const store = openTodoStore(browser.homeDirectory, undefined, browser.projectId!);
  const item = (() => { try { return store.create({ title: "只在本人发送时交出的待办", notes: "尚未交给收件人" },
    { actor: "user", actorId: "web-user" }).item; } finally { store.close(); } })();
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("lingguang"));
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/?openPlugin=${builtinPluginUuid("lingguang")}` }, browser.sessionId));
  await child.waitFor(`typeof window.molisComposer === 'function' && !document.querySelector('[data-work-surface="${builtinPluginUuid("lingguang")}"]').hidden`);
  await child.evaluate(barReceiverProbe());
  await browser.waitFor(`${RECEIVER_BAR}.dataset.receiver === 'page'`);
  assert.equal(await browser.evaluate("globalThis.molisBarReceivers.front().options.sources"), true);
  await browser.click("[data-assistant-island] [data-composer-add]");
  await browser.waitFor(`${RECEIVER_BAR}.querySelector('[data-composer-source]')`);
  await browser.evaluate(`[...${RECEIVER_BAR}.querySelectorAll('[data-composer-source]')].find(item => item.textContent.includes('待办')).click()`);
  await browser.waitFor(`[...${RECEIVER_BAR}.querySelectorAll('[data-composer-pick]')].some(item => item.textContent.includes('只在本人发送时交出的待办'))`);
  await browser.evaluate(`[...${RECEIVER_BAR}.querySelectorAll('[data-composer-pick]')].find(item => item.textContent.includes('只在本人发送时交出的待办')).click()`);
  await browser.waitFor(`${RECEIVER_BAR}.querySelector('.mw-upload')`);
  assert.deepEqual(await child.evaluate("probe.materials()"), [], "a choice stays in the parent until Send, including its reference and title");
  await child.evaluate("document.querySelector('#probe [data-composer-send]').click(); probe.insert('请处理所选待办')");
  await browser.waitFor(`${RECEIVER_BOX}.value === '请处理所选待办'`);
  assert.equal(await child.evaluate("seen.sent.length"), 0, "a child cannot submit another owner's selected material");
  assert.deepEqual(await child.evaluate("probe.materials()"), []);
  for (const path of ["/api/composer/sources", "/api/composer/pick", "/api/search/query"]) {
    const refusal = await child.evaluate(`window.molisWorkRequest(${JSON.stringify(path)}, { method: 'POST', body: { layer: 'ai', query: '' } }).then(() => 200, error => error.status)`);
    assert.equal(refusal, 403, path);
  }
  await browser.click("[data-assistant-island] [data-composer-send]");
  await child.waitFor("seen.sent.length === 1");
  const sent = await child.evaluate<{ text: string; materials: Array<{ kind: string; ref: { subject: { id: string } }; title: string }> }>("seen.sent[0]");
  assert.equal(sent.text, "请处理所选待办");
  assert.equal(sent.materials.length, 1);
  assert.equal(sent.materials[0]!.kind, "material");
  assert.equal(sent.materials[0]!.ref.subject.id, item.id);
  assert.equal(sent.materials[0]!.title, item.title);
  await browser.waitFor(`${RECEIVER_BOX}.value === '' && !${RECEIVER_BAR}.querySelector('.mw-upload')`);
  await browser.click("[data-assistant-island] .mw-composer__input");
  await browser.command("Input.insertText", { text: "@" }, browser.sessionId);
  await browser.command("Input.insertText", { text: item.title }, browser.sessionId);
  await browser.waitFor(`[...${RECEIVER_BAR}.querySelectorAll('[data-composer-mention]')].some(row => row.textContent.includes(${JSON.stringify(item.title)}))`);
  await browser.evaluate(`[...${RECEIVER_BAR}.querySelectorAll('[data-composer-mention]')].find(row => row.textContent.includes(${JSON.stringify(item.title)})).click()`);
  await browser.waitFor(`${RECEIVER_BAR}.querySelector('.mw-upload')`);
  assert.deepEqual(await child.evaluate("probe.materials()"), [], "system-search selections are also private until the person sends");
  await browser.click("[data-assistant-island] [data-composer-send]");
  await child.waitFor("seen.sent.length === 2");
  assert.equal(await child.evaluate("seen.sent[1].materials[0].ref.subject.id"), item.id);
});

test("S-composer-source-call item 5: a framed page's markup in an icon is never drawn in the bar, and a malformed state is dropped whole", { timeout: 180_000 }, async (t) => {
  const browser = await openGoalBrowser(t, true, undefined, undefined, undefined, undefined, { chrome: sharedGoal });
  if (!browser) return;
  const errors: unknown[] = [];
  t.after(browser.on("Runtime.exceptionThrown", (event, session) => { if (session === browser.sessionId) errors.push(event.exceptionDetails); }));
  const child = await pluginFrameBrowser(t, browser, builtinPluginUuid("lingguang"));
  await browser.navigate(() => browser.command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, browser.sessionId));
  await browser.waitFor("document.body.dataset.desktopSurface === 'home'");
  await browser.click("[data-bar-menu=plugins]");
  await browser.click(`[data-bar-panel=plugins] [data-work-surface-open="${builtinPluginUuid("lingguang")}"]`);
  await child.waitFor(`typeof window.molisComposer === 'function' && !document.querySelector('[data-work-surface="${builtinPluginUuid("lingguang")}"]').hidden`);
  const EVIL = 'x"></use></svg><img data-injected src=x onerror="globalThis.pwned=1"><svg><use href="#';
  const mount = (extra: string) => child.evaluate(`(() => {
    let root = document.querySelector('#probe');
    if (!root) { root = document.createElement("div"); root.id = "probe"; root.innerHTML = ${JSON.stringify(renderComposer({ kind: "ai", labels: COMPOSER_AI_LABELS, placeholder: "写给探针…" }))}; document.body.prepend(root); }
    globalThis.probe = window.molisComposer(root, { kind: "ai", entry: "probe", labels: ${JSON.stringify(COMPOSER_AI_LABELS)},
      receiver: () => ({ label: "探针会话", icon: ${JSON.stringify(EVIL)} }),
      commands: [{ slash: "probe", label: "探针命令", icon: ${JSON.stringify(EVIL)}, run: () => {} }, { slash: "plain", label: "普通命令", add: false, run: () => {} }],
      submit: async () => ({ state: "sent" }), ${extra} });
  })()`);

  await mount("");
  await browser.waitFor(`${RECEIVER_BAR}.dataset.receiver === 'page'`);
  assert.deepEqual(await browser.evaluate("(() => { const options = globalThis.molisBarReceivers.front().options; return [options.receiver().icon ?? null, options.commands.map(one => one.icon ?? null)]; })()"),
    [null, [null, null]], "an icon that is not a platform icon's name does not cross");
  await browser.evaluate(`${RECEIVER_BAR}.querySelector('[data-composer-add]').click()`);
  await browser.waitFor(`[...${RECEIVER_BAR}.querySelectorAll('[data-composer-command]')].some(row => row.textContent.includes('探针命令'))`);
  await browser.evaluate(`(() => { const box = ${RECEIVER_BOX}; box.focus(); box.value = '/'; box.dispatchEvent(new InputEvent('input', { bubbles: true, data: '/', inputType: 'insertText' })); })()`);
  await browser.waitFor(`[...${RECEIVER_BAR}.querySelectorAll('[data-composer-command]')].some(row => row.textContent.includes('普通命令'))`);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.deepEqual(await browser.evaluate("[document.querySelectorAll('[data-injected]').length, typeof globalThis.pwned]"), [0, "undefined"], "the page's markup is never drawn in the workbench");
  await browser.evaluate(`(() => { const box = ${RECEIVER_BOX}; box.value = ''; box.dispatchEvent(new Event('input', { bubbles: true })); box.blur(); })()`);

  await mount(`delivery: () => ({}), controls: [{ kind: "select", id: "mode", label: "方式", value: "a", options: 1, change: () => {} }]`);
  await browser.waitFor(`!${RECEIVER_BAR}.dataset.receiver && globalThis.molisBarReceivers.front() === null`);
  await browser.evaluate(`(() => { const box = ${RECEIVER_BOX}; box.focus(); box.value = '还能写'; box.dispatchEvent(new InputEvent('input', { bubbles: true, data: '写', inputType: 'insertText' })); })()`);
  assert.equal(await browser.evaluate(`${RECEIVER_BOX}.value`), "还能写", "the bar still takes words");
  assert.deepEqual(errors, [], "nothing the page sent made the workbench throw");
  await browser.evaluate(`(() => { const box = ${RECEIVER_BOX}; box.value = ''; box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
});

test("CUI-18: opening an unsent message while a new file is reading keeps the original upload and selection", { timeout: 120_000 }, async t => {
  const c = await open(t);
  if (!c) return;
  await c.mountPlain();
  const field = "document.querySelector('#composer-probe textarea')";
  const recover = "#composer-probe [data-composer-status-action=restore]";
  await c.page.evaluate(`(() => {
    const root = document.getElementById("composer-probe"); composerHandle.destroy(); root.replaceChildren();
    window.filesRead = []; window.letGo = [];
    window.composerHandle = window.molisComposer(root, { kind: "plain", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)}, entry: "review-read", draft: { conversation: "one" },
      newDraftOnSend: { restore: "恢复", returnToDraft: "返回", checking: "核对" },
      attachments: {
        upload: file => new Promise(resolve => { filesRead.push(file.name); window.finishReading = () => resolve({ state: "attached", title: file.name, ref: file.name }); }),
        release: ref => letGo.push(ref)
      },
      submit: () => new Promise(resolve => { window.failSend = () => resolve({ state: "failed", message: "未送达" }); })
    });
    const field = ${field};
    field.value = "先前的消息"; field.dispatchEvent(new Event("input", { bubbles: true }));
    root.querySelector("[data-composer-send]").click();
    field.value = "新稿未写完"; field.dispatchEvent(new Event("input", { bubbles: true }));
    field.setSelectionRange(1, 3, "backward");
    composerHandle.attach([new File(["核对明细"], "新稿明细.txt")]);
    failSend();
  })()`);
  await c.page.wait(`document.querySelector('${recover}') && document.querySelector('#composer-probe .is-reading')`);
  await c.page.click(recover);
  assert.equal(await c.page.evaluate(`${field}.value`), "先前的消息");
  await c.page.evaluate("finishReading()");
  await c.page.click(recover);
  assert.deepEqual(await c.page.evaluate(`[${field}.value, ${field}.selectionStart, ${field}.selectionEnd, ${field}.selectionDirection,
    filesRead, letGo, composerHandle.materials().map(item => item.ref), Boolean(document.querySelector('#composer-probe .is-reading'))]`),
    ["新稿未写完", 1, 3, "backward", ["新稿明细.txt"], [], ["新稿明细.txt"], false]);
  await c.page.click("#composer-probe [data-composer-remove]");
  assert.deepEqual(await c.page.evaluate("letGo"), ["新稿明细.txt"]);
});

test("CUI-18: opening an unsent message after a failed receipt in another conversation restores its selected words", { timeout: 120_000 }, async t => {
  const c = await open(t); if (!c) return; await c.mountPlain();
  const field = "document.querySelector('#composer-probe textarea')";
  await c.page.evaluate(`(() => {
    window.reopen = conversation => window.molisComposer(document.getElementById("composer-probe"), {
      kind: "plain", labels: ${JSON.stringify(COMPOSER_PLAIN_LABELS)}, draft: { conversation }, entry: "late-selection",
      newDraftOnSend: { restore: "恢复", returnToDraft: "返回", checking: "核对" },
      submit: () => new Promise(resolve => { window.refuse = () => resolve({ state: "failed", message: "未送达" }); })
    });
    window.composerHandle = reopen("A");
    const field = ${field};
    field.value = "这段请重新核对";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.setSelectionRange(3, 5, "backward");
  })()`);
  await c.page.click("#composer-probe [data-composer-send]");
  await c.page.evaluate('window.composerHandle = reopen("B"); refuse()');
  assert.equal(await c.page.evaluate(`${field}.value`), "");
  await c.page.evaluate('window.composerHandle = reopen("A")');
  assert.deepEqual(await c.page.evaluate(`[${field}.value, ${field}.selectionStart, ${field}.selectionEnd, ${field}.selectionDirection]`),
    ["这段请重新核对", 3, 5, "backward"]);
});

test("requirement banner stays connected and re-homes when page receiver toggles non-null -> null -> non-null", { timeout: 120_000 }, async t => {
  const c = await open(t);
  if (!c) return;
  await c.mountPlain();
  await c.page.evaluate(`(() => {
    const probe = document.getElementById("composer-probe");
    globalThis.composerHandle.destroy();
    probe.replaceChildren();
    const capsule = document.createElement("div");
    capsule.className = "mw-capsule";
    capsule.dataset.receiver = "page";
    const host = document.createElement("div");
    capsule.append(host);
    probe.append(capsule);
    globalThis.receiverNow = { label: "Pages · 草稿" };
    globalThis.reqRuns = 0;
    globalThis.composerHandle = window.molisComposer(host, {
      kind: "ai",
      labels: ${JSON.stringify(COMPOSER_AI_LABELS)},
      entry: "req-rehome",
      draft: { conversation: "req-rehome" },
      receiver: () => globalThis.receiverNow,
      required: () => ({ text: "请先配置模型", label: "前往设置", run: () => { globalThis.reqRuns++; } }),
      submit: async () => ({ state: "sent" }),
    });
  })()`);
  await c.ready("#composer-probe");
  await c.page.wait("Boolean(document.querySelector('#composer-probe .mw-composer-requirement'))");
  const inspect = () => c.page.evaluate<{
    connected: boolean;
    inContext: boolean;
    beforeCapsule: boolean;
    contextCount: number;
    sameNode: boolean;
    described: boolean;
  }>(`(() => {
    const probe = document.getElementById("composer-probe");
    const capsule = probe.querySelector(".mw-capsule");
    const context = probe.querySelector(".mw-composer__context");
    const req = probe.querySelector(".mw-composer-requirement");
    const field = probe.querySelector(".mw-composer__input");
    if (!globalThis.reqNode) globalThis.reqNode = req;
    return {
      connected: Boolean(req?.isConnected),
      inContext: Boolean(context && req && req.parentElement === context),
      beforeCapsule: Boolean(req && req.parentElement === capsule.parentElement && req.nextElementSibling === capsule),
      contextCount: probe.querySelectorAll(".mw-composer__context").length,
      sameNode: req === globalThis.reqNode,
      described: (field.getAttribute("aria-describedby") ?? "").split(" ").includes(req?.id ?? "-"),
    };
  })()`);

  assert.deepEqual(await inspect(), {
    connected: true, inContext: true, beforeCapsule: false, contextCount: 1, sameNode: true, described: true,
  });

  await c.page.evaluate("globalThis.receiverNow = null; globalThis.composerHandle.refresh();");
  assert.deepEqual(await inspect(), {
    connected: true, inContext: false, beforeCapsule: true, contextCount: 0, sameNode: true, described: true,
  });
  await c.page.click("#composer-probe .mw-composer-requirement button");
  assert.equal(await c.page.evaluate("globalThis.reqRuns"), 1);

  await c.page.evaluate("globalThis.receiverNow = { label: 'Todo · 事项' }; globalThis.composerHandle.refresh();");
  assert.deepEqual(await inspect(), {
    connected: true, inContext: true, beforeCapsule: false, contextCount: 1, sameNode: true, described: true,
  });
  await c.page.click("#composer-probe .mw-composer-requirement button");
  assert.equal(await c.page.evaluate("globalThis.reqRuns"), 2);
});
