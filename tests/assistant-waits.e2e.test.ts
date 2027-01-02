/**
 * What a conversation waits for, as the person sees it where they read it (120-4, sample `wt-…`): a line each at its end, what stands in the way of it and the ways out on the line itself, what was
 * looked at, what arrived, and the step of the board it belongs to. Every state is put into the page's own stream; what a press sends is read from its request.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { replayWork } from "./fixtures/assistant-stream-replay.js";

const AT = (minute: number) => new Date(new Date().setHours(14, minute, 0, 0)).toISOString();
const change = (more: object = {}) => ({ change_id: "quote", since: AT(32), looked: [], came: [], ...more });
const wait = (more: object = {}) => ({ wait_id: "w-quote", node_id: "update", reason: "小王的报价", since: AT(32), stands: "waiting", returns: true, changes: [change()], ...more });
const LOOKED = [{ kind: "gmail_thread", id: "a:1", title: "小王：周六几点到？", icon: "mail", at: AT(41), opens: "read" }, { kind: "gmail_thread", id: "a:2", title: "设备清单（扫描件）", icon: "mail", at: AT(50), opens: "read", unsure: true }];

/** Answers what the lines ask for with the page's own copy of the conversation, and keeps what was asked. */
const ANSWERS = `(() => { const through = window.molisWorkUiTransport; window.asked = []; window.toasts = [];
  const toast = window.molisToast; window.molisToast = (text, options) => { toasts.push([text, options?.undoLabel ?? null]); window.takeBack = options?.undo; toast(text, options); };
  window.molisWorkUiTransport = (input, init) => { const url = new URL(input, location.href), path = url.pathname.split("/api/assistant")[1] ?? "";
    if (/\\/waits\\/|\\/waited$|^\\/send$/.test(path)) { asked.push([path.replace(sample.work.work_id, "W") + url.search, init?.body ? JSON.parse(init.body) : null]);
      return Promise.resolve(new Response(JSON.stringify(path.endsWith("/waited") ? { title: "小王的报价", content: "投影机 1,200", truncated: false } : sample), { headers: { "content-type": "application/json" } })); }
    return through(input, init); };
  window.waits = () => [...document.querySelectorAll("[data-waits] > [data-wait]")].map(line => [line.querySelector(".assistant-wait-said > span").innerText, line.querySelector(".assistant-wait-under")?.innerText ?? "", [...line.querySelectorAll(".assistant-wait-keys > *")].map(key => key.innerText), line.hasAttribute("data-needs")]);
  window.show = (waits, more = {}) => { Object.assign(sample, more, { waits }); snapshot(); };
})()`;

test("120-4 each thing a conversation waits for is a line at its end: what, since when, why nothing comes, and the ways out", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t);
  if (!browser) return;
  const { evaluate, waitFor, click } = browser, shown = () => evaluate<[string, string, string[], boolean][]>("waits()");
  const show = async (...waits: object[]) => { await evaluate(`show(${JSON.stringify(waits)})`); await waitFor(`JSON.stringify(sample.waits.map(one => one.wait_id)) === JSON.stringify([...document.querySelectorAll("[data-wait]")].map(line => line.dataset.wait))`); };
  await evaluate(ANSWERS);

  await show(wait(), wait({ wait_id: "w-checks", node_id: "note", reason: "报名页的检查通过", since: AT(40), until: AT(59), changes: [change({ change_id: "checks", service: "GitHub", stands: "还在跑" })] }));
  const [quote, checks] = await shown();
  assert.deepEqual([quote![0], quote![2], quote![3]], ["在等：小王的报价", ["现在就办", "不等了"], false]);
  assert.match(quote![1], /14:32 起$/u);
  assert.match(checks![1], /^GitHub · 还在跑 · .*14:40 起，等到 .*14:59$/u);
  assert.equal(await evaluate("document.querySelector('[data-assistant-thread]').lastElementChild.hasAttribute('data-waits')"), true, "whatever else there is, it stands last");

  // While a round runs, no other is begun for it: it can only be given up.
  await evaluate("sample.rounds.at(-1).ended_at = null"); await show(wait());
  assert.deepEqual((await shown())[0]![2], ["不等了"]);
  await evaluate(`sample.rounds.at(-1).ended_at = ${JSON.stringify(AT(33))}`);

  for (const [stands, text, under, keys] of [
    [wait({ changes: [change({ problem: "no_model", came: LOOKED })] }), "来了 2 样，暂时没法判断是不是在等的：小王的报价", "没有可用的模型", ["设置模型", "不等了"]],
    [wait({ changes: [change({ problem: "cut_off", cut_off: "account", service: "Gmail" })] }), "收不到 Gmail 的新消息", "在等：小王的报价。账号要重新登录，登录后从断开的地方补看", ["重新登录", "不等了"]],
    [wait({ stands: "expired", until: AT(59) }), /^等到了 .*14:59，没等来：小王的报价$/u, "到时间就停了，后面的还没做", ["接着等", "不等了"]],
    [wait({ stands: "expired", until: AT(59), returns: undefined }), /^等到了 .*14:59，没等来：小王的报价$/u, "到时间就停了，后面的还没做", ["现在就办", "不等了"]],
    [wait({ stands: "unread" }), "到了：小王的报价", /先停在这里$/u, ["连同那句一起办", "先不办"]],
  ] as const) {
    await show(stands);
    await waitFor(`JSON.stringify(waits()[0][2]) === ${JSON.stringify(JSON.stringify(keys))}`);
    const [[said, why, ways, needs]] = await shown() as [[string, string, string[], boolean]];
    if (typeof text === "string") assert.equal(said, text); else assert.match(said, text);
    if (typeof under === "string") assert.equal(why, under); else assert.match(why, under);
    assert.deepEqual([ways, needs], [keys, true]);
  }
  await show(wait({ changes: [change({ problem: "no_model", came: LOOKED })] }));
  await waitFor("document.querySelector('.assistant-wait-keys > a')?.getAttribute('href') === '/settings/models'");

  // What was looked at opens in place, and one of them is the one after all.
  await show(wait({ changes: [change({ looked: LOOKED })] }));
  assert.equal((await shown())[0]![1], "看过 2 样，都不像");
  await click("[data-wait-list]");
  await waitFor("document.querySelector('.assistant-wait > ul')?.checkVisibility()");
  assert.deepEqual(await evaluate("[document.activeElement.dataset.waitList, document.activeElement.ariaExpanded, [...document.querySelectorAll('.assistant-wait li')].map(row => [row.querySelector('.assistant-wait-name').innerText, row.querySelector('.assistant-wait-unsure')?.innerText ?? ''])]"),
    ["", "true", [["小王：周六几点到？", ""], ["设备清单（扫描件）", "看不清，说不准"]]]);
  await click("[data-wait-open='1']");
  await click("[data-wait-pick='1']");
  await waitFor("asked.length === 2");
  assert.deepEqual(await evaluate("asked"), [["/works/W/waited?kind=gmail_thread&id=a%3A2", null], ["/works/W/waits/w-quote", { change: "pick", picked: { change_id: "quote", kind: "gmail_thread", id: "a:2", at: LOOKED[1]!.at } }]]);

  // Given up, it can be had back from the toast; told to go on, a round of the person's begins without it.
  await evaluate("asked.length = 0"); await click("[data-wait-stop]"); await waitFor("toasts.length === 1");
  assert.deepEqual(await evaluate("toasts[0]"), ["不等了：小王的报价", "接着等"]);
  await evaluate("takeBack()"); await waitFor("asked.length === 2");
  await click("[data-wait-now]"); await waitFor("asked.length === 3");
  const [stop, again, send] = await evaluate<[string, Record<string, unknown>][]>("asked");
  assert.deepEqual([stop, again], [["/works/W/waits/w-quote", { change: "stop" }], ["/works/W/waits/w-quote", { change: "again" }]]);
  assert.deepEqual([send![0], send![1].gives_up_wait, send![1].board_go_on, send![1].written_by, send![1].text], ["/send", "w-quote", true, "page", "现在就办，不用等：小王的报价"]);
  await show();
  assert.equal(await evaluate("document.querySelector('[data-waits]')"), null);
});

test("120-4 the step that waits has a still clock and says what for, and a press goes to its line; what arrived is said over what was made of it and opens the thing itself", { timeout: 90_000 }, async t => {
  const browser = await replayWork(t);
  if (!browser) return;
  const { evaluate, waitFor, click } = browser;
  await evaluate(ANSWERS);
  await evaluate(`(() => { const session_id = sample.work.session_id, run_id = sample.rounds.at(-1).run_id, task = (id, title, state) => ({ id, title, state, generation: 1, title_from: "ai", holder: { kind: "session", relation: "self", session_id }, attempt: { session_id, run_id, commands: [], checkpoints: [] } });
    window.board = version => emitFrame({ type: "board", board: { type: "view", view: { session_id, version, tasks: [task("check", "核对预算表还缺什么", "done"), task("update", "更新预算表", "running")] } } });
    window.row = () => document.querySelector('.mw-task-line[data-task="update"]'); window.mark = () => [row()?.querySelector(".mw-task-mark").hasAttribute("data-awaits"), row()?.dataset.state, row()?.querySelector(".mw-task-line__note")?.innerText];
    show(${JSON.stringify([wait()])}); board(1); })()`);
  await waitFor("row()?.offsetWidth");
  assert.deepEqual(await evaluate("mark()"), [true, "running", "等小王的报价"]);
  assert.equal(await evaluate("getComputedStyle(row().querySelector('.mw-task-mark'), '::before').content"), "none", "nobody is at work on it: nothing turns");
  await click('.mw-task-line[data-task="update"]');
  await waitFor("document.activeElement?.hasAttribute('data-wait-now')");
  await evaluate(`(show(${JSON.stringify([wait({ stands: "expired", until: AT(59) })])}), board(2))`);
  await waitFor("row()?.dataset.state === 'waiting'");
  assert.deepEqual(await evaluate("mark()"), [false, "waiting", "到期了"]);

  await evaluate(`(() => { const last = sample.rounds.at(-1); last.written_by = "host"; last.trigger = "arrived"; last.text = "小王的报价"; last.turns = last.turns.map(turn => turn.kind === "user" ? { ...turn, text: "小王的报价" } : turn);
    last.arrived = [{ kind: "gmail_thread", id: "a:3", title: "小王的报价", icon: "mail", at: ${JSON.stringify(AT(6))}, opens: "read", what: "came" }]; show([]); })()`);
  await waitFor("document.querySelector('[data-arrival]')");
  assert.match(await evaluate<string>("document.querySelector('.assistant-arrivals').innerText"), /^到了：小王的报价，.*14:06$/u);
  assert.equal(await evaluate("document.querySelector('.assistant-msg--host')"), null, "what it waited for is not said a second time");
  await evaluate("asked.length = 0"); await click("[data-arrival]");
  await waitFor("asked.length === 1").catch(async error => { throw new Error(JSON.stringify(await evaluate("[asked, document.querySelector('.assistant-arrivals')?.outerHTML.slice(0, 500), document.body.dataset.sideOpen, [...document.querySelectorAll('.mw-toast')].map(one => one.innerText)]")), { cause: error }); });
  assert.deepEqual(await evaluate("asked[0][0]"), "/works/W/waited?kind=gmail_thread&id=a%3A3");
});
