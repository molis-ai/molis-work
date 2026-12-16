import assert from "node:assert/strict";
import test from "node:test";
import { installHostUiText, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { renderAgentReviewSurface, type AgentReviewRow } from "@molis-ai/molis-work-app-workbench";
import { AGENT_REVIEW_CLIENT_FACTORY_SCRIPT } from "../apps/workbench/dist/scripts/client/agent-review.js";
import { sharedGoalChrome } from "./fixtures/goal-browser.js";
import { pageText } from "./fixtures/page-text.js";
import { reviewPrimitives as p, row, receipt } from "./fixtures/agent-review-row.js";

installHostUiText();
const chrome = sharedGoalChrome();
const htmlFor = (rows: AgentReviewRow[]) => runWithLocale("zh", () => renderAgentReviewSurface({ rows, primitives: p }));

function proposal(id: string, run: string, document: AgentReviewRow["request"]["document"], at: string, overrides: Partial<AgentReviewRow> = {}): AgentReviewRow {
  const item = row(overrides);
  item.request = { ...item.request, review_id: id, reference: { ...item.request.reference, id }, run: { run_id: run, session_id: "s-1" }, kind: document.kind, document, requested_at: at };
  return item;
}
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
    proposal("kept", "run-a", command(), "2026-12-15T01:00:00Z"),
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

test("105-1b: typing replaces a lasting approval even when paging without pressing send, and refresh stays in the same round", async t => {
  const browser = await chrome.harness();
  assert.ok(browser);
  const context = await browser.context();
  t.after(() => context.close());
  const page = await context.page();
  const rows = [
    proposal("install", "run-a", command({ grants: { paths: [], network: true } }), "2026-12-15T01:00:02Z"),
    proposal("answered", "run-a", row().request.document, "2026-12-15T00:59:00Z", { receipt: receipt({ review_id: "answered", status: "rejected" }) }),
    proposal("edit", "run-a", row().request.document, "2026-12-15T01:00:01Z"),
    proposal("single", "run-b", command(), "2026-12-15T02:00:00Z"),
    proposal("test", "run-a", command(), "2026-12-15T01:00:00Z"),
  ];
  const hostOperation = row();
  hostOperation.request = { ...hostOperation.request, run: null };
  const html = htmlFor([...rows,hostOperation]);
  const state = await page.evaluate<{
    before: string; after: string; count: number; cards: [string,boolean][]; title: string; summary: boolean;
    marks: string[]; single: [string,boolean][]; extra: boolean; later: boolean; answered: string; standalone: boolean;
  }>(`(async () => {
    const posts = [];
    let html = ${JSON.stringify(html)};
    globalThis.t = {text:(key,args) => args?.text ?? key};
    globalThis.molisWorkRequest = async (_, options) => {
      if (options.body) { posts.push(options.body); return {results:[]}; }
      return {html,reviews:[1,2,3,4,5,6]};
    };
    const lifetime = {alive:true,visible:true,listen:(node,name,fn)=>node.addEventListener(name,fn),own(){},assertCurrent(){},signal:new AbortController().signal};
    const show = (${AGENT_REVIEW_CLIENT_FACTORY_SCRIPT})({mountPluginClient:()=>lifetime,route:p=>p});
    const root = document.createElement("div");
    document.body.appendChild(root);
    const draw = async next => {html = next ?? html + " "; await show(root,[],"s-1",undefined,undefined,{lifetime});};
    await draw();
    const decks = () => [...root.querySelectorAll('[data-agent-review-deck]')];
    const deck = id => decks().find(item => item.dataset.agentReviewDeck === id);
    const focused = () => document.activeElement.closest('[data-agent-review-deck]')?.dataset.agentReviewDeck;
    const active = () => deck("run-a").querySelector('[data-deck-card]:not([hidden])');
    Object.assign(window,{posts,draw,deck,active,focused});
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
  const press = async (selector: string) => {
    const {x,y} = await page.evaluate<{x:number;y:number}>(`(() => {
      const button = deck("run-a").querySelector(${JSON.stringify(selector)});
      button.scrollIntoView({block:"center"});
      const b = button.getBoundingClientRect();
      if(!b.width || button.disabled) throw new Error("inactive control");
      return {x:b.x+b.width/2,y:b.y+b.height/2};
    })()`);
    for (const type of ["mousePressed","mouseReleased"]) await page.command("Input.dispatchMouseEvent",{type,x,y,button:"left",clickCount:1});
  };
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
  assert.equal(await page.evaluate("posts.length"),0);
  assert.ok((await page.evaluate<string>("deck('run-a').querySelector('[data-deck-summary]').textContent")).includes(note.trim()));
  await press("[data-deck-submit]");
  assert.deepEqual(await page.evaluate("posts"),[{items:[
    {review_id:"test",version:"shown-version",decision:"reject",note:note.trim()},
    {review_id:"edit",version:"shown-version",decision:"reject"}
  ]}]);
  await page.evaluate(`(async()=>{deck('run-a').querySelector('[data-deck-fold]').focus(); await draw(${JSON.stringify(htmlFor([rows[3]!]))});})()`);
  assert.equal(await page.evaluate("focused() ?? null"),null);
});
