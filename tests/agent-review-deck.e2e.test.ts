import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { renderAgentReviewSurface, type AgentReviewRow } from "@molis-ai/molis-work-app-workbench";
import { browserExport } from "./fixtures/workbench-browser-module.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";
import { reviewPrimitives as p, row, receipt } from "./fixtures/agent-review-row.js";

installHostUiText();
const chrome = sharedGoalChrome();
const htmlFor = (rows: AgentReviewRow[]) => runWithLocale("zh", () => renderAgentReviewSurface({ rows, primitives: p }));

function proposal(id: string, run: string, document: AgentReviewRow["request"]["document"], at: string, overrides: Partial<AgentReviewRow> = {}): AgentReviewRow {
  const item = row(overrides);
  item.request = { ...item.request, review_id: id, reference: { ...item.request.reference, id }, run: { run_id: run, session_id: "s-1" }, kind: document.kind, document, requested_at: at };
  return item;
}
/** As the queue answers for a command it may keep a yes to (tests/agent-review-standing.test.ts says for which). */
const KEPT: Partial<AgentReviewRow> = { decisions: { approve: { available: true }, reject: { available: true }, keep: ["permanent"] } };
const command = (extra: object = {}) => ({ kind: "command" as const, command: "pnpm", args: ["test"], cwd: ".", timeout_ms: 30000, escalate: false, ...extra });

test("105-1b: a command can be remembered only within scope, and a deletion has no default", async t => {
  const browser = await chrome.harness();
  assert.ok(browser);
  const context = await browser.context();
  t.after(() => context.close());
  const page = await context.page();
  const words = pageText("zh");
  const removal: AgentReviewRow["request"]["document"] = { kind: "file-changes", title_text: { literal: "清理旧缓存" }, action_text: { literal: "删除不再使用的缓存" },
    files: [{ path: "tmp/old.json", before_text: "{}", before_mode: "100644", after_text: null, after_mode: null }] };
  const html = htmlFor([
    proposal("kept", "run-a", command(), "2026-12-15T01:00:00Z", KEPT),
    proposal("network", "run-a", command({ grants: { paths: [{ path: "/tmp/cache", access: "write" }], network: true } }), "2026-12-15T01:00:01Z"),
    proposal("outside", "run-a", command({ escalate: true }), "2026-12-15T01:00:02Z"),
    proposal("removal", "run-a", removal, "2026-12-15T01:00:03Z"),
  ]);
  type Card = { answers: string[]; remember?: string; defaultChoice?: string; text: string;
    deleting: boolean; dangerous: boolean; warning: boolean; note: boolean; limit?: number };
  const cards = await page.evaluate<Record<"kept" | "network" | "outside" | "removal", Card>>(`(() => {
    document.body.innerHTML = ${JSON.stringify(html)};
    return Object.fromEntries([...document.querySelectorAll('[data-deck-card]')].map(card => {
      const note = card.querySelector('textarea[data-deck-other][data-agent-review-feedback]');
      const remember = card.querySelector('[data-deck-choice=always][data-agent-review-remember]');
      return [card.dataset.agentReviewItem, {
        answers: [...card.querySelectorAll('[data-deck-choice][aria-keyshortcuts]')].filter(item => item.dataset.deckChoice !== 'note')
          .map(item => item.getAttribute('aria-keyshortcuts') + ':' + item.dataset.deckChoice),
        remember: remember?.dataset.agentReviewApprove, defaultChoice: card.dataset.deckDefault,
        text: card.textContent, deleting: card.hasAttribute('data-deck-deletes'),
        dangerous: card.querySelector('[data-deck-choice=approve]').classList.contains('is-danger'),
        warning: !!card.querySelector('[data-tone=danger]'), note: !!note, limit: note?.maxLength
      }];
    }));
  })()`);
  assert.deepEqual(cards.kept.answers, ["1:approve", "2:always", "3:skip"]);
  assert.equal(cards.kept.remember, "kept");
  assert.equal(cards.kept.defaultChoice, "approve");
  assert.equal(cards.kept.note, true);
  assert.equal(cards.kept.limit, -1);
  for (const id of ["network", "outside"] as const) {
    assert.deepEqual(cards[id].answers, ["1:approve", "2:skip"]);
    assert.ok(cards[id].text.includes(words("workbench.agent-review.deck-approve-extra")));
    assert.ok(cards[id].text.includes(words("workbench.agent-review.deck-once")));
  }
  assert.equal(cards.removal.defaultChoice, undefined);
  assert.equal(cards.removal.deleting, true);
  assert.equal(cards.removal.dangerous, true);
  assert.equal(cards.removal.warning, true);
  assert.equal(cards.removal.note, false);
});

/** A page with an origin like the workbench's, for sessionStorage and the request client's one-time keys. */
async function openSite(t: test.TestContext) {
  const browser = await chrome.harness();
  assert.ok(browser);
  const context = await browser.context();
  t.after(() => context.close());
  const page = await context.page();
  const site = createServer((_request, response) => response.end("<!doctype html><body></body>"));
  t.after(() => { site.closeAllConnections(); site.close(); });
  await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve));
  const address = site.address();
  assert.ok(address && typeof address === "object");
  await page.command("Page.enable");
  await page.command("Page.navigate",{url:`http://127.0.0.1:${address.port}/`});
  await page.wait("location.hostname === '127.0.0.1' && document.readyState === 'complete'");
  return page;
}

for (const lookup of ["saved", "offline", "empty", "not-saved"]) test(`105-1b: preserve the typed objection and round focus, recover the original submission (first lookup ${lookup})`, async t => {
  const page = await openSite(t);
  const rows = [
    proposal("install", "run-a", command({ grants: { paths: [], network: true } }), "2026-12-15T01:00:02Z"),
    proposal("answered", "run-a", row().request.document, "2026-12-15T00:59:00Z", { receipt: receipt({ review_id: "answered", status: "rejected" }) }),
    proposal("edit", "run-a", row().request.document, "2026-12-15T01:00:01Z"),
    proposal("single", "run-b", command(), "2026-12-15T02:00:00Z", KEPT),
    proposal("test", "run-a", command(), "2026-12-15T01:00:00Z", KEPT),
  ];
  const hostOperation = row();
  hostOperation.request = { ...hostOperation.request, run: null };
  const html = htmlFor([...rows,hostOperation]);
  const state = await page.evaluate<{
    before: string; after: string; count: number; cards: [string,boolean][]; title: string; summary: boolean;
    marks: string[]; single: [string,boolean][]; extra: boolean; later: boolean; answered: string; standalone: boolean;
  }>(`(async () => {
    const posts = [], lookups = [], decisions = [], keys = []; let submission;
    let html = ${JSON.stringify(html)};
    globalThis.t = {text:(key,args) => args?.text ?? key};
    globalThis.molisWorkRequest = async (path, options) => {
      if (options.body) {
        posts.push(options.body);
        submission = options.key; keys.push(submission);
        throw Object.assign(new Error("Lost response"), {code:"ui_host.outcome_unknown", recovery:"check_result"});
      }
      const query = new URL(path,"https://test.invalid").searchParams;
      if (query.has("submission_key")) {
        lookups.push([!!submission && query.get("submission_key") === submission, query.getAll("review_id")]);
        if (lookups.length === 1 && ${lookup === "offline"}) throw new Error("Read unavailable");
        if (lookups.length === 1 && ${lookup === "not-saved"}) return {results:[],not_saved:posts[0].items.map(({review_id,version})=>({review_id,version}))};
        if (lookups.length <= 2 && ${lookup === "empty"}) return {results:[]};
        return {results:posts[0].items.map(({review_id,version})=>({review_id,version,receipt:{review_id,status:"rejected"}}))};
      }
      return {html,reviews:[1,2,3,4,5,6]};
    };
    molisWorkRequest.show = (node,error) => { node.textContent = error.message; };
    const announced = [];
    window.molisAnnounce = (words,options) => { announced.push([words,options?.urgent === true]); };
    const lifetime = {alive:true,visible:true,listen:(node,name,fn)=>node.addEventListener(name,fn),own(){},assertCurrent(){},signal:new AbortController().signal};
    const show = ${browserExport("agent-review/entry", "agentReviews")}({mountPluginClient:()=>lifetime,route:p=>p,headers:()=>({}),confirm:async()=>true,onDecision:({receipt,error})=>decisions.push(receipt?.review_id ?? error)});
    const root = document.createElement("div");
    document.body.appendChild(root);
    const draw = async next => {html = next ?? html + " "; await show(root,[],"s-1",null,{},{lifetime,signal:lifetime.signal});};
    await draw();
    const decks = () => [...root.querySelectorAll('[data-agent-review-deck]')];
    const deck = id => decks().find(item => item.dataset.agentReviewDeck === id);
    const focused = () => document.activeElement.closest('[data-agent-review-deck]')?.dataset.agentReviewDeck;
    const active = () => deck("run-a").querySelector('[data-deck-card]:not([hidden])');
    Object.assign(window,{posts,keys,lookups,decisions,announced,draw,deck,active,focused});
    decks()[1].querySelector('[data-deck-fold]').focus();
    const before = focused();
    await draw();
    const many=deck("run-a"), one=deck("run-b");
    return {
      before, after:focused(), count:decks().length,
      cards:[...many.querySelectorAll('[data-deck-card]')].map(card => [card.dataset.agentReviewItem,!card.hidden]),
      title:many.textContent, summary:!!many.querySelector('[data-deck-summary] [data-deck-submit]'),
      marks:[...many.querySelectorAll('[data-deck-goto]')].filter(el=>!el.closest('[data-deck-summary]')).map(el=>el.dataset.deckGoto),
      single:[...one.querySelectorAll('[data-deck-card]')].map(card=>[card.dataset.agentReviewItem,!card.hidden]),
      extra:!!one.querySelector('[data-deck-summary],[data-deck-submit],[data-deck-page]'), later:!!one.querySelector('[data-deck-choice=later]'),
      answered:root.querySelector('[data-agent-review-item=answered]')?.dataset.agentReviewPhase,
      standalone:!root.querySelector('[data-agent-review-item=r1]').closest('[data-agent-review-deck]')
    };
  })()`);
  assert.equal(state.count, 2);
  assert.ok(state.before);
  assert.equal(state.after, state.before);
  assert.deepEqual(state.cards, [["test", true], ["edit", false], ["install", false]]);
  assert.ok(state.title.includes(pageText("zh")("workbench.agent-review.deck-title",{n:3})));
  assert.equal(state.summary,true);
  assert.deepEqual(state.marks,["test","edit","install"]);
  assert.deepEqual(state.single,[["single",true]]);
  assert.equal(state.extra,false);
  assert.ok(state.later && state.standalone);
  assert.equal(state.answered,"rejected");
  const press = (selector: string) => page.click(`[data-agent-review-deck="run-a"] ${selector}`);
  await page.evaluate("active().focus()");
  await page.command("Input.dispatchKeyEvent",{type:"keyDown",key:"2",code:"Digit2"});
  await page.command("Input.dispatchKeyEvent",{type:"keyUp",key:"2",code:"Digit2"});
  assert.equal(await page.evaluate("active().dataset.agentReviewItem"), "edit");
  await press("[data-deck-page=prev]");
  assert.equal(await page.evaluate("active().querySelector('[data-deck-choice=always]').ariaPressed"),"true");
  await press("[data-deck-card]:not([hidden]) [data-deck-other]");
  const note = "  不要执行，  先改标题\n保留原文  ";
  await page.command("Input.insertText",{text:note});
  assert.deepEqual(await page.evaluate(`(async () => {
    document.activeElement.setSelectionRange(3,6);
    await draw();
    const input = document.activeElement;
    return [input.value,input.selectionStart,input.selectionEnd,active().querySelector('[data-deck-choice=always]').ariaPressed];
  })()`),[note,3,6,"false"]);
  await press("[data-deck-page=next]");
  await press("[data-deck-card]:not([hidden]) [data-deck-choice=skip]");
  await press("[data-deck-choice=later]");
  if (lookup === "saved") {
    const changed = rows[0]!;
    changed.request = { ...changed.request, reference: { ...changed.request.reference, version: "updated" }, document: command({ args: ["test", "web"] }) };
    await page.evaluate(`draw(${JSON.stringify(htmlFor([...rows, hostOperation]))})`);
    assert.equal(await page.evaluate("active()?.dataset.agentReviewItem"), "install");
    await press("[data-deck-choice=later]");
  }
  assert.equal(await page.evaluate("posts.length"),0);
  assert.ok((await page.evaluate<string>("deck('run-a').querySelector('[data-deck-summary]').textContent")).includes(note.trim()));
  await press("[data-deck-submit]");
  assert.deepEqual(await page.evaluate("lookups"), [[true,["test","edit"]]]);
  const failure = lookup === "not-saved" ? "workbench.agent-review.not-saved" : "Lost response";
  if (lookup !== "saved") {
    assert.deepEqual(await page.evaluate("decisions"), [failure]);
    assert.equal(await page.evaluate("posts.length"), 1);
    await page.evaluate("draw()");
    const told = await page.evaluate<string>("deck('run-a').querySelector('[data-deck-status]').textContent");
    assert.ok(told);
    assert.deepEqual(await page.evaluate("announced"), [[told, true]], "read out at once, and only once however often the deck is drawn again");
    await press("[data-deck-submit]");
    assert.deepEqual(await page.evaluate("lookups"), [[true,["test","edit"]], [true,["test","edit"]]]);
    if (lookup === "empty") {
      await page.evaluate("draw()");
      await press("[data-deck-submit]");
      assert.deepEqual(await page.evaluate("lookups"), Array.from({ length: 3 }, () => [true, ["test", "edit"]]));
    }
  }
  assert.deepEqual(await page.evaluate("decisions"), [...(lookup === "saved" ? [] : [failure]),
    ...(lookup === "empty" ? ["common.error.outcome-unknown"] : []), "test","edit"]);
  // The list names no result for what was answered: the keyboard goes to the card that still waits, not to the head of the page.
  await page.wait("active() !== null && document.activeElement === active()");
  const writes = lookup === "not-saved" ? 2 : 1;
  assert.equal(await page.evaluate("new Set(keys).size"), writes);
  assert.deepEqual(await page.evaluate("posts"),Array.from({ length: writes }, () => ({items:[
    {review_id:"test",version:"shown-version",decision:"reject",note:note.trim()},
    {review_id:"edit",version:"shown-version",decision:"reject"}
  ]})));
  await page.evaluate(`(async()=>{deck('run-a').querySelector('[data-deck-fold]').focus(); await draw(${JSON.stringify(htmlFor([rows[3]!]))});})()`);
  assert.equal(await page.evaluate("focused() ?? null"),null);
});

test("a confirmed answer on a card of its own is sent though the list came to hold another run while the person was asked", async t => {
  const page = await openSite(t), operation = row();
  operation.request = { ...operation.request, run: null };
  await page.evaluate(`(async () => {
    const posts = [], asked = [], html = ${JSON.stringify(htmlFor([operation]))};
    globalThis.t = {text:key => key};
    globalThis.molisWorkRequest = async (path, options) => {
      if (!options.body) return {html,reviews:[1]};
      posts.push(options.body); return {receipt:{review_id:options.body.review_id,status:"approved"}};
    };
    const lifetime = {alive:true,visible:true,listen:(node,name,fn)=>node.addEventListener(name,fn),own(){},assertCurrent(){},signal:new AbortController().signal};
    const show = ${browserExport("agent-review/entry", "agentReviews")}({mountPluginClient:()=>lifetime,route:p=>p,headers:()=>({}),confirm:()=>new Promise(resolve=>asked.push(resolve)),onDecision(){}});
    const root = document.body.appendChild(document.createElement("div"));
    const list = (...runs) => show(root,runs.map(run_id=>({run_id})),null,null,{},{lifetime,signal:lifetime.signal});
    Object.assign(window,{posts,asked,list});
    await list("run-a");
  })()`);
  await page.click("[data-agent-review-approve]");
  await page.wait("asked.length === 1");
  await page.evaluate("list('run-a', 'run-b')");
  assert.equal(await page.evaluate("posts.length"), 0, "nothing goes out before the person confirms");
  await page.evaluate("asked[0](true)");
  await page.wait("posts.length === 1");
  assert.deepEqual(await page.evaluate("posts.map(({review_id,version,decision}) => ({review_id,version,decision}))"),
    [{ review_id: operation.request.review_id, version: operation.request.reference.version, decision: "approve" }]);
});

test("decision 143: a card that lists later steps is answered once for them all, each as the person ticked it; without a page's own answer they go with their review", async t => {
  const page = await openSite(t), note = (title: string) => ({ kind: "tool-operation" as const, tool: "change-capability", summary_text: ["笔记 · 删除笔记"], action_text: ["笔记 · 删除笔记"],
    fields: [{ key: "effect", label_text: ["影响"], value: "找不回" }, { key: "title", label_text: ["标题"], value: title }] });
  const asking = proposal("first", "run-a", note("甲"), "2026-12-15T01:00:00Z", KEPT);
  asking.request = { ...asking.request, later: [{ step_id: "call-2", version: "v2", document: note("乙") }, { step_id: "call-3", version: "v3", document: note("丙") }] };
  await page.evaluate(`(async () => {
    const posts = []; let html = ${JSON.stringify(htmlFor([asking]))};
    ${pageTextScript("zh")}
    globalThis.molisWorkRequest = async (path, options) => {
      if (!options.body) return {html,reviews:[1]};
      const saved = ({review_id,decision}) => ({review_id,receipt:{review_id,status:decision==="approve"?"approved":"rejected"}});
      posts.push(options.body);
      if (!options.body.items) return saved(options.body);
      window.saving = document.querySelector('[data-deck-line]').textContent;
      return {results:[saved(options.body.items[0]), {review_id:"next",code:"changed"}]};
    };
    const lifetime = {alive:true,visible:true,listen:(node,name,fn)=>node.addEventListener(name,fn),own(){},assertCurrent(){},signal:new AbortController().signal};
    const reviews = ${browserExport("agent-review/entry", "agentReviews")};
    Object.assign(window,{posts,again:(next=html)=>{
      html = next;
      const root = document.createElement("div");
      document.body.replaceChildren(root);
      const show = reviews({mountPluginClient:()=>lifetime,route:p=>p,headers:()=>({}),confirm:words=>{posts.push(words);return true},onDecision(){}});
      return show(root,[{run_id:"run-a"}],null,null,{},{lifetime,signal:lifetime.signal});
    }});
    await again();
  })()`);
  assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-deck-card]')].map(card => [...card.querySelectorAll('.agent-review-group__name')].map(name => name.textContent))"), [["标题 甲", "标题 乙", "标题 丙"]], "one card, each by what tells it from the others");
  const sent = () => page.evaluate("posts.splice(0).filter(one => typeof one === 'object')");
  await page.click("[data-deck-member=call-2]");
  await page.click("[data-deck-choice=approve]");
  await page.wait("posts.some(one => typeof one === 'object')");
  assert.equal(await page.evaluate("posts[0].split('\\n').length"), 4, "the person is asked about all three");
  const version = asking.request.reference.version;
  const partial = { review_id: "first", version, decision: "approve", later: [{ step_id: "call-2", version: "v2", decision: "reject" }, { step_id: "call-3", version: "v3", decision: "approve" }] };
  assert.deepEqual(await sent(), [partial]);
  // Its own thing taken out, the others kept for good.
  await page.evaluate("again()");
  await page.wait("document.querySelector('[data-deck-choice=always]:not([disabled])')");
  await page.click("[data-deck-member=first]");
  await page.click("[data-deck-choice=always]");
  await page.wait("posts.some(one => typeof one === 'object')");
  assert.deepEqual(await sent(), [{ review_id: "first", version, decision: "reject", later: [{ step_id: "call-2", version: "v2", decision: "approve", remember: "permanent" }, { step_id: "call-3", version: "v3", decision: "approve" }] }]);

  // Two cards wait for a final submission. Rebuild the viewer, keeping only this tab's drafts.
  const pair = (title: string, revision: string) => {
    const next = proposal("next", "run-a", note("丁"), "2026-12-15T01:00:01Z");
    next.request = { ...next.request, later: [{ step_id: "last", version: revision, document: note(title) }] };
    return htmlFor([asking, next]);
  };
  const picks = () => page.evaluate(`[...document.querySelectorAll('[data-deck-card]')].map(card => [
    card.querySelector('[data-deck-choice=approve]').ariaPressed, ...[...card.querySelectorAll('[data-deck-member]')].map(box => box.checked)])`);
  await page.evaluate(`again(${JSON.stringify(pair("戊", "v5"))})`);
  for (const id of ["call-2", "last"]) {
    await page.click(`[data-deck-member="${id}"]`);
    await page.click("[data-deck-card]:not([hidden]) [data-deck-choice=approve]");
  }
  await page.evaluate("again()");
  assert.deepEqual(await picks(), [["true", true, false, true], ["true", true, false]]);
  await page.evaluate(`again(${JSON.stringify(pair("己", "v6"))})`);
  assert.deepEqual(await picks(), [["true", true, false, true], ["false", true, true]]);
  for (const id of ["next", "last"]) await page.click(`[data-deck-member="${id}"]`);
  await page.evaluate("again()");
  await page.evaluate("document.querySelector('[data-agent-review-item=next]').focus()");
  assert.equal(await page.evaluate("document.activeElement.querySelector('[data-deck-choice=approve]')?.disabled"), true);
  for (const type of ["keyDown", "keyUp"]) await page.command("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter" });
  assert.deepEqual(await picks(), [["true", true, false, true], ["false", false, false]]);
  await page.click("[data-agent-review-item=next] [data-deck-choice=skip]");
  const words = pageText("zh");
  assert.equal(await page.evaluate("document.querySelector('[data-deck-line]').textContent"),
    [words("workbench.agent-review.deck-sum-approve", { n: 2 }), words("workbench.agent-review.deck-sum-skip", { n: 3 })].join(" · "));
  assert.equal(await page.evaluate("posts.length"), 0);
  await page.click("[data-deck-submit]");
  await page.wait("posts.some(one => typeof one === 'object')");
  assert.deepEqual(await sent(), [{ items: [partial, { review_id: "next", version, decision: "reject", later: [{ step_id: "last", version: "v6", decision: "reject" }] }] }]);
  assert.equal(await page.evaluate("window.saving"), words("workbench.agent-review.deck-saving", { n: 5 }));
  assert.equal(await page.evaluate("document.querySelector('[data-deck-status]').textContent"),
    words("workbench.agent-review.deck-saved", { n: 3 }) + " " + words("workbench.agent-review.deck-returned", { n: 2 }));
});
