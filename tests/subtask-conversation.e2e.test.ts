import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { openBoardBrowser } from "./fixtures/board-browser.js";

const root = "document.getElementById('subtask-probe')";
const field = `${root}.querySelector('textarea')`;
const control = (name: string) => `${root}.querySelector('[data-subtask-${name}]')`;

test("B58-01..05: public child conversation, two owners, original receipts and read lifetimes", { timeout: 180_000 }, async t => {
  const bundled = await build({ entryPoints: ["tests/fixtures/subtask-probe.ts"], bundle: true, write: false, format: "iife", globalName: "SubtaskProbe", platform: "browser" });
  const b = await openBoardBrowser(t, "empty"); if (!b) return;
  await b.navigate(() => b.command("Page.navigate", { url: `${b.origin}/__ui/catalog?chapter=all&lang=en` }, b.sessionId));
  await b.waitFor("globalThis.molisComposerProgram && window.molisFollow");
  await b.evaluate(bundled.outputFiles[0]!.text);
  await b.evaluate("globalThis.probe = SubtaskProbe.mountProbe()");
  const evaluate = b.evaluate, wait = b.waitFor;

  await t.test("B58-05: subscribe readiness, coalesced read, A→B→A and reconnect", async () => {
    await evaluate("probe.ready = probe.owner.blockReady(); void probe.handle.open('a')");
    assert.deepEqual(await evaluate("probe.owner.reads"), []);
    await evaluate("probe.owner.invalidate('a'); probe.ready.resolve()");
    await wait(`${field}?.value === 'a draft'`);
    assert.deepEqual(await evaluate("probe.owner.reads"), ["a"]);
    await evaluate("probe.old = probe.owner.blockRead(); void probe.handle.refresh(); probe.owner.invalidate('a'); probe.owner.invalidate('a')");
    await evaluate("probe.old.resolve({state:'available',view:probe.owner.view('a')})");
    await wait("probe.owner.reads.length === 3");
    await evaluate("probe.old = probe.owner.blockRead(); void probe.handle.refresh()");
    await evaluate("probe.handle.open('b')");
    await evaluate("probe.handle.open('a')");
    await evaluate("probe.old.resolve({state:'available',view:{...probe.owner.view('a'),title:'STALE A'}}); probe.owner.listeners[0].invalidate()");
    assert.equal(await evaluate(`${control("head")}.querySelector('strong').textContent`), "a");
    assert.equal(await evaluate("probe.owner.listeners.filter(x=>!x.closed).length"), 1);
    await evaluate("probe.owner.record('a').messages = [...probe.owner.record('a').messages,{id:'reconnect',role:'assistant',content:{text:'after reconnect'}}]; probe.owner.invalidate('a')");
    await wait(`${control("messages")}.textContent.includes('after reconnect')`);
  });

  await t.test("B58-02/05: stable reading, nested navigation, draft restoration, denied differs from offline", async () => {
    await evaluate(`probe.textNode = ${root}.querySelector('.mw-subtask__words').firstChild; probe.fill('a unsent'); ${field}.focus(); ${field}.setSelectionRange(2,4);`);
    await evaluate("probe.owner.record('a').messages = [...probe.owner.record('a').messages,{id:'later',role:'assistant',content:{text:'new later words'}}]; probe.handle.refresh()");
    assert.deepEqual(await evaluate(`[probe.textNode === ${root}.querySelector('.mw-subtask__words').firstChild,document.activeElement === ${field},${field}.selectionStart,${field}.selectionEnd]`), [true, true, 2, 4]);
    for (const name of ["back", "close"]) {
      await evaluate(`probe.focused = ${control(name)}; probe.focused.focus(); probe.handle.refresh()`);
      assert.deepEqual(await evaluate(`[probe.focused === ${control(name)}, document.activeElement === probe.focused]`), [true, true], "a background refresh preserves the actual focused control");
    }
    const enter = async () => {
      await b.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }, b.sessionId);
      await b.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, b.sessionId);
    };
    await evaluate(`${root}.querySelector('[data-subtask-open="nested"]').focus()`);
    await enter();
    await wait(`${control("head")}.textContent.includes('nested')`);
    assert.equal(await evaluate(`document.activeElement === ${control("back")}`), true, "keyboard child navigation enters the new conversation");
    await enter();
    await wait(`${control("head")}.querySelector('strong').textContent === 'a'`);
    assert.equal(await evaluate(`document.activeElement === ${root}.querySelector('[data-subtask-open="nested"]')`), true, "keyboard return restores its original child entry after the parent read");
    assert.deepEqual(await evaluate("probe.backs"), ["a"]);
    await evaluate(`probe.navigation = probe.owner.blockRead(); ${root}.querySelector('[data-subtask-open="nested"]').focus()`);
    await enter();
    await evaluate("probe.outside=document.createElement('button'); probe.outside.textContent='Outside'; document.body.append(probe.outside); probe.outside.focus(); probe.navigation.resolve({state:'available',view:probe.owner.view('nested')})");
    await wait(`${control("head")}.textContent.includes('nested')`);
    assert.equal(await evaluate("document.activeElement === probe.outside"), true, "a late navigation read cannot steal focus back");
    await evaluate("probe.outside.remove()");
    await evaluate("probe.handle.open('b')");
    await wait(`${field}.value === 'b draft'`);
    await evaluate("probe.fill('b unsent'); probe.handle.open('a')");
    await wait(`${field}.value === 'a unsent'`);
    await evaluate("probe.owner.failRead(); probe.handle.refresh()");
    assert.equal(await evaluate(`${control("messages")}.children.length`), 3);
    assert.match(await evaluate<string>(`${control("feedback")}.textContent`), /Cannot read/);
    await evaluate(`probe.retry = ${control("retry")}; probe.retry.focus(); probe.owner.failRead(); probe.handle.refresh()`);
    assert.deepEqual(await evaluate(`[probe.retry === ${control("retry")}, document.activeElement === probe.retry]`), [true, true], "unchanged retry feedback preserves its keyboard control");
    await evaluate(`${control("retry")}.click()`);
    await wait(`!${control("feedback")}.textContent`);
    await evaluate("probe.owner.record('a').allowed = false; probe.handle.refresh()");
    assert.equal(await evaluate(`${control("messages")}.children.length`), 0);
    assert.equal(await evaluate(`${root}.querySelectorAll('[data-subtask-action]').length`), 0);
    assert.equal(await evaluate(`${control("composer")}.textContent`), "");
    assert.match(await evaluate<string>(`${control("feedback")}.textContent`), /Access removed/);
    await evaluate("probe.owner.record('a').allowed = true; probe.handle.refresh()");
    await wait(`${field} && !${field}.disabled`);
  });

  await t.test("B58-02 QEA-180: user scroll, unread update and reopen retain reading position and process expansion", async () => {
    const thread = control("thread");
    const tailDistance = `${thread}.scrollHeight - ${thread}.clientHeight - ${thread}.scrollTop`;
    await evaluate(`(() => {
      const detail = ${root}.querySelector('details');
      if (detail.open) return;
      return new Promise(resolve => { detail.addEventListener('toggle', () => resolve(true), {once:true}); detail.open = true; });
    })()`);
    await evaluate("probe.owner.record('a').messages = Array.from({length:80},(_,i)=>({id:'long-'+i,role:'assistant',content:{text:'Paragraph '+i+' with enough words to read.'}})); probe.handle.refresh()");
    // Use the automatic pin for new content and wait for its actual landing before the person's upward scroll.
    await wait(`${thread}.scrollTop > 0 && ${tailDistance} <= 1`);
    const point = await evaluate<{ x: number; y: number; top: number }>(`(() => { const box=${control("thread")}.getBoundingClientRect(); return {x:box.x+box.width/2,y:box.y+box.height/2,top:${control("thread")}.scrollTop}; })()`);
    // Detached is reported on wheel input, before the browser finishes its asynchronous scroll.
    await evaluate(`void (probe.scrollFinished = new Promise(resolve => ${control("thread")}.addEventListener('wheel', () => ${control("thread")}.addEventListener('scrollend', resolve, {once:true}), {once:true})))`);
    await b.command("Input.dispatchMouseEvent", {type:"mouseWheel",x:point.x,y:point.y,deltaX:0,deltaY:-3000}, b.sessionId);
    await evaluate("probe.scrollFinished.then(() => true)");
    await wait(`${control("thread")}.scrollTop < ${point.top}`);
    const afterWheel = await evaluate<number>(`${control("thread")}.scrollTop`);
    assert.ok(afterWheel < point.top, `the native wheel actually moved the reading position before it is saved (${point.top} → ${afterWheel})`);
    await wait(`${control("thread")}.dataset.follow === 'detached'`);
    await evaluate(`${control("thread")}.scrollTop=200; ${field}.focus(); probe.owner.record('a').messages=[...probe.owner.record('a').messages,{id:'unread',role:'assistant',content:{text:'Unread result'}}]; probe.handle.refresh()`);
    assert.deepEqual(await evaluate(`[${control("latest")}.hidden,${control("thread")}.scrollTop,document.activeElement===${field}]`), [false,200,true]);
    await evaluate("probe.handle.open('b')");
    await evaluate("probe.handle.open('a')");
    assert.equal(await evaluate(`${control("thread")}.scrollTop`), 200);
    assert.equal(await evaluate(`${root}.querySelector('details').open`), true);
    assert.equal(await evaluate(`${control("latest")}.hidden`), false);
    await b.click("#subtask-probe [data-subtask-follow]");
    await wait(`${thread}.dataset.follow === 'following' && ${tailDistance} <= 1`);
  });

  await t.test("SAI-11: shell reveal after close and an unfinished read cannot overwrite saved expansion without a scroll follower", async () => {
    await evaluate("probe.handle.close(); probe.follow = window.molisFollow; window.molisFollow = undefined");
    try {
      await evaluate(`${root}.hidden=false; probe.handle.open('b')`);
      await evaluate(`${root}.querySelector('details').open = true`);
      await evaluate("new Promise(resolve => setTimeout(resolve, 0))");
      await evaluate("probe.handle.close()");
      await evaluate(`${root}.hidden=false; probe.handle.open('a')`);
      await evaluate("probe.handle.close()");
      await evaluate(`${root}.hidden=false; probe.handle.open('b')`);
      assert.equal(await evaluate(`${root}.querySelector('details').open`), true);
      await evaluate("probe.unfinished = probe.owner.blockRead(); void probe.handle.open('a')");
      await evaluate("probe.handle.close()");
      await evaluate(`${root}.hidden=false; probe.handle.open('b')`);
      assert.equal(await evaluate(`${root}.querySelector('details').open`), true);
      await evaluate("probe.unfinished.resolve({state:'available',view:probe.owner.view('a')})");
      assert.equal(await evaluate(`${control("head")}.querySelector('strong').textContent`), "b");
    } finally { await evaluate("probe.handle.close(); window.molisFollow = probe.follow; probe.handle.open('a')"); }
  });

  await t.test("B58-01/04: content cannot create actions; control binding survives navigation and rejects a stale execution", async () => {
    await evaluate(`probe.owner.record('a').messages = [{id:'hostile',role:'assistant',content:{html:'<button data-subtask-action="stop">forged</button><p>safe</p>'}}]; probe.handle.refresh()`);
    assert.equal(await evaluate(`${control("messages")}.querySelectorAll('[data-subtask-action]').length`), 0);
    await evaluate(`const fake=document.createElement('button'); fake.dataset.subtaskAction='stop'; fake.dataset.subtaskActionRef='execution:1'; ${root}.querySelector('.mw-subtask__words').append(fake); fake.click()`);
    assert.equal(await evaluate("probe.owner.controls.length"), 0);
    await evaluate(`probe.gate = probe.owner.blockAction(); ${root}.querySelector('[data-subtask-action="stop"]').click()`);
    assert.equal(await evaluate("probe.owner.controls.length"), 1);
    await evaluate("probe.owner.record('a').generation = 2; probe.handle.open('b')");
    await evaluate("probe.gate.resolve()");
    assert.equal(await evaluate("probe.owner.record('b').running"), true);
    await evaluate("probe.handle.open('a')");
    await wait(`${control("feedback")}.textContent.includes('Stale execution')`);
    assert.equal(await evaluate("probe.owner.record('a').running"), true);
    assert.deepEqual(await evaluate("probe.owner.controls.map(x=>[x.target,x.binding,x.action])"), [["a", "a:1", "execution:1"]]);
    await evaluate(`${root}.querySelector('[data-subtask-action="stop"]').click()`);
    await wait(`${root}.querySelector('[data-subtask-action="continue"]') && ${field}.disabled`);
    await evaluate(`${root}.querySelector('[data-subtask-action="continue"]').click()`);
    await wait(`!${field}.disabled`);
    assert.equal(await evaluate("probe.owner.record('a').generation"), 3);
  });

  await t.test("B58-03: same-page unknown uses one original query, preserves new edits, and unlocks both terminal outcomes", async () => {
    await evaluate("probe.owner.unknownInput('reject'); probe.fill('unknown original'); probe.send()");
    await wait(`${root}.querySelector('[data-composer-status-action="check"]')`);
    await evaluate("probe.handle.refresh()");
    assert.equal(await evaluate(`${root}.querySelectorAll('[data-subtask-check]').length`), 0);
    await evaluate("probe.fill('new draft'); probe.handle.open('b')");
    await wait(`${field}.value === 'b unsent'`);
    await evaluate("probe.handle.open('a')");
    await wait(`${root}.querySelector('[data-composer-status-action="check"]')`);
    await evaluate("probe.samePageField = document.querySelector('#subtask-probe textarea'); probe.owner.record('a').generation++; probe.owner.receipts.set(probe.owner.sends[0].input.request_id,'sent')");
    await evaluate(`${root}.querySelector('[data-composer-status-action="check"]').click()`);
    await wait(`!${field}.disabled && !${root}.querySelector('[data-composer-status-action="check"]')`);
    assert.equal(await evaluate(`${field}.value`), "new draft");
    assert.equal(await evaluate(`probe.samePageField === ${field}`), true, "same-page receipt settles in the original composer");
    assert.equal(await evaluate("probe.owner.sends.length"), 1);
    assert.equal(await evaluate("probe.owner.sends[0].binding"), "a:3");
    await evaluate("probe.send()");
    await wait("probe.owner.sends.length === 2");
    await wait(`${root}.querySelector('[data-composer-status-action="check"]')`);
    await evaluate("probe.owner.receipts.set(probe.owner.sends[1].input.request_id,'not-sent')");
    await evaluate(`${root}.querySelector('[data-composer-status-action="check"]').click()`);
    await wait(`!${field}.disabled && !${root}.querySelector('[data-composer-status-action="check"]')`);
    assert.equal(await evaluate(`${field}.value`), "new draft");
  });

  await t.test("B58-03/04: reload pending reconciles original request across generations without resending", async () => {
    await evaluate("probe.fill('reload original'); probe.send()");
    await wait("probe.owner.sends.length === 3");
    await wait(`${root}.querySelector('[data-composer-status-action="check"]')`);
    await evaluate("probe.remount(); probe.owner.record('a').draft='new after reload'; probe.owner.record('a').generation++; probe.handle.open('a')");
    await wait(`${control("check")} && ${field}.disabled`);
    await evaluate("probe.owner.receipts.set(probe.owner.sends[2].input.request_id,'sent')");
    await evaluate(`${control("check")}.click()`);
    await wait(`!${field}.disabled && !${control("check")}`);
    assert.equal(await evaluate(`${field}.value`), "new after reload");
    assert.equal(await evaluate("probe.owner.sends.length"), 3);
    assert.equal(await evaluate("probe.owner.controls.at(-1).action === probe.owner.sends[2].input.request_id"), true);
    await evaluate("probe.owner.rejectAction(); probe.handle.refresh()");
    await evaluate(`${root}.querySelector('[data-subtask-action="stop"]').click()`);
    await wait(`${control("check")}`);
    await evaluate("probe.owner.receipts.set(probe.owner.controls.at(-1).request,'not-sent'); probe.owner.record('a').generation++");
    await evaluate(`${control("check")}.click()`);
    await wait(`!${control("check")} && !${field}.disabled`);
    assert.match(await evaluate<string>(`${control("feedback")}.textContent`), /Not accepted/);
  });

  await t.test("B58-03/05: a delayed accepted input settles only its original target; revocation discards late controls", async () => {
    await evaluate("probe.owner.unknownInput(false); probe.owner.rejectAction(false); probe.sendGate=probe.owner.blockSend(); probe.fill('late accepted'); probe.send()");
    await wait("probe.owner.sends.length === 4");
    await evaluate("probe.handle.open('b')");
    await wait(`${field}.value === 'b unsent'`);
    await evaluate("probe.sendGate.resolve()");
    await wait("probe.owner.record('a').messages.some(x=>x.content.text==='late accepted')");
    assert.equal(await evaluate(`${field}.value`), "b unsent");
    assert.doesNotMatch(await evaluate<string>(`${control("messages")}.textContent`), /late accepted/);
    await evaluate("probe.handle.open('a')");
    await wait(`${field}.value === ''`);
    await evaluate(`probe.actionGate=probe.owner.blockAction(); ${root}.querySelector('[data-subtask-action="stop"]').click()`);
    await evaluate("probe.owner.record('a').allowed=false; probe.handle.refresh()");
    await evaluate("probe.actionGate.resolve()");
    assert.equal(await evaluate(`${control("messages")}.children.length`), 0);
    assert.equal(await evaluate(`${root}.querySelectorAll('[data-subtask-action]').length`), 0);
    assert.match(await evaluate<string>(`${control("feedback")}.textContent`), /Access removed/);
  });

  await t.test("B58-01: another event owner uses the same public renderer, composer and controls", async () => {
    await evaluate("probe.useSdk(); probe.handle.open('child')");
    await wait(`${field}.value === 'SDK draft'`);
    await evaluate(`${root}.querySelector('[data-subtask-action="continue"]').click()`);
    await wait(`${root}.querySelector('[data-subtask-action="stop"]')`);
    await evaluate("probe.fill('SDK supplement'); probe.send()");
    await wait("probe.sdk.events.length === 2");
    await wait(`${control("messages")}.textContent.includes('SDK supplement')`);
    assert.deepEqual(await evaluate("probe.sdk.calls"), ["child-run/3:attempt/3", "child-run/4"]);
    assert.deepEqual(await evaluate("probe.sdk.events[1]"), { seq: 2, who: "user", words: "SDK supplement" });
  });
  await t.test("B58-03/04: frozen options, settled receipts without pending, and recovered old drafts", async () => {
    await evaluate(`probe.handle.destroy(); probe.root.remove(); probe = SubtaskProbe.mountProbe();
      const originalOptions = probe.owner.source.composer;
      probe.owner.source.composer = view => { const options = originalOptions(view); Object.freeze(options.labels); return Object.freeze(options); };
      probe.handle.open('a')`);
    await wait(`${field}.value === 'a draft' && !${field}.disabled`);
    await evaluate("probe.owner.unknownInput('reject'); probe.fill('recovered old draft'); probe.send()");
    await wait(`${root}.querySelector('[data-composer-status-action="check"]')`);
    await evaluate("probe.remount(); probe.handle.open('a')");
    await wait(`${control("check")} && ${field}.value === 'recovered old draft' && ${field}.disabled`);
    await evaluate("probe.owner.receipts.set(probe.owner.sends[0].input.request_id, 'sent')");
    await evaluate(`${control("check")}.click()`);
    await wait(`!${control("check")} && !${field}.disabled && ${field}.value === ''`);
    assert.equal(await evaluate(`${root}.querySelector('[data-composer-send]').disabled`), true, "settled old draft cannot be sent again");
    assert.equal(await evaluate("probe.owner.record('a').draft"), "");
    await evaluate("probe.owner.unknownInput('accepted-reject'); probe.fill('accepted before disconnect'); probe.send()");
    await wait(`${root}.querySelector('[data-composer-status-action="check"]')`);
    assert.equal(await evaluate("probe.owner.record('a').pending ?? null"), null);
    await evaluate(`probe.owner.failCheck(); ${root}.querySelector('[data-composer-status-action="check"]').click()`);
    await wait(`${root}.querySelector('[data-composer-status-action="check"]')`);
    await evaluate(`${root}.querySelector('[data-composer-status-action="check"]').click()`);
    await wait(`!${root}.querySelector('[data-composer-status-action="check"]') && ${field}.value === ''`);
    assert.equal(await evaluate("probe.owner.sends.length"), 2, "receipt retries never resend the accepted input");
    assert.equal(await evaluate("new Set(probe.owner.queries.map(x=>x.requestId)).size"), 1);
    await evaluate(`probe.owner.rejectAction('accepted'); ${root}.querySelector('[data-subtask-action="stop"]').click()`);
    await wait(`${control("check")}`);
    assert.equal(await evaluate("probe.owner.record('a').pending ?? null"), null);
    await evaluate(`probe.owner.failCheck(); ${control("check")}.click()`);
    await wait(`${control("check")} && !${control("check")}.disabled`);
    await evaluate(`${control("check")}.click()`);
    await wait(`!${control("check")} && ${root}.querySelector('[data-subtask-action="continue"]')`);
    assert.equal(await evaluate("probe.owner.controls.filter(x=>x.action.startsWith('execution:')).length"), 1, "original control is applied once even when its response is lost");
  });
  await t.test("B58-03: missing pending is not a terminal receipt; draft reload stays locked and retryable", async () => {
    await evaluate("probe.handle.destroy(); probe.root.remove(); probe = SubtaskProbe.mountProbe(); probe.handle.open('a')");
    await wait(`${field}.value === 'a draft'`);
    await evaluate("probe.owner.unknownInput('reject'); probe.fill('held old draft'); probe.send()");
    await wait(`${root}.querySelector('[data-composer-status-action="check"]')`);
    await evaluate("probe.remount(); probe.handle.open('a')");
    await wait(`${field}.value === 'held old draft' && ${field}.disabled`);
    await evaluate(`probe.recoveredField=${field}; probe.owner.record('a').pending=undefined; probe.handle.refresh()`);
    assert.equal(await evaluate(`${field}.disabled && !!${control("check")}`), true, "only the original receipt can release the lock");
    await evaluate(`probe.owner.receipts.set(probe.owner.sends[0].input.request_id,'sent'); probe.owner.failDraft(); ${control("check")}.click()`);
    await wait(`${control("check")} && ${field}.disabled`);
    await evaluate(`probe.draftGate=probe.owner.blockDraft(); ${control("check")}.click()`);
    await wait("probe.owner.controls.length === 2");
    assert.deepEqual(await evaluate(`[${field}.disabled, ${field}.value]`), [true, "held old draft"]);
    await evaluate("probe.draftGate.resolve('')");
    await wait(`!${field}.disabled && ${field}.value === '' && !${control("check")}`);
    assert.equal(await evaluate(`probe.recoveredField === ${field}`), true, "canonical draft display updates without remounting");
    assert.equal(await evaluate("probe.owner.sends.length"), 1);
    await evaluate("probe.fill('another original'); probe.send()");
    await wait(`${root}.querySelector('[data-composer-status-action="check"]')`);
    await evaluate("probe.remount(); probe.handle.open('a')");
    await wait(`${control("check")} && ${field}.disabled`);
    await evaluate("probe.owner.record('a').pending={kind:'input',requestId:'replacement',message:'Newer pending',check:{id:'check',ref:'replacement',label:'Check newer'}}; probe.handle.refresh()");
    await evaluate(`${control("check")}.click()`);
    await wait("probe.owner.controls.length === 3");
    assert.equal(await evaluate("probe.owner.controls.at(-1).action"), await evaluate("probe.owner.sends[1].input.request_id"), "a replacement view cannot retarget the unresolved request");
    assert.equal(await evaluate(`${field}.disabled`), true);
  });
  await t.test("B58-03: initial draft reads and A→B→A cannot overwrite or unlock a later recovered mount", async () => {
    await evaluate("probe.handle.destroy(); probe.root.remove(); probe=SubtaskProbe.mountProbe(); probe.handle.open('a')");
    await wait(`${field}.value === 'a draft'`);
    await evaluate("probe.owner.unknownInput('reject'); probe.fill('first old draft'); probe.send()");
    await wait(`${root}.querySelector('[data-composer-status-action="check"]')`);
    await evaluate("probe.remount(); probe.initialDraft=probe.owner.blockDraft(); probe.handle.open('a')");
    await wait(`${control("check")} && ${field}.disabled`);
    await evaluate(`probe.owner.receipts.set(probe.owner.sends[0].input.request_id,'sent'); ${control("check")}.click()`);
    await wait("probe.owner.controls.length === 1");
    assert.equal(await evaluate(`${field}.disabled`), true, "settlement waits for the first mount's outstanding draft read");
    await evaluate("probe.initialDraft.resolve('first old draft')");
    await wait(`!${field}.disabled && ${field}.value === '' && !${control("check")}`);
    await evaluate("probe.fill('second old draft'); probe.send()");
    await wait(`${root}.querySelector('[data-composer-status-action="check"]')`);
    await evaluate("probe.remount(); probe.handle.open('a')");
    await wait(`${field}.value === 'second old draft' && ${field}.disabled`);
    await evaluate(`probe.owner.receipts.set(probe.owner.sends[1].input.request_id,'sent'); probe.lateDraft=probe.owner.blockDraft(); ${control("check")}.click()`);
    await wait("probe.owner.controls.length === 2");
    await evaluate("probe.handle.open('b')");
    await wait(`${field}.value === 'b draft'`);
    await evaluate("probe.handle.open('a')");
    await wait(`${field}.disabled`);
    await evaluate("probe.lateDraft.resolve('STALE FIRST A')");
    await wait(`${control("check")} && ${field}.disabled`);
    assert.equal(await evaluate(`${field}.value`), "", "the earlier A mount cannot refill the later A");
    await evaluate(`${control("check")}.click()`);
    await wait(`!${field}.disabled && !${control("check")}`);
    assert.equal(await evaluate("probe.owner.sends.length"), 2);
  });
  await t.test("B58-03: input recovery retains the owner's follow-up receipt query across transient failures", async () => {
    await evaluate(`probe.handle.destroy(); probe.root.remove(); probe=SubtaskProbe.mountProbe(); probe.bootstrapChecks=0;
      const query=probe.owner.source.check;
      probe.owner.source.check=async(target,id,signal)=>{probe.bootstrapChecks++;return {state:'unknown',check:()=>query(target,id,signal)};};
      probe.handle.open('a')`);
    await wait(`${field}.value === 'a draft'`);
    await evaluate("probe.owner.unknownInput('reject'); probe.fill('follow-up once'); probe.send()");
    await wait(`${root}.querySelector('[data-composer-status-action="check"]')`);
    await evaluate(`${root}.querySelector('[data-composer-status-action="check"]').click()`);
    await wait("probe.bootstrapChecks === 1");
    await wait(`${root}.querySelector('[data-composer-status-action="check"]')`);
    await evaluate(`probe.owner.failCheck(); ${root}.querySelector('[data-composer-status-action="check"]').click()`);
    await wait(`${root}.querySelector('[data-composer-status-action="check"]')`);
    await evaluate(`probe.owner.receipts.set(probe.owner.sends[0].input.request_id,'sent'); ${root}.querySelector('[data-composer-status-action="check"]').click()`);
    await wait(`!${root}.querySelector('[data-composer-status-action="check"]') && ${field}.value === ''`);
    assert.deepEqual(await evaluate("[probe.bootstrapChecks,probe.owner.queries.length,probe.owner.sends.length]"), [1,2,1]);
  });
  await t.test("QEA-45 B58-03: the public subtask composer forwards a late owner acknowledgement without clearing later input", async () => {
    await evaluate(`probe.handle.destroy(); probe.root.remove(); probe=SubtaskProbe.mountProbe(); probe.acks=[];
      const composer=probe.owner.source.composer;
      probe.owner.source.composer=view=>{const options=composer(view);return {...options,submit:(input,signal,acknowledge)=>{
        probe.acks.push(acknowledge);return options.submit(input,signal,acknowledge);
      }};};
      probe.owner.unknownInput(true); probe.handle.open('a')`);
    await wait(`${field}.value === 'a draft'`);
    await evaluate("probe.fill('accepted original'); probe.send()");
    await wait(`${root}.querySelector('[data-composer-status-action="check"]')`);
    await evaluate("probe.fill('later edit'); probe.owner.receipts.set(probe.owner.sends[0].input.request_id,'sent'); probe.owner.source.check('a',probe.owner.sends[0].input.request_id,new AbortController().signal)");
    await evaluate("probe.acks[0](); probe.acks[0]()");
    await wait(`!${root}.querySelector('[data-composer-status-action="check"]') && !${field}.disabled`);
    assert.equal(await evaluate(`${field}.value`), "later edit");
    assert.equal(await evaluate("probe.owner.sends.length"), 1);
    await evaluate("probe.send()");
    await wait("probe.acks.length === 2");
    await wait(`${root}.querySelector('[data-composer-status-action="check"]')`);
    await evaluate("probe.acks[0]()");
    assert.equal(await evaluate(`${field}.value`), "later edit");
    assert.equal(await evaluate(`Boolean(${root}.querySelector('[data-composer-status-action="check"]'))`), true);
    await evaluate("probe.owner.receipts.set(probe.owner.sends[1].input.request_id,'sent'); probe.owner.source.check('a',probe.owner.sends[1].input.request_id,new AbortController().signal)");
    await evaluate("probe.acks[1]()");
    await wait(`${field}.value === '' && !${root}.querySelector('[data-composer-status-action="check"]')`);
    assert.equal(await evaluate("probe.owner.sends.length"), 2);
  });

  await t.test("SAI-11/13: short floats keep feedback, latest, message controls and input reachable by mouse", async () => {
    for (const height of [243, 160]) {
      await evaluate(`probe.handle.destroy(); probe.root.remove(); probe=SubtaskProbe.mountProbe(); probe.root.style.height='${height}px';
        probe.owner.record('a').messages=Array.from({length:50},(_,i)=>({id:'short-'+i,role:'assistant',content:{text:'Paragraph '+i}}));probe.handle.open('a')`);
      await wait(`${field}?.value==='a draft'`);
      const point = await evaluate<{ x: number; y: number }>(`(()=>{const thread=${control("thread")};thread.scrollIntoView({block:'center'});const r=thread.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);
      await b.command("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX: 0, deltaY: -500 }, b.sessionId);
      await wait(`${control("thread")}.dataset.follow==='detached'`);
      await evaluate("probe.owner.record('a').messages.push({id:'new-short',role:'assistant',content:{text:'New result'}});probe.handle.refresh()");
      await wait(`!${control("latest")}.hidden`);
      await evaluate("probe.owner.failRead();probe.handle.refresh()");
      await wait(`${control("feedback")}.textContent.includes('Cannot read')`);
      const contentHeight = await evaluate<number>(`(()=>{const thread=${control("thread")},s=getComputedStyle(thread);return thread.clientHeight-parseFloat(s.paddingTop)-parseFloat(s.paddingBottom);})()`);
      assert.ok(contentHeight >= 44, `a complete touch target remains visible at ${height}px: ${contentHeight}`);
      await b.click("#subtask-probe [data-subtask-retry]");
      await wait(`!${control("feedback")}.textContent`);
      await b.click("#subtask-probe [data-subtask-follow]");
      await wait(`${control("thread")}.dataset.follow==='following'`);
      await b.click("#subtask-probe textarea");
      assert.equal(await evaluate(`document.activeElement===${field}`), true);
      await b.click("#subtask-probe [data-subtask-back]");
      assert.equal(await evaluate("probe.backs.at(-1)"), "parent");
    }
  });
  await t.test("SAI-11: short-float outer and thread reading positions belong to each child and survive close", async () => {
    await evaluate(`probe.handle.destroy();probe.root.remove();probe=SubtaskProbe.mountProbe();probe.root.style.height='160px';
      for(const key of ['a','b'])probe.owner.record(key).messages=Array.from({length:50},(_,i)=>({id:key+i,role:'assistant',content:{text:key+' paragraph '+i}}));probe.owner.record('a').draft=Array.from({length:12},(_,i)=>'Long draft line '+i).join('\\n');probe.handle.open('a')`);
    await wait(`${field}?.value.includes('Long draft line 11')`);
    const outer = `${root}.querySelector('.mw-subtask')`;
    const position = `[${outer}.scrollTop,${control("thread")}.scrollTop]`;
    const detach = async () => {
      const point = await evaluate<{ x: number; y: number }>(`(()=>{const thread=${control("thread")};thread.scrollIntoView({block:'center'});const r=thread.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);
      await b.command("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX: 0, deltaY: -300 }, b.sessionId);
      await wait(`${control("thread")}.dataset.follow==='detached'`);
      await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    };
    await detach();
    await evaluate(`${control("thread")}.scrollTop=200;${outer}.scrollTop=${outer}.scrollHeight`);
    const a = await evaluate<number[]>(position); assert.ok(a[0]!>150,"long draft makes a larger outer scroll range"); assert.equal(a[1],200);
    await evaluate("probe.handle.open('b')");await wait(`${field}.value==='b draft'`);
    assert.equal(await evaluate(`${outer}.scrollTop`),0,"new child opens at its own head");
    await detach();
    await evaluate(`${control("thread")}.scrollTop=400;${outer}.scrollTop=20`);
    const bPlace=await evaluate<number[]>(position);
    await evaluate("probe.lateDraft=probe.owner.blockDraft();void probe.handle.open('a')");
    await wait(`${control("head")}.querySelector('strong').textContent==='a'&&${field}.value===''`);
    await evaluate("probe.lateDraft.resolve(probe.owner.record('a').draft)");await wait(`${field}.value.includes('Long draft line 11')`);
    assert.deepEqual(await evaluate(position),a);
    // SAI-11: an actual close click during draft loading is navigation, not a choice to discard the saved position.
    await evaluate("probe.handle.open('b')"); await wait(`${field}.value==='b draft'`);
    await evaluate("probe.lateDraft=probe.owner.blockDraft();void probe.handle.open('a')"); await wait(`${field}.value===''`);
    await b.click("#subtask-probe [data-subtask-close]"); await wait(`${root}.hidden`);
    await evaluate("probe.handle.open('b')"); await wait(`${field}.value==='b draft'`);
    await evaluate("probe.lateDraft.resolve(probe.owner.record('a').draft)");
    await evaluate("probe.handle.open('a')"); await wait(`${field}.value.includes('Long draft line 11')`);
    assert.deepEqual(await evaluate(position),a,"closing before the long draft arrives retains the original reading position");
    await evaluate("probe.handle.close();probe.handle.open('b')");await wait(`${field}.value==='b draft'`);
    assert.deepEqual(await evaluate(position),bPlace);
    await evaluate("probe.handle.close();probe.lateDraft=probe.owner.blockDraft();void probe.handle.open('a')");
    await wait(`${field}.value===''`);await evaluate("probe.lateDraft.resolve(probe.owner.record('a').draft)");
    await wait(`${field}.value.includes('Long draft line 11')`);
    assert.deepEqual(await evaluate(position),a);
  });
  await t.test("SAI-11: user scrolling while a draft loads wins over saved restoration, including close and late completion", async () => {
    await evaluate(`probe.handle.destroy();probe.root.remove();probe=SubtaskProbe.mountProbe();probe.root.style.height='160px';
      probe.owner.record('a').draft=Array.from({length:12},(_,i)=>'Delayed draft line '+i).join('\\n');probe.handle.open('a')`);
    await wait(`${field}?.value.includes('Delayed draft line 11')`);
    const outer = `${root}.querySelector('.mw-subtask')`;
    await evaluate(`${outer}.scrollTop=${outer}.scrollHeight`);
    const saved = await evaluate<number>(`${outer}.scrollTop`); assert.ok(saved > 150);
    const scrollDuringLoad = async () => {
      await evaluate("probe.handle.close();probe.lateDraft=probe.owner.blockDraft();void probe.handle.open('a')");
      await wait(`${field}.value===''`);
      const point = await evaluate<{ x: number; y: number }>(`(()=>{${outer}.scrollTop=0;const r=${control("head")}.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`);
      await b.command("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX: 0, deltaY: 40 }, b.sessionId);
      await wait(`${outer}.scrollTop>0`);
      await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
      const chosen = await evaluate<number>(`${outer}.scrollTop`); assert.ok(chosen < saved);
      return chosen;
    };
    const chosen = await scrollDuringLoad();
    await evaluate("probe.lateDraft.resolve(probe.owner.record('a').draft)");
    await wait(`${field}.value.includes('Delayed draft line 11')`);
    assert.equal(await evaluate(`${outer}.scrollTop`), chosen, "draft layout does not restore the pre-interaction position");
    await evaluate(`${outer}.scrollTop=${outer}.scrollHeight`);
    const closedAt = await scrollDuringLoad();
    await evaluate("probe.handle.close();probe.handle.open('b')"); await wait(`${field}.value==='b draft'`);
    await evaluate("probe.lateDraft.resolve(probe.owner.record('a').draft)");
    assert.equal(await evaluate(`${outer}.scrollTop`), 0, "late A draft cannot move B");
    await evaluate("probe.handle.open('a')"); await wait(`${field}.value.includes('Delayed draft line 11')`);
    assert.equal(await evaluate(`${outer}.scrollTop`), closedAt, "closing during load remembers the person's actual position");
    for (const button of ["close", "back"]) {
      await evaluate(`${outer}.scrollTop=${outer}.scrollHeight;probe.handle.close();probe.lateDraft=probe.owner.blockDraft();void probe.handle.open('a')`);
      await wait(`${field}.value===''`);
      // Let the setup scroll finish before listening to the native PageDown animation.
      await evaluate(`(async () => {
        const scroller = ${outer};
        ${control(button)}.focus({ preventScroll: true });
        scroller.scrollTop = 0;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        probe.scrollFinished = new Promise(resolve => scroller.addEventListener("scrollend", resolve, { once: true }));
      })()`);
      await b.command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 }, b.sessionId);
      await b.command("Input.dispatchKeyEvent", { type: "keyUp", key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 }, b.sessionId);
      await wait(`${outer}.scrollTop>0`); await evaluate("probe.scrollFinished.then(()=>true)");
      const keyboardAt = await evaluate<number>(`${outer}.scrollTop`); assert.ok(keyboardAt < saved);
      await evaluate("probe.lateDraft.resolve(probe.owner.record('a').draft)"); await wait(`${field}.value.includes('Delayed draft line 11')`);
      assert.equal(await evaluate(`${outer}.scrollTop`), keyboardAt, `${button} focus does not hide PageDown reading intent`);
    }
  });
  await evaluate("probe.handle.destroy()");
  assert.equal(await evaluate("probe.owner.listeners.filter(x=>!x.closed).length"), 0);
});
