import { pageText } from "./fixtures/page-text.js";
import test from "node:test";
import assert from "node:assert/strict";
import { CURRENT_WORK } from "./fixtures/assistant-current-work.js";
import { replayWork } from "./fixtures/assistant-stream-replay.js";

test("CUI-04/10/16: 15 sources, three Skills, 28 calls and two explanations stay in one live process", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t);
  if (!browser) return;
  const { evaluate, waitFor, click } = browser;
  const line = "[data-assistant-thread] .mw-process", header = line + " .mw-process__line";
  await evaluate(`(() => {
    const round = sample.rounds.at(-1);
    const user = round.turns[0];
    const speak = (sequence, text) => ({ turn_id: "t"+sequence, kind:"assistant", sequence, text, html: "<p>" + text + "</p>" });
    const skills = ["核对新用户", "比对基期", "整理周报"];
    const activity = Array.from({length: 28}, (_, i) => ({
      call_id: "c" + i, target: i < 15 ? "材料 " + (i+1) : i < 18 ? skills[i-15] : i === 27 ? "本周小结" : "记录 " + i,
      state: i === 3 ? "failed" : i === 7 ? "unknown" : i === 27 ? "started" : "completed",
      verb: i < 15 ? "read" : i < 18 ? "skill" : "lookup", sequence: (i+1)*10,
      ...(i < 15 ? { read_material_id: "m" + i } : {}),
      ...(i === 3 ? { failure: {kind:"forbidden"}, detail:"source-refused" } : {}),
      ...(i === 7 ? { detail:"未得到回执" } : {}),
      ...(i >= 15 && i < 18 ? {skill:{name:skills[i-15],mode:"inline",source:"model",status:"succeeded",id:"s"+i,revision:3}} : {})
    }));
    sample.work.state="running";
    Object.assign(round, { phase:"running", turns:[{...user, sequence:0}], activity:[{...activity[0],state:"started"}] });
    snapshot();
    window.batch = () => {
      round.turns.push(speak(25,"本周只统计了新用户。"),speak(135,"两周的口径不同，不能计算整体增长。"));
      round.activity = activity;
      roundFrame([{type:"turns",tail:{from:1,entries:round.turns.slice(1)}},{type:"activity-upsert",tail:{from:0,entries:activity}}]);
    };
    window.steps = () => [...document.querySelectorAll('${line} .mw-process__step')];
  })()`);
  await waitFor(`document.querySelector('${header} .mw-state-ring')`);
  await evaluate(`window.fold = document.querySelector('${line} details'); batch()`);
  await waitFor("steps().length === 28");
  const replies = "[data-assistant-thread] [data-reply-id]";
  assert.deepEqual(await evaluate(`[document.querySelectorAll('${line}').length, fold.isConnected, fold.open, fold.closest('.mw-process').dataset.state,
    Array.from(document.querySelectorAll('${replies}'),node=>node.textContent)]`), [1, true, false, "live", ["本周只统计了新用户。","两周的口径不同，不能计算整体增长。"]]);
  const text = () => evaluate<string>(`document.querySelector('${header}').innerText`);
  assert.match(await text(), /本周小结/, "the line says what is being done now");
  assert.match(await text(), /2 项未能读取$/, "and, before the line is opened, that two reads came to nothing (CUI-10)");
  assert.doesNotMatch((await text()).replace(/2 项未能读取$/, ""), /\d|失败|未/, "it neither counts calls nor calls a read that missed a failure");
  await browser.setViewport(320, 850, true);
  await browser.command("Emulation.setTouchEmulationEnabled", { enabled: true }, browser.sessionId);
  await waitFor("innerWidth === 320 && matchMedia('(hover:none)').matches && !fold.open");
  assert.deepEqual(await evaluate(`(() => { const box = document.querySelector('${header}').getBoundingClientRect(); return [box.height >= 44, box.left >= 0, box.right <= innerWidth]; })()`), [true, true, true]);
  await click(header);
  await waitFor("fold.open && steps().every(row => row.getClientRects().length > 0)");
  assert.deepEqual(await evaluate(`["核对新用户","比对基期","整理周报"].map(name=>steps().some(row=>row.innerText.includes(name)))`), [true,true,true]);
  const step = (key: string) => evaluate<string>(`steps().find(row => row.dataset.readingKey === ${JSON.stringify(key)}).innerText`);
  assert.match(await step("40:c3"), /材料 4[\s\S]*没有读取权限/);
  assert.doesNotMatch(await step("40:c3"), /source-refused/, "why, in words for a person");
  // A repeat, a repaint and a step that ends leave the line, its open steps and the focus where they are.
  await evaluate(`(() => {
    window.summary = fold.querySelector("summary"); summary.focus();
    snapshot();
    roundFrame([{type:"activity-upsert",tail:{from:28,entries:[sample.rounds.at(-1).activity[7]]}}],0);
    const calls = sample.rounds.at(-1).activity;
    const final = {...calls[27], state:"completed", at:new Date(Date.now()-17_000).toISOString()};
    calls[27]=final;
    roundFrame([{type:"activity-upsert",tail:{from:27,entries:[final]}}]);
  })()`);
  await waitFor(`!document.querySelector('${header}').innerText.includes("本周小结")`);
  const status = "document.querySelector('[data-assistant-thread] .assistant-round-status')";
  assert.equal(await evaluate(`${status}.checkVisibility()`), false, "nothing is said about waiting in the first 20 s");
  await waitFor(`${status}.checkVisibility() && ${status}.innerText.includes('00:')`, 15_000);
  assert.deepEqual(await evaluate(`[fold.isConnected,fold.open,document.activeElement===summary,steps().length,document.querySelectorAll('${line}').length]`), [true,true,true,28,1]);
  await evaluate(`(() => {
    const retry={...sample.rounds.at(-1).activity[3],call_id:"real-retry",sequence:290,state:"completed",failure:undefined,detail:undefined};
    roundFrame([{type:"activity-upsert",tail:{from:28,entries:[retry]}},{type:"phase",phase:"awaiting-review"}]);
  })()`);
  await waitFor(`document.querySelector('${line}').dataset.state === 'waiting' && steps().length === 29`);
  await evaluate(`(() => {
    const retry = {...sample.rounds.at(-1).activity[3], sequence:300, state:"completed", failure:undefined, detail:undefined};
    roundFrame([{type:"activity-upsert",tail:{from:29,entries:[retry]}}]);
    roundFrame([{type:"activity-upsert",tail:{from:30,entries:[retry]}}],0);
  })()`);
  await waitFor("steps().length === 30");
  assert.deepEqual(await evaluate(`["40:c3","300:c3"].map(key => steps().find(row => row.dataset.readingKey === key).dataset.state ?? "done")`), ["failed", "done"], "a call id used twice is two steps");
  await evaluate("roundFrame([{ type:'phase',phase:'completed' }])");
  await waitFor(`document.querySelector('${line}').dataset.state === 'ended'`);
  assert.match(await text(), /读取了 14 份资料.*2 项未能读取/u, "what was read, and what could not be");
  assert.equal(await evaluate("document.querySelector('[data-assistant-thread] :is(.mw-made,.mw-unsettled)')"), null, "a read that missed is the answer's to explain, not a task for the person");
  assert.equal(await evaluate("fold.isConnected && fold.open"), true, "what the person opened stays open");
  assert.equal(await evaluate("window.connections"),1);
  await click(header);
  await waitFor("innerWidth === 320 && matchMedia('(hover:none)').matches && !fold.open");
  const [copy, menus] = await evaluate<[string, string]>(`(() => {
    const button = name => '[data-assistant-thread] button[aria-label="' + CSS.escape(name) + '"]';
    return [button(globalThis.t.text('common.control.copy')), '[data-assistant-thread] [aria-haspopup=menu]'];
  })()`);
  const tools = await evaluate(`(() => {
    const copies = document.querySelectorAll(${JSON.stringify(copy)}), extraMenus = document.querySelectorAll(${JSON.stringify(menus)});
    const target = (key, box) => key.checkVisibility({ opacityProperty: true }) && key.querySelector('svg')?.getBBox().width > 0
      && !!key.ariaLabel && box.width >= 44 && box.height >= 44;
    const checks = Array.from(document.querySelectorAll('${replies}'), (reply, i) => {
      const words = reply.getBoundingClientRect(), action = copies[i].getBoundingClientRect();
      return {
        copy: target(copies[i], action),
        beside: action.left >= words.right && action.right <= innerWidth && action.top < words.bottom && action.bottom > words.top,
      };
    });
    return [copies.length, extraMenus.length, checks];
  })()`);
  const one = { copy: true, beside: true };
  assert.deepEqual(tools, [2, 0, [one, one]], "each reply keeps only the daily copy target beside its text, with no reply menu");
  await evaluate(`Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async text => { window.copied = text; } })`);
  await click(copy);
  await waitFor(`window.copied === '本周只统计了新用户。' && document.querySelector(${JSON.stringify(copy)}).dataset.copy === 'done'`);
});

test("CUI-01: a completed change invalidates its surfaces once per distinct attempt, including reused ids", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t);
  if (!browser) return;
  const { evaluate, waitFor } = browser;
  await evaluate(`(() => {
    window.receipts = [];
    window.addEventListener("molis:assistant-effect", event => receipts.push(event.detail.capability_id));
    sample.work.state = "running";
    const round = sample.rounds.at(-1);
    const first = { call_id:"save", verb:"change", target:"周报", capability_id:"draft.save", state:"completed", sequence:4 };
    Object.assign(round, {phase:"running", activity:[first]});
    snapshot();
    window.nextAttempt = () => {
      const second = {...first, sequence:5};
      round.activity.push(second);
      roundFrame([{type:"activity-upsert",tail:{from:1,entries:[second]}}]);
      roundFrame([{type:"activity-upsert",tail:{from:2,entries:[second]}}],0);
      snapshot();
    };
  })()`);
  await waitFor("receipts.length > 0");
  await evaluate("nextAttempt()");
  await waitFor("receipts.length > 1 && document.querySelectorAll('[data-assistant-thread] .mw-process__step').length === 2");
  assert.deepEqual(await evaluate("receipts"), ["draft.save", "draft.save"]);
});

test("an explicit retry of a failed read on a healthy stream waits for a new snapshot and never resends", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t);
  if (!browser) return;
  const { evaluate, click, waitFor } = browser;
  const retry = "[data-assistant-block=attention] .assistant-side-action";
  await evaluate("sample.memory_candidates = null; snapshot()");
  await click("[data-assistant-more]");
  await click("[data-info-details-open]");
  await waitFor(`document.querySelector('${retry}')?.offsetWidth`);
  const requests = browser.model!.requests.length;
  await evaluate("sample.memory_candidates = []");
  await click(retry);
  await waitFor(`connections === 2 && liveConnections === 1 && !document.querySelector('${retry}')`);
  assert.equal(await evaluate("document.querySelector('[data-info-details]').hidden"), false);
  assert.equal(browser.model!.requests.length, requests);
});

test("a delayed page reply cannot roll the streamed answer back; an executor handover keeps this work and draft", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t);
  if (!browser) return;
  const { evaluate, waitFor, workId } = browser;
  await evaluate(`(() => {
    const previous = window.molisWorkUiTransport, before = JSON.stringify(sample);
    const target = '/api/assistant/works/' + sample.work.work_id;
    window.molisWorkUiTransport = (input, init) => {
      const path = new URL(input, location.href).pathname;
      if (path.endsWith(target + '/results')) return new Promise(resolve => {
        window.reply = () => resolve(new Response(before, { headers:{ 'content-type':'application/json' } }));
      });
      if (path.endsWith(target)) {
        const after = structuredClone(sample);
        after.work.executor = {kind:"plugin",plugin_id:"desk",title:"新执行方",session_id:"delegated"};
        return Promise.resolve(Response.json(after));
      }
      return previous(input, init);
    };
    const detail = { work_id:sample.work.work_id, source:{surface:'desk'}, purpose:'reply', message_id:'page-receipt',
      object:{kind:'note',id:'one'} };
    window.dispatchEvent(new CustomEvent("molis:assistant-message", { detail }));
  })()`);
  await waitFor("window.reply");
  const words = "在请求发出以后到账";
  await evaluate(`(() => {
    const last = sample.rounds.at(-1).turns.at(-1);
    last.text = "${words}"; last.html = "<p>${words}</p>"; snapshot();
  })()`);
  const visible = `document.querySelector('[data-assistant-thread]').innerText.includes('${words}')`;
  await waitFor(visible);
  await evaluate("reply();new Promise(resolve => requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
  assert.equal(await evaluate(visible), true);
  assert.equal(await evaluate("connections"), 1);
  await evaluate(`(() => {
    const input = document.querySelector("[data-assistant-composer] textarea");
    input.value = "仍在写的补充"; input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    emitFrame({type:'end'});
  })()`);
  await waitFor("liveConnections === 0 && document.querySelector('[data-assistant-meta]').textContent.includes('新执行方')");
  assert.equal(await evaluate("document.querySelector('[data-assistant-composer] textarea').value"), "仍在写的补充");
  // The new executor uses ordinary reads. A focus read sent before a reply
  // reaches the page afterwards, with the same work revision and older content.
  await evaluate(`(() => {
    const previous = window.molisWorkUiTransport, target = '/api/assistant/works/' + sample.work.work_id;
    const view = structuredClone(sample);
    view.work.executor = {kind:"plugin",plugin_id:"desk",title:"新执行方",session_id:"delegated"};
    window.molisWorkUiTransport = (input, init) => {
      const path = new URL(input, location.href).pathname;
      if (path.endsWith(target)) {
        const old = Response.json(view);
        return new Promise(resolve => { window.releaseRead = () => resolve(old); });
      }
      if (path.endsWith(target + '/results')) {
        const turn = view.rounds.at(-1).turns.at(-1);
        turn.text = '执行方刚交回的结果'; turn.html = '<p>' + turn.text + '</p>';
        return Promise.resolve(Response.json(view));
      }
      return previous(input, init);
    };
    window.dispatchEvent(new Event('focus'));
  })()`);
  await waitFor("window.releaseRead");
  await evaluate(`window.dispatchEvent(new CustomEvent("molis:assistant-message", { detail: {
    work_id:sample.work.work_id, source:{surface:'desk'}, purpose:'reply', message_id:'after-handover', object:{kind:'note',id:'two'}
  } }))`);
  const latest = "document.querySelector('[data-assistant-thread]').innerText.includes('执行方刚交回的结果')";
  await waitFor(latest);
  assert.equal(await evaluate(`new Promise(resolve => {
    const end = performance.now() + 500;
    releaseRead();
    const look = () => {
      if (!(${latest})) resolve(false);
      else if (performance.now() < end) requestAnimationFrame(look);
      else resolve(true);
    };
    look();
  })`), true, "the late read never replaces the newer result");
  assert.equal(await evaluate(CURRENT_WORK), workId);
  assert.equal(browser.model!.requests.length, 1);
});

test("CUI-26: a change nobody saw end is said outside the folded line with its own check, whatever its name is, and is settled in place", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t); if (!browser) return;
  const { evaluate, waitFor, click } = browser;
  await browser.setViewport(320, 840);
  const target = "需要核对的本周原始材料".repeat(12) + ".txt";
  const open = "[data-assistant-thread] .mw-unsettled";
  await evaluate(`(() => {
    const round = sample.rounds.at(-1);
    const target = ${JSON.stringify(target)};
    window.operation = { call_id: "save", sequence: 3, verb: "change", target, state: "unknown" };
    sample.work.state = "running";
    Object.assign(round, { phase: "running", activity: [operation] });
    snapshot();
  })()`);
  await waitFor("document.querySelector('[data-assistant-thread] .mw-process[data-state=live]')");
  assert.equal(await evaluate(`document.querySelector('${open}')`), null, "the round is still at it: nothing is left to the person yet");
  await evaluate(`sample.work.state = "needs-check"; sample.rounds.at(-1).phase = "reconcile-required"; snapshot()`);
  await waitFor(`document.querySelector('${open} [data-check-step]')?.checkVisibility()`);
  assert.deepEqual(await evaluate(`(() => {
    const row = document.querySelector('${open}'), box = row.getBoundingClientRect(), key = row.querySelector('[data-check-step]').getBoundingClientRect();
    return [row.innerText.includes(operation.target), row.scrollWidth <= row.clientWidth, box.right <= innerWidth, key.left >= 0 && key.right <= innerWidth, !document.querySelector('[data-assistant-thread] .assistant-round-status').checkVisibility()];
  })()`), [true, true, true, true, true], "the whole name and the button are read at 320 px, and the doubt is said once");
  await evaluate(`document.querySelector('${open} [data-check-step]').focus()`);
  await click(open + " [data-check-step]");
  await waitFor(`document.querySelector('${open}').innerText.includes(${JSON.stringify(pageText("zh")("common.reading.no-word", { what: pageText("zh")("workbench.assistant-process.change.bare") + " " + target }))}) && document.querySelector('${open} [data-check-step]')`);
  assert.equal(await evaluate(`document.querySelector('${open}').contains(document.activeElement)`), true, "asking again is one press away");
  await evaluate(`roundFrame([{type: "activity-upsert", tail: {from: 0, entries: [{...operation, settled: "not-run"}]}}])`);
  await waitFor(`document.querySelector('${open}') && !document.querySelector('${open} [data-check-step]')`);
  assert.equal(await evaluate(`document.querySelector('${open}').innerText.includes(operation.target)`), true, "the answer stands where the doubt was");
  assert.equal(await evaluate("document.activeElement !== document.body"), true, "the focus is still in the conversation");
  assert.equal(browser.model!.requests.length, 1, "reading the receipt never retries the original action");
});

test("CUI-26: a round in doubt whose record names no step still says so", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t); if (!browser) return;
  const { evaluate, waitFor } = browser;
  await evaluate(`sample.work.state = "needs-check"; Object.assign(sample.rounds.at(-1), { phase: "reconcile-required", activity: [{ call_id: "r", sequence: 3, verb: "read", target: "材料", state: "completed" }] }); snapshot()`);
  await waitFor("document.querySelector('[data-assistant-thread] .assistant-round-status')?.innerText.includes('先核对')");
});

test("CUI-16: automatic handbacks keep reports, supplements and replies in place without another opening", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t);
  if (!browser) return;
  const { evaluate, waitFor } = browser;
  await evaluate(`(() => {
    const add = (run_id, trigger, turns) => sample.rounds.push({
      run_id, phase: "completed", text: "回传", written_by: "host", trigger,
      started_at: sample.rounds[0].started_at, context:null, turns, awaiting_input:[], materials:[], activity:[]
    });
    const start = { kind: "user", turn_id: "a", text: "回传" };
    const reply = { kind: "assistant", turn_id: "b", text: "回传", html: "<p>回传</p>" };
    add("scheduled", undefined, [start, reply]);
    add("question", "subtask-update", [start, reply]);
    add("report", "subtask-update", [start,
      { kind:"notice", turn_id:"n", text:"支付 120 笔" },
      { ...start, turn_id:"s", steer:{key:"send.keep", state:"applied"} }, reply]);
    sample.work.state = "completed";
    snapshot();
  })()`);
  await waitFor(`document.querySelector('[data-round="report"] .assistant-msg--assistant')`);
  const messages = () => evaluate(`["scheduled","question","report"].map(id => {
    const round = document.querySelector('[data-round="'+id+'"]');
    return [!!round.querySelector('.assistant-round-time'), ...Array.from(round.querySelectorAll('.assistant-msg'), n => n.textContent)];
  })`);
  const expected = [[true, "回传", "回传"], [false, "回传"], [false, "支付 120 笔", "回传", "回传"]];
  assert.deepEqual(await messages(), expected);
  await evaluate(`(() => {
    sample.rounds.at(-1).turns.push({kind:"notice",turn_id:"late",text:"退款还在核对"});
    snapshot(); snapshot();
  })()`);
  await waitFor(`document.querySelector('[data-round="report"]').innerText.includes("退款还在核对")`);
  assert.deepEqual(await messages(), [expected[0], expected[1], [...expected[2]!, "退款还在核对"]]);
});

test("CUI-04: opening the last process brings its steps into view once, then leaves the reader in place", async t => {
  const page = await replayWork(t, "project", "ja");
  if (!page) return;
  const { evaluate, waitFor, click } = page;
  const summary = "[data-assistant-thread] .mw-process__line";
  await page.setViewport(390, 844, true);
  await waitFor("innerWidth === 390");
  await evaluate(`(() => {
    const round = sample.rounds[0];
    sample.work.state = "completed";
    Object.assign(round, { phase: "completed", activity: ["file-list", "file-read"].map((verb, index) => ({
      call_id: "step" + index, verb, target: index ? "README.md" : "docs", state: "completed", sequence: (index+1)*10
    })), turns: [{turn_id:"request", text:"資料を確認してください。", kind:"user", sequence:0}] });
    snapshot();
    window.talk = document.querySelector("[data-assistant-thread]");
    window.inView = node => {
      const item = node.getBoundingClientRect(), area = talk.getBoundingClientRect();
      return item.height > 0 && item.top >= area.top - 1 && item.bottom <= area.bottom + 1;
    };
  })()`);
  await waitFor("talk.dataset.follow === 'following' && talk.querySelectorAll('.mw-process__step').length === 2 && !talk.querySelector('.mw-process details').open");
  await click(summary);
  const settle = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
  await settle();
  assert.deepEqual(await evaluate(`[talk.dataset.follow, ...[...talk.querySelectorAll(".mw-process__line,.mw-process__step")].map(inView)]`),
    ["detached", true, true, true], "both steps fit under their summary, above the input");
  const before = await evaluate<number>(`talk.querySelector(".mw-process__line").getBoundingClientRect().top`);
  await evaluate(`(() => {
    const round = sample.rounds[0];
    round.turns.push({turn_id:"answer", text:"読みました。", html:"<p>読みました。</p>", kind:"assistant", sequence:30});
    snapshot();
  })()`);
  await waitFor("talk.querySelector('[data-reply-id]')");
  await settle();
  assert.equal(await evaluate("talk.dataset.follow"), "detached");
  assert.equal(await evaluate("talk.querySelector('.mw-process details').open"), true);
  assert.ok(Math.abs(await evaluate<number>("talk.querySelector('.mw-process__line').getBoundingClientRect().top") - before) <= 1);
});
