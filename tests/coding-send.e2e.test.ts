import assert from "node:assert/strict";
import test from "node:test";
import { CODING_BOX, CODING_COMPOSER, CODING_OPEN, CODING_READONLY_READY, CODING_SEND, codingControl } from "./fixtures/coding-composer.js";
import { openConversation } from "./fixtures/coding-conversation.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { until } from "./fixtures/prologue-reviewed-tool.js";

// specs/conversation-execution-ui CUI-03, CUI-18: what the person sends is in the conversation at once, and is never lost or sent twice.

test("words sent stand in the conversation while the Host is still answering; refused, they are back; their answer lost, they are found", { timeout: 240_000 }, async t => {
  const { page, frame } = await openConversation(t, () => cogniaModelResponse("好的。"));
  const { evaluate } = frame, waitFor = (expression: string) => frame.waitFor(expression, 60_000), box = `document.querySelector('${CODING_BOX}').value`;
  const send = async () => { await page.wait(`!document.querySelector('${CODING_SEND}').disabled`, { timeoutMs: 30_000 }); await page.evaluate(`(()=>{window.pressed=performance.timeOrigin+performance.now();document.querySelector('${CODING_SEND}').click();})()`); };
  const shown = (words: string) => evaluate<string[]>(`[...document.querySelectorAll('[data-coding-turns] .coding-turn[data-kind=user]')].filter(node=>node.textContent.includes(${JSON.stringify(words)})).map(node=>node.closest('[data-coding-opening]')?'on its way':'in a round')`);
  // The page's requests for a round, taken one way at a time: held, refused, or carried out with the answer lost on the way back.
  await evaluate(`(()=>{window.rounds={how:'',asked:[],go:null};const inner=window.fetch;window.fetch=async(input,init)=>{const path=String(input?.url||input);
    if(init?.method!=='POST'||!/\\/sessions\\/[^/]+\\/runs$/.test(path))return inner(input,init);
    const how=rounds.how;rounds.how='';rounds.asked.push(JSON.parse(init.body));
    if(how==='hold')await new Promise(resolve=>{rounds.go=resolve;});
    if(how==='refuse')return new Response(JSON.stringify({error:'这份材料读不出来',code:'coding.material_unreadable'}),{status:409,headers:{'content-type':'application/json'}});
    const answer=await inner(input,init);if(how==='lose')throw new TypeError('connection dropped');return answer;};
    window.came=0;new MutationObserver(()=>{if(!came&&document.querySelector('[data-coding-opening]'))came=performance.timeOrigin+performance.now();}).observe(document.querySelector('[data-coding-turns]'),{childList:true,subtree:true});})()`);

  await evaluate("rounds.how='hold'");
  await page.fill(CODING_BOX, "把登录有效期改成七天");
  await send();
  await waitFor("document.querySelector('[data-coding-opening]')?.textContent.includes('把登录有效期改成七天')");
  assert.equal(await evaluate("Boolean(document.querySelector('[data-coding-welcome]'))"), false, "the welcome makes room for the first words");
  t.diagnostic(`from the press to the words in the conversation: ${Math.round(await evaluate<number>("came") - await page.evaluate<number>("pressed"))} ms`);
  // What is typed meanwhile is the next message, not this one's.
  await until(() => evaluate<boolean>("Boolean(rounds.go)"));
  await page.fill(CODING_BOX, "再看一眼导出");
  await evaluate("rounds.go()");
  await waitFor("document.querySelector('[data-run] .coding-turn[data-kind=user]')?.textContent.includes('把登录有效期改成七天')");
  assert.deepEqual(await shown("把登录有效期改成七天"), ["in a round"], "the round's own record takes the words over; they are never shown twice");
  assert.equal(await page.evaluate(box), "再看一眼导出", "the answer to the first message leaves the next one alone");
  await waitFor("document.querySelector('[data-run] .coding-run-card')");

  await evaluate("rounds.how='refuse'");
  await send();
  await until(async () => await evaluate<number>("rounds.asked.length") === 2);
  await waitFor("!document.querySelector('[data-coding-opening]')");
  assert.equal(await page.evaluate(box), "再看一眼导出", "refused words are still there to send");
  assert.deepEqual(await shown("再看一眼导出"), []);

  await evaluate("rounds.how='lose'");
  await send();
  await until(async () => await evaluate<number>("rounds.asked.length") === 3);
  // The round began though the page never heard so: the session read shows it, under the identity this message was sent with.
  await waitFor("document.querySelectorAll('[data-run]').length===2 && !document.querySelector('[data-coding-opening]')");
  await page.wait(`${box}===''`, { timeoutMs: 30_000 });
  assert.deepEqual(await shown("再看一眼导出"), ["in a round"]);
  assert.equal(await evaluate("rounds.asked.length"), 3, "checking asks for nothing again");
  assert.equal(await page.evaluate(`document.querySelector('${CODING_COMPOSER}').textContent.includes('查一下')`), false);
});

test("a message on its way, or whose answer was lost, when the person turns to another conversation is in its round and nowhere else when they come back", { timeout: 300_000 }, async t => {
  const { page, frame, id, another, draft } = await openConversation(t, () => cogniaModelResponse("好的。"));
  const box = `document.querySelector('${CODING_BOX}').value`, other = await another("Another one");
  await frame.evaluate(`(()=>{window.cut='';window.lose=false;window.go=null;window.asked=0;const inner=window.fetch;window.fetch=async(input,init)=>{const path=String(input?.url||input);
    if(cut&&path.endsWith(cut)){cut='';throw new TypeError('connection dropped');}
    if(init?.method==='POST'&&/\\/sessions\\/[^/]+\\/runs$/.test(path)){asked++;if(asked===1)await new Promise(resolve=>{go=resolve;});if(lose){lose=false;await inner(input,init);throw new TypeError('connection dropped');}}return inner(input,init);};})()`);
  const open = async (session: string) => { await page.evaluate("window.dispatchEvent(new Event('focus'))"); await frame.waitFor(`document.querySelector('[data-coding-session="${session}"]')`, 60_000); await frame.click(`[data-coding-session="${session}"]`, 1, "center", 30_000); await frame.waitFor(`document.querySelector('[data-coding-session="${session}"]')?.getAttribute('aria-current')==='true'`, 60_000); await page.wait(CODING_OPEN, { timeoutMs: 60_000 }); };
  await page.fill(CODING_BOX, "看看登录入口");
  await page.wait(`!document.querySelector('${CODING_SEND}').disabled`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector('${CODING_SEND}').click()`);
  await until(() => frame.evaluate<boolean>("Boolean(window.go)"));
  await open(other);
  await page.fill(CODING_BOX, "另一段对话的话");
  await frame.evaluate("go()");
  await until(async () => await draft() === "" || undefined);
  await open(id);
  await frame.waitFor("document.querySelector('[data-run] .coding-turn[data-kind=user]')?.textContent.includes('看看登录入口')", 60_000);
  assert.equal(await page.evaluate(box), "", "the words are in their round, not in the box again");
  assert.equal(await draft(other), "另一段对话的话", "and the other conversation keeps its own");
  // A request that only looks before sending, lost: nothing went out, so there is nothing to look for and the words can be sent.
  await frame.waitFor("document.querySelector('[data-run] .coding-run-card')", 60_000);
  await frame.evaluate("cut='/scope-check'");
  await page.fill(CODING_BOX, "再看导出");
  await page.wait(`!document.querySelector('${CODING_SEND}').disabled`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector('${CODING_SEND}').click()`);
  await until(() => frame.evaluate<boolean>("cut===''&&!document.querySelector('[data-coding-opening]')"));
  await page.wait(`!document.querySelector('${CODING_SEND}').disabled && ${box}==='再看导出'`, { timeoutMs: 30_000 });
  assert.equal(await frame.evaluate("asked"), 1);
  await page.evaluate(`document.querySelector('${CODING_SEND}').click()`);
  await frame.waitFor("document.querySelectorAll('[data-run]').length===2 && document.querySelectorAll('[data-run] .coding-run-card').length===2", 60_000);
  // Sent, its answer lost, and the person turns elsewhere without looking: coming back is the look.
  await frame.evaluate("lose=true");
  await page.fill(CODING_BOX, "最后看退出");
  await page.wait(`!document.querySelector('${CODING_SEND}').disabled`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector('${CODING_SEND}').click()`);
  await until(() => frame.evaluate<boolean>("asked===3&&!lose"));
  await open(other);
  await page.wait(`${box}==='另一段对话的话'`, { timeoutMs: 30_000 });
  // A command chosen here is this conversation's, like its words.
  const chip = `Boolean(document.querySelector('${CODING_COMPOSER} [data-composer-chip]'))`;
  await page.fill(CODING_BOX, "");
  await page.evaluate(`document.querySelector('${CODING_BOX}').focus()`);
  for (const key of "/init") await page.command("Input.dispatchKeyEvent", { type: "char", text: key });
  await page.wait(`document.querySelector('${CODING_COMPOSER} [data-composer-command]')?.checkVisibility()`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector('${CODING_COMPOSER} [data-composer-command]').click()`);
  await page.wait(chip, { timeoutMs: 30_000 });
  await open(id);
  await frame.waitFor("document.querySelectorAll('[data-run]').length===3 && !document.querySelector('[data-coding-opening]')", 60_000);
  await until(async () => await draft() === "" || undefined);
  assert.equal(await page.evaluate(box), ""); assert.equal(await page.evaluate(chip), false);
  await open(other);
  await page.wait(chip, { timeoutMs: 30_000 });
});

test("words sent before the project's models are read go out once they are, and stand in the conversation meanwhile", { timeout: 180_000 }, async t => {
  const { page, frame } = await openConversation(t, () => cogniaModelResponse("好的。"), `(()=>{if(window!==window.top)return;window.asked=0;const ready=new Promise(resolve=>{window.letState=resolve;}),inner=window.fetch;
    window.fetch=async(input,init)=>{const path=String(input?.url||input);if(/api\\/plugins\\/[^/]+\\/state(\\?|$)/.test(path))await ready;if(init?.method==='POST'&&/\\/runs$/.test(path))asked++;return inner(input,init);};})()`);
  await page.fill(CODING_BOX, "看看登录入口");
  await page.wait(`!document.querySelector('${CODING_SEND}').disabled`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector('${CODING_SEND}').click()`);
  await frame.waitFor("document.querySelector('[data-coding-opening]')?.textContent.includes('看看登录入口')", 30_000);
  assert.equal(await page.evaluate("asked"), 0);
  await page.evaluate("letState()");
  await frame.waitFor("document.querySelector('[data-run] .coding-turn[data-kind=user]')?.textContent.includes('看看登录入口')", 60_000);
  assert.equal(await page.evaluate("asked"), 1);
});

/** The bar as the person meets it: what stands in it, whether its parts share a row, and what a press at the middle of each reaches. */
const BAR = `(()=>{const part=name=>document.querySelector('${CODING_COMPOSER} '+name),box=part('.mw-composer__input'),trigger=document.querySelector('${codingControl("intent")}')?.closest('.mw-select-picker').querySelector('button');
  const at=node=>node.getBoundingClientRect(),middle=node=>at(node).top+at(node).height/2,shown=node=>Boolean(node?.checkVisibility()),edge=at(part('.mw-composer__box'));
  const reached=node=>{const it=at(node),hit=document.elementFromPoint(it.left+it.width/2,it.top+it.height/2);return it.right<=edge.right+1&&Boolean(hit)&&(hit===node||node.contains(hit)||hit.contains(node));};
  return {strip:shown(part('.mw-composer__notice')),says:document.getElementById(box.getAttribute('aria-describedby')??'')?.textContent??'',asks:box.placeholder,lock:part('.mw-composer__controls')?.closest('.mw-composer').dataset.notice==='readonly',
    choice:shown(trigger),row:shown(trigger)&&Math.abs(middle(trigger)-middle(box))<2,words:at(box).width,mode:trigger?at(trigger).width:0,
    blocked:[...document.querySelectorAll('${CODING_COMPOSER} .mw-composer__end button, ${CODING_COMPOSER} [data-composer-add]')].filter(node=>shown(node)&&!reached(node)).map(node=>node.title||node.textContent)};})()`;
type Bar = { strip: boolean; says: string; asks: string; lock: boolean; choice: boolean; row: boolean; words: number; mode: number; blocked: string[] };

test("the way of working is chosen beside who the words go to, and a round that changes no files says so there, in one row on a phone too", { timeout: 180_000 }, async t => {
  const { page, read } = await openConversation(t, () => cogniaModelResponse("好的。")), choice = `document.querySelector('${codingControl("intent")}')`, look = () => page.evaluate<Bar>(BAR);
  await page.wait(CODING_READONLY_READY, { timeoutMs: 30_000 });
  const wide = await look();
  assert.deepEqual([wide.strip, wide.row], [false, true], "no row of its own above the words");
  assert.ok(wide.says, "what holds for the next send is still read with the box");
  await page.evaluate(`document.querySelector('${CODING_BOX}').focus()`);
  // Who the words go to stands above the box, so the outline is the box's and the bar round both has none.
  assert.deepEqual(await page.evaluate(`['[data-assistant-island]', '${CODING_COMPOSER} .mw-composer__box'].map(part => getComputedStyle(document.querySelector(part)).boxShadow === 'none')`), [true, false], "one outline, round what is written");
  // What a picture may come to is said beside it, and the round still changes no files.
  await page.evaluate(`(async()=>{const c=document.createElement('canvas');c.width=c.height=4;const blob=await new Promise(done=>c.toBlob(done,'image/png')),data=new DataTransfer();data.items.add(new File([blob],'shot.png',{type:'image/png'}));
    document.querySelector('${CODING_BOX}').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));})()`);
  await page.wait(`(${BAR}).strip`, { timeoutMs: 30_000 });
  const pictured = await look(); assert.equal(pictured.lock, true); assert.notEqual(pictured.says, wide.says);
  await page.evaluate(`document.querySelector('${CODING_COMPOSER} [data-composer-remove]').click()`);
  await page.wait(`!(${BAR}).strip`, { timeoutMs: 30_000 });
  for (const width of [800, 600, 441, 375, 320]) {
    await page.viewport(width, 700);
    // The workbench rearranges itself to the new width first.
    await page.wait(`!(${BAR}).blocked.length`, { timeoutMs: 10_000 }).catch(() => undefined);
    const narrow = await look();
    assert.deepEqual([narrow.strip, narrow.row, narrow.blocked], [false, true, []], `at ${width}px`);
    // The choice is a circle the size of the keys beside it: 44px under a finger, smaller where there is a mouse.
    assert.ok(narrow.words >= 44 && narrow.mode >= (width > 760 ? 32 : 44), `at ${width}px both the words and the choice can be pressed: ${JSON.stringify(narrow)}`);
  }
  await page.evaluate(`${choice}.closest('.mw-select-picker').querySelector('button').click()`);
  await page.evaluate("document.querySelector('[data-mw-select-option][data-value=edit]').click()");
  await page.wait(`!document.querySelector('${CODING_COMPOSER} .mw-composer').dataset.notice`, { timeoutMs: 30_000 });
  const writes = await look();
  assert.deepEqual([writes.strip, writes.row, writes.says], [false, true, ""]);
  assert.notEqual(writes.asks, wide.asks);
  await until(async () => JSON.stringify((await read()).body).includes('"intent":"edit"') || undefined);
});

test("while a round runs the bar shows that round's own way of working, and its stop and send are never pushed out", { timeout: 180_000 }, async t => {
  let answer = () => {}; const { home, page, start } = await openConversation(t, async () => { await new Promise<void>(resolve => { answer = resolve; }); return cogniaModelResponse("好的。"); });
  await page.wait(CODING_READONLY_READY, { timeoutMs: 30_000 });
  // The next round is set to discuss; the one under way may write, so nothing may say that it changes no files.
  for (const [intent, lock] of [["execute", false], ["discuss", true]] as const) {
    await page.viewport(1440, 900);
    const ref = await start("看看登录入口", intent);
    await page.wait(`document.querySelector('${CODING_COMPOSER} [data-composer-stop]')?.checkVisibility()`, { timeoutMs: 60_000 });
    await page.wait(`(${BAR}).lock===${lock}`, { timeoutMs: 30_000 });
    for (const width of [1440, 800, 520, 400]) {
      await page.viewport(width, 800);
      await page.fill(CODING_BOX, "顺便看看退出登录");
      await page.wait(`!(${BAR}).blocked.length`, { timeoutMs: 10_000 }).catch(() => undefined);
      const bar = await page.evaluate<Bar>(BAR);
      assert.deepEqual([bar.lock, bar.strip, bar.blocked], [lock, false, []], `${intent} at ${width}px`);
      if (lock) assert.ok(bar.choice, "a round that changes no files says so at every width");
    }
    await page.fill(CODING_BOX, ""); answer();
    await home.ended(ref);
    await page.wait(`!document.querySelector('${CODING_COMPOSER} [data-composer-stop]')`, { timeoutMs: 60_000 });
  }
});
