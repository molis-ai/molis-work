import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test, { type TestContext } from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { roundSourceTexts } from "./fixtures/round-parts.js";
import type { AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { assistantStepRow } from "@molis-ai/molis-work-app-local-host/testing";
import { assistantTextHtml } from "@molis-ai/molis-work-app-workbench";
import { pageText } from "./fixtures/page-text.js";
import { replayWork } from "./fixtures/assistant-stream-replay.js";
import { putInput, sendBarrier } from "./fixtures/assistant-send-journey.js";
import { ASSISTANT_FOLD_KEY } from "./fixtures/assistant-fold.js";

const thread = "[data-assistant-thread]";
const marker = thread + " .mw-citation";
const list = thread + " .assistant-sources";
const chip = thread + " .assistant-attachments .assistant-attachment";
const input = "[data-assistant-composer] .mw-composer__input";
const send = "[data-assistant-composer] [data-composer-send]";
const dialog = ".mw-source-preview[role=dialog]";
const passage = "[data-side-files-preview] [data-side-files-body] mark";
const back = "[data-side-files-preview][data-returnable] [data-side-files-action=back]";
const line = "支付回归未通过，计划改在周五。";
const latest = "新版本，待确认。\r\n" + "保留所有原文。\n".repeat(55) + line + "\n本周全量订单 120 笔。";
const old = "上一周全量订单 100 笔。";

test("CUI-11/19: two identically named originals remain distinct, return to the second citation across a live completion", { timeout: 120_000 }, async t => {
  const tail = new PassThrough({ objectMode: true });
  t.after(() => { tail.end(); });
  let answered = 0;
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, {
    prepareHome: async home => { await recordingTextModel(t, home, request => {
      if (answered++) return tail;
      const source = roundSourceTexts(JSON.stringify(request)).flatMap(text => {
        const [outer, head] = text.split("\n\n");
        if (!outer?.startsWith("{") || !head?.startsWith("{")) return [];
        const title = JSON.parse(outer).title;
        return title === "上线复盘" ? [JSON.parse(head).cite] : [];
      });
      assert.equal(source.length, 2);
      const first = source[0].first_line, target = first.slice(0, first.lastIndexOf("L"));
      assert.equal(source[0].lines, 58);
      return `[本周全量订单为 120 笔。](${target}L58)[上周为 100 笔。](${source[1].first_line})\n\n`
        + `[回归尚未通过，计划周五上线。](${target}L57)\n\n退款暂未核实。\n\n` + "核对依据和样本口径。\n\n".repeat(18);
    }); },
  });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, click } = browser;
  const key = async (value: string) => {
    for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: value, code: value,
      windowsVirtualKeyCode: value === "Enter" ? 13 : 27, ...(value === "Enter" && type === "keyDown" ? { text: "\r" } : {}) }, sessionId);
  };
  const look = (selector: string) => `document.querySelector('${selector}')`;
  await browser.setViewport(1440, 960);
  await browser.navigate(() => command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, sessionId));
  await waitFor(look(input));
  await putInput(browser, "核对进展，保留引用。");
  const materials = [{ title: "上线复盘", text: latest }, { title: "上线复盘", text: old }, { title: "待查明细", text: "未提供金额。" }];
  await evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open",{detail:{materials:${JSON.stringify(materials)}}}))`);
  await click(send);
  await waitFor(`document.querySelectorAll('${marker}').length === 3 && ${look(list)}`, 25_000);
  await evaluate(`window.markers = [...document.querySelectorAll('${marker}')]; window.reader = ${look(thread)};
    window.selected = markers[2]; window.hits = () => markers.map(marker => marker.previousElementSibling.hasAttribute("data-mw-highlight"));`);
  assert.deepEqual(await evaluate(`markers.map(m => [m.dataset.sourceIndex, m.dataset.sourceLine])`), [["0", "58"], ["1", "1"], ["0", "57"]]);
  assert.equal(await evaluate(`${look(list)}.innerText.includes("退款暂未核实")`), false);
  assert.equal(await evaluate(`${look(list + " .mw-cite-sources__attached")}.textContent.includes("已附材料")`), true);
  const copied = await evaluate<string>(`(async () => {
    const copy = window.molisCopy;
    let value;
    window.molisCopy = async (_, take) => { value = take(); return true; };
    try { ${look(thread + " .assistant-copy")}.click(); return value; }
    finally { window.molisCopy = copy; }
  })()`);
  assert.ok(copied.includes("本周全量订单为 120 笔。") && copied.includes("回归尚未通过，计划周五上线。"));
  assert.ok(copied.includes("退款暂未核实。") && !copied.includes("#ref-"));
  await putInput(browser, "保留正在编辑的补充");
  const hover = await evaluate<{ x: number; y: number }>(`(() => {
    const input = ${look(input)};
    input.focus(); input.setSelectionRange(2, 5, "backward");
    selected.scrollIntoView({ block: "center", behavior: "instant" });
    const { left, width, top, height } = selected.getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2 };
  })()`);
  await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...hover }, sessionId);
  await waitFor(`document.querySelector('.mw-source-preview[role=tooltip] p')?.textContent === ${JSON.stringify(line)}`);
  await key("Escape");
  assert.deepEqual(await evaluate(`[document.activeElement === ${look(input)}, ${look(input)}.selectionStart, ${look(input)}.selectionEnd,
    ${look(input)}.selectionDirection, Boolean(document.querySelector('.mw-source-preview'))]`), [true, 2, 5, "backward", false]);
  await click(list + " summary");
  await click(list + " > button");
  await waitFor("document.activeElement === markers[0]");
  // Scrolling the focused citation into view can deliver pointerleave after the click.
  await evaluate(`document.querySelector('${list} > button').dispatchEvent(new PointerEvent('pointerleave'))`);
  assert.deepEqual(await evaluate("hits()"), [true, false, true]);
  await click(list + " > button");
  await waitFor("document.activeElement === selected");
  await key("Enter");
  await waitFor(`${look(dialog + " p")}?.textContent === ${JSON.stringify(line)}`);
  assert.equal(await evaluate(`${look(dialog)}.textContent.includes(${JSON.stringify(old)})`), false);
  await key("Escape");
  assert.equal(await evaluate(`document.activeElement === selected && !${look(dialog)}`), true);
  await click(chip + ":nth-child(2)");
  await waitFor(`${look(dialog + " p")}?.textContent === ${JSON.stringify(old)}`);
  await key("Escape");
  await putInput(browser, "继续核对剩余的内容。");
  await click(send);
  await waitFor(`document.querySelectorAll("${thread} [data-round]").length === 2`, 20_000);
  tail.write("正在核对第三份材料。");
  await waitFor(`reader.innerText.includes("正在核对第三份材料")`);
  for (const width of [1440, 600]) {
    await browser.setViewport(width, 960);
    if (width === 600) await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] }, sessionId);
    await evaluate('selected.scrollIntoView({block:"center",behavior:"instant"}); selected.focus({preventScroll:true})');
    await key("Enter");
    await waitFor(`${look(dialog + " p")}?.textContent === ${JSON.stringify(line)}`);
    const before = await evaluate<number>("selected.getBoundingClientRect().top");
    await click(dialog + " button:last-child");
    await waitFor(`${look(passage)}?.textContent === ${JSON.stringify(line)} && document.activeElement === ${look(back)}`);
    // The reader centers the passage on the next frame. An inline highlight can wrap: the centre of
    // its union rectangle may be line spacing, so check the actual text on every line.
    const highlight = await evaluate<{ hits: boolean[]; unionHit: boolean; lines: number[][] }>(`new Promise(resolve => requestAnimationFrame(() => {
      const target = ${look(passage)}, box = ${look("[data-side-files-body]")}.getBoundingClientRect();
      const hit = r => target.contains(document.elementFromPoint(r.left + Math.min(3, r.width / 2), r.top + r.height / 2));
      const rows = [...target.getClientRects()].filter(r => r.width && r.height);
      resolve({
        unionHit: hit(target.getBoundingClientRect()),
        lines: rows.map(r => [r.left, r.top, r.right, r.bottom]),
        hits: rows.map(r => r.left >= Math.max(0, box.left) && r.right <= Math.min(innerWidth, box.right) &&
          r.top >= Math.max(0, box.top) && r.bottom <= Math.min(innerHeight, box.bottom) && hit(r) &&
          target.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)))
      });
    }))`);
    t.diagnostic(`citation ${width}: ${JSON.stringify(highlight)}`);
    assert.ok(highlight.hits.length > 0 && highlight.hits.every(Boolean), "each highlighted line is visible and reachable");
    assert.equal(await evaluate(`(() => { const input = ${look(input)}, r = input.getBoundingClientRect();
      return input.contains(document.elementFromPoint(r.left + 12, r.top + r.height / 2)); })()`), true);
    if (width === 1440) {
      tail.end("核对已完成。");
      await waitFor('reader.textContent.includes("核对已完成")');
      assert.equal(await evaluate(`selected.isConnected && document.activeElement === ${look(back)}`), true);
      await click(back);
    } else await key("Escape");
    await waitFor(`document.activeElement === selected && selected.getClientRects().length && !${look(passage)}`);
    assert.ok(Math.abs(await evaluate<number>("selected.getBoundingClientRect().top") - before) < 2);
  }
  await browser.setViewport(1440, 960);
  const files = "[data-side-block=files]", discussion = "[data-side-block=discussion]";
  await evaluate(`for (const tab of ["discussion","files"]) document.dispatchEvent(new CustomEvent("molis:side-open",{ detail:{tab} }))`);
  await waitFor(`${look(files)}?.checkVisibility() && !${look(discussion)}?.checkVisibility()`);
  await click(files + " [data-side-switch]");
  await click("[data-side-panel] [data-choice='1']");
  const restored = `!${look(files)}.checkVisibility() && ${look(discussion)}.checkVisibility()`;
  await waitFor(restored);
  // POLISH-21 puts the conversation away after a press on the side block, once the click has landed.
  await waitFor("document.querySelector('[data-assistant-panel]').hidden");
  await click("button[data-dialog-open]");
  await waitFor("selected.checkVisibility()");
  const toggleSide = () => evaluate(String.raw`window.dispatchEvent(new KeyboardEvent("keydown",{key:"\\",metaKey:true,ctrlKey:true}))`);
  for (const hidden of [false, true]) {
    if (hidden) {
      await toggleSide();
      await waitFor("document.body.dataset.sideOpen==='false'");
    }
    await evaluate('selected.scrollIntoView({block:"center",behavior:"instant"}); selected.focus({preventScroll:true})');
    await key("Enter");
    await waitFor(`${look(dialog + " p")}?.textContent === ${JSON.stringify(line)}`);
    await click(dialog + " button:last-child");
    await waitFor(`${look(passage)}?.textContent === ${JSON.stringify(line)} && document.activeElement === ${look(back)}`);
    await click(back);
    await waitFor("document.activeElement === selected && !document.body.hasAttribute('data-side-reading')");
    if (hidden) {
      assert.equal(await evaluate("document.body.dataset.sideOpen"), "false", "return restores the hidden column");
      await toggleSide();
    }
    await waitFor(restored);
  }
  assert.equal(answered, 2);
});

for (const outcome of ["completed", "failed"]) test(`CUI-11/19: short work holds its source and jump target while the dock changes (${outcome})`, { timeout: 90_000 }, async t => {
  const answer = Promise.withResolvers<void>();
  t.after(() => answer.resolve());
  const browser = await openGoalBrowser(t, "user", undefined, undefined, undefined, undefined, {
    prepareHome: async home => { await recordingTextModel(t, home, async () => {
      await answer.promise;
      return outcome === "failed"
        ? Response.json({ type: "error", error: { type: "invalid_request_error", message: "Context too long" } }, { status: 400 })
        : "上周全量订单是 100 笔。\n\n材料尚未给出本周的数字。";
    }); },
  });
  if (!browser) return;
  const { command, sessionId, evaluate, waitFor, click } = browser;
  await browser.setViewport(600, 960);
  await browser.navigate(() => command("Page.navigate", { url: `${browser.origin}/projects/${browser.projectId}/` }, sessionId));
  await waitFor(`document.querySelector('${input}')`);
  await putInput(browser, "请核对本周上线安排。");
  await evaluate(`document.dispatchEvent(new CustomEvent("molis:assistant-open",{detail:{materials:${JSON.stringify([{title:"上线复盘",text:old}])}}}))`);
  await click(send);
  await waitFor(`document.querySelector('${chip}') && document.querySelector('${thread} .assistant-round-status[data-phase="running"]')`);
  await click(chip);
  await waitFor(`document.querySelector('${dialog} p')?.textContent===${JSON.stringify(old)}`);
  const before = await evaluate<number>(`(() => {
    window.material=document.querySelector('${chip}'); window.box=document.querySelector('${thread}');
    if (box.scrollHeight>box.clientHeight) throw Error("a short thread must start without a scrollbar");
    return material.getBoundingClientRect().top;
  })()`);
  await evaluate(`(() => {
    window.layoutFrames=[];
    function frame(){
      layoutFrames.push(material.getBoundingClientRect().top);
      if(!window.finished)requestAnimationFrame(frame);
    }
    frame();
  })()`);
  answer.resolve();
  await waitFor(`box.querySelector('.assistant-round-status[data-phase="${outcome}"]')`);
  if (outcome === "failed") await waitFor("document.querySelector('[data-ix-step-id=retry]')?.offsetHeight");
  else await waitFor("box.innerText.includes('上周全量订单')");
  const top = await evaluate<number>("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(material.getBoundingClientRect().top))))");
  const frames = await evaluate<number[]>("window.finished=true;layoutFrames");
  assert.ok([top, ...frames].every(position => Math.abs(position - before) < 2), JSON.stringify({ top, before, frames }));
  assert.equal(await evaluate(`document.querySelector('${dialog}').contains(document.activeElement)`), true);
  for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, sessionId);
  assert.equal(await evaluate("document.activeElement === material"), true);
  assert.equal(await evaluate(`(() => {
    const chip = material.getBoundingClientRect(), area = box.getBoundingClientRect();
    return chip.top >= area.top && chip.bottom <= area.bottom && material.contains(document.elementFromPoint(chip.left + chip.width / 2, chip.bottom - 1));
  })()`), true, "the whole touch target remains visible above the way back to the latest message");
  if (outcome === "failed") {
    const accessible = await evaluate<boolean>(`(() => {
      const retry=document.querySelector('[data-ix-step-id=retry]'), jump=document.querySelector('[data-assistant-jump]');
      const r=retry.getBoundingClientRect();
      return jump.getBoundingClientRect().bottom <= r.top && retry.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    })()`);
    assert.equal(accessible, true, "returning to the latest message must not land on retry");
  }
  // A long paste can take more space than a short transcript has to spare. Both the draft and
  // the conversation (especially its way back to the latest message) must remain usable.
  const draft = "这段是额外的说明，保留原文。\n".repeat(32);
  const field = `document.querySelector('${input}')`;
  await evaluate(`${field}.focus()`);
  await command("Input.insertText", { text: draft }, sessionId);
  await waitFor(`${field}.getBoundingClientRect().height > 300`);
  assert.equal(await evaluate(`${field}.value`), draft);
  assert.equal(await evaluate(`(() => {
    const r = box.getBoundingClientRect();
    return box.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  })()`), true, "the visible thread still owns its reading area");
  assert.equal(await evaluate(`(() => {
    const jump = document.querySelector('[data-assistant-jump]');
    return box.getBoundingClientRect().bottom <= jump.getBoundingClientRect().top;
  })()`), true, "new messages must not cover controls at the end of the reading area");
  await click("[data-assistant-jump]");
  await waitFor("box.dataset.follow==='following'");
  assert.equal(await evaluate(`${field}.value`), draft);
  await putInput(browser, "");
  if (outcome === "completed") {
    await waitFor("box.scrollHeight <= box.clientHeight");
    assert.equal(await evaluate("box.innerText.includes('100 笔')"), true);
  } else {
    assert.equal(await evaluate("!!document.querySelector('[data-ix-step-id=retry]')?.offsetHeight"), true);
    await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] }, sessionId);
    // The browser test kit normally freezes craft motion. Exercise the live exit as well.
    await evaluate(`(() => {
      document.documentElement.removeAttribute("data-craft-still");
      window.row=document.querySelector("[data-assistant-next-row]");
      const occupied=row.parentElement.offsetHeight;
      const observer=new MutationObserver(()=>{
        if(!row.hasAttribute("data-leaving"))return;
        const r=row.querySelector("button").getBoundingClientRect();
        window.leaving=[row.inert,row.parentElement.offsetHeight >= occupied,
          row.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))];
        observer.disconnect();
      });
      observer.observe(row,{attributes:true});
    })()`);
    await click(await evaluate<string>(ASSISTANT_FOLD_KEY));
    await waitFor("row.hidden");
    assert.deepEqual(await evaluate("window.leaving"), [true, false, false], "an exiting row releases space and actions before it fades");
  }
});

test("CUI-11: equal visible versions and changing access keep source links on the displayed edition", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t, "project");
  if (!browser) return;
  const { evaluate, waitFor, click } = browser;
  const text = "[周四](#previous-L1) → [周五](#next-L1)";
  const update = async (versions: Array<number | string>) => {
    const materials = versions.map((version, i) => ({
      kind: "object" as const, explicit: true, title: "排期", material_id: "source-" + i,
      object: { kind: "document", id: "doc-" + i, version },
      citation: { anchor: i ? "#next" : "#previous", lines: 1 },
    }));
    const html = assistantTextHtml(text, [], pageText("zh"), materials);
    await evaluate(`(() => {
      const round = sample.rounds.at(-1);
      round.materials = ${JSON.stringify(materials)};
      round.turns = [round.turns[0], ${JSON.stringify({ turn_id: "evidence", kind: "assistant", text, html, sequence: 2 })}];
      snapshot();
    })()`);
  };
  await evaluate(`(() => {
    const transport = window.molisWorkUiTransport;
    window.molisWorkUiTransport = (url, init) => new URL(url, location.href).pathname.endsWith("/materials/source-1")
      ? Promise.resolve(Response.json({ material: { text: "周五这一版的正文" } })) : transport(url, init);
  })()`);
  await update([1, "1"]);
  const names = `[...document.querySelectorAll('${list} > button')].map(button => button.textContent)`;
  await waitFor(`(${names}).length === 2`);
  assert.deepEqual(await evaluate(names), ["排期 · 附件 1", "排期 · 附件 2"]);
  await browser.command("Emulation.setTouchEmulationEnabled", { enabled: true }, browser.sessionId);
  await browser.setViewport(600, 960);
  await waitFor("matchMedia('(pointer: coarse)').matches");
  const targets = await evaluate<boolean[]>(`[...document.querySelectorAll('${marker}')].map(button => {
    const claim = button.previousElementSibling.getBoundingClientRect(), hit = button.getBoundingClientRect();
    const center = hit.top + hit.height / 2;
    return hit.width >= 44 && hit.height >= 44 && center >= claim.top && center <= claim.bottom;
  })`);
  assert.deepEqual(targets, [true, true], "the citation stays on the same line as its claim even with a full touch target");
  await browser.command("Emulation.setTouchEmulationEnabled", { enabled: false }, browser.sessionId);
  await click(list + " summary");
  await update([2, "3"]);
  await waitFor(`(${names})[1] === "排期 · 版本 3"`);
  await click(list + " > button:last-child");
  await waitFor(`document.activeElement === document.querySelectorAll('${marker}')[1]`);
  assert.match(await evaluate<string>("document.activeElement.ariaLabel"), /版本 3/u);
  await evaluate("document.activeElement.click()");
  await waitFor(`document.querySelector('${dialog} p')?.textContent === '周五这一版的正文'`);
  await click(dialog + " button:last-child");
  await waitFor(`document.querySelector('${passage}')?.textContent === '周五这一版的正文'`);
  await update([]);
  await waitFor(`!document.querySelector('${marker}')`);
  assert.equal(await evaluate(`document.querySelector('${list}') === null`), true, "no stale source links after access changes");
  assert.equal(await evaluate(`document.querySelector('[data-side-files-body]').textContent.includes('周五这一版的正文')`), false,
    "a source removed from the authorized view disappears from the open reader too");
});

const retry = "[data-ix-step-id=retry]", field = `document.querySelector('${input}')`;
const strip = "document.querySelector('[data-assistant-context-strip]:not([hidden])')";
async function failedRound(t: TestContext) {
  const browser = await replayWork(t, "project"); if (!browser) return;
  const { evaluate, waitFor } = browser;
  const view = await evaluate<AssistantWorkView>("sample");
  const round = view.rounds.at(-1)!;
  const failed = { ...view, work: { ...view.work, state: "failed" as const },
    rounds: [{ ...round, phase: "failed" as const, materials: [{ material_id: "old", title: "旧轮原件",
      explicit: true, kind: "object" as const, object: { kind: "document", id: "old-source", version: "one" } }] }] };
  await evaluate(`Object.assign(sample, ${JSON.stringify({ ...failed, ...assistantStepRow(failed, pageText("zh")) })}); snapshot()`);
  await waitFor(`document.querySelector('${retry}')?.offsetHeight`);
  return { browser, round };
}

test("CUI-18: taking up a failed round never puts its objects into a newer draft", { timeout: 90_000 }, async t => {
  const opened = await failedRound(t); if (!opened) return;
  const { browser, round } = opened, { evaluate, waitFor, click } = browser;
  const draft = "这条另算";
  await putInput(browser, draft);
  await evaluate(`${field}.setSelectionRange(1,3,'backward')`);
  await click(retry);
  assert.deepEqual(await evaluate(`[${field}.value, ${field}.selectionStart, ${field}.selectionEnd, ${field}.selectionDirection,
    ${strip}?.textContent.includes("旧轮原件") ?? false]`), [draft, 1, 3, "backward", false]);
  await putInput(browser, "");
  await evaluate(`(() => {
    const files = new DataTransfer();
    files.items.add(new File(["新材料"], "new.txt", {type:"text/plain"}));
    ${field}.dispatchEvent(new ClipboardEvent("paste", {clipboardData:files,bubbles:true}));
  })()`);
  const remove = "[data-assistant-composer] [data-composer-remove]";
  await waitFor(`document.querySelector('${remove}')`);
  await click(retry);
  assert.deepEqual(await evaluate(`[${field}.value, !!document.querySelector('${remove}'), ${strip}?.textContent.includes("旧轮原件") ?? false]`), ["", true, false]);
  await click(remove);
  await click(retry);
  await waitFor(`${strip}?.textContent.includes("旧轮原件")`);
  assert.equal(await evaluate(`${field}.value`), round.text);
  assert.equal(browser.model!.requests.length, 1, "taking a round into the box does not run it");
});

test("CUI-18: an included page selection belongs to the new draft until explicitly removed", { timeout: 90_000 }, async t => {
  const opened = await failedRound(t); if (!opened) return;
  const { browser, round } = opened, { evaluate, waitFor, click } = browser;
  const selected = "[data-strip-key=selection]", toggle = selected + " .assistant-strip-act";
  await evaluate(`(() => {
    const surface = document.body.appendChild(document.createElement('section'));
    surface.dataset.workSurface = "sessions";
    surface.textContent = "新稿的选区";
    getSelection().selectAllChildren(surface);
  })()`);
  await waitFor(`document.querySelector('${selected}.is-optional')`);
  await click(toggle);
  await waitFor(`document.querySelector('${selected}:not(.is-optional)')`);
  await click(retry);
  assert.deepEqual(await evaluate(`[${field}.value, !!document.querySelector('${selected}:not(.is-optional)'), ${strip}?.textContent.includes("旧轮原件")]`),
    ["", true, false], "the picked passage must not be coupled with a different question");
  await click(toggle);
  await waitFor(`!document.querySelector('${selected}:not(.is-optional)')`);
  await click(retry);
  assert.equal(await evaluate(`${field}.value`), round.text);
  assert.equal(await evaluate(`${strip}?.textContent.includes("旧轮原件")`), true);
  assert.equal(browser.model!.requests.length, 1);
});

test("CUI-18: checked non-delivery keeps its retry identity without locking the previous round", { timeout: 90_000 }, async t => {
  const opened = await failedRound(t); if (!opened) return;
  const { browser, round } = opened, { evaluate, waitFor, click } = browser;
  const barrier = await sendBarrier(browser, [{ urlPattern: "*/api/assistant/send", requestStage: "Request" }]);
  const check = "[data-assistant-composer] [data-composer-status-action=check]";
  try {
    await putInput(browser, "这条没到");
    await click(send);
    await barrier.drop(await barrier.next());
    await waitFor(`document.querySelector('${check}')`);
    await evaluate("snapshot()");
    await waitFor(`document.querySelector('${retry}')?.offsetHeight`);
    await click(retry);
    assert.equal(await evaluate(`${strip}?.textContent.includes("旧轮原件") ?? false`), false);
    await click(check);
    await waitFor(`!document.querySelector('${check}') && !document.querySelector('[data-assistant-composer] .mw-composer[data-state=sending]')`);
    await putInput(browser, "");
    await click(retry);
    assert.equal(await evaluate(`${field}.value`), round.text);
    assert.equal(await evaluate(`${strip}?.textContent.includes("旧轮原件")`), true);
    assert.equal(browser.model!.requests.length, 1);
  } finally { await barrier.close(); }
});
