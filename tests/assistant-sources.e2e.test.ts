import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { roundSourceTexts } from "./fixtures/round-parts.js";
import { putInput } from "./fixtures/assistant-send-journey.js";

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
  assert.equal(await evaluate(`${look(list + " .assistant-source-attachments")}.textContent.includes("已附材料")`), true);
  const copied = await evaluate<string>(`(async () => {
    const copy = window.molisCopy;
    let value;
    window.molisCopy = async (_, take) => { value = take(); return true; };
    try { ${look(thread + " .assistant-copy")}.click(); return value; }
    finally { window.molisCopy = copy; }
  })()`);
  assert.ok(copied.includes("本周全量订单为 120 笔。") && copied.includes("回归尚未通过，计划周五上线。"));
  assert.ok(copied.includes("退款暂未核实。") && !copied.includes("#ref-"));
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
    assert.equal(await evaluate(`(() => { const target = ${look(passage)}, box = ${look("[data-side-files-body]")}.getBoundingClientRect();
      const r = target.getBoundingClientRect(); return r.top >= box.top && r.top < box.bottom && r.right > 0
        && target.contains(document.elementFromPoint(r.left + 3, r.top + r.height / 2)); })()`), true);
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
    await click("[data-assistant-panel-close]");
    await waitFor("row.hidden");
    assert.deepEqual(await evaluate("window.leaving"), [true, false, false], "an exiting row releases space and actions before it fades");
  }
});
