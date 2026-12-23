import assert from "node:assert/strict";
import test from "node:test";
import { CODING_PLUGIN_ID } from "@molis-ai/molis-work-plugin-coding";
import { pressReadLost } from "@molis-ai/molis-work-test-kit/browser";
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

test("words displaced by newer ones survive a reload: refused ones come back exactly, ones whose answer never came are not offered again", { timeout: 300_000 }, async t => {
  const { home, page, frame, id } = await openConversation(t, () => cogniaModelResponse("好的。"));
  const box = `document.querySelector('${CODING_BOX}').value`, restore = `${CODING_COMPOSER} [data-composer-status-action="restore"]`, refused = "先改登录\n\n  有效期七天 ", later = "再看一眼导出";
  const held = async () => (await home.call<{ held_drafts: { text: string; input?: string }[] }>(home.project.project_id, "/api/plugins/" + CODING_PLUGIN_ID + "/sessions/" + id)).body.held_drafts;
  const texts = async (...expected: string[]) => until(async () => JSON.stringify((await held()).map(one => one.text)) === JSON.stringify(expected) || undefined);
  const hold = (how: "refuse" | "silent") => frame.evaluate(`(()=>{window.asked=0;window.go=null;const inner=window.fetch;window.fetch=async(input,init)=>{const path=String(input?.url||input);
    if(init?.method!=='POST'||!/\\/sessions\\/[^/]+\\/runs$/.test(path))return inner(input,init);
    if(${JSON.stringify(how)}==='silent')await inner(input,init);
    asked++;await new Promise(resolve=>{go=resolve;});
    return new Response(JSON.stringify({error:'这份材料读不出来',code:'coding.material_unreadable'}),{status:409,headers:{'content-type':'application/json'}});};})()`);
  const send = async () => { await page.wait(`!document.querySelector('${CODING_SEND}').disabled`, { timeoutMs: 30_000 }); await page.evaluate(`document.querySelector('${CODING_SEND}').click()`); await until(async () => await frame.evaluate<number>("asked") === 1 || undefined); };
  const reload = async () => {
    await page.evaluate("window.beforeReload=true");
    await page.command("Page.reload");
    // A wait begun in the page that is leaving ends with it: begin it again in the one that came.
    const arrived = (): Promise<void> => page.wait(`!window.beforeReload && document.readyState==='complete'`, { timeoutMs: 60_000 })
      .catch(error => { if (pressReadLost(error)) return arrived(); throw error; });
    await arrived();
    await frame.waitFor(`document.querySelector('[data-coding-session="${id}"]')?.checkVisibility()`, 60_000);
    if (!await page.evaluate(CODING_OPEN)) await frame.click(`[data-coding-session="${id}"]`);
    await page.wait(CODING_OPEN, { timeoutMs: 60_000 });
  };
  await hold("refuse");
  await page.fill(CODING_BOX, refused);
  await send();
  await page.fill(CODING_BOX, later);
  await frame.evaluate("go()");
  await page.wait(`document.querySelector('${restore}')?.checkVisibility()`, { timeoutMs: 30_000 });
  await texts(refused);
  await until(async () => (await home.call<{ draft: string }>(home.project.project_id, "/api/plugins/" + CODING_PLUGIN_ID + "/sessions/" + id)).body.draft === later || undefined);
  await reload();
  await page.wait(`${box}===${JSON.stringify(later)} && document.querySelector('${restore}')?.checkVisibility()`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector('${restore}').click()`);
  assert.equal(await page.evaluate(box), refused, "the original words, exactly");
  await texts(later);

  // Taken by the Host, and the page goes before it hears so.
  await hold("silent");
  await send();
  await page.fill(CODING_BOX, "第三句");
  await until(async () => (await held()).some(one => one.text === refused && one.input) || undefined);
  await reload();
  await texts(later);
  await page.wait(`document.querySelector('${restore}')?.checkVisibility()`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector('${restore}').click()`);
  assert.equal(await page.evaluate(box), later, "only the words that never went are offered");
});

test("typing saves the words alone: what another window chose for the next round stays, and this page takes it over", { timeout: 180_000 }, async t => {
  const { home, page, frame, id, draft } = await openConversation(t, () => cogniaModelResponse("好的。"));
  const session = "/api/plugins/" + CODING_PLUGIN_ID + "/sessions/" + id;
  const pick = (name: string) => ({ ref: { subject: { kind: "todo.item", id: name }, pin: { mode: "current", read_revision: "r1" } }, title: name });
  const read = async () => (await home.call<{ materials: { title: string }[]; skills: unknown[]; draft: string }>(home.project.project_id, session)).body;
  const titles = async () => (await read()).materials.map(item => item.title);
  // Another window on the same session, as the service sees it.
  const elsewhere = async (body: object) => { const answer = await home.call(home.project.project_id, session, body, undefined, "PATCH"); assert.equal(answer.status, 200, JSON.stringify(answer.body)); };
  await frame.evaluate(`(()=>{window.saves=[];window.reads=0;window.asked=[];const inner=window.fetch;window.fetch=async(input,init)=>{const path=String(input?.url||input);
    if(init?.method==='PATCH'&&path.endsWith('/sessions/${id}'))saves.push(JSON.parse(init.body));
    if(init?.method==='POST'&&/\\/sessions\\/[^/]+\\/runs$/.test(path)){asked.push(JSON.parse(init.body));return new Response(JSON.stringify({error:'这份材料读不出来',code:'coding.material_unreadable'}),{status:409,headers:{'content-type':'application/json'}});}
    const answer=await inner(input,init);if((init?.method??'GET')==='GET'&&path.includes('/sessions/${id}?window='))reads++;return answer;};})()`);
  // Chosen on this page: it is sent and kept. The page takes only the answer to its own latest request, whatever number that one has.
  for (let ticket = 0; ticket < 5; ticket++) await frame.evaluate(`document.dispatchEvent(new CustomEvent('molis-work:knowledge-picked',{detail:${JSON.stringify({ request_id: `coding:${id}:${ticket}`, outcome: "confirmed", items: [pick("one")] })}}))`);
  await until(async () => (await titles()).join() === "one" || undefined);
  // The other window swaps it; then this page is typed into.
  await elsewhere({ materials: [pick("two")] });
  await page.fill(CODING_BOX, "看看登录入口");
  await until(async () => await draft() === "看看登录入口" || undefined);
  assert.deepEqual(await titles(), ["two"], "typing did not put the old choice back");
  const words = await frame.evaluate<Record<string, unknown>[]>("saves.filter(body=>body.draft==='看看登录入口')");
  assert.ok(words.length);
  for (const body of words) assert.deepEqual(Object.keys(body).filter(name => !["draft", "question_drafts", "expected_input_revision"].includes(name)), [], "only words are saved");
  // The next read takes the other window's choice over: the round is asked for with it.
  await frame.evaluate("reads=0");
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await until(async () => await frame.evaluate<number>("reads") > 0 || undefined);
  await page.wait(`!document.querySelector('${CODING_SEND}').disabled`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector('${CODING_SEND}').click()`);
  await until(async () => await frame.evaluate<number>("asked.length") === 1 || undefined);
  assert.deepEqual((await frame.evaluate<{ materials: { title: string }[] }[]>("asked"))[0]!.materials.map(item => item.title), ["two"]);
  assert.deepEqual(await titles(), ["two"]);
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

const ATTACH_PNG = (name: string) => `(async()=>{const c=document.createElement('canvas');c.width=c.height=4;const blob=await new Promise(done=>c.toBlob(done,'image/png'));
  const data=new DataTransfer();data.items.add(new File([blob],${JSON.stringify(name)},{type:'image/png'}));
  document.querySelector('${CODING_BOX}').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));})()`;

test("lost send that never reached the server preserves unsent words, attachments and restore across session switches without stranding check", { timeout: 300_000 }, async t => {
  const { page, frame, id, another } = await openConversation(t, () => cogniaModelResponse("好的。"));
  const other = await another("Another session");
  const box = `document.querySelector('${CODING_BOX}').value`;
  const pictures = `document.querySelectorAll('${CODING_COMPOSER} [data-composer-remove]').length`;
  const open = async (session: string) => {
    await page.evaluate("window.dispatchEvent(new Event('focus'))");
    await frame.waitFor(`document.querySelector('[data-coding-session="${session}"]')`, 60_000);
    await frame.click(`[data-coding-session="${session}"]`, 1, "center", 30_000);
    await frame.waitFor(`document.querySelector('[data-coding-session="${session}"]')?.getAttribute('aria-current')==='true'`, 60_000);
    await page.wait(CODING_OPEN, { timeoutMs: 60_000 });
  };
  await frame.evaluate(`(()=>{window.dropMode='';window.dropHold=null;window.sentRuns=[];const inner=window.fetch;
    window.fetch=async(input,init)=>{const path=String(input?.url||input);
      if(init?.method==='POST'&&/\\/sessions\\/[^/]+\\/runs$/.test(path)){
        const body=JSON.parse(init.body);
        if(window.dropMode==='drop-now'){window.dropMode='';throw new TypeError('connection dropped');}
        if(window.dropMode==='hold-drop'){window.dropMode='';await new Promise(resolve=>{window.dropHold=resolve;});throw new TypeError('connection dropped');}
        window.sentRuns.push(body);
      }
      return inner(input,init);
    };})()`);

  // Case 1: M1 with an attached picture drops before reaching the server; user types M2, switches A -> B -> A.
  await page.evaluate(ATTACH_PNG("shot.png"));
  await page.wait(`${pictures} === 1`, { timeoutMs: 30_000 });
  await page.fill(CODING_BOX, "第一条带图消息");
  await frame.evaluate("window.dropMode='drop-now'");
  await page.wait(`!document.querySelector('${CODING_SEND}').disabled`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector('${CODING_SEND}').click()`);
  await page.wait(`document.querySelector('${CODING_COMPOSER} [data-composer-status-action="check"]') !== null`, { timeoutMs: 30_000 });
  await page.fill(CODING_BOX, "先写第二条草稿");
  await open(other);
  await page.wait(`${box} === '' && ${pictures} === 0`, { timeoutMs: 30_000 });
  await open(id);
  // Returning reconciles !submitting -> "not-sent", never stranding "查一下", keeps M2, and offers Restore for M1 + shot.png.
  await page.wait(`${box} === '先写第二条草稿' && document.querySelector('${CODING_COMPOSER} [data-composer-status-action="restore"]') !== null && !document.querySelector('${CODING_COMPOSER} [data-composer-status-action="check"]')`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector('${CODING_COMPOSER} [data-composer-status-action="restore"]').click()`);
  await page.wait(`${box} === '第一条带图消息' && ${pictures} === 1`, { timeoutMs: 30_000 });
  await page.wait(`!document.querySelector('${CODING_SEND}').disabled`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector('${CODING_SEND}').click()`);
  await frame.waitFor("document.querySelectorAll('[data-run]').length === 1 && document.querySelectorAll('[data-run] .coding-run-card').length === 1", 60_000);
  const firstRun = await frame.evaluate<{ task?: string; images?: unknown[] }>("window.sentRuns[0]");
  assert.equal(firstRun.task, "第一条带图消息");
  assert.equal(firstRun.images?.length, 1, "retained image attachment survives session switch and resends");

  // Case 2: M3 with picture is in-flight when user switches to B, drops while away before hitting server, then returns to A.
  await page.fill(CODING_BOX, "离场失败带图");
  await page.evaluate(ATTACH_PNG("away.png"));
  await page.wait(`${pictures} === 1`, { timeoutMs: 30_000 });
  await frame.evaluate("window.dropMode='hold-drop'");
  await page.wait(`!document.querySelector('${CODING_SEND}').disabled`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector('${CODING_SEND}').click()`);
  await until(() => frame.evaluate<boolean>("Boolean(window.dropHold)"));
  await open(other);
  await page.wait(`${box} === '' && ${pictures} === 0`, { timeoutMs: 30_000 });
  await frame.evaluate("window.dropHold(); window.dropHold = null;");
  await open(id);
  await page.wait(`${box} === '离场失败带图' && ${pictures} === 1 && !document.querySelector('${CODING_COMPOSER} [data-composer-status-action="check"]')`, { timeoutMs: 30_000 });
  await page.wait(`!document.querySelector('${CODING_SEND}').disabled`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector('${CODING_SEND}').click()`);
  await frame.waitFor("document.querySelectorAll('[data-run]').length === 2 && document.querySelectorAll('[data-run] .coding-run-card').length === 2", 60_000);
  const secondRun = await frame.evaluate<{ task?: string; images?: unknown[] }>("window.sentRuns[1]");
  assert.equal(secondRun.task, "离场失败带图");
  assert.equal(secondRun.images?.length, 1, "away-failed image attachment is auto-recovered and resends");
});

test("first-chunk data-streamed reveal, prep-fold toggle persistence, historical >300px user fold with beforematch, and step focus isolation", { timeout: 300_000 }, async t => {
  let turn = 0;
  let releaseStream = () => {};
  const streamGate = new Promise<void>(resolve => { releaseStream = resolve; });
  t.after(() => releaseStream());
  const sseEvent = (type: string, value: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`;
  const { page, frame, id, another } = await openConversation(t, async request => {
    turn += 1;
    if (turn === 1) {
      const tool = request.tools?.find(one => one.name === "context-remaining")
        ?? request.tools?.find(one => one.name === "board-open");
      assert.ok(tool, `expected a read-only or board tool in ${JSON.stringify(request.tools?.map(one => one.name))}`);
      const input = tool.name === "board-open"
        ? { id: "cui-step", title: "Verify CUI step", onFailure: "block-for-human" }
        : {};
      // Emit text + tool_use in turn 1 so the first streamed assistant turn lands while the round stays running into turn 2.
      const body = [
        sseEvent("message_start", { message: { id: "msg_stream_1", type: "message", role: "assistant", model: "fixture-model", content: [], stop_reason: null, usage: { input_tokens: 40, output_tokens: 0 } } }),
        sseEvent("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
        sseEvent("content_block_delta", { index: 0, delta: { type: "text_delta", text: "第一段流式回复内容" } }),
        sseEvent("content_block_stop", { index: 0 }),
        sseEvent("content_block_start", { index: 1, content_block: { type: "tool_use", id: "call-cui-1", name: tool.name, input: {} } }),
        sseEvent("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } }),
        sseEvent("content_block_stop", { index: 1 }),
        sseEvent("message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 15 } }),
        sseEvent("message_stop", {}),
      ].join("");
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    }
    await streamGate;
    return cogniaModelResponse("最终完整回复内容。");
  });
  const other = await another("Other conversation");
  const open = async (session: string) => {
    await page.evaluate("window.dispatchEvent(new Event('focus'))");
    await frame.waitFor(`document.querySelector('[data-coding-session="${session}"]')`, 60_000);
    await frame.click(`[data-coding-session="${session}"]`, 1, "center", 30_000);
    await frame.waitFor(`document.querySelector('[data-coding-session="${session}"]')?.getAttribute('aria-current')==='true'`, 60_000);
    await page.wait(CODING_OPEN, { timeoutMs: 60_000 });
  };
  const longMessage = Array.from({ length: 24 }, (_, index) => `历史长消息第 ${index + 1} 段，用于验证超过三百像素的历史用户消息折叠与查词展开能力。`).join("\n\n");
  await page.fill(CODING_BOX, longMessage);
  await page.wait(`!document.querySelector('${CODING_SEND}').disabled`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector('${CODING_SEND}').click()`);

  // CUI-03: the very first streamed chunk marks data-streamed while the round is running.
  await frame.waitFor("Boolean([...document.querySelectorAll('.coding-turn[data-kind=assistant][data-streamed]')].find(n => n.textContent.includes('第一段流式回复内容')))", 60_000);
  releaseStream();
  await frame.waitFor("Boolean(document.querySelector('[data-run] .coding-run-card')) && !document.querySelector('.coding-turn[data-kind=assistant].is-writing')", 60_000);
  assert.match(await frame.evaluate<string>("[...document.querySelectorAll('.coding-turn[data-kind=assistant]')].map(n => n.textContent).join('\\n')"), /最终完整回复内容。/u);

  // Newly sent >300px user message stays unfolded while the user stays in this session.
  const freshState = await frame.evaluate<{ fresh: boolean; folded: boolean; height: number }>("(()=>{const n=document.querySelector('[data-run] .coding-turn[data-kind=user]');return {fresh:n.hasAttribute('data-fresh'),folded:n.hasAttribute('data-folded'),height:n.getBoundingClientRect().height};})()");
  assert.ok(freshState.height > 300, `expected tall user turn >300px, got ${freshState.height}`);
  assert.equal(freshState.fresh, true);
  assert.equal(freshState.folded, false, "newly sent message must never auto-fold");

  // CUI-04: timeline tool rows carry data-mw-step and track focus via data-step-focus.
  await frame.waitFor("Boolean(document.querySelector('.coding-activity .coding-tool[data-mw-step]'))", 30_000);
  const stepFocus = await frame.evaluate<{ focused: boolean; blurred: boolean }>(`(()=>{
    const group = document.querySelector('.coding-activity');
    if (group) group.open = true;
    const step = document.querySelector('.coding-tool[data-mw-step]');
    const target = step?.querySelector('summary') ?? step;
    target?.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    const focused = Boolean(step?.hasAttribute('data-step-focus'));
    target?.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
    const blurred = !step?.hasAttribute('data-step-focus');
    return { focused, blurred };
  })()`);
  assert.deepEqual(stepFocus, { focused: true, blurred: true });

  // CUI-06 (prep-fold): auto-open via toggle (as Chromium ⌘F does) persists across redraws.
  await frame.waitFor("Boolean(document.querySelector('[data-coding-prep]'))", 30_000);
  await frame.evaluate("(()=>{const p=document.querySelector('[data-coding-prep]');p.open=false;delete p.dataset.chosen;delete p.dataset.expectedOpen;})()");
  await frame.evaluate("document.querySelector('[data-coding-prep]').open = true");
  await frame.waitFor("document.querySelector('[data-coding-prep]')?.dataset.chosen === 'true'", 10_000);
  await page.evaluate("window.dispatchEvent(new Event('focus'))");
  await frame.waitFor("document.querySelector('[data-coding-prep]')?.open === true && document.querySelector('[data-coding-prep]')?.dataset.chosen === 'true'", 10_000);

  // CUI-06 / D-41: switching away and returning turns the tall user message into a historical message that folds >300px with hidden="until-found" and expands on beforematch.
  await open(other);
  await open(id);
  await frame.waitFor("Boolean(document.querySelector('[data-run] .coding-turn[data-kind=user][data-folded] [data-fold-tail][hidden=\"until-found\"]')) && Boolean(document.querySelector('[data-coding-msg-more]'))", 30_000);
  await frame.evaluate("document.querySelector('[data-run] .coding-turn[data-kind=user] [data-fold-tail]').dispatchEvent(new Event('beforematch', { bubbles: true }))");
  await frame.waitFor("!document.querySelector('[data-run] .coding-turn[data-kind=user]').hasAttribute('data-folded') && !document.querySelector('[data-run] .coding-turn[data-kind=user] [data-fold-tail]').hasAttribute('hidden')", 10_000);
  await frame.click("[data-coding-msg-more]");
  await frame.waitFor("document.querySelector('[data-run] .coding-turn[data-kind=user]').hasAttribute('data-folded')", 10_000);
});

test("an in-flight send in session A leaves session B controls enabled and allows sending in B concurrently", { timeout: 240_000 }, async t => {
  const { page, frame, id, another } = await openConversation(t, () => cogniaModelResponse("好的。"));
  const other = await another("Session B");
  const open = async (session: string) => {
    await page.evaluate("window.dispatchEvent(new Event('focus'))");
    await frame.waitFor(`document.querySelector('[data-coding-session="${session}"]')`, 60_000);
    await frame.click(`[data-coding-session="${session}"]`, 1, "center", 30_000);
    await frame.waitFor(`document.querySelector('[data-coding-session="${session}"]')?.getAttribute('aria-current')==='true'`, 60_000);
    await page.wait(CODING_OPEN, { timeoutMs: 60_000 });
  };
  await frame.evaluate(`(()=>{window.goA=null;const inner=window.fetch;
    window.fetch=async(input,init)=>{const path=String(input?.url||input);
      if(init?.method==='POST'&&path.endsWith('/sessions/${id}/runs')&&!window.goA){
        await new Promise(resolve=>{window.goA=resolve;});
      }
      return inner(input,init);
    };})()`);

  // Start sending in Session A and hold its POST /runs request in-flight.
  await page.fill(CODING_BOX, "会话 A 正在发送");
  await page.wait(`!document.querySelector('${CODING_SEND}').disabled`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector('${CODING_SEND}').click()`);
  await until(() => frame.evaluate<boolean>("Boolean(window.goA)"));

  // Switch to Session B while Session A's send is still in-flight: B's controls stay enabled and B can send immediately.
  await open(other);
  const bState = await page.evaluate<{ intentDisabled: boolean; boxDisabled: boolean }>(
    `(()=>{const intent=document.querySelector('${codingControl("intent")}');const box=document.querySelector('${CODING_BOX}');return {intentDisabled:Boolean(intent?.disabled),boxDisabled:Boolean(box?.disabled)};})()`,
  );
  assert.deepEqual(bState, { intentDisabled: false, boxDisabled: false }, "Session B composer and mode picker must stay enabled while Session A is sending");
  const workspaceDisabled = await frame.evaluate<boolean>("Boolean(document.querySelector('[data-coding-workspace-open]')?.disabled)");
  assert.equal(workspaceDisabled, false, "Session B workspace control must stay enabled while Session A is sending");

  await page.fill(CODING_BOX, "会话 B 并发发送");
  await page.wait(`!document.querySelector('${CODING_SEND}').disabled`, { timeoutMs: 30_000 });
  await page.evaluate(`document.querySelector('${CODING_SEND}').click()`);
  await frame.waitFor("document.querySelector('[data-run] .coding-turn[data-kind=user]')?.textContent.includes('会话 B 并发发送') && Boolean(document.querySelector('[data-run] .coding-run-card'))", 60_000);

  // Release Session A's held request and verify Session A's round completes cleanly too.
  await frame.evaluate("window.goA()");
  await open(id);
  await frame.waitFor("document.querySelector('[data-run] .coding-turn[data-kind=user]')?.textContent.includes('会话 A 正在发送') && Boolean(document.querySelector('[data-run] .coding-run-card'))", 60_000);
});
