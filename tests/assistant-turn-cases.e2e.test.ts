import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { assistantTextHtml } from "@molis-ai/molis-work-app-workbench";
import { PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { replayWork } from "./fixtures/assistant-stream-replay.js";
import { pageText } from "./fixtures/page-text.js";

/**
 * 134-4 (specs/conversation-execution-ui §8.7, CUI-25 to CUI-29): what the real page does with rounds that are hard to come by in a real run. The
 * conversation, the Host and the page are the real ones; the stream and CUI-27's reads of the two editions use fixtures.
 */
const EVIDENCE = process.env.MOLIS_TURN_SHOTS;
type Page = NonNullable<Awaited<ReturnType<typeof replayWork>>>;
async function shot(page: Page, name: string) {
  if (!EVIDENCE) return;
  await mkdir(EVIDENCE, { recursive: true });
  const image = await page.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, page.sessionId);
  await writeFile(join(EVIDENCE, name + ".png"), Buffer.from(image.data, "base64"));
}
/** Rounds and objects by the few things that differ from one to the next. */
const WRITE = `
  const at = minute => "2026-12-24T09:" + String(minute).padStart(2, "0") + ":00.000Z";
  const doc = (id, title, more = {}) => ({ relation: "result", open: { surface: ${JSON.stringify(PAGES_PLUGIN_ID)}, id }, state: "current", subject: { kind: "pages_document", id }, title, recorded_revision: null, current_revision: null, recorded_at: at(0), ...more });
  const made = (id, title, change, call_ids, more = {}) => ({ subject: { kind: "pages_document", id }, title, revision: "2", ...(change ? { change } : {}), call_ids, ...more });
  const step = (call_id, sequence, title, state, id, more = {}) => ({ call_id, sequence, verb: "change", target: "Pages · " + title, title, provider: "Pages", state, capability_id: "pages." + title, ...(id ? { subject: { kind: "pages_document", id } } : {}), ...more });
  const round = (n, text, answer, more = {}) => ({ run_id: "case-" + n, text, phase: "completed", awaiting_input: [], materials: [], context: null, activity: [], started_at: at(n), ended_at: at(n + 1),
    turns: [{ turn_id: "u" + n, kind: "user", text, sequence: 0 }, ...(answer ? [{ turn_id: "a" + n, kind: "assistant", text: answer, html: "<p>" + answer + "</p>", sequence: 900 }] : [])], ...more });
  const show = (rounds, objects, state = "completed") => { sample.work.state = state; sample.rounds = rounds; sample.objects = objects; snapshot(); };
  const one = selector => document.querySelector("[data-assistant-thread] " + selector);
  const text = selector => one(selector)?.innerText ?? null;`;
async function open(t: TestContext, lang?: "en" | "ja") { const page = await replayWork(t, "project", lang); if (page) await page.evaluate(WRITE + "Object.assign(window, { at, doc, made, step, round, show, one, text }); true;"); return page; }
const settle = (page: Page) => page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");

test("CUI-26: a failed reminder is visible before a conflicting reply, with the original still available", { timeout: 90_000 }, async t => {
  const page = await open(t); if (!page) return;
  const { evaluate, waitFor, click } = page;
  const materials = [{ kind: "object" as const, explicit: true, title: "排期", material_id: "schedule", object: { kind: "document", id: "plan", version: 1 }, citation: { anchor: "#plan", lines: 1 } }];
  const text = "[提醒已经设好了。](#plan-L1)", html = assistantTextHtml(text, [], pageText("zh"), materials);
  await evaluate(`(() => {
    const one = round(1, "安排提醒", ${JSON.stringify(text)}, { materials: ${JSON.stringify(materials)}, activity: [step("rem", 10, "新建提醒", "failed", null)] });
    one.turns[1].html = ${JSON.stringify(html)};
    show([one], []);
  })()`);
  await waitFor("one('[data-round=case-1] .mw-made__item[data-attention]')");
  const visible = () => evaluate<string>("text('[data-round=case-1]')");
  assert.match(await visible(), /安排提醒[\s\S]*新建提醒[\s\S]*执行失败/);
  assert.doesNotMatch(await visible(), /提醒已经设好了/);
  assert.equal(await evaluate("!!one('[data-made-open]') || one('.assistant-copy').checkVisibility()"), false);
  await shot(page, "case-receipt");
  await click("[data-round=case-1] [data-reading-original] > summary");
  await evaluate("snapshot()"); await settle(page);
  assert.match(await visible(), /提醒已经设好了。/);
  assert.equal(await evaluate("one('.mw-citation').checkVisibility()"), true);
  assert.equal(await evaluate("one('.assistant-copy').checkVisibility()"), true);
  assert.equal(await evaluate(`(() => {
    let copied; const copy = window.molisCopy;
    window.molisCopy = async (_, take) => { copied = take(); return true; };
    try { one(".assistant-copy").click(); return copied; } finally { window.molisCopy = copy; }
  })()`), "提醒已经设好了。");
  await shot(page, "case-receipt-open");
  await evaluate(`sample.rounds[0].activity[0].state = "completed"; snapshot()`);
  await waitFor("!one('[data-reading-original]') && !one('.mw-made__item[data-attention]')");
  assert.match(await visible(), /提醒已经设好了。/);
});

test("CUI-26: a claim kept as the AI's original words stays out of the outline, folded or opened; an answer that stands is in it", { timeout: 90_000 }, async t => {
  const page = await open(t); if (!page) return;
  const { evaluate, waitFor, click } = page;
  await evaluate(`show([round(1, "安排提醒", "提醒已经设好了。", { activity: [step("rem", 10, "新建提醒", "failed", null)] }), round(2, "谢谢", "不客气。")], [])`);
  await page.setViewport(1440, 560);
  const outline = "[data-assistant-panel] nav[aria-label='对话目录']";
  const said = async (at: "first" | "last") => { await evaluate(`document.querySelector("${outline} button:${at}-child").focus()`); await settle(page); return evaluate<string>(`document.querySelector("${outline}").innerText`); };
  await waitFor(`document.querySelectorAll("${outline} button").length === 2`);
  for (const opened of [false, true]) {
    if (opened) await click("[data-round=case-1] [data-reading-original] > summary");
    const first = await said("first");
    assert.match(first, /安排提醒/); assert.doesNotMatch(first, /提醒已经设好了/);
    assert.match(await said("last"), /不客气。/);
  }
});

test("CUI-26: one done, one refused, one whose end nobody saw: each is said once and by itself, in whatever order they come back", { timeout: 90_000 }, async t => {
  const page = await open(t); if (!page) return;
  const { evaluate, waitFor } = page;
  await evaluate(`(() => { window.three = [step("doc", 10, "更新文档", "completed", "d1"), step("remind", 20, "新建提醒", "failed", null, { reason: "declined" }), step("mail", 30, "发送邮件", "unknown", "m1")];
    window.mixed = order => show([round(1, "改好交接，提醒我，再发给客户", "文档改好了。提醒没有设。邮件不确定。", { phase: "reconcile-required", activity: order.map(n => three[n]), made: [made("d1", "明早先找谁", "updated", ["doc"])] })], [doc("d1", "明早先找谁")], "needs-check"); mixed([0, 1, 2]); })()`);
  await waitFor("one('.mw-made__item') && one('.mw-unsettled')");
  const read = () => evaluate(`({ line: text(".mw-process__line"), made: [...document.querySelectorAll("[data-assistant-thread] .mw-made__item")].map(row => row.innerText.replace(/\\s+/g, " ").trim()), open: text(".mw-unsettled"), red: !!one("[data-state=failed]") })`);
  const first = await read() as { line: string; made: string[]; open: string; red: boolean };
  assert.match(first.line, /已拒绝「新建提醒」，未执行/);
  assert.equal(first.made.length, 1); assert.match(first.made[0]!, /已更新 明早先找谁/);
  assert.match(first.open, /「发送邮件」.*未确认[\s\S]*核对/);
  assert.equal(first.red, false, "a refusal and a doubt are not failures");
  await shot(page, "case-mixed");
  for (const order of ["[2, 0, 1]", "[1, 2, 0]"]) {
    await evaluate(`three.forEach((item, n) => { item.sequence = (${order}.indexOf(n) + 1) * 10; }); mixed(${order})`); await settle(page);
    assert.deepEqual(await read(), first, "the order they come back in changes nothing");
  }
  // The Host's own record names the step: it is settled where it stood, and what was done stays.
  await evaluate(`(() => { three[2] = { ...three[2], settled: "completed" }; mixed([0, 1, 2]); })()`);
  await waitFor("!one('.mw-unsettled [data-check-step]')");
  const settled = await read() as typeof first;
  assert.match(settled.open, /「发送邮件」已完成，无需重做/);
  assert.deepEqual([settled.made, settled.line], [first.made, first.line]);
  await evaluate(`sample.work.state = "completed"; sample.rounds.at(-1).phase = "completed"; snapshot()`); await settle(page);
  assert.equal(await evaluate("document.querySelector('[data-assistant-panel]').innerText.includes('办完了')"), false, "a round that is over is not a matter that is done");
});

test("CUI-27: two of one name differ in the list, one that is gone or cannot be read has no way in, and a kind of relation is never guessed", { timeout: 90_000 }, async t => {
  const page = await open(t); if (!page) return;
  const { evaluate, waitFor, click } = page;
  const given = `(id, version, title) => ({ material_id: id, kind: "object", title, explicit: true, citation: { anchor: "#" + id, lines: 1 }, object: { kind: "pages_document", id: "src", version, title } })`;
  await evaluate(`(() => { const given = ${given}, through = window.molisWorkUiTransport;
    window.molisWorkUiTransport = (input, init) => {
      const url = new URL(input, location.href);
      const text = url.searchParams.get("run") === "case-1" && {g1: "先开放内测", g2: "周五全量开放"}[url.pathname.split("/materials/")[1]];
      return text ? Promise.resolve(Response.json({ material: { text } })) : through(input, init);
    };
    show([
      round(1, "对比这两份", "两份差一条。", { materials: [given("g1", 3, "上线复盘"), given("g2", 4, "上线复盘")], made: [made("d1", "对比结果", "created", ["c1"])], activity: [step("c1", 5, "新建文档", "completed", "d1")] }),
      round(3, "再写两份", "写了两份。", { made: [made("gone", "临时清单", "created", ["c2"]), made("shut", "内部说明", "updated", ["c3"])], activity: [step("c2", 5, "新建文档", "completed", "gone"), step("c3", 6, "更新文档", "completed", "shut")] }),
      round(5, "谢谢", "不客气。"),
    ], [doc("d1", "对比结果"), doc("gone", "临时清单", { state: "missing", open: undefined }), doc("shut", "内部说明", { state: "unavailable", open: undefined }), doc("rel", "值班表", { relation: "material" }), doc("src", "上线复盘", { relation: "material" })]);
  })()`);
  await waitFor("document.querySelectorAll('[data-assistant-thread] .mw-made__item').length === 3");
  assert.equal(await evaluate("!!one('[data-round=case-5] :is(.mw-process,.mw-made,.mw-unsettled)')"), false, "the last round did nothing and says nothing of what earlier ones made");
  assert.deepEqual(await evaluate(`["gone", "shut"].map(id => { const row = [...document.querySelectorAll("[data-assistant-thread] .mw-made__item")].find(item => item.innerText.includes(id === "gone" ? "临时清单" : "内部说明")); return [!!row.querySelector("[data-made-open]"), row.innerText.includes(id === "gone" ? "已不存在" : "暂时无法读取")]; })`), [[false, true], [false, true]]);
  await click("[data-assistant-expand]");
  const list = ".assistant-library[popover]";
  const openList = async () => {
    await waitFor("document.querySelector('[data-assistant-library-key]')?.checkVisibility()");
    await click("[data-assistant-library-key]");
    await waitFor(`document.querySelector('${list}').matches(':popover-open')`);
  };
  await openList();
  const rows = await evaluate<{ meta: string; turn: string | null; open: boolean }[]>(`[...document.querySelectorAll('${list} .mw-materials li')].map(row => ({ meta: row.innerText.replace(/\\s+/g, " "), turn: row.querySelector("[data-library-turn]")?.dataset.libraryTurn ?? null, open: !!row.querySelector("[data-library-open]") }))`);
  await shot(page, "case-library");
  const named = (name: string) => rows.filter(row => row.meta.includes(name));
  assert.equal(named("上线复盘").length, 2, JSON.stringify(rows)); assert.notEqual(named("上线复盘")[0]!.meta, named("上线复盘")[1]!.meta, "the two versions are told apart");
  assert.deepEqual(named("上线复盘").map(row => row.turn), ["case-1", "case-1"]);
  assert.deepEqual([named("临时清单")[0]!.open, named("内部说明")[0]!.open, named("对比结果")[0]!.open], [false, false, true]);
  assert.equal(named("值班表")[0]!.turn, null, "only related: no round is made up for it");
  for (const [index, words] of ["先开放内测", "周五全量开放"].entries()) {
    await click(`${list} [data-library-open="given:${index}"]`);
    await waitFor(`document.querySelector("[data-side-files-body]")?.innerText.includes(${JSON.stringify(words)})`);
    await click("[data-side-files-preview][data-returnable] [data-side-files-action=back]");
    await openList();
  }
  // Back to the round it came with: that round is in front, and the focus is there.
  await click(`${list} [data-library-turn=case-1]`);
  await waitFor("document.activeElement === one('[data-round=case-1]')");
});

test("CUI-29: in a long conversation the round being read stays where it is while the last one goes on, ends and is read again", { timeout: 90_000 }, async t => {
  const page = await open(t); if (!page) return;
  const { evaluate, waitFor, click } = page;
  await evaluate(`(() => { const all = Array.from({ length: 80 }, (_, n) => round(n, "第 " + n + " 件", "第 " + n + " 件的回答，写得长一点，好选中其中几个字。", { started_at: new Date(1766540000000 + n * 60000).toISOString(), ended_at: new Date(1766540030000 + n * 60000).toISOString(),
      ...(n % 3 ? {} : { made: [made("d" + n, "文档 " + n, "updated", ["c" + n])], activity: [step("c" + n, 5, "更新文档", "completed", "d" + n)] }) }));
    window.last = more => { all[79] = { ...round(79, "最后一件", null, { phase: "running", ended_at: null }), started_at: new Date().toISOString(), ...more }; show([...all], [], all[79].phase === "running" ? "running" : "completed"); };
    last({ activity: [step("live", 5, "更新文档", "started", "z")] }); })()`);
  await waitFor("one('[data-round=case-79] .mw-process[data-state=live]')");
  await evaluate(`(() => { molisFollow?.(document.querySelector("[data-assistant-thread]"))?.release?.(); const row = one("[data-round=case-30]"); row.scrollIntoView({ block: "center", behavior: "instant" }); })()`);
  await click("[data-round=case-30] .mw-process__line");
  await evaluate(`(() => { const words = one("[data-round=case-30] .assistant-msg--assistant p").firstChild, range = document.createRange(); range.setStart(words, 1); range.setEnd(words, 6); getSelection().removeAllRanges(); getSelection().addRange(range); window.line = one("[data-round=case-30] .mw-process__line"); line.focus({ preventScroll: true }); })()`);
  await settle(page);
  const place = () => evaluate(`({ top: Math.round(one("[data-round=case-30]").getBoundingClientRect().top), said: String(getSelection()), open: line.parentElement.open, focus: document.activeElement === line, same: line.isConnected })`);
  const before = await place() as { said: string; open: boolean; focus: boolean; same: boolean };
  assert.deepEqual([before.said.length, before.open, before.focus, before.same], [5, true, true, true]);
  for (const more of [`{ activity: [step("live", 5, "更新文档", "completed", "z")] }`, `{ activity: [step("live", 5, "更新文档", "completed", "z")], turns: [{ turn_id: "u79", kind: "user", text: "最后一件", sequence: 0 }, { turn_id: "a79", kind: "assistant", text: "写到一半", html: "<p>写到一半</p>", sequence: 900 }] }`,
    `{ ...round(79, "最后一件", "写完了。"), activity: [step("live", 5, "更新文档", "completed", "z")], made: [made("z", "最后的文档", "updated", ["live"])] }`]) { await evaluate(`last(${more})`); await settle(page); assert.deepEqual(await place(), before); }
  await waitFor("one('[data-round=case-79] .mw-made__item')");
  await evaluate("snapshot()"); await settle(page);
  assert.deepEqual(await place(), before, "read again after a lost connection");
});

for (const [width, height, mobile, locale, scheme] of [[1024, 768, false, "en", "dark"], [600, 900, true, "ja", "light"], [320, 640, true, "en", "light"]] as const)
  test(`CUI-25: at ${width} px in ${locale}, ${scheme}, a round with everything in it is read whole and every key can be pressed`, { timeout: 90_000 }, async t => {
    const page = await open(t, locale); if (!page) return;
    const { evaluate, waitFor, command, sessionId } = page;
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }, { name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
    await page.setViewport(width, height, mobile);
    // A phone's width alone keeps the buttons compact; it is the finger that needs 44px.
    await command("Emulation.setTouchEmulationEnabled", { enabled: mobile, maxTouchPoints: 1 }, sessionId);
    await waitFor(`innerWidth === ${width} && matchMedia('(pointer: coarse)').matches === ${mobile}`);
    await evaluate(`show([round(1, "Update the handover, remind me at nine and send it to the customer", "The document is updated. The reminder was not set. Whether the mail went out is not certain.", { phase: "reconcile-required",
      activity: [step("doc", 10, "Update document", "completed", "d1"), step("remind", 20, "Create reminder", "failed", null, { reason: "declined" }), step("mail", 30, "Send mail", "unknown", "m1"), step("list", 40, "Update the list", "failed", "l1", { failure: { kind: "forbidden" } })],
      made: [made("d1", "Who to look for first tomorrow morning, and what to tell the customer", "updated", ["doc"], { changed: { places: 3 } })] })], [doc("d1", "Who to look for first tomorrow morning, and what to tell the customer")], "needs-check")`);
    await waitFor("one('.mw-unsettled') && document.querySelectorAll('[data-assistant-thread] .mw-made__item').length === 2");
    // The header keeps every key in sight; where it has no room for the list, its menu has it.
    assert.deepEqual(await evaluate(`(() => { const head = document.querySelector("[data-assistant-head]").getBoundingClientRect(); return [...document.querySelectorAll(".assistant-head-actions > button")].filter(key => key.checkVisibility() && key.getBoundingClientRect().right > head.right + 1).map(key => key.getAttribute("aria-label")); })()`), []);
    if (width === 320) {
      await page.click("[data-assistant-more]"); await page.click("[data-assistant-library-item]");
      await waitFor("document.querySelector('.assistant-library[popover]').matches(':popover-open')");
      await shot(page, "case-320-library");
      await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
      await waitFor("document.activeElement === document.querySelector('[data-assistant-more]')");
    }
    await evaluate("one('.mw-unsettled').scrollIntoView({ block: 'end', behavior: 'instant' })"); await settle(page);
    await shot(page, `case-${width}-${locale}-${scheme}`);
    const problems = await evaluate<string[]>(`(() => { const out = [], area = document.querySelector("[data-assistant-thread]").getBoundingClientRect();
      if (document.documentElement.scrollWidth > innerWidth) out.push("the page scrolls sideways");
      for (const node of document.querySelectorAll("[data-assistant-thread] :is(.mw-process__line,.mw-made__item,.mw-unsettled,.mw-process__declined)")) { const box = node.getBoundingClientRect(); if (box.left < area.left - 1 || box.right > area.right + 1) out.push(node.className + " goes past the edge"); if (node.scrollWidth > node.clientWidth + 1) out.push(node.className + " is cut"); }
      ${mobile ? `for (const key of document.querySelectorAll("[data-assistant-thread] :is(.mw-process__line,.mw-made button,.mw-unsettled button)")) { const box = key.getBoundingClientRect(); if (box.height < 43.5) out.push(key.className + " " + Math.round(box.height)); }` : ""}
      return out; })()`);
    assert.deepEqual(problems, []);
  });

test("CUI-29: a round that is no longer among the latest keeps what it made, and an edit taken back says so", { timeout: 90_000 }, async t => {
  const page = await open(t); if (!page) return;
  const { evaluate, waitFor } = page;
  await evaluate(`(() => { const edit = n => round(n, "第 " + n + " 件", "写好了。", { made: [made("d" + n, "文档 " + n, "updated", ["c" + n], { changed: { places: 2 } })], activity: [step("c" + n, 5, "更新文档", "completed", "d" + n)] });
    show([edit(1), edit(2)], [doc("d1", "文档 1"), doc("d2", "文档 2")]);
    // The next answer of the Host starts at round 2 and has only the objects of the rounds in it.
    window.later = () => { sample.rounds = [edit(2), edit(3)]; sample.objects = [doc("d2", "文档 2"), doc("d3", "文档 3")]; sample.earlier_rounds = "case-2"; snapshot(); }; })()`);
  await waitFor("one('[data-round=case-2] [data-made-open]')");
  await evaluate("later()");
  await waitFor("one('[data-round=case-3] [data-made-open]')");
  assert.deepEqual(await evaluate("[!!one('[data-round=case-1] [data-made-open]'), !!one('[data-round=case-1] [data-made-changes]')]"), [true, true]);
  await evaluate(`sample.undoable = [{ undo_id: "u1", title: "更新文档", state: "undone", capability_id: "pages.update", made: { run_id: "case-3", kind: "pages_document", id: "d3" } }]; snapshot()`);
  await waitFor("one('[data-round=case-3] .mw-made__item').innerText.includes('已撤销')");
  assert.deepEqual(await evaluate("[!!one('[data-round=case-3] [data-made-changes]'), !!one('[data-round=case-2] [data-made-changes]')]"), [false, true], "there is nothing left of it to look at");
  // One of two edits taken back while the comparison is open: what is shown no longer is what the round did, so it closes and is read again.
  await evaluate(`(() => { const before = window.molisWorkUiTransport; window.molisWorkUiTransport = (input, init) => new URL(input, location.href).pathname.endsWith("/changes") ? Promise.resolve(new Response(JSON.stringify({ changes: [{ name: "正文", before: "旧句", after: "新句" }] }), { headers: { "content-type": "application/json" } })) : before(input, init);
    sample.rounds[0].made[0].call_ids = ["c2", "c2b"]; snapshot(); })()`);
  const open2 = "[data-round=case-2] [data-made-changes]";
  await page.click(open2);
  await waitFor("one('[data-round=case-2] .mw-made__changes .mw-diff')");
  await evaluate(`sample.undoable.push({ undo_id: "u2", title: "更新文档", state: "undone", capability_id: "pages.update", made: { run_id: "case-2", kind: "pages_document", id: "d2" } }); snapshot()`);
  await waitFor("!one('[data-round=case-2] .mw-made__changes .mw-diff')");
  assert.equal(await evaluate(`one(${JSON.stringify(open2)}).getAttribute("aria-expanded")`), "false");
});

test("CUI-27: in a round that made a document and edited it, the menu says which of the two it takes back", { timeout: 90_000 }, async t => {
  const page = await open(t); if (!page) return;
  const { evaluate, waitFor, click } = page, more = "[data-assistant-thread] [data-round=case-1] [data-made-more]", menu = ".assistant-made-menu";
  await evaluate(`(() => { const undo = (undo_id, change) => ({ undo_id, title: "文档", state: "available", capability_id: "pages.revert", created_at: at(1), made: { run_id: "case-1", kind: "pages_document", id: "d1", change } });
    sample.undoable = [undo("u1", "created"), undo("u2", "updated")];
    show([round(1, "写一份再改改", "写好了。", { made: [made("d1", "交接", "created", ["c1", "c2"])], activity: [step("c1", 5, "新建文档", "completed", "d1"), step("c2", 6, "更新文档", "completed", "d1")] })], [doc("d1", "交接")]); })()`);
  const said = async (expected: string) => { await click(more); await waitFor(`document.querySelector('${menu}').matches(':popover-open')`);
    assert.equal(await evaluate(`[...document.querySelectorAll('${menu} [role=menuitem]')].at(-1).innerText.trim()`), expected); await evaluate(`document.querySelector('${menu}').hidePopover()`); await settle(page); };
  await said("撤销这次修改");
  await evaluate("sample.undoable[1].state = 'undone'; snapshot()");
  await waitFor("one('[data-round=case-1] .mw-made__item').innerText.includes('撤销了其中 1 次')");
  await said("撤销新建");
});

test("what can be done with a made thing, when it could not be read, is said to be unread and not to be nothing", { timeout: 90_000 }, async t => {
  const page = await open(t); if (!page) return;
  const { evaluate, waitFor, click } = page, toast = "document.querySelector('[data-toast]')";
  await evaluate(`(() => { const original = window.fetch.bind(window);
    window.unread = 0;
    window.fetch = (input, init) => new URL(input instanceof Request ? input.url : input, location.href).pathname.endsWith("/surfaces") ? (window.unread++, Promise.reject(new TypeError("offline"))) : original(input, init);
    sample.undoable = [];
    show([round(1, "写一份", "写好了。", { made: [made("d1", "交接", "created", ["c1"])], activity: [step("c1", 5, "新建文档", "completed", "d1")] })], [doc("d1", "交接")]); })()`);
  await click("[data-assistant-thread] [data-round=case-1] [data-made-more]");
  await waitFor(`window.unread > 0 && ${toast}?.checkVisibility() && ${toast}.textContent.trim() !== ''`);
  assert.doesNotMatch(await evaluate<string>(`${toast}.textContent`), /没有其他可用操作/u);
  assert.equal(await evaluate("document.querySelector('.assistant-made-menu').matches(':popover-open')"), false);
});
