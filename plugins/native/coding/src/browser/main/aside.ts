import type { AgentConversationAskResult } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { composing, isAbort, readStoredJson, setContentHtml, writeStoredJson, writeStoredText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { renderStateRing, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { CODING_PLUGIN_ID } from "../../contract.js";
import { codingComposerLabels } from "../../words.js";
import { el, mac, sessionTitle, showFailure } from "../dom.js";
import { turnHtml } from "../rich-text.js";
import { mountCodingComposer } from "./composer-mount.js";
import { api, followMemory, sessionPath, type ClickRule } from "./helpers.js";
import { showTalk } from "./home.js";
import type { Page } from "./page.js";
import { enrichCode } from "./results-index.js";
import { leaveSession } from "./select.js";

/**
 * A question asked beside a conversation (115-5): a page of its own in the other half of the split, about one conversation. It changes nothing
 * there and the conversation never hears of it. What was asked and answered is in this window only (its sessionStorage): the Host keeps none
 * of it (S-side-question), and it goes when the person drops it, takes it into the conversation or closes the window.
 */
interface Asked { readonly question: string; answer?: string; /** The answer stopped at the model's limit. */ cut?: true; failure?: unknown; /** What had been answered as it was asked, for it to be asked again. */ earlier?: { question: string; answer: string }[] }
export interface Aside { readonly id: string; readonly asked: Asked[]; readonly over: AbortController; /** Written and not asked yet. */ words: string }

const ITEM = "aside:";
const itemOf = (id: string) => ITEM + id;
/** The conversation a tab of this kind is about; empty for any other tab. */
export const asideOf = (itemId: string) => itemId.startsWith(ITEM) ? itemId.slice(ITEM.length) : "";

/** The toast that offers a dropped one back is gone by then, however long it was held. */
const BACK_WITHIN_MS = 60_000;
const keyOf = (page: Page, what: "kept" | "dropped" | "ask", id: string) => `molis-coding-aside-${what}:${page.root.dataset.codingPrefix}:${id}`;
const store = (key: string, value: unknown) => { if (value === null) writeStoredText(key, null, "session"); else writeStoredJson(key, value, "session"); };
const answered = ({ asked }: Aside) => asked.flatMap(({ question, answer }) => answer === undefined ? [] : [{ question, answer }]);
/** What this window holds of it; a question with no answer yet is the person's words all the same, and is asked again when the page is back. */
const held = ({ asked }: Aside) => asked.map(({ failure: _failure, ...one }) => one);
const keep = (page: Page, aside: Aside) => { store(keyOf(page, "kept", aside.id), aside.asked.length ? held(aside) : null); };

/** What this window holds of an earlier look at it: one the person has just dropped and wants back, else what was asked before the page went. */
function heldOf(page: Page, id: string): Asked[] {
  const key = keyOf(page, "dropped", id), dropped = readStoredJson<{ at: number; asked: Asked[] } | null>(key, null, "session");
  if (dropped) store(key, null);
  return dropped && Date.now() - dropped.at < BACK_WITHIN_MS ? dropped.asked : readStoredJson<Asked[]>(keyOf(page, "kept", id), [], "session");
}

/** Opens the page that asks about the conversation on show, beside it, with a question to ask at once when one was written. */
export function askBeside(page: Page, question = ""): void {
  const { host, s } = page, id = s.current;
  if (!id || !s.runtimeSessionId) return;
  // Asked for anew, one dropped a moment ago does not come back with it.
  store(keyOf(page, "dropped", id), null);
  if (question) store(keyOf(page, "ask", id), question);
  host.openBeside?.(CODING_PLUGIN_ID, itemOf(id), uiText.text("coding.aside.title"));
}

/** A question written in the conversation's own box comes here through this window's storage; it is taken out as it is read. */
function takeAsked(page: Page): void {
  const { aside } = page.s;
  if (!aside) return;
  const key = keyOf(page, "ask", aside.id), question = readStoredJson<unknown>(key, null, "session");
  if (typeof question !== "string") return;
  store(key, null);
  void ask(page, aside, { question });
}

async function ask(page: Page, aside: Aside, one: Asked): Promise<void> {
  const { s } = page, earlier = one.earlier ??= answered(aside);
  delete one.failure;
  if (!aside.asked.includes(one)) aside.asked.push(one);
  keep(page, aside);
  draw(page);
  toEnd(page);
  try {
    // Nothing is kept of a question: one without its answer is no save that leaving has to wait for, nor one that may have been done.
    const { answer, kept } = await molisWorkRequest<AgentConversationAskResult>(page.host.pluginRoute(sessionPath(aside.id) + "/ask"),
      { body: { question: one.question, earlier }, readOnly: true, scope: page.lifetime, signal: aside.over.signal, fallback: uiText.text("coding.error.request") });
    one.answer = answer;
    delete one.earlier;
    if (kept === "truncated") one.cut = true;
    keep(page, aside);
  } catch (error) {
    if (isAbort(error)) return;
    one.failure = error;
  }
  if (s.aside !== aside || !page.lifetime.alive) return;
  draw(page);
  toEnd(page);
}

const drawn = new WeakMap<Asked, { readonly node: HTMLElement; said: string }>();
/** One question and what came of it. */
function pairNode(page: Page, one: Asked): HTMLElement {
  const said = one.answer !== undefined ? "answer" : one.failure !== undefined ? "failure" : "asking", held = drawn.get(one);
  if (held?.said === said) return held.node;
  const node = held?.node ?? el("section", "", "coding-aside__pair");
  drawn.set(one, { node, said });
  const asked = el("p", one.question, "coding-aside__asked");
  if (said === "asking") {
    const line = el("p", "", "coding-aside__state");
    line.role = "status";
    line.innerHTML = renderStateRing({ state: "running", size: 14 });
    line.append(el("span", uiText.text("coding.aside.looking")));
    node.replaceChildren(asked, line);
  } else if (said === "failure") {
    const line = el("div", "", "coding-aside__state");
    line.role = "status";
    showFailure(line, one.failure, undefined, { retry: () => { if (page.s.aside) void ask(page, page.s.aside, one); } });
    node.replaceChildren(asked, line);
  } else {
    const answer = el("article", "", "coding-turn");
    answer.dataset.kind = "assistant";
    setContentHtml(answer, turnHtml({ kind: "assistant", text: one.answer! }, text => renderRichText(text)));
    enrichCode(page, answer);
    node.replaceChildren(asked, answer, ...(one.cut ? [el("p", uiText.text("coding.aside.cut"), "coding-aside__state")] : []));
  }
  return node;
}

const toEnd = ({ q }: Page) => { const list = q("[data-coding-aside-list]"); list.scrollTop = list.scrollHeight; };
const aboutOf = ({ s }: Page, id: string) => sessionTitle(s.state.sessions.find(item => item.session_id === id)) || uiText.text("coding.session.untitled");

/** The page as it stands: whose conversation it is about, and each question with its answer. Called again once the project's conversations are read. */
export function draw(page: Page): void {
  const { q, s } = page, { aside } = s;
  if (!aside) return;
  q("[data-coding-aside-about]").textContent = uiText.text("coding.quote", { title: aboutOf(page, aside.id) });
  q("[data-coding-aside-bring]").hidden = !answered(aside).length;
  q("[data-coding-aside-empty]").hidden = aside.asked.length > 0;
  const list = q("[data-coding-aside-asked]"), nodes = aside.asked.map(one => pairNode(page, one));
  if (nodes.length !== list.children.length || nodes.some((node, at) => list.children[at] !== node)) list.replaceChildren(...nodes);
  page.input.placeholder = uiText.text(aside.asked.length ? "coding.aside.placeholder-more" : "coding.aside.placeholder");
}

/** The box asks here while this page is in front: no materials, no way of working and no model, which are the conversation's. */
export function mountBox(page: Page, aside: Aside): void {
  const { host, q, readText, refs } = page, box = q("[data-coding-input]"), side = document.documentElement.hasAttribute("data-page-side");
  q("[data-coding-aside]").append(box);
  refs.images = null;
  refs.composer = window.molisComposer!(box, {
    kind: "ai", entry: "aside", labels: { ...codingComposerLabels(readText, mac()), input: readText("coding.aside.title") }, sources: false, ...(side ? { placement: "local" as const } : {}),
    // Kept while the box is somebody else's; never written down.
    draft: { adapter: { read: async () => aside.words, write: async text => { aside.words = text; } } },
    receiver: () => side ? null : { label: readText("coding.aside.title"), icon: "message", detail: readText("coding.aside.detail"),
      others: [{ id: aside.id, label: aboutOf(page, aside.id), detail: readText("coding.receiver.detail") }],
      choose: id => host.openItem(CODING_PLUGIN_ID, id, aboutOf(page, id)) },
    submit: async ({ text }) => { void ask(page, aside, { question: text }); return { state: "sent" }; },
  });
  draw(page);
  refs.composer.refresh();
}

/** This page turns to a question beside a conversation. */
export function openAside(page: Page, id: string): void {
  const { q, refs, root, s } = page;
  if (s.aside?.id === id) { takeAsked(page); return; }
  if (s.aside) leaveAside(page);
  if (s.current) {
    if (refs.changeReview.active()) refs.changeReview.close();
    leaveSession(page);
    refs.draft.release();
    s.generation++;
    s.current = "";
    s.lastRun = null;
    followMemory(page);
  }
  showTalk(page, false);
  const aside = s.aside = { id, asked: heldOf(page, id), over: new AbortController(), words: "" };
  keep(page, aside);
  root.dataset.codingAsking = "true";
  q("[data-coding-aside]").hidden = false;
  mountBox(page, aside);
  toEnd(page);
  for (const one of aside.asked) if (one.answer === undefined) void ask(page, aside, one);
  takeAsked(page);
}

/** This page turns to something else. What was asked stays in this window; an answer still on its way is not waited for, and is asked for again here. */
export function leaveAside(page: Page): void {
  const { q, root, s } = page;
  if (!s.aside) return;
  s.aside.over.abort();
  s.aside = null;
  delete root.dataset.codingAsking;
  q("[data-coding-aside]").hidden = true;
  q("[data-coding-aside-asked]").replaceChildren();
  q("[data-coding-input-status]").before(q("[data-coding-input]"));
  mountCodingComposer(page, "");
}

/** Closes this tab: nothing of it is left but, for as long as the toast offers it back, what the person dropped. */
function close(page: Page, aside: Aside, after?: Parameters<NonNullable<Page["host"]["closeItem"]>>[1]): void {
  aside.over.abort();
  aside.asked.length = 0;
  keep(page, aside);
  draw(page);
  page.host.closeItem?.(itemOf(aside.id), after);
}

function drop(page: Page): void {
  const { aside } = page.s;
  if (!aside) return;
  const asked = held(aside);
  if (asked.length) store(keyOf(page, "dropped", aside.id), { at: Date.now(), asked });
  close(page, aside, asked.length ? { said: uiText.text("coding.aside.dropped") } : undefined);
}

/** What was asked and answered goes to the conversation's box as one passage, where the person says what is to be done with it. What has no answer yet stays here. */
async function bring(page: Page, button: HTMLButtonElement): Promise<void> {
  const { aside } = page.s, asked = aside?.asked.filter(one => one.answer !== undefined) ?? [];
  if (!aside || !asked.length) return;
  button.disabled = true;
  try {
    await api(page, sessionPath(aside.id) + "/excerpts", "POST", { bring: true, source: { kind: "coding_session", id: aside.id, title: uiText.text("coding.aside.title") },
      text: asked.map(({ question, answer }) => uiText.text("coding.aside.pair", { question, answer: answer! })).join("\n\n") });
    if (asked.length === aside.asked.length && !page.input.value) { close(page, aside, { show: { itemId: aside.id, title: aboutOf(page, aside.id) } }); return; }
    aside.asked.splice(0, aside.asked.length, ...aside.asked.filter(one => !asked.includes(one)));
    keep(page, aside);
    draw(page);
  } finally { button.disabled = false; }
}

export const ASIDE_CLICKS: readonly ClickRule[] = [
  ["[data-coding-aside-open]", page => askBeside(page)],
  ["[data-coding-aside-bring]", bring],
  ["[data-coding-aside-drop]", page => drop(page)],
  ["[data-coding-aside-about]", page => { const { aside } = page.s; if (aside) page.host.openItem(CODING_PLUGIN_ID, aside.id, aboutOf(page, aside.id)); }],
];

export function mountAside(page: Page): void {
  const { lifetime, root, s } = page;
  lifetime.listen(window, "storage", event => { if (s.aside && (event as StorageEvent).key === keyOf(page, "ask", s.aside.id)) takeAsked(page); });
  lifetime.listen(root, "keydown", event => {
    const key = event as KeyboardEvent;
    if (s.aside && key.key === "Escape" && !key.defaultPrevented && !composing(key) && !page.input.value) { key.preventDefault(); drop(page); }
  });
}
