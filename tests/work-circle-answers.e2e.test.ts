import assert from "node:assert/strict";
import test from "node:test";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { requiredHeadlessTestBrowser } from "./fixtures/dedicated-headless-browser.js";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { openTestHome } from "./fixtures/test-home.js";

// 121-2: an answer given in what the circle opens is to what the person looks at, once, and what they write stays theirs. The tasks and the
// Host's answer to a decision are the test's; the page, its keys and its records are the product's.
const TODO = builtinPluginUuid("todo");

async function openPage(t: test.TestContext) {
  const home = await openTestHome(t), project = await home.createProject("河岸放映会", [TODO]);
  const store = openTodoStore(home.home, undefined, project.project_id);
  const items = ["给场地回电话", "印入场指引"].map(title => store.create({ title }, { actor: "user" as const, actorId: "test" }).item.id);
  store.close();
  const browser = await ChromeHarness.start(home.home, { executable: requiredHeadlessTestBrowser() });
  t.after(() => browser.close());
  const page = await browser.page();
  await page.viewport(1280, 860);
  await page.command("Page.navigate", { url: `${home.origin}/projects/${project.project_id}/` });
  await page.wait("document.readyState === 'complete' && typeof molisWorkRequest === 'function' && document.querySelector('[data-work-state]')");
  return { page, items, api: `/projects/${project.project_id}/api/acceptance` };
}

const card = (id: string) => `[data-work-stack-card="task:${id}"]`, head = (id: string) => `${card(id)} .work-stack-head`;
const press = (selector: string, key: string, repeat = false) => `document.querySelector(${JSON.stringify(selector)}).focus(), document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, repeat: ${repeat}, bubbles: true, cancelable: true })), undefined`;

test("121-2 a digit answers the question that has the focus, once; a refused answer is not told as given; words written into one stay", { timeout: 120_000 }, async t => {
  const { page } = await openPage(t);
  const open = (id: string) => page.wait(`document.querySelector(${JSON.stringify(card(id))})?.hasAttribute("data-open")`);
  const refresh = () => page.evaluate(`document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"))`);
  await page.evaluate(`(() => {
    const real = window.fetch, decision = id => ({ id, ask: "问题 " + id, why: "", changes: [], answers: ["approve", "revise", "reject"].map(role => ({ role, action: { capability_id: "x" }, input: {}, summary: "" })) });
    const task = (id, title, asks) => ({ id, title, subject: { kind: "sample", id }, source: { provider_id: "sample", capability_id: "sample.tasks" }, origin: { surface: "sample", title: "助理", icon: "mail" }, state: "approval", waiting: true,
      details: [], executor: { kind: "assistant", label: "助理" }, serves: [], scope: "project", commands: [], open: null, updated_at: new Date(0).toISOString(), decisions: asks.map(decision) });
    globalThis.tasks = [task("pay", "付定金", ["d1", "d2"]), task("mail", "发入场指引", ["d3"]), task("book", "订椅子", ["d4"])];
    globalThis.events = []; globalThis.issues = []; globalThis.decided = []; globalThis.facts = []; globalThis.refuse = false;
    window.fetch = async (input, init) => {
      const url = String(input?.url ?? input);
      if (/\\/api\\/observation\\/ui/.test(url)) facts.push(...JSON.parse(init.body).facts.filter(fact => fact.detail?.list === "circle"));
      if (/tasks\\/decide/.test(url)) {
        const { decision, role, note } = JSON.parse(init.body);
        if (refuse) return Response.json({ error: "no", code: "actions.conflict" }, { status: 409 });
        decided.push([decision, role, note ?? null]);
        tasks = tasks.map(one => ({ ...one, decisions: one.decisions.filter(each => each.id !== decision) })).filter(one => one.decisions.length);
        return Response.json({ role, output: {} });
      }
      const answer = await real(input, init);
      return /\\/api\\/attention(?:\\?|$)/.test(url) ? answer.json().then(body => Response.json({ ...body, line: { ...body.line, events: [...body.line?.events ?? [], ...events], issues: body.line?.issues ?? [] }, tasks: { tasks, issues } })) : answer;
    };
  })()`);
  await refresh();
  await page.wait("document.querySelector('[data-work-state]').dataset.state === 'wait'");
  await page.click("[data-work-state]");
  await open("pay");
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('${card("pay")} [data-decision-answer]')].map(one => one.querySelector("kbd").textContent)`), ["1", "2", "3", "4", "5", "6"], "each digit names one answer of the card");

  // The focus is on a folded row: its answers are not in sight, so no key takes one, and none of the open card's either.
  await page.evaluate(press(head("mail"), "1"));
  await page.evaluate(press(head("mail"), "l"));
  assert.deepEqual(await page.evaluate("[decided, document.querySelectorAll('[data-work-stack-when] *').length]"), [[], 0]);
  // On the second question, its own digit.
  await page.evaluate(press(`${card("pay")} [data-task-decision="d2"] [data-decision-answer=approve]`, "4"));
  await page.wait("decided.length === 1 && document.querySelectorAll('[data-task-decision=d2]').length === 0");
  assert.deepEqual(await page.evaluate("decided"), [["d2", "approve", null]]);

  // A key held down answers once: what opens next is not answered by it (C-08).
  await page.evaluate(press(head("pay"), "1"));
  await open("mail");
  assert.match(await page.evaluate<string>("document.querySelector('.work-stack-done').textContent"), /付定金.*已批准/u);
  await page.evaluate(press(head("mail"), "1", true));
  await new Promise(done => setTimeout(done, 150));
  assert.equal(await page.evaluate("decided.length"), 2);

  // An answer pressed goes with the focus on the list still, so the next key is heard.
  assert.equal(await page.evaluate("document.activeElement.closest('[data-work-stack-card]')?.dataset.workStackCard"), "task:mail");

  // Words for 「改一下」: another row opens, the window goes to the back and the list with it; they are there again.
  const note = `${card("mail")} [data-decision-note]`, words = "第三段写清楚从西门进";
  await page.click(`${card("mail")} [data-decision-answer=revise]`);
  await page.wait(`document.querySelector('${note}')`);
  assert.deepEqual(await page.evaluate(`(() => {
    const field = document.querySelector('${note}');
    field.focus();
    field.value = ${JSON.stringify(words)};
    const forIme = field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true }));
    return [forIme, field.checkVisibility(), document.activeElement === field, field.value];
  })()`), [true, true, true, words], "Escape dismisses the input method's candidates and leaves the reason open");
  await page.evaluate(`(() => {
    const field = document.querySelector('${note}');
    field.value = "第三段写清楚从东门进";
    field.focus();
    field.setSelectionRange(7, 9, "backward");
    tasks = tasks.map(task => task.id === "book" ? { ...task, title: "订椅子和桌子", updated_at: new Date().toISOString() } : task);
  })()`);
  await refresh();
  await page.wait(`document.querySelector('${card("book")}')?.textContent.includes("订椅子和桌子")`);
  assert.deepEqual(await page.evaluate(`(() => {
    const field = document.querySelector('${note}');
    return [field === document.activeElement, field.selectionStart, field.selectionEnd, field.selectionDirection];
  })()`), [true, 7, 9, "backward"]);
  await page.command("Input.insertText", { text: "西门" });
  assert.equal(await page.evaluate(`document.querySelector('${note}').value`), words);
  await page.click(head("book")); await open("book");
  await page.click(head("mail")); await open("mail");
  assert.equal(await page.evaluate(`document.querySelector('${note}').value`), words);
  await page.evaluate("window.dispatchEvent(new Event('blur'))");
  await page.wait("document.querySelector('[data-work-pop]').hidden");
  await page.click("[data-work-state]"); await open("mail");
  assert.equal(await page.evaluate(`document.querySelector('${note}').value`), words);
  await page.click(`${card("mail")} [data-decision-send]`);
  await page.wait("decided.length === 3");
  assert.deepEqual(await page.evaluate("decided.at(-1)"), ["d3", "revise", words]);

  // Asked again under the same id once it was settled, it is a new question: the old words do not come with it.
  await page.click(`${card("book")} [data-decision-answer=revise]`);
  await page.wait(`document.querySelector('${card("book")} [data-decision-note]')`);
  await page.evaluate(`document.querySelector('${card("book")} [data-decision-note]').value = "换成长凳", globalThis.book = tasks, tasks = [{ ...tasks[0], state: "unavailable", decisions: [] }], undefined`);
  // Its questions could not be told this once: that settles nothing.
  await refresh(); await page.wait(`!document.querySelector('${card("book")}[data-open] [data-task-decision]')`);
  await page.evaluate("tasks = book, undefined"); await refresh(); await page.wait(`document.querySelector('${card("book")} [data-decision-note]')`);
  assert.equal(await page.evaluate(`document.querySelector('${card("book")} [data-decision-note]').value`), "换成长凳");
  await page.evaluate("tasks = [], undefined"); await refresh(); await page.wait(`!document.querySelector('${card("book")}')`);
  await page.evaluate("tasks = book, undefined"); await refresh(); await open("book");
  assert.equal(await page.evaluate(`document.querySelector('${card("book")} [data-decision-note]')`), null, "the field does not open by itself");
  await page.click(`${card("book")} [data-decision-answer=revise]`);
  await page.wait(`document.querySelector('${card("book")} [data-decision-note]')`);
  assert.equal(await page.evaluate(`document.querySelector('${card("book")} [data-decision-note]').value`), "");
  await page.click(`${card("book")} [data-decision-cancel]`);

  // Refused, and then taken back by its owner: nothing says it was agreed to.
  await open("book");
  await page.evaluate("refuse = true");
  await page.click(`${card("book")} [data-decision-answer=approve]`);
  await page.wait(`document.querySelector("[data-toast]:not([hidden])")`);
  await page.evaluate("tasks = [], refuse = false"); await refresh();
  await page.wait(`!document.querySelector('${card("book")}')`);
  assert.doesNotMatch(await page.evaluate<string>("document.querySelector('[data-work-pop]').textContent"), /订椅子/u);

  // Put off, by a time that is offered: that is what was done with it, so the opening was not one nothing came of.
  await page.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); tasks = [{ ...${JSON.stringify({ id: "tent", title: "租帐篷", subject: { kind: "sample", id: "tent" }, source: { provider_id: "sample", capability_id: "sample.tasks" }, origin: { surface: "sample", title: "助理", icon: "mail" },
    state: "approval", waiting: true, details: [], executor: { kind: "assistant", label: "助理" }, serves: [], scope: "project", commands: [], open: null, updated_at: new Date(0).toISOString() })}, decisions: [{ id: "d5", ask: "租吗", changes: [], answers: [] }] }]; undefined`);
  await refresh();
  await page.wait("document.querySelector('[data-work-state]').dataset.state === 'wait'");
  await page.click("[data-work-state]"); await open("tent");
  // It names no answer to give here: the way to it leads into the conversation, and the list over that goes.
  await page.click(`${card("tent")} [data-decision-go]`);
  await page.wait("document.querySelector('[data-work-pop]').hidden");
  await page.click("[data-work-state]"); await open("tent");
  await page.click(`${card("tent")} [data-work-stack-later]`);
  await page.wait("document.querySelector('[data-work-stack-when] button')");
  await page.click("[data-work-stack-when] button");
  await page.wait(`!document.querySelector('${card("tent")}')`);
  // The row it left is no card: a digit there answers nothing, whatever stands open.
  await page.evaluate("tasks = [...tasks, book[0]], undefined"); await refresh(); await open("book");
  const given = await page.evaluate("decided.length");
  await page.evaluate(press("[data-work-later-back]", "1"));
  await new Promise(done => setTimeout(done, 150));
  assert.equal(await page.evaluate("decided.length"), given);
  await page.evaluate("tasks = tasks.filter(one => one.id !== 'book'), undefined"); await refresh(); await page.wait(`!document.querySelector('${card("book")}')`);
  await page.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })), undefined`);
  await page.wait("facts.some(fact => fact.detail.how === 'later')", { timeoutMs: 10_000 });
  const last = await page.evaluate<Array<{ stage: string }>>("facts.filter(fact => fact.work.work_ref === facts.findLast(one => one.detail.how === 'later').work.work_ref)");
  assert.ok(!last.some(fact => fact.stage === "dismissed"));
  assert.deepEqual(await page.evaluate("facts.filter(fact => fact.stage === 'chosen').map(fact => [fact.subjects[0].id, fact.detail.how])"),
    [["pay", "answer"], ["pay", "answer"], ["mail", "answer"], ["book", "answer"], ["tent", "open"], ["tent", "later"]], "opening the field for words is no answer; a refused one is still what the person chose");

  // A source that cannot be read once and answers again brings nothing new.
  await page.evaluate("globalThis.rung = 0, globalThis.molisCraft = { ...molisCraft, ask() { rung++; } }, globalThis.kept = { ...tasks[0], id: 'lamp', title: '借灯', subject: { kind: 'sample', id: 'lamp' } }, undefined");
  const reads = async (tasks: string, issues: string, seen: string) => { await page.evaluate(`tasks = ${tasks}, issues = ${issues}, undefined`); await refresh(); await page.wait(`document.querySelector('[data-work-state]').dataset.state ${seen} 'wait'`); };
  await reads("[]", "[]", "!==");
  await reads("[kept]", "[]", "===");
  assert.equal(await page.evaluate("rung"), 1);
  await reads("[]", "[{ source: kept.source, title: '示例', code: 'x' }]", "!==");
  await reads("[kept]", "[]", "===");
  assert.equal(await page.evaluate("rung"), 1);
  await reads("[]", "[]", "!==");
  await reads("[kept]", "[]", "===");
  assert.equal(await page.evaluate("rung"), 2, "asked again after it was settled, it is new");

  // An event whose owner has no page of its own opens on the workbench's; the same question stands there and in the list, and the words
  // written in one are not taken out by the other, which was never written in.
  await page.evaluate(`tasks = [{ ...kept, id: "lens", title: "换镜头", subject: { kind: "sample", id: "lens" }, serves: [{ kind: "sample_event", id: "ev" }], decisions: [{ id: "d9", ask: "现在换吗", changes: [], answers: ["approve", "revise", "reject"].map(role => ({ role, action: { capability_id: "x" }, input: {}, summary: "" })) }] }];
    events = [{ id: "ev", event_id: "ev", subject: { kind: "sample_event", id: "ev" }, title: "试映", summary: "今晚", content: "", facts: [], category: "personal", placement: "active", occurred_at: new Date(0).toISOString(), needs_attention: false, open: null,
      source: { provider_id: "sample", capability_id: "sample.events" }, origin: { surface: "sample", title: "示例", icon: "mail" }, wing: "now", rank: 0, line_state: "approval", waiting: true, tasks: { running: 0, waiting: 1, refs: [{ kind: "sample", id: "lens" }] } }]; undefined`);
  await refresh();
  const event = "[data-work-stack-card=ev]", field = `${event} [data-decision-note]`, twin = "[data-system-tab] [data-decision-note]";
  await page.click("[data-work-state]");
  await page.wait(`document.querySelector('${event}')?.hasAttribute("data-open")`);
  await page.click(`${event} [data-work-stack-open]`);
  await page.wait("document.querySelector('[data-system-tab] [data-task-decision=d9]')?.checkVisibility()");
  assert.match(await page.evaluate<string>("document.querySelector('[data-system-tab]').textContent"), /试映/u);
  // Its conversation opened with it, and says its question itself; closed, the list has it again.
  await page.wait("!document.querySelector('[data-assistant-panel]').hidden");
  await page.evaluate("document.querySelector('[data-assistant-panel-close]').click()");
  await page.wait("document.querySelector('[data-assistant-panel]').hidden");
  await page.click("[data-work-state]");
  await page.wait(`document.querySelector('${event}')?.hasAttribute("data-open")`);
  await page.click(`${event} [data-decision-answer=revise]`);
  await page.wait(`document.querySelector('${field}') && document.querySelector('${twin}')`);
  await page.evaluate(`document.querySelector('${field}').value = "等天黑再换"`);
  await page.evaluate("window.dispatchEvent(new Event('blur'))");
  await page.wait("document.querySelector('[data-work-pop]').hidden");
  await page.evaluate(`tasks = [{ ...tasks[0], decisions: [...tasks[0].decisions, { ...tasks[0].decisions[0], id: "d10" }] }], undefined`);
  await refresh(); await page.wait("document.querySelector('[data-system-tab] [data-task-decision=d10]')");
  await page.click("[data-work-state]");
  await page.wait(`document.querySelector('${field}')`);
  assert.equal(await page.evaluate(`document.querySelector('${field}').value`), "等天黑再换");
  const before = await page.evaluate<number>("decided.length");
  await page.click(`${event} [data-decision-send]`);
  await page.wait(`decided.length === ${before + 1}`);
  assert.deepEqual(await page.evaluate("decided.at(-1)"), ["d9", "revise", "等天黑再换"], "an answer is sent while that page is open");

  // Under way, with a task of its own: a change elsewhere draws the list anew, and the focus stays on the button it was on.
  await page.evaluate("window.dispatchEvent(new Event('blur'))");
  await page.evaluate(`tasks = [{ ...kept, id: "own", title: "试映", state: "running", waiting: false, decisions: [], subject: events[0].subject, serves: [events[0].subject] }];
    events = [{ ...events[0], line_state: "running", waiting: false, tasks: { running: 1, waiting: 0, refs: [events[0].subject] } }]; undefined`);
  await refresh();
  await page.wait("document.querySelector('[data-work-state]').dataset.state === 'run'");
  await page.click("[data-work-state]");
  const process = `${event} [data-task-open=own]`;
  await page.wait(`document.querySelector('${process}')`);
  await page.evaluate(`document.querySelector('${process}').focus(), globalThis.drawnBefore = document.querySelector('${process}')`);
  await page.evaluate(`tasks = [...tasks, { ...tasks[0], id: "help", title: "搬椅子", subject: { kind: "sample", id: "help" } }], undefined`);
  await refresh(); await page.wait("!drawnBefore.isConnected");
  assert.equal(await page.evaluate(`document.activeElement === document.querySelector('${process}')`), true);

  // Its own conversation says how it stands: the circle over that counts what its list shows, which is nothing.
  await page.evaluate("window.dispatchEvent(new Event('blur'))");
  await page.click("button[data-dialog-open]");
  await page.wait("!document.querySelector('[data-assistant-panel]').hidden && document.querySelector('[data-work-state]').dataset.state === 'idle'");
  // Escape is the list's while it is in front: the conversation behind it stays on the list it shows.
  await page.click('[data-info-tab="next"]');
  await page.wait("!document.querySelector('[data-work-lists]').hidden");
  await page.click("[data-work-state]");
  await page.wait("document.querySelector('[data-work-pop]').contains(document.activeElement)");
  await page.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })), undefined`);
  assert.deepEqual(await page.evaluate("[document.querySelector('[data-work-pop]').hidden, document.querySelector('[data-work-lists]').hidden, document.querySelector('[data-assistant-panel]').hidden]"), [true, false, false]);
});

test("121-2a each deliverable keeps the words being written about it while another one is looked at", { timeout: 90_000 }, async t => {
  const { page, items, api } = await openPage(t), about = (id: string) => ({ provider_id: TODO, subject: { kind: "todo_item", id } });
  for (const [at, id] of items.entries()) await page.evaluate(`molisWorkRequest('${api}/requirements', { body: { subject: ${JSON.stringify(about(id))}, requirements: [{ id: 'r${at}', statement: '要求 ${at}', requires_person: true }] } }).then(() => true)`);
  const show = async (at: number) => {
    await page.evaluate(`document.dispatchEvent(new CustomEvent('molis:acceptance-review-requested', { detail: { subject: ${JSON.stringify(about(items[at]!))} } }))`);
    await page.wait(`document.querySelector('[data-side-block=acceptance] [data-requirement="r${at}"]')?.checkVisibility()`);
  };
  await show(0);
  await page.click("[data-acceptance-add]");
  await page.wait("document.querySelector('[data-acceptance-new]')");
  await page.evaluate("document.querySelector('[data-acceptance-new]').value = '西门也要有'");
  await show(1);
  assert.equal(await page.evaluate("document.querySelector('[data-acceptance-new]')"), null, "the other one has no form open");
  await show(0);
  assert.equal(await page.evaluate("document.querySelector('[data-acceptance-new]')?.value"), "西门也要有");
});
