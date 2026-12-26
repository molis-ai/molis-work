import test from "node:test";
import assert from "node:assert/strict";
import { pageText } from "./fixtures/page-text.js";
import { replayWork } from "./fixtures/assistant-stream-replay.js";

const tasks = `(() => {
  const session_id = sample.work.session_id, run_id = sample.rounds.at(-1).run_id;
  const task = (id, title, state, parent) => ({ id, title, state, parent, generation: 1, title_from:"ai",
    holder:{kind:"session",relation:"self",session_id}, attempt:{session_id,run_id,commands:[],checkpoints:[]},
    ...(state==="running" ? {started_at_ms:Date.now()-70_000} : {}) });
  const lines = [
    task("prep","整理材料","done"),
    ...Array.from({length:8},(_,i)=>task("p"+i,"材料 "+(i+1),"done","prep")),
    task("build","核对统计口径","running"),
    ...Array.from({length:3},(_,i)=>task("b"+i,"检查 "+(i+1),"done","build")),
    task("group","比对每周的记录","running","build"),
    task("a","本周记录","done","group"),task("b","上周记录","skipped","group"),
    task("c","核对订单","running","group"),task("d","核对订单","waiting","group"),
    task("e","来源权限","failed","group"),task("f","发送记录","checking","group"),
    task("final","发出周报","queued"),
    ...Array.from({length:9},(_,i)=>task("q"+i,"通知 "+(i+1),"queued","final")),
  ];
  window.lines = lines;
  window.board = (version, tasks=lines) => emitFrame({type:"board",board:{type:"view",view:{session_id,version,tasks}}});
  window.one = selector=>document.querySelector(selector);
  window.row = id=>one('.mw-task-line[data-task="'+id+'"]');
  window.size = () => ['.assistant-main','.assistant-side','[data-assistant-composer]'].flatMap(selector=>{
    const {x,y,height,width}=one(selector).getBoundingClientRect();
    return [x,y,height,width];
  });
  board(1,[]);
})()`;

test("CUI-20–23: 30 tasks with three layers, local tabs, late snapshots and stale attempts", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t);
  if (!browser) return;
  const { evaluate, waitFor, click, command, sessionId } = browser;
  await evaluate(tasks);
  await waitFor("one('[data-personal-thread]')");
  assert.deepEqual(await evaluate("[lines.length, !!one('.mw-tasks'), one('.assistant-board-ring').hidden, one('[data-info-tab=now]').offsetWidth]"), [30, false, true, 0]);
  await evaluate("board(2)");
  await waitFor("row('c')?.offsetWidth");
  // The answer ended. The work it set in motion still has open tasks and a decision.
  assert.equal(await evaluate("sample.work.state"), "completed");
  assert.equal(await evaluate("one('[data-assistant-head-note]').innerText"), "", "the answer is there and says itself; the heading does not claim the pending tasks are done (decision 120)");
  const notes = await evaluate<string[]>("['build','group','c','d','e','f'].map(id=>row(id).querySelector('.mw-task-line__note')?.innerText)");
  const text = pageText("zh");
  const alerts = [text("workbench.assistant-board.waiting"), text("workbench.assistant-board.failed"), text("workbench.assistant-board.checking")];
  assert.deepEqual(notes, ["4/8", "1/5", "1 分", ...alerts]);
  const counts = await evaluate<string>("one('.assistant-board-ring').getAttribute('aria-label')");
  const ringState = "['.assistant-board-ring', '.assistant-board-ring .mw-task-mark'].map(selector => one(selector).dataset.state)";
  assert.deepEqual(await evaluate(ringState), ["wait", "waiting"], "a decision takes precedence over the running task");
  for (const [state, n] of [[text("workbench.assistant-board.done"), 12], [text("workbench.assistant-board.running"), 1],
    [text("workbench.assistant-board.queued"), 9], [text("workbench.assistant-board.skipped"), 1], ...alerts.map(label => [label, 1] as const)] as const) {
    assert.ok(counts.includes(text("workbench.assistant-board.count", { state, n })), counts);
  }
  const layout = await evaluate<number[]>("size()");
  assert.equal(layout[2], 400);
  assert.ok(layout[4]! > layout[0]! + layout[3]!);
  assert.equal(await evaluate(`(() => {
    const first = one('.assistant-thread [data-round]').getBoundingClientRect();
    const task = row('prep').getBoundingClientRect();
    return first.width > 0 && task.width > 0 && first.top < task.bottom && first.bottom > task.top;
  })()`), true, "a short conversation starts alongside the first task when the board gives the panel its height");
  assert.deepEqual(await evaluate("['prep','p1','build+','b1','final','q1'].map(id=>!!row(id))"), [true, false, true, false, true, false]);
  await evaluate("row('build+').focus()");
  await click('[data-task="build+"]');
  await waitFor("row('b1')");
  assert.equal(await evaluate("document.activeElement === row('b0')"), true, "the first revealed task replaces its completion group in the tab order");
  await click('[data-task="group"]');
  await waitFor("!row('c')");
  const folded = await evaluate<string>("row('group').innerText");
  for (const alert of alerts) assert.ok(folded.includes(alert), folded);
  await evaluate(`row('group').focus()`);
  await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }, sessionId);
  await waitFor("row('c')");
  await evaluate("window.arc=row('c').querySelector('.mw-task-mark')");
  const motion = (value: string) => command("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value }],
  }, sessionId);
  const spinning = "getComputedStyle(arc, '::before').animationName !== 'none'";
  await motion("reduce");
  assert.equal(await evaluate(spinning), false, "the active mark must stay still with reduced motion");
  await motion("no-preference");
  assert.equal(await evaluate(spinning), true, "the running leaf uses the live board indicator");
  await evaluate("window.rotation=arc.getAnimations({subtree:true})[0]");
  assert.equal(await evaluate("!!rotation"), true);
  for (const id of ["c", "d", "e"]) {
    await click(`[data-task="${id}"]`);
    await waitFor(`row("${id}").getAttribute("aria-current")==="true"`);
    assert.deepEqual(await evaluate("size()"), layout);
    assert.equal(await evaluate("one('.assistant-record-path').innerText.includes('比对每周的记录')"), true);
  }
  assert.equal(await evaluate("document.querySelectorAll('.assistant-records [role=tab]').length"), 4);
  assert.equal(await evaluate("arc === row('c').querySelector('.mw-task-mark')"), true);
  assert.equal(await evaluate("arc.getAnimations({subtree:true}).includes(rotation)"), true, "opening records does not restart the mark");
  await click(".assistant-records .mw-record-tab:nth-child(2) [role=tab]");
  await waitFor("row('c').getAttribute('aria-current')");
  await evaluate("lines.find(t=>t.id==='c').generation++;board(5);board(4,[]);board(5)");
  await waitFor("one('.assistant-record-message').innerText.includes('重新开始')");
  assert.equal(await evaluate("one('.assistant-thread').offsetWidth"), 0);
  await click(".assistant-records [data-current] [data-record-close]");
  await waitFor("one('.assistant-thread').offsetWidth");
  assert.deepEqual(await evaluate("size()"), layout);
  await evaluate("emitFrame({type:'board',board:{type:'unreadable'}})");
  await waitFor("one('[data-board-retry]')?.offsetWidth > 0");
  assert.ok((await evaluate<string>("one('.assistant-board-ring').getAttribute('aria-label')")).includes(text("workbench.assistant-board.unreadable")));
  assert.equal(await evaluate("!!row('c') && !!one('.mw-tasks[data-offline]') && row('c').tagName !== 'BUTTON'"), true);
  assert.equal(await evaluate("getComputedStyle(row('c').querySelector('.mw-task-mark'), '::before').animationName"), "none", "an offline task cannot look live");
  assert.deepEqual(await evaluate(ringState), ["idle", "checking"], "stale progress must not light up the input as if the task were current");
  await click("[data-board-retry]");
  await waitFor("connections===2 && liveConnections===1");
  await evaluate("board(6)");
  await waitFor("!one('.mw-tasks[data-offline]') && row('c').tagName==='BUTTON'");
  assert.equal(await evaluate("document.querySelectorAll('[data-task=c]').length"), 1);
  const controls = `['.assistant-board-ring', '[data-assistant-composer] [data-composer-send]', '[data-assistant-composer] textarea'].map(selector=>{
    const node=one(selector), r=node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
  })`;
  assert.deepEqual(await evaluate(controls), [true,true,true]);
  for (const width of [600, 390, 320]) {
    await command("Emulation.setDeviceMetricsOverride", { width, height: 780, deviceScaleFactor: 1, mobile: width < 400 }, sessionId);
    await waitFor("one('.mw-task-glance')?.offsetWidth && !one('.assistant-side').offsetWidth");
    assert.deepEqual(await evaluate(controls), [true,true,true], "task ring, send and editor each own their hit target at " + width);
    const glance = await evaluate<string>("one('.mw-task-glance').innerText");
    for (const state of notes.slice(3)) assert.ok(glance.includes(state), "the collapsed board must name every exception: " + glance);
    assert.equal(await evaluate(`(() => {
      const button = one('.mw-task-glance'), label = button.querySelector('small'), title = label.previousElementSibling;
      return [title, label, button].every(node => node.offsetWidth > 0 && node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth);
    })()`), true);
    await click(".mw-task-glance");
    await waitFor("one('.assistant-main .mw-tasks')?.offsetWidth");
    assert.equal(await evaluate("one('.assistant-main').scrollWidth <= one('.assistant-main').clientWidth && row('c').getBoundingClientRect().right <= innerWidth"), true);
    assert.equal(await evaluate(`(() => {
      const group = one('.assistant-records').getBoundingClientRect();
      const active = one('.assistant-records [data-current]'), tab = active.querySelector('[role=tab]');
      const bounds = active.getBoundingClientRect();
      return tab.scrollWidth <= tab.clientWidth && bounds.left >= group.left && bounds.right <= group.right;
    })()`), true, "the tasks label and close button stay visible at " + width);
    // Earlier task records are still open. Reach both ends of the scrollable strip.
    await evaluate("one('.assistant-records [data-current] [role=tab]').focus()");
    await command("Input.dispatchKeyEvent", { type:"rawKeyDown", key:"Home", code:"Home", windowsVirtualKeyCode:36 }, sessionId);
    await waitFor("document.activeElement === one('.assistant-records [role=tab]')");
    assert.equal(await evaluate("one('.assistant-records [role=tab]').getBoundingClientRect().left >= one('.assistant-records').getBoundingClientRect().left"), true);
    await command("Input.dispatchKeyEvent", { type:"rawKeyDown", key:"End", code:"End", windowsVirtualKeyCode:35 }, sessionId);
    await waitFor("one('.assistant-main .mw-tasks')?.offsetWidth && document.activeElement === one('.assistant-records [data-current] [role=tab]')");
    await click(".assistant-records [data-current] [data-record-close]");
    await waitFor("one('.mw-task-glance')?.offsetWidth");
    assert.equal(await evaluate("document.activeElement === one('.mw-task-glance')"), true);
  }
  await evaluate("board(7, lines.filter(line => !['d', 'e', 'f'].includes(line.id)))");
  await waitFor("!row('d')");
  assert.deepEqual(await evaluate(ringState), ["run", "running"]);
  await evaluate("emitFrame({type:'clear'})");
  await waitFor("liveConnections === 0 && !one('[data-with-board]')");
  assert.equal(await evaluate("!!one('.mw-task-line, .assistant-records button,.assistant-board-ring[aria-label],.assistant-record-path button')"), false);
});

test("CUI-20: task states fit the project side column or open in place when space runs out", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t, "project");
  if (!browser) return;
  const { evaluate, waitFor, click, setViewport } = browser;
  await evaluate(tasks);
  await waitFor("one('[data-personal-thread]') && one('[data-work-state]')");
  // WLN-32: a handoff with no board binding stays beside its reply. A task
  // with the same title or local id is not evidence of ownership.
  await evaluate(`sample.delegated = [{ work_id: "c", title: "核对订单", state: "running",
    follow_ups: 0, created_at: sample.rounds.at(-1).started_at, line_event: true }]; snapshot()`);
  const where = `one('[data-assistant-thread] [data-placed-task="c"]')`;
  await waitFor(`${where}?.querySelector('[data-place-change]')?.checkVisibility()`);
  await evaluate("board(2)");
  await waitFor("row('c')?.offsetWidth");
  assert.deepEqual(await evaluate(`[${where}.previousElementSibling.matches('.assistant-round'),
    ${where}.querySelector('.work-reply-placed-where').innerText, ${where}.querySelector('[data-place-change]').checkVisibility()]`),
    [true, "新事件「核对订单」", true]);
  for (const width of [1440, 1280, 1024, 960, 390, 320]) {
    await setViewport(width, 780);
    // Two sizes can both be split. Let this resize reach the layout before checking the new right edge.
    await evaluate("new Promise(resolve => requestAnimationFrame(() => resolve(true)))");
    const beside = width >= 1280;
    await waitFor(`innerWidth === ${width} && one('[data-assistant-panel]').dataset.layout === '${beside ? "split" : "drawer"}'`);
    assert.deepEqual(await evaluate(`[
      one('.work-stack').offsetWidth, one('[data-work-state]').offsetWidth > 0,
      one('.assistant-side').offsetWidth > 0,
      [...document.querySelectorAll('.mw-task-glance')].filter(node => node.offsetWidth).length
    ]`), [0, true, beside, beside ? 0 : 1], `one circle at every width, and the board once, at ${width}`);
    // The list it opens says first how this conversation stands, and leads to its board.
    await click("[data-work-state]");
    await waitFor("one('[data-work-own] [data-board-open]')?.checkVisibility()");
    assert.match(await evaluate<string>("one('[data-work-own] [data-board-open]').innerText.replace(/\\s+/g, ' ')"), /^这段对话：.+ 12 \/ \d+$/u);
    await click("[data-work-state]");
    await waitFor("one('[data-work-pop]').hidden");
    if (beside) {
      assert.equal(await evaluate(`(() => {
        const side = one('.assistant-side').getBoundingClientRect(), panel = one('[data-assistant-panel]').getBoundingClientRect();
        return side.left > one('.assistant-main').getBoundingClientRect().right && side.right <= innerWidth && Math.abs(side.right - panel.right) <= 1;
      })()`), true, `the board reaches the edge of the conversation at ${width}`);
    } else {
      await click(".mw-task-glance");
      await waitFor("one('.assistant-main .mw-tasks')?.offsetWidth");
      assert.equal(await evaluate(`(() => {
        const strip = one('.assistant-records');
        const tabs = [...strip.querySelectorAll('[role=tab]')];
        return tabs.length === 2 && one('.assistant-records [role=tab]').getBoundingClientRect().left >= strip.getBoundingClientRect().left
          && tabs.every(tab => tab.offsetWidth && tab.scrollWidth <= tab.clientWidth) && strip.scrollWidth <= strip.clientWidth;
      })()`), true, "the conversation and board fit together before opening more records at " + width);
    }
    assert.equal(await evaluate(`(() => {
      const note = row('c').querySelector('.mw-task-line__note'), tasks = note.closest('.mw-tasks');
      return note.offsetWidth > 0 && note.getBoundingClientRect().right <= innerWidth && tasks.scrollWidth <= tasks.clientWidth;
    })()`), true, `the running task's state fits at ${width}`);
    if (!beside) {
      await click(".assistant-records [data-current] [data-record-close]");
      await waitFor("one('.mw-task-glance')?.offsetWidth && document.activeElement === one('.mw-task-glance')");
    }
  }
});

test("CUI-19: retiring a board keeps a sentence selected while the two columns were aligned", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t);
  if (!browser) return;
  const { evaluate, waitFor } = browser;
  await evaluate(tasks);
  await evaluate("board(2)");
  await waitFor("row('c')?.offsetWidth && one('[data-assistant-thread]').dataset.follow === 'following'");
  const start = await evaluate<number>(`(() => {
    window.quote = one('[data-assistant-thread] .assistant-msg--user');
    getSelection().selectAllChildren(quote);
    return quote.getBoundingClientRect().top;
  })()`);
  await waitFor("one('[data-assistant-thread]').dataset.follow === 'detached'");
  await evaluate("board(3,[])");
  await waitFor("!one('[data-with-board]')");
  assert.equal(await evaluate("getSelection().toString() === quote.textContent"), true);
  const end = await evaluate<number>("new Promise(resolve => requestAnimationFrame(() => resolve(quote.getBoundingClientRect().top)))");
  assert.ok(Math.abs(end - start) < 2, JSON.stringify({ start, end }));
});

test("A board arriving or clearing does not move a sentence being selected", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t);
  if (!browser) return;
  const { evaluate, waitFor } = browser;
  await evaluate(tasks);
  await waitFor("one('[data-personal-thread]')");
  const before = await evaluate<number>(`(() => {
    window.passage=one("[data-assistant-thread] .assistant-msg--user");
    window.box=one("[data-assistant-thread]");
    getSelection().selectAllChildren(passage);
    return passage.getBoundingClientRect().top;
  })()`);
  await waitFor("box.dataset.follow==='detached'");
  for (const [frame, ready] of [["board(2)", "row('c')?.offsetWidth"], ["board(3,[])", "!row('c') && !one('[data-with-board]')"]] as const) {
    await evaluate(frame);
    await waitFor(ready);
    const top = await evaluate<number>("new Promise(resolve=>requestAnimationFrame(()=>resolve(passage.getBoundingClientRect().top)))");
    assert.ok(Math.abs(top - before) < 2, JSON.stringify({ before, top, frame }));
    assert.equal(await evaluate("getSelection().toString().includes('按材料核验本周进度')"), true);
  }
  await evaluate(`(() => {
    getSelection().removeAllRanges();
    const lines = Array.from({length:200},(_,i)=>"本周记录 "+i);
    const entry={turn_id:"long",kind:"assistant",sequence:2,text:lines.join("\\n\\n"),html:lines.map(line=>"<p>"+line+"</p>").join("")};
    roundFrame([{type:"turns",tail:{from:1,entries:[entry]}}]);
    board(4);
  })()`);
  await waitFor("box.innerText.includes('本周记录 199') && !one('[data-assistant-jump]').hidden");
  await browser.click("[data-assistant-jump]");
  await waitFor("box.dataset.follow==='following' && size()[2]===400");
  await evaluate("box.dispatchEvent(new WheelEvent('wheel',{deltaY:-100})); box.scrollTop=900");
  await waitFor("box.scrollTop===900 && box.dataset.follow==='detached'");
  const paragraph = await evaluate<number>(`(() => {
    window.part=[...box.querySelectorAll("p")].find(p=>p.getBoundingClientRect().top>box.getBoundingClientRect().top);
    return part.getBoundingClientRect().top;
  })()`);
  await evaluate("board(5,[])");
  await waitFor("!one('[data-with-board]')");
  const after = await evaluate<number>("part.getBoundingClientRect().top");
  assert.ok(Math.abs(after - paragraph) < 2, JSON.stringify({ after, paragraph }));
});

test("CUI-19/21: an updated plan keeps the same task focused when a peer moves", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t);
  if (!browser) return;
  const { evaluate, waitFor } = browser;
  await evaluate(tasks);
  await waitFor("one('[data-personal-thread]')");
  await evaluate("board(2)");
  await waitFor("row('e')?.offsetWidth");
  await evaluate(`(() => {
    window.beforeMove = row('e');
    beforeMove.focus();
    const changed = [...lines];
    const peer = changed.splice(changed.findIndex(t => t.id === 'e'), 1)[0];
    changed.splice(changed.findIndex(t => t.id === 'c'), 0, peer);
    board(3, changed);
  })()`);
  await waitFor("row('e')?.nextElementSibling === row('c')");
  assert.equal(await evaluate("beforeMove === row('e') && document.activeElement === beforeMove"), true);
  await evaluate(`(() => {
    window.editor = one("[data-assistant-composer] textarea");
    editor.focus();
    board(4);
  })()`);
  await waitFor("row('e')?.nextElementSibling === row('f')");
  assert.equal(await evaluate("document.activeElement === editor"), true, "a later move never takes focus from the person writing");
  await evaluate(`(() => {
    beforeMove.focus();
    board(5, lines.map(t => t.id === 'build' || t.parent === 'build' || t.parent === 'group' ? {...t, state: 'done'} : t));
  })()`);
  await waitFor("row('build')?.dataset.state === 'done'");
  assert.equal(await evaluate("beforeMove === row('e') && document.activeElement === beforeMove"), true,
    "finishing a stage must not fold away the task under the keyboard");
  assert.deepEqual(await evaluate("['build','group'].map(id => row(id).ariaExpanded)"), ["true", "true"]);
  await evaluate(`(() => {
    editor.focus();
    board(6, lines.map(t => t.id === 'prep' ? {...t, holder: {kind:'role', character_id:'reader'}} : t));
  })()`);
  await waitFor("row('build')?.dataset.state === 'running'");
  assert.equal(await evaluate("!!row('p1') && row('prep')?.tagName === 'BUTTON'"), true,
    "a completed task with its own record cannot silently hide its children behind an unavailable disclosure");
});

test("a step that was left standing offers to go on right under it, beside the conversation and in its place, and once in one view", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t, "project");
  if (!browser) return;
  const { evaluate, waitFor, click, setViewport } = browser;
  await evaluate(tasks);
  await evaluate(`(() => {
    const {session_id, run_id} = lines[0].attempt, self = { kind: "session", relation: "self", session_id };
    const step = (id, state, more) => ({ id, title: id === "one" ? "核对统计口径" : "发出周报", state, generation: 1, title_from: "ai", holder: self, changeable: true, ...more });
    window.left = [step("one", "held", { attempt: { session_id, run_id } }), step("two", "queued", { after: ["one"] })];
    window.ends = (state, phase, activity = []) => { sample.work.state = state; Object.assign(sample.rounds.at(-1), { phase, activity }); snapshot(); };
    window.ways = () => [...document.querySelectorAll("[data-board-go-on],[data-word-go-on]")].filter(key => key.checkVisibility()).map(key => key.hasAttribute("data-word-go-on") ? "its line" : key.closest(".mw-step-said").previousElementSibling.dataset.task);
    window.asked = []; const through = molisWorkUiTransport;
    window.molisWorkUiTransport = (input, init) => { if (!String(input).endsWith("/api/assistant/send")) return through(input, init); asked.push(JSON.parse(init.body)); return Promise.resolve(new Response("{}", { status: 503, headers: { "content-type": "application/json" } })); };
    ends("stopped", "stopped"); board(2, left);
  })()`);
  const list = async (open: boolean) => { if (open) { await click(".mw-task-glance"); await waitFor("one('.assistant-main .mw-tasks')?.offsetWidth"); } else { await click(".assistant-records [data-current] [data-record-close]"); await waitFor("one('.mw-task-glance')?.offsetWidth"); } };
  await setViewport(1440, 780);
  await waitFor(`JSON.stringify(ways()) === '["one"]'`);
  assert.ok((await evaluate<string>("one('.mw-step-said').innerText")).includes(pageText("zh")("common.board.paused")));
  await setViewport(360, 740);
  await waitFor("one('.mw-task-glance')?.offsetWidth");
  await list(true);
  assert.deepEqual(await evaluate("ways()"), ["one"]);
  assert.equal(await evaluate("(() => { const key = one('[data-board-go-on]').getBoundingClientRect(), said = one('.mw-step-said').getBoundingClientRect(); return key.height >= 43.5 && key.right <= said.right && said.right <= innerWidth; })()"), true);
  // The press goes on with the round that was stopped, as the person's own.
  await click("[data-board-go-on]");
  await waitFor("asked.length === 1");
  assert.deepEqual(await evaluate("[asked[0].work_id === sample.work.work_id, asked[0].board_go_on, asked[0].written_by, asked[0].goes_on_run === sample.rounds.at(-1).run_id]"), [true, true, "page", true]);
  await waitFor("one('.mw-step-said [data-board-go-on]') && one('.mw-step-said[data-problem]')");
  assert.deepEqual(await evaluate("ways()"), ["one"], "it could not start: said, and asked for again, in the same place");
  // While a round runs, that round is at it.
  await evaluate("ends('running', 'running')");
  await waitFor("ways().length === 0");
  // The person has said what became of a write: the round's own line has the press, and the list only where that line is not in view.
  await evaluate(`ends("failed", "failed", [{ call_id: "mail", sequence: 3, verb: "change", target: "发送邮件", state: "unknown", settled: "completed", said_at: new Date(Date.now() + 1000).toISOString() }])`);
  await waitFor(`JSON.stringify(ways()) === '["one"]'`);
  await list(false);
  assert.deepEqual(await evaluate("ways()"), ["its line"]);
  await setViewport(1440, 780);
  await waitFor("row('one')?.offsetWidth");
  assert.deepEqual(await evaluate("ways()"), ["its line"]);
});
