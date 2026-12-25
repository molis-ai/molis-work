import { CONTEXT_TOOLBAR_CLIENT_SCRIPT, CONTEXT_TOOLBAR_STYLES, INPUT_RECEIPTS_CLIENT_SCRIPT, INPUT_RECEIPTS_STYLES, renderInteractionComposerTarget, renderInteractionNextSteps, renderInteractionOperation, renderInteractionOptions, renderInteractionQuestion, type InteractionField, type InteractionOperationView, INTERACTION_CLIENT_SCRIPT, INTERACTION_STYLES } from "@molis-ai/molis-work-design-system";
import { resolveCatalogSay, type CatalogSay } from "./catalog-parts.js";
import { readFileSync } from "node:fs";
import { shelfManifest } from "@molis-ai/molis-work-module-shelf/surface";
import { codingManifest, CODING_STYLES } from "@molis-ai/molis-work-plugin-coding";
import { diffManifest } from "@molis-ai/molis-work-plugin-diff";

/**
 * The component board's section for the context toolbar. Its style and its demo program are inlined here, not added to the shared
 * sheets: nothing reaches a page until the workbench takes the bar into use. The sample content is labelled as a sample.
 */

const CONTEXT_TOOLBAR_STATIC_STYLES = `
.mw-ctx--static { position: static; display: inline-flex; max-width: 100%; overflow-x: auto; animation: none; }
.mw-ctx-demo { display: grid; gap: 12px; }
.mw-ctx-demo__text { margin: 0; padding: 16px; max-width: 560px; border-radius: var(--r-card, 12px); background: var(--paper); line-height: 1.8; }
.mw-ctx-demo__log { margin: 0; font-size: 12px; color: var(--muted); min-height: 1.5em; }
.mw-ctx-demo__form { display: grid; gap: 8px; }
.mw-ctx-demo__form input { min-height: var(--control-h, 32px); }
`;

const btn = (inner: string, attrs = '') => `<button type="button" class="mw-btn mw-btn--ghost" ${attrs}>${inner}</button>`;
const glyph = (letter: string, label: string, pressed = false) => btn(`<span class="mw-ctx__glyph" data-glyph="${letter}">${letter}</span>`, `aria-label="${label}" title="${label}" aria-pressed="${pressed}"`);

/** The board's section: static states, and a live bar on sample text. */
function renderContextToolbarExample(say: CatalogSay = resolveCatalogSay()): string {
  const barLabel = say('workbench.catalog-board.ex.ctx-bar-label');
  const staticBar = (label: string, body: string) => `<figure class="mw-catalog__specimen"><figcaption>${label}</figcaption><div class="mw-ctx mw-ctx--static" role="toolbar" aria-label="${barLabel}">${body}</div></figure>`;
  const bold = say('workbench.catalog-board.ex.ctx-bold');
  const italic = say('workbench.catalog-board.ex.ctx-italic');
  const underline = say('workbench.catalog-board.ex.ctx-underline');
  const evidence = say('workbench.catalog-board.ex.ctx-act-evidence');
  const counter = say('workbench.catalog-board.ex.ctx-act-counter');
  const steps = say('workbench.catalog-board.ex.ctx-act-steps');
  const more = say('workbench.catalog-board.ex.ctx-more');
  const assistant = say('workbench.catalog-board.ex.ctx-assistant');
  const tools = `<div class="mw-ctx__tools" role="group" aria-label="${say('workbench.catalog-board.ex.ctx-tools-label')}">${glyph('B', bold, true)}${glyph('I', italic)}${glyph('U', underline)}${btn(`<span>${say('workbench.catalog-board.ex.ctx-format')}</span>`, 'aria-haspopup="menu" aria-expanded="false"')}</div>`;
  const actions = `${btn(`<span>${evidence}</span>`, 'data-emphasis="true"')}${btn(`<span>${counter}</span>`)}${btn(`<span>${steps}</span>`)}${btn(`<span>${more}</span>`, 'aria-haspopup="menu" aria-expanded="false"')}${btn(`<span>${assistant}</span>`)}`;
  const narrow = `${btn(`<span>${evidence}</span>`)}${btn(`<span>${counter}</span>`)}${btn(`<span>${more}</span>`, 'aria-haspopup="menu" aria-expanded="false"')}${btn('', `aria-label="${assistant}" title="${say('workbench.catalog-board.ex.ctx-ask-assistant')}"`)}`;
  const initialCopy = {
    bold, italic, underline,
    strike: say('workbench.catalog-board.ex.ctx-strike'),
    h2: say('workbench.catalog-board.ex.ctx-h2'),
    list: say('workbench.catalog-board.ex.ctx-list'),
    link: say('workbench.catalog-board.ex.ctx-link'),
    linkUrl: say('workbench.catalog-board.ex.ctx-link-url'),
    apply: say('workbench.catalog-board.ex.ctx-apply'),
    evidence, counter, steps,
    summary: say('workbench.catalog-board.ex.ctx-act-summary'),
    groupUnderstand: say('workbench.catalog-board.ex.ctx-group-understand'),
    explain: say('workbench.catalog-board.ex.ctx-act-explain'),
    translate: say('workbench.catalog-board.ex.ctx-act-translate'),
    needModel: say('workbench.catalog-board.ex.ctx-need-model'),
    basisText: say('workbench.catalog-board.ex.ctx-basis-text'),
    basisTitle: say('workbench.catalog-board.ex.ctx-basis-title'),
    logAssistant: say('workbench.catalog-board.ex.ctx-log-assistant'),
    logDismiss: say('workbench.catalog-board.ex.ctx-log-dismiss'),
    logLinkApply: say('workbench.catalog-board.ex.ctx-log-link-apply'),
    logLinkClose: say('workbench.catalog-board.ex.ctx-log-link-close'),
  };
  const demoScript = `(() => {
  const factory = ${CONTEXT_TOOLBAR_CLIENT_SCRIPT};
  const text = document.querySelector("[data-ctx-demo-text]"), log = document.querySelector("[data-ctx-demo-log]");
  if (!text || !log) return;
  const copy = ${JSON.stringify(initialCopy).replaceAll('<', '\\u003c')};
  const report = (message) => { log.textContent = message; };
  const bar = factory({
    choose: (key) => report(globalThis.t?.text ? globalThis.t.text("workbench.catalog-board.ex.ctx-log-choose", { key }) : key),
    assistant: () => report(copy.logAssistant),
    dismiss: () => report(copy.logDismiss),
  });
  const pressed = { strong: false, em: false };
  let context = "";
  const publish = () => text.dispatchEvent(new CustomEvent("molis:context-tools", { bubbles: true, detail: { context_id: context, groups: [
    { id: "marks", collapse: "overflow", items: [
      { id: "strong", label: copy.bold, glyph: "B", pressed: pressed.strong, shortcut: "⌘B" }, { id: "em", label: copy.italic, glyph: "I", pressed: pressed.em, shortcut: "⌘I" },
      { id: "underline", label: copy.underline, glyph: "U" }, { id: "strike", label: copy.strike, glyph: "S" }] },
    { id: "blocks", collapse: "overflow", items: [{ id: "h2", label: copy.h2, glyph: "H2" }, { id: "list", label: copy.list, icon: "list" }] },
    { id: "insert", collapse: "never", items: [{ id: "link", label: copy.link, icon: "link", opens: "panel" }] }] } }));
  text.addEventListener("molis:context-tool-invoke", (event) => {
    const detail = event.detail;
    if (!detail || detail.context_id !== context) return;
    if (detail.id === "link") {
      const form = document.createElement("form");
      form.className = "mw-ctx-demo__form";
      const label = document.createElement("label");
      label.textContent = copy.linkUrl;
      const input = document.createElement("input");
      input.className = "mw-input";
      input.type = "url";
      input.value = "https://example.com";
      label.append(input);
      const wrap = document.createElement("div");
      const submitBtn = document.createElement("button");
      submitBtn.className = "mw-btn mw-btn--primary";
      submitBtn.type = "submit";
      submitBtn.textContent = copy.apply;
      wrap.append(submitBtn);
      form.append(label, wrap);
      form.addEventListener("submit", (submit) => { submit.preventDefault(); bar.closePanel(); report(copy.logLinkApply); });
      text.dispatchEvent(new CustomEvent("molis:context-panel-open", { bubbles: true, detail: { context_id: context, node: form, label: copy.link, onClose: () => report(copy.logLinkClose) } }));
      return;
    }
    if (detail.id in pressed) { pressed[detail.id] = !pressed[detail.id]; publish(); }
    report(globalThis.t?.text ? globalThis.t.text("workbench.catalog-board.ex.ctx-log-tool", { id: detail.id }) : detail.id);
  });
  let timer = 0;
  document.addEventListener("selectionchange", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const selection = getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount || !text.contains(selection.anchorNode) || !text.contains(selection.focusNode)) { if (!bar.busy()) bar.hide(); return; }
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      context = "demo:" + selection.toString().trim().slice(0, 40);
      bar.show({ context_id: context, anchor: { rect }, assistant: true,
        actions: [{ key: "a", label: copy.evidence }, { key: "b", label: copy.counter }, { key: "c", label: copy.steps }, { key: "d", label: copy.summary }],
        more: [{ title: copy.groupUnderstand, items: [{ key: "e", label: copy.explain }, { key: "f", label: copy.translate, note: copy.needModel, disabled: true }] }],
        basis: { text: copy.basisText, title: copy.basisTitle } });
      publish();
    }, 120);
  });
})();`;
  return `<style>${CONTEXT_TOOLBAR_STYLES}${CONTEXT_TOOLBAR_STATIC_STYLES}</style>
  <p class="mw-catalog__hint">${say('workbench.catalog-board.ex.ctx-hint')}</p>
  <div class="mw-catalog__specimens">
    ${staticBar(say('workbench.catalog-board.ex.ctx-cap-wide'), tools + actions)}
    ${staticBar(say('workbench.catalog-board.ex.ctx-cap-narrow'), narrow)}
    ${staticBar(say('workbench.catalog-board.ex.ctx-cap-readonly'), actions)}
  </div>
  <div class="mw-ctx-demo" data-primitive="context-toolbar">
    <p class="mw-ctx-demo__text" data-ctx-demo-text>${say('workbench.catalog-board.ex.ctx-demo-text')}</p>
    <p class="mw-ctx-demo__log" data-ctx-demo-log role="status" aria-live="polite"></p>
  </div>
  <script>${demoScript}</script>`;
}

const INPUT_RECEIPTS_STATIC_STYLES = `
.mw-rc-specimens{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:24px;align-items:start}
.mw-rc-coding,.mw-rc-assistant{display:grid;gap:14px;padding:16px;border-radius:var(--r-row);background:var(--paper);box-shadow:var(--lift-1)}
.mw-rc-coding article{padding:10px 12px;border-radius:var(--r-row);background:var(--wash);color:var(--ink);font-size:13px}
.mw-rc-coding article[data-kind=notice]{padding-left:12px;border-left:2px solid var(--line);background:none;color:var(--muted)}
.mw-rc-assistant{max-width:380px}
.mw-rc-assistant>div{display:flex;flex-direction:column;gap:12px}
.mw-rc-assistant p.msg{align-self:flex-end;max-width:85%;margin:0;padding:8px 12px;border-radius:14px;background:var(--wash);color:var(--ink);font-size:13px}
.mw-rc-assistant p.msg[data-kind=notice]{align-self:stretch;background:none;color:var(--muted);font-size:12px}
.mw-rc-assistant .mw-receipt{align-self:flex-end;max-width:88%;margin-top:-8px}
.mw-rc-controls{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:16px;font-size:12px;color:var(--muted)}
`;

/**
 * The component board's specimen of the supplement receipt: every state in Coding's bubble and under the Assistant's, from
 * the same program and the same turns. Advancing a step moves the second supplement on, so the board shows a change in place
 * and what the page's status region says about it. Withdraw and correct work on the board: a correction is added as a new
 * supplement naming the one it corrects, so both ends of the link show.
 */
function renderInputReceiptsExample(say: CatalogSay = resolveCatalogSay()): string {
  const turns = [
    { turn_id: 't1', kind: 'user', text: say('workbench.catalog-board.ex.rc-turn-1'), steer: { id: 'steer-1', state: 'received' } },
    { turn_id: 't2', kind: 'user', text: say('workbench.catalog-board.ex.rc-turn-2'), steer: { id: 'steer-2', state: 'applied' } },
    { turn_id: 't3', kind: 'user', text: say('workbench.catalog-board.ex.rc-turn-3'), steer: { id: 'steer-3', state: 'read', read_by: 'call-3' }, open: true },
    { turn_id: 't4', kind: 'user', text: say('workbench.catalog-board.ex.rc-turn-4'), steer: { id: 'steer-4', state: 'read',
      questions: [{ pending_id: 'pend-2', state: 'open' }] } },
    { turn_id: 't5', kind: 'user', text: say('workbench.catalog-board.ex.rc-turn-5'), steer: { id: 'steer-5', state: 'read' } },
    { turn_id: 't6', kind: 'user', text: say('workbench.catalog-board.ex.rc-turn-6'), steer: { id: 'steer-6', state: 'unread' } },
    { turn_id: 't7', kind: 'user', text: say('workbench.catalog-board.ex.rc-turn-7'), steer: { id: 'steer-7', state: 'withdrawn' } },
    { turn_id: 't8', kind: 'notice', text: say('workbench.catalog-board.ex.rc-turn-8'), steer: { id: 'steer-8', state: 'read' } },
  ];
  const steps = [{ id: 'step-2', title: say('workbench.catalog-board.ex.rc-board-node'), state: say('common.input-receipts.step.not-started') }];
  const script = `(()=>{const coding=document.querySelector('[data-rc-coding]'),assistant=document.querySelector('[data-rc-assistant]');if(!coding||!assistant)return;
    const readText=globalThis.t.text,ui=(${INPUT_RECEIPTS_CLIENT_SCRIPT})(readText);
    const turns=${JSON.stringify(turns).replaceAll('<', '\\u003c')},added={run_id:'run-1',added:readBy=>readBy==='call-3'?${JSON.stringify(steps).replaceAll('<', '\\u003c')}:[],openStep(){}};
    const act={withdraw:async id=>{turns.find(turn=>turn.steer.id===id).steer.state='withdrawn';setTimeout(paint);},
      correct:async(about,text)=>{const n=turns.length+1;turns.push({turn_id:'t'+n,kind:'user',text,steer:{id:'steer-'+n,state:'received',about}});setTimeout(paint);}};
    const paint=()=>{coding.replaceChildren();assistant.replaceChildren();for(const turn of turns){
      const node=document.createElement('article');node.dataset.kind=turn.kind;node.textContent=turn.text;const a=ui.line(coding,turn,{...added,awaiting_input:turn.turn_id==='t1'?[{}]:[]},act);if(a)node.append(a);coding.append(node);
      const bubble=document.createElement('p');bubble.className='msg';bubble.dataset.kind=turn.kind;bubble.textContent=turn.text;assistant.append(bubble);const b=ui.line(assistant,turn,{...added,awaiting_input:turn.turn_id==='t1'?[{}]:[]},act);if(b)assistant.append(b);
      if(turn.open){a?.setAttribute('open','');b?.setAttribute('open','');delete turn.open;}}};
    paint();
    const steps=[{state:'read'}];
    document.querySelector('[data-rc-step]')?.addEventListener('click',()=>{const next=steps.shift();if(!next)return;Object.assign(turns[1].steer,next);paint();
      requestAnimationFrame(()=>requestAnimationFrame(()=>{const said=document.querySelector('[data-mw-announce=polite]')?.textContent;const out=document.querySelector('[data-rc-said]');if(out&&said)out.textContent=said;}));});
  })();`;
  return `<style>${INPUT_RECEIPTS_STYLES}${INPUT_RECEIPTS_STATIC_STYLES}</style>
  <div class="mw-rc-specimens">
    <figure class="mw-catalog__specimen"><figcaption>${say('workbench.catalog-board.ex.rc-cap-coding')}</figcaption><div class="mw-rc-coding" data-rc-coding></div></figure>
    <figure class="mw-catalog__specimen"><figcaption>${say('workbench.catalog-board.ex.rc-cap-assistant')}</figcaption><div class="mw-rc-assistant"><div role="log" aria-live="polite" aria-relevant="additions" data-rc-assistant></div></div></figure>
  </div>
  <div class="mw-rc-controls"><button type="button" class="mw-btn mw-btn--secondary" data-rc-step>${say('workbench.catalog-board.ex.rc-step-btn')}</button><span>${say('workbench.catalog-board.ex.rc-status-prefix')}<output data-rc-said>${say('workbench.catalog-board.ex.rc-status-none')}</output></span></div>
  <script>${script}</script>`;
}

const calendar = { months: [{ year: 2026, month: 9 }, { year: 2026, month: 10 }], today: '2026-10-12' };
const card = (label: string, body: string, wide = false) => `<figure class="mw-catalog__specimen${wide ? ' mw-ix-specimen--wide' : ''}"><figcaption>${label}</figcaption><div class="mw-ix-specimen">${body}</div></figure>`;

/** The component board's specimens of every interaction part and state, with fixed sample content. */
function renderInteractionExample(say: CatalogSay = resolveCatalogSay()): string {
  const fields = (errors: Partial<Record<string, string>> = {}, refreshed?: string): InteractionField[] => [
    { id: 'format', label: say('workbench.catalog-board.ex.ix-f-format'), hint: say('workbench.catalog-board.ex.ix-f-format-hint'), control: { kind: 'choice', options: [
      { value: 'together', label: say('workbench.catalog-board.ex.ix-opt-together'), description: say('workbench.catalog-board.ex.ix-opt-together-desc'), recommended: true, selected: true },
      { value: 'async', label: say('workbench.catalog-board.ex.ix-opt-async'), description: say('workbench.catalog-board.ex.ix-opt-async-desc') }] } },
    { id: 'topics', label: say('workbench.catalog-board.ex.ix-f-topics'), hint: say('workbench.catalog-board.ex.ix-f-topics-hint'), control: { kind: 'choice', multiple: true, options: [
      { value: 'first', label: say('workbench.catalog-board.ex.ix-opt-first'), selected: true },
      { value: 'recovery', label: say('workbench.catalog-board.ex.ix-opt-recovery'), selected: true },
      { value: 'detail', label: say('workbench.catalog-board.ex.ix-opt-detail') }] } },
    { id: 'notes', label: say('workbench.catalog-board.ex.ix-f-notes'), hint: say('workbench.catalog-board.ex.ix-f-notes-hint'), error: errors.notes,
      control: { kind: 'text', multiline: true, value: say('workbench.catalog-board.ex.ix-f-notes-val'), placeholder: say('workbench.catalog-board.ex.ix-f-notes-ph') },
      notice: { text: say('workbench.catalog-board.ex.ix-f-notes-notice'), actions: [{ id: 'adopt', label: say('workbench.catalog-board.ex.ix-act-adopt') }, { id: 'keep', label: say('workbench.catalog-board.ex.ix-act-keep'), variant: 'ghost' }] } },
    { id: 'minutes', label: say('workbench.catalog-board.ex.ix-f-minutes'), hint: say('workbench.catalog-board.ex.ix-f-minutes-hint'), error: errors.minutes, refreshed,
      control: { kind: 'number', value: errors.minutes ? 'two' : '30', unit: say('workbench.catalog-board.ex.pat-unit-min'), step: 5, stepLabels: [say('workbench.catalog-board.ex.ix-step-dec'), say('workbench.catalog-board.ex.ix-step-inc')] } },
    { id: 'date', label: say('workbench.catalog-board.ex.ix-f-date'), hint: say('workbench.catalog-board.ex.ix-f-date-hint'), control: { kind: 'date', value: '2026-10-15', weekday: say('workbench.catalog-board.ex.ix-wd-thu'), calendar } },
    { id: 'when', label: say('workbench.catalog-board.ex.ix-f-when'), hint: say('workbench.catalog-board.ex.ix-f-when-hint'), control: { kind: 'datetime', date: '2026-10-16', time: '10:00', weekday: say('workbench.catalog-board.ex.ix-wd-fri'), zone: say('workbench.catalog-board.ex.ix-tz-la'), calendar } },
    { id: 'materials', label: say('workbench.catalog-board.ex.ix-f-materials'), hint: say('workbench.catalog-board.ex.ix-f-materials-hint'), error: errors.materials, control: { kind: 'reference', source: 'material', multiple: true, max: 2, placeholder: say('workbench.catalog-board.ex.ix-f-materials-ph'),
      picked: errors.materials ? [] : [{ value: 'goal', label: say('workbench.catalog-board.ex.ix-target-label') }] } },
  ];
  const footer = (note: string, error = false) => ({
    note, error, keys: say('workbench.catalog-board.ex.ix-footer-keys'),
    actions: [{ id: 'cancel', label: say('workbench.catalog-board.ex.ix-act-skip'), variant: 'ghost' as const }, { id: 'submit', label: say('workbench.catalog-board.ex.ix-act-submit'), variant: 'primary' as const, type: 'submit' as const }],
  });
  const answeredRows: Array<[string, string]> = [
    [say('workbench.catalog-board.ex.ix-f-format'), say('workbench.catalog-board.ex.ix-opt-together')],
    [say('workbench.catalog-board.ex.ix-f-topics'), say('workbench.catalog-board.ex.ix-ans-topics')],
    [say('workbench.catalog-board.ex.ix-f-notes'), say('workbench.catalog-board.ex.ix-ans-notes')],
    [say('workbench.catalog-board.ex.ix-f-minutes'), say('workbench.catalog-board.ex.ix-ans-duration')],
    [say('workbench.catalog-board.ex.ix-f-when'), say('workbench.catalog-board.ex.ix-ans-when')],
    [say('workbench.catalog-board.ex.ix-f-materials'), say('workbench.catalog-board.ex.ix-target-label')],
  ];
  const operation = (id: string, patch: Partial<InteractionOperationView>): InteractionOperationView => ({
    id, kicker: say('workbench.catalog-board.ex.ix-op-kicker'), title: say('workbench.catalog-board.ex.ix-op-title'), badge: { label: say('workbench.catalog-board.ex.ix-badge-preview'), tone: 'waiting' },
    target: { prefix: say('workbench.catalog-board.ex.ix-prefix-acts-on'), label: say('workbench.catalog-board.ex.ix-target-label'), version: say('workbench.catalog-board.ex.ix-ver-1') }, impact: say('workbench.catalog-board.ex.ix-op-impact'), ...patch,
  });
  const preview = { title: say('workbench.catalog-board.ex.ix-preview-title'), rows: answeredRows, note: say('workbench.catalog-board.ex.ix-preview-note') };
  const errMinutes = say('workbench.catalog-board.ex.ix-err-minutes');
  const errMaterials = say('workbench.catalog-board.ex.ix-err-materials');
  const question = renderInteractionQuestion({ id: 'ix-q-open', kicker: say('workbench.catalog-board.ex.ix-q-kicker-open'), title: say('workbench.catalog-board.ex.ix-q-title'), badge: { label: say('workbench.catalog-board.ex.ix-badge-waiting'), tone: 'waiting' },
    collapse: { id: 'collapse', label: say('workbench.catalog-board.ex.ix-act-collapse') }, intro: say('workbench.catalog-board.ex.ix-q-intro'),
    about: say('workbench.catalog-board.ex.ix-q-about'), target: { prefix: say('workbench.catalog-board.ex.ix-prefix-for'), label: say('workbench.catalog-board.ex.ix-target-label'), version: say('workbench.catalog-board.ex.ix-ver-1') },
    evidence: { label: say('workbench.catalog-board.ex.ix-evidence-label'), rows: [['request_id', 'req-7f3a'], ['about', 'input-12'], ['pending', say('workbench.catalog-board.ex.ix-evidence-pending')]] },
    fields: fields({ minutes: errMinutes, materials: errMaterials }, say('workbench.catalog-board.ex.ix-refreshed')), footer: footer(say('workbench.catalog-board.ex.ix-note-errors', { count: 2 }), true) });
  // Every question comes with an answer: one line each, pressed to change it in place.
  const settled = renderInteractionQuestion({ id: 'ix-q-answers', layout: 'answers', kicker: say('workbench.catalog-board.ex.ix-q-kicker-open'), title: say('workbench.catalog-board.ex.ix-q-title'),
    fields: fields().filter(field => ['format', 'topics', 'minutes', 'when'].includes(field.id)).map(({ hint: _hint, ...field }) => field), footer: footer(say('workbench.catalog-board.ex.ix-note-draft-local')) });
  // An Agent writes its questions itself: a whole sentence takes the full line above its control, a short name stays beside it.
  const sentences = renderInteractionQuestion({ id: 'ix-q-long', kicker: say('workbench.catalog-board.ex.ix-ql-kicker'), title: say('workbench.catalog-board.ex.ix-ql-title'), badge: { label: say('workbench.catalog-board.ex.ix-badge-waiting'), tone: 'waiting' },
    fields: [
      { id: 'origin', label: say('workbench.catalog-board.ex.ix-ql-origin'), control: { kind: 'text', value: '' } },
      { id: 'push', label: say('workbench.catalog-board.ex.ix-ql-push'), control: { kind: 'choice', options: [{ value: 'now', label: say('workbench.catalog-board.ex.ix-ql-push-now') }, { value: 'later', label: say('workbench.catalog-board.ex.ix-ql-push-later') }] } },
      { id: 'date', label: say('workbench.catalog-board.ex.ix-f-date'), control: { kind: 'date', value: '2026-10-15', weekday: say('workbench.catalog-board.ex.ix-wd-thu') } },
    ], footer: { note: '', actions: [{ id: 'submit', label: say('workbench.catalog-board.ex.ix-act-submit'), variant: 'primary', type: 'submit' }] } });
  const answered = renderInteractionQuestion({ id: 'ix-q-done', kicker: say('workbench.catalog-board.ex.ix-q-kicker-done'), title: say('workbench.catalog-board.ex.ix-q-title'), badge: { label: say('workbench.catalog-board.ex.ix-badge-submitted'), tone: 'done' }, fields: [],
    answered: { rows: answeredRows, actions: [{ id: 'revise', label: say('workbench.catalog-board.ex.ix-act-revise'), variant: 'ghost' }] }, footer: footer('') });
  const expired = renderInteractionQuestion({ id: 'ix-q-expired', kicker: say('workbench.catalog-board.ex.ix-q-kicker-open'), title: say('workbench.catalog-board.ex.ix-q-title'), badge: { label: say('workbench.catalog-board.ex.ix-badge-expired'), tone: 'quiet', state: 'stale' },
    target: { prefix: say('workbench.catalog-board.ex.ix-prefix-for'), label: say('workbench.catalog-board.ex.ix-target-label'), version: say('workbench.catalog-board.ex.ix-ver-2'), changed: true },
    banner: { text: say('workbench.catalog-board.ex.ix-expired-banner'), tone: 'waiting', actions: [{ id: 'reopen', label: say('workbench.catalog-board.ex.ix-act-reopen') }] },
    fields: fields().slice(2, 4), footer: { note: say('workbench.catalog-board.ex.ix-note-draft-local'), actions: [{ id: 'submit', label: say('workbench.catalog-board.ex.ix-act-submit'), variant: 'primary', type: 'submit', disabled: true }] } });
  const srcOpCard = say('workbench.catalog-board.ex.ix-src-op-card');
  const srcFollowup = say('workbench.catalog-board.ex.ix-src-followup-q');
  const stepEntries: Array<[string, string, boolean?]> = [
    [say('workbench.catalog-board.ex.ix-step-cap-collapsed'), renderInteractionNextSteps([{ id: 'question', label: say('workbench.catalog-board.ex.ix-step-resume'), source: say('workbench.catalog-board.ex.ix-src-question') }]), true],
    [say('workbench.catalog-board.ex.ix-step-cap-submitted'), renderInteractionNextSteps([{ id: 'card', label: say('workbench.catalog-board.ex.ix-act-preview'), source: srcOpCard }])],
    [say('workbench.catalog-board.ex.ix-step-cap-running'), renderInteractionNextSteps([{ id: 'card', label: say('workbench.catalog-board.ex.ix-step-running'), source: srcOpCard, busy: true }])],
    [say('workbench.catalog-board.ex.ix-step-cap-done'), renderInteractionNextSteps([{ id: 'result', label: say('workbench.catalog-board.ex.ix-step-open-result'), source: srcOpCard }, { id: 'continue', label: say('workbench.catalog-board.ex.ix-act-continue'), source: srcOpCard, primary: false }])],
    [say('workbench.catalog-board.ex.ix-step-cap-stale'), renderInteractionNextSteps([{ id: 'card', label: say('workbench.catalog-board.ex.ix-act-preview'), source: srcOpCard, disabled: true }])],
    [say('workbench.catalog-board.ex.ix-step-cap-assistant'), renderInteractionNextSteps([
      { id: 'card:run', label: say('workbench.catalog-board.ex.ix-step-todo'), source: say('workbench.catalog-board.ex.ix-src-todo-card'), primary: false, waiting: true, waitingLabel: say('workbench.catalog-board.ex.ix-waiting-prefix') },
      { id: 'question:choose:team', label: say('workbench.catalog-board.ex.ix-step-team'), source: srcFollowup, primary: false },
      { id: 'question:choose:boss', label: say('workbench.catalog-board.ex.ix-step-manager'), source: srcFollowup, primary: false },
      { id: 'open', label: say('workbench.catalog-board.ex.ix-step-open-owner'), source: say('workbench.catalog-board.ex.ix-src-this-turn'), primary: false },
      { id: 'retry', label: say('workbench.catalog-board.ex.ix-step-retry-same'), source: say('workbench.catalog-board.ex.ix-src-prev-turn'), primary: false },
    ], say('workbench.catalog-board.ex.ix-steps-label'), { max: 3, more: count => say('workbench.catalog-board.ex.ix-steps-more', { count }) })],
  ];
  const composerTarget = renderInteractionComposerTarget(say('workbench.catalog-board.ex.ix-composer-target'));
  const composerContinue = say('workbench.catalog-board.ex.ix-composer-continue');
  const steps = stepEntries.map(([label, body, hasTarget]) => card(label, `<div class="mw-ix-composer-specimen">${body}<div class="mw-ix-composer-specimen__pill">${hasTarget ? composerTarget : ''}<span>${composerContinue}</span></div></div>`)).join('');
  const initialScriptCopy = {
    errMinutes,
    errMaterials,
    materials: [
      { value: 'goal', label: say('workbench.catalog-board.ex.ix-target-label'), meta: say('workbench.catalog-board.ex.ix-mat-meta-goal') },
      { value: 'notes', label: say('workbench.catalog-board.ex.ix-mat-notes'), meta: say('workbench.catalog-board.ex.ix-mat-meta-doc') },
      { value: 'plan', label: say('workbench.catalog-board.ex.ix-mat-plan'), meta: say('workbench.catalog-board.ex.ix-mat-meta-doc') },
    ],
    noteOk: say('workbench.catalog-board.ex.ix-note-ok'),
    noteErr1: say('workbench.catalog-board.ex.ix-note-errors', { count: 1 }),
    noteErr2: say('workbench.catalog-board.ex.ix-note-errors', { count: 2 }),
  };
  const script = `(()=>{const card=document.querySelector('[data-ix-question="ix-q-open"]');if(!card)return;
    const copy=${JSON.stringify(initialScriptCopy).replaceAll('<', '\\u003c')};
    let errors={minutes:copy.errMinutes,materials:copy.errMaterials};
    const client=(${INTERACTION_CLIENT_SCRIPT})(card,{
      references:(source,query)=>Promise.resolve({items:copy.materials.filter(item=>item.label.includes(query)||item.meta.includes(query))}),
      onChange:({field})=>{if(errors[field]){delete errors[field];client.showErrors(errors)}},
      onAction:id=>{const notice=card.querySelector('[data-ix-notice]');if(id==='adopt'){client.write({minutes:'45'});delete errors.minutes;client.showErrors(errors)}if(id==='adopt'||id==='keep'){if(notice)notice.hidden=true}},
      onSubmit:()=>{const v=client.read();const m=Number(v.minutes);errors={};
        if(!Number.isInteger(m)||m<15||m>120)errors.minutes=copy.errMinutes;
        if(!v.materials.length||v.materials.length>2)errors.materials=copy.errMaterials;
        client.showErrors(errors,{focus:true});
        const count=Object.keys(errors).length;
        const note=card.querySelector('[data-ix-note]');if(note){note.textContent=count===0?copy.noteOk:count===1?copy.noteErr1:copy.noteErr2;note.dataset.tone=count?'error':''}}
    });(${INTERACTION_CLIENT_SCRIPT})(document.querySelector('[data-ix-question="ix-q-answers"]'),{});})()`;
  return `<style>${INTERACTION_STYLES}
    .mw-ix-specimen { width: min(620px, 100%); }
    .mw-ix-specimen--wide { grid-column: 1 / -1; }
    .mw-ix-composer-specimen { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; width: min(560px, 100%); }
    .mw-ix-composer-specimen .mw-ix-steps { flex-wrap: wrap; max-width: 100%; }
    .mw-ix-composer-specimen__pill { flex: 1 1 200px; min-width: 0; display: flex; align-items: center; gap: 6px; height: 50px; padding: 0 14px; border-radius: var(--r-composer, 15px); background: var(--paper); box-shadow: var(--lift-2); color: var(--muted); }
  </style>
  <div class="mw-catalog__specimens">
    ${card(say('workbench.catalog-board.ex.ix-cap-q-open'), question, true)}
    ${card(say('workbench.catalog-board.ex.ix-cap-q-answers'), settled)}
    ${card(say('workbench.catalog-board.ex.ix-cap-q-long'), sentences)}
    ${card(say('workbench.catalog-board.ex.ix-cap-q-done'), answered)}
    ${card(say('workbench.catalog-board.ex.ix-cap-q-expired'), expired)}
    ${card(say('workbench.catalog-board.ex.ix-cap-opt-rich'), renderInteractionOptions([{ value: 'a', label: say('workbench.catalog-board.ex.ix-opt-together'), description: say('workbench.catalog-board.ex.ix-opt-together-desc'), recommended: true, selected: true }, { value: 'b', label: say('workbench.catalog-board.ex.ix-opt-async'), description: say('workbench.catalog-board.ex.ix-opt-async-desc') }], { id: 'ix-options-demo' }))}
    ${card(say('workbench.catalog-board.ex.ix-cap-opt-multi'), renderInteractionOptions([{ value: 'a', label: say('workbench.catalog-board.ex.ix-opt-first'), selected: true }, { value: 'b', label: say('workbench.catalog-board.ex.ix-opt-recovery') }, { value: 'c', label: say('workbench.catalog-board.ex.ix-opt-detail'), disabled: true }], { id: 'ix-choices-demo', multiple: true }))}
    ${card(say('workbench.catalog-board.ex.ix-cap-op-ready'), renderInteractionOperation(operation('ix-op-ready', { actions: [{ id: 'revise', label: say('workbench.catalog-board.ex.ix-act-revise'), variant: 'ghost' }, { id: 'preview', label: say('workbench.catalog-board.ex.ix-act-preview') }] })))}
    ${card(say('workbench.catalog-board.ex.ix-cap-op-preview'), renderInteractionOperation(operation('ix-op-preview', { badge: { label: say('workbench.catalog-board.ex.ix-badge-exec'), tone: 'waiting' }, preview: { ...preview, actions: [{ id: 'revise', label: say('workbench.catalog-board.ex.ix-act-back-edit'), variant: 'ghost' }, { id: 'execute', label: say('workbench.catalog-board.ex.ix-act-execute'), variant: 'primary' }] } })))}
    ${card(say('workbench.catalog-board.ex.ix-cap-op-unknown'), renderInteractionOperation(operation('ix-op-unknown', { badge: { label: say('workbench.catalog-board.ex.ix-badge-unknown'), tone: 'waiting', state: 'verify' }, preview, status: { text: say('workbench.catalog-board.ex.ix-op-unknown-status'), tone: 'waiting' }, recovery: [{ id: 'reconcile', label: say('workbench.catalog-board.ex.ix-act-reconcile') }] })))}
    ${card(say('workbench.catalog-board.ex.ix-cap-op-done'), renderInteractionOperation(operation('ix-op-done', { badge: { label: say('workbench.catalog-board.ex.ix-badge-done'), tone: 'done' }, result: { title: say('workbench.catalog-board.ex.ix-op-done-title'), body: say('workbench.catalog-board.ex.ix-op-done-body'), actions: [{ id: 'open', label: say('workbench.catalog-board.ex.ix-act-open-summary') }, { id: 'continue', label: say('workbench.catalog-board.ex.ix-act-continue'), variant: 'ghost' }] } })))}
    ${card(say('workbench.catalog-board.ex.ix-cap-op-stale'), renderInteractionOperation(operation('ix-op-stale', { badge: { label: say('workbench.catalog-board.ex.ix-badge-stale'), tone: 'quiet', state: 'stale' }, target: { prefix: say('workbench.catalog-board.ex.ix-prefix-acts-on'), label: say('workbench.catalog-board.ex.ix-target-label'), version: say('workbench.catalog-board.ex.ix-ver-2'), changed: true }, status: { text: say('workbench.catalog-board.ex.ix-op-stale-status') } })))}
    ${steps}
  </div>
  <script>${script}</script>`;
}

/**
 * The component board's worked examples, composed here so the board's own module does not grow: the AI
 * interaction parts, the context toolbar, and the receipt under a supplement. `section` is the board's section renderer, so each one joins its index.
 */
export function renderCatalogExamples(
  section: (id: string, read: CatalogSay, body: string) => string,
  say: CatalogSay = resolveCatalogSay(),
): string {
  return section("interaction", say, renderInteractionExample(say))
    + section("context-toolbar", say, renderContextToolbarExample(say))
    + section("input-receipts", say, renderInputReceiptsExample(say));
}

/** The component board's demo behaviour (`src/browser/catalog.ts`): overlay specimens, motion and craft demos, composition menus. Built next to this file. */
export const CATALOG_CLIENT_SCRIPT = readFileSync(new URL("./catalog-client.js", import.meta.url), "utf8").trim();
export const PLUGIN_ROWS_CLIENT_SCRIPT = readFileSync(new URL("./plugin-rows.js", import.meta.url), "utf8").trim();

/** VUX-39, 113-B1. Only the developer board knows its fixtures. The Host needs their names, styles and locale packs. */
// The row frame only needs these parts of the immutable dictionaries. It never opens the editor or loads project text.
export const DEV_BOARD_PLUGINS = {
  shelf: { manifest: shelfManifest, words: ["shelf.board-specimens.", "shelf.rows."] },
  coding: { manifest: codingManifest, stylesheet: CODING_STYLES, words: ["coding.board.", "coding.directory.", "coding.state.", "coding.phase.", "coding.session.short.", "coding.session.reconcile"] },
  diff: { manifest: diffManifest, words: ["diff."] },
};
