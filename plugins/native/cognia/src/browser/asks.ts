import type { UiReturnOutcome } from "@molis-ai/molis-work-plugin-sdk";
import { codeOf, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc, listArg, renderButton, renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import { reload, renderAskLine, renderDrafts } from "./list.js";
import { filterValue, noticeFailure, part, q, type Ask, type AskInput, type CogniaPage, type Draft } from "./page.js";

const uiText = globalThis.t;

/**
 * Where the question waits while the person is in the model settings, in case the page is drawn again before they are back. Nothing
 * else in the search box is kept: words to search with are not work that could be lost, and a kept draft makes an account change ask.
 */
const QUESTION = "question";

const searchBox = (page: CogniaPage) => q<HTMLTextAreaElement>(page, "[data-cognia-search]");
function write(page: CogniaPage, text: string): void {
  const box = searchBox(page);
  box.value = text;
  window.molisFit?.(box);
}

/** Gives the question back to the box it was asked in, to change it or ask it again. */
function giveBack(page: CogniaPage, question: string): void {
  write(page, question);
  void reload(page);
}

const askHead = (state: "running" | "failed", title: string): string =>
  `${renderStateRing({ state, size: 14 })}<span class="cognia-name"><strong title="${esc(title)}">${esc(title)}</strong></span>`;

function drawRunning(ask: Ask): void {
  ask.row.innerHTML = askHead("running", ask.title)
    + `<span class="cognia-ask-say" role="status">${uiText(ask.input.mode === "query" ? "cognia.ask.looking" : "cognia.ask.reading")}</span>`
    + renderButton({ label: uiText.text("cognia.ask.stop"), variant: "ghost", size: "sm", attrs: { "data-cognia-ask-stop": "" } });
}

/** The ask did not give a draft: why, in the platform's words, what the model said when it said something, and what can be done. */
function drawFailed(page: CogniaPage, ask: Ask, error: unknown): void {
  const held = ask.row.contains(document.activeElement);
  const details = (error as { body?: { details?: { json_invalid?: unknown; truncated?: unknown; text?: unknown } } })?.body?.details;
  const answered = codeOf(error) === "cognia.model_invalid" && (details?.truncated === true || details?.json_invalid === true) && typeof details.text === "string" ? details.text : "";
  ask.row.innerHTML = askHead("failed", ask.title)
    + (ask.input.mode === "query" ? renderButton({ label: uiText.text("cognia.ask.reword"), variant: "ghost", size: "sm", attrs: { "data-cognia-ask-reword": "" } }) : "")
    + renderButton({ label: uiText.text("cognia.ask.dismiss"), icon: "x", iconOnly: true, variant: "ghost", size: "sm", attrs: { "data-cognia-ask-drop": "" } })
    + `<p class="cognia-ask-why" role="alert" data-cognia-ask-why></p>${answered ? `<pre class="cognia-ask-reply" data-cognia-ask-reply tabindex="0">${esc(answered)}</pre>` : ""}`;
  const why = part(ask.row, "[data-cognia-ask-why]");
  // A selection cut off at the model's limit says so in the platform's shared words.
  if (details?.truncated === true) why.textContent = uiText.text("common.model.answer-truncated");
  // Whether the draft was written is not known: the list shows it if it was. Once looked at, the next ask is a new one.
  else molisWorkRequest.show(why, error, undefined, { retry: () => void run(page, ask), check_result: () => { drop(page, ask); void reload(page); } });
  // The button that had the focus is gone with the wait.
  if (held) ask.row.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
}

function drop(page: CogniaPage, ask: Ask): void {
  ask.control?.abort();
  page.asks = page.asks.filter(item => item !== ask);
  renderDrafts(page);
}

async function run(page: CogniaPage, ask: Ask): Promise<void> {
  const control = ask.control = new AbortController();
  drawRunning(ask);
  renderDrafts(page);
  try {
    const { draft } = await page.api<{ draft: Draft }>("/ai", ask.input, AbortSignal.any([control.signal, page.host.scope.signal]), ask.key);
    if (ask.control !== control || !page.asks.includes(ask)) { await reload(page); return; }
    const held = ask.row.contains(document.activeElement);
    ask.control = null;
    page.asks = page.asks.filter(item => item !== ask);
    await reload(page);
    page.listSettled(() => {
      const row = q(page, "[data-cognia-drafts]").querySelector<HTMLElement>(`[data-id="${CSS.escape(draft.id)}"]`);
      row?.setAttribute("data-fresh", "");
      if (held) row?.focus({ preventScroll: true });
      if (page.root.dataset.expanded === "true" || !row) page.host.showToast(uiText.text("cognia.ask.ready", { title: draft.title }), { tone: "success" });
    });
  } catch (error) {
    if (isAbort(error) || control.signal.aborted || !page.host.scope.alive) return;
    ask.control = null;
    drawFailed(page, ask, error);
    if (page.root.dataset.expanded === "true") page.host.showToast(uiText.text("cognia.ask.failed", { title: ask.title }), { tone: "error" });
  }
}

function start(page: CogniaPage, title: string, input: AskInput): Ask {
  const row = document.createElement("div");
  row.className = "mw-stage-entry cognia-row cognia-running";
  row.tabIndex = -1;
  const ask: Ask = { title, input, key: crypto.randomUUID(), row, control: null };
  row.addEventListener("click", event => {
    const pressed = (event.target as Element | null)?.closest("button");
    if (!pressed?.matches("[data-cognia-ask-stop], [data-cognia-ask-drop], [data-cognia-ask-reword]")) return;
    if (pressed.matches("[data-cognia-ask-reword]") && input.mode === "query" && searchBox(page).value && searchBox(page).value !== input.question) {
      page.host.showToast(uiText.text("cognia.ask.keep-input"));
      searchBox(page).focus({ preventScroll: true });
      return;
    }
    drop(page, ask);
    // A question stopped is usually asked again in other words, so it is back in the box unless something else is being typed there.
    const again = pressed.matches("[data-cognia-ask-reword]") || pressed.matches("[data-cognia-ask-stop]") && !searchBox(page).value;
    if (again && input.mode === "query") giveBack(page, input.question);
    searchBox(page).focus({ preventScroll: true });
  });
  page.asks = [ask, ...page.asks];
  void run(page, ask);
  return ask;
}

/** Asks the words in the search box, as they are, of the domain the list shows. The box is free for the next search at once. */
export function askQuestion(page: CogniaPage): void {
  const box = searchBox(page), question = box.value.trim();
  if (!question || !page.state.ai_available) return;
  start(page, question, { mode: "query", question, domain_id: filterValue(page, "domain") });
  write(page, "");
  renderAskLine(page);
  box.focus();
  void reload(page);
}

/** Writes a conclusion again from its materials as they are now. What comes back is a draft: the conclusion stays as it is until that is adopted. */
export function askAgain(page: CogniaPage, id: string): void {
  const item = page.state.rechecks.find(one => one.id === id);
  if (!item || !page.state.ai_available || page.asks.some(ask => ask.control && "replaces" in ask.input && ask.input.replaces === id)) return;
  start(page, item.title, { mode: "synthesize", replaces: id });
}

/* ---- putting a few materials together ---- */

/** Puts the direction's box away; `back` returns the focus to the button it came from. False when it was not open. */
export function closeSynthesis(page: CogniaPage, back = false): boolean {
  const form = q(page, "[data-cognia-synthesis]");
  if (form.hidden) return false;
  form.hidden = true;
  page.chosen = [];
  if (back) form.parentElement?.querySelector<HTMLElement>("[data-cognia-action=synthesize], [data-cognia-more] > summary")?.focus({ preventScroll: true });
  return true;
}

/** Asks which way to put the chosen materials together, right at the button: the direction may stay empty. */
export function openSynthesis(page: CogniaPage, anchor: HTMLElement, current: boolean): void {
  const material = current ? page.cur?.material : undefined;
  page.chosen = material ? [material] : [...page.picks].flatMap(id => page.state.materials.find(item => item.id === id) ?? []);
  if (!page.chosen.length) return;
  const form = q<HTMLFormElement>(page, "[data-cognia-synthesis]"), { state } = page;
  form.innerHTML = state.ai_available
    ? `<label class="mw-field__label" for="cognia-direction">${uiText("cognia.ai.direction")}</label><textarea class="mw-textarea" id="cognia-direction" name="question" rows="2" data-fit placeholder="${uiText("cognia.ai.optional")}"></textarea>`
      + `<div><small>${uiText("cognia.ai.draft-first")}</small>${renderButton({ label: uiText.text("cognia.ai.start"), type: "submit", size: "sm" })}</div>`
    : `<p>${esc(state.ai_unavailable_reason || uiText.text("cognia.model.none"))}</p><div>${renderButton({ label: uiText.text("cognia.model.settings"), size: "sm", variant: "secondary", attrs: { "data-cognia-action": "model-settings" } })}</div>`;
  anchor.append(form);
  form.hidden = false;
  form.querySelector<HTMLElement>("textarea, button")?.focus();
}

function synthesize(page: CogniaPage, form: HTMLFormElement): void {
  const { chosen } = page;
  if (!chosen.length) return;
  const question = String(new FormData(form).get("question") ?? "").trim();
  const reading = page.root.dataset.expanded === "true";
  closeSynthesis(page, reading);
  const ask = start(page, question || uiText.text("common.generated.formatted", { value: listArg(chosen.map(material => material.title)) }),
    { mode: "synthesize", question, material_refs: chosen.map(({ id, revision }) => ({ id, revision })) });
  if (reading) { page.host.showToast(uiText.text("cognia.ask.started")); return; }
  page.picks.clear();
  page.paintPicks();
  q(page, "[data-cognia=directory]").scrollTop = 0;
  ask.row.focus({ preventScroll: true });
}

/**
 * The model an ask needs (specs/draft-and-return §4): the settings are asked for one, and the question waits in the search box. Back
 * with a model, the list reads again and, once a read shows the model can run, the line under the box says it is ready and offers
 * the same ask; asking stays the person's own press. A trip that ended after the page was drawn again comes back through
 * `arrived()` the same way.
 */
export async function goForModel(page: CogniaPage): Promise<void> {
  closeSynthesis(page);
  const question = searchBox(page).value;
  if (question) page.drafts.edit(QUESTION, question);
  const carry = question ? { step: "query", draft_key: QUESTION } : { step: "query" };
  try { await back(page, await page.host.returns.go({ kind: "model" }, carry)); }
  catch (error) { noticeFailure(page, error); }
}

async function back(page: CogniaPage, outcome: UiReturnOutcome): Promise<void> {
  if (outcome.carry.draft_key === QUESTION) await finishQuestion(page, true);
  page.modelReady = outcome.status === "ready";
  await reload(page);
}

async function finishQuestion(page: CogniaPage, restore: boolean): Promise<void> {
  const entry = await page.drafts.read<string>(QUESTION).catch(() => null);
  if (!entry || entry.value === null) return;
  if (restore && !searchBox(page).value) write(page, entry.value);
  page.drafts.edit(QUESTION, null);
}

export function installAsks(page: CogniaPage): void {
  q<HTMLFormElement>(page, "[data-cognia-synthesis]").addEventListener("submit", event => {
    event.preventDefault();
    synthesize(page, event.currentTarget as HTMLFormElement);
  });
  void page.host.returns.arrived().then(outcome => { if (outcome) void back(page, outcome); else void finishQuestion(page, false); }, () => undefined);
}
