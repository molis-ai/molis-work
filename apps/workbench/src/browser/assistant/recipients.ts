import type { AssistantCharacter } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ComposerOptions } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { createChoosers } from "./choosers.js";
import type { createComposer } from "./composer.js";
import type { createHead } from "./head.js";
import type { createMaterials } from "./materials.js";
import { attr, el, moveFocusByArrow, typeableOrCap } from "./stage.js";
import type { Display, Editor, Host, Problem, ReadText, Session } from "./types.js";

interface Options {
  island: HTMLElement; compose: HTMLElement; host: Host; choices: ReturnType<typeof createChoosers>;
  WORK_KIND: string; heading: ReturnType<typeof createHead>; switchTo: (id: string | null) => Promise<void>;
  setPanel: (open: boolean) => void; editorState: Editor; display: Display; session: Session;
  readText: ReadText; composer: ReturnType<typeof createComposer>; materials: ReturnType<typeof createMaterials>;
  input: HTMLTextAreaElement; carries: () => boolean; carryTo: (id: string) => void;
}

export const pageGlyph = (glyphSprite: HTMLTemplateElement | null, name?: string) => {
  if (typeof name !== "string" || !/^[a-z0-9-]+$/.test(name) || !glyphSprite?.content) return null;
  const found = glyphSprite.content.querySelector<HTMLElement>('[data-glyph="' + name + '"]'), holder = el("span", "assistant-glyph-icon");
  attr(holder, "aria-hidden", "true");
  if (found?.firstElementChild) holder.append(found.firstElementChild.cloneNode(true));
  return holder.childElementCount ? holder : null;
};

const glyphOf = (html: string) => { const shell = document.createElement("template"); shell.innerHTML = html; return shell.content.firstElementChild!; };
const whoMark = (name: string) => { const mark = el("span", "work-reply-who", Array.from(name)[0] || ""); mark.setAttribute("aria-hidden", "true"); return mark; };
const sendToGroup = (label: string, items: HTMLElement[]) => {
  const group = el("div", "mw-menu__group"), head = el("div", "mw-menu__label", label);
  attr(group, "role", "group"); attr(group, "aria-label", label); attr(head, "aria-hidden", "true");
  group.append(head, ...items); return group;
};
const formatAgo = (iso: string) => {
  const at = Date.parse(iso || ""), minutes = Math.round((at - Date.now()) / 60000);
  if (!Number.isFinite(at)) return "";
  const format = new Intl.RelativeTimeFormat(document.documentElement.lang || undefined, { numeric: "auto" });
  return Math.abs(minutes) < 60 ? format.format(minutes, "minute") : Math.abs(minutes) < 1440 ? format.format(Math.round(minutes / 60), "hour") : format.format(Math.round(minutes / 1440), "day");
};

function createRecipientMenuHelpers(opts: Options, closeSendTo: (back?: boolean) => void) {
  const { session, display, readText, choices, composer, input } = opts;
  const sendToGlyphs = { sparkles: icon("sparkles"), check: icon("check"), message: icon("message") };
  const sendToItem = (mark: Element | null, label: string, detail: string, on: boolean, pick: () => void, unread: boolean | number = false) => {
    const item = el("button", "mw-menu__item mw-menu__item--described"); item.type = "button";
    attr(item, "role", "menuitemradio"); attr(item, "aria-checked", String(on));
    const named = el("span"); named.dataset.slot = "menu-item-label"; named.append(el("span", "", label), ...(detail ? [el("small", "mw-menu__desc", detail)] : []));
    item.append(...(mark ? [mark.cloneNode(true)] : []), named);
    if (typeof unread === "number" && unread > 0) { const badge = el("span", "mw-disc-unread-badge", String(unread)); badge.dataset.discussionUnreadCount = String(unread); item.append(badge); }
    else if (unread) { const dot = el("i", "mw-disc-unread-dot"); attr(dot, "aria-hidden", "true"); item.append(dot, el("span", "mw-sr-only", readText("common.presentation.state.unread"))); }
    if (on) { const tick = el("span", "mw-menu__shortcut"); attr(tick, "aria-hidden", "true"); tick.append(glyphOf(sendToGlyphs.check)); item.append(tick); }
    item.addEventListener("click", () => { closeSendTo(false); pick(); typeableOrCap(input, session.signal); });
    return item;
  };
  const addRoles = (group: HTMLElement, selected: AssistantCharacter | null, talk: (ref: AssistantCharacter | null) => () => void, signal: AbortSignal) => {
    const status = el("div", "mw-menu__label", readText("workbench.characters.loading")); status.setAttribute("role", "status"); group.append(status);
    const read = async () => {
      const here = () => !signal.aborted && !session.signal.aborted && group.isConnected;
      try {
        const available = await choices.characterChoices(signal);
        if (!here()) return;
        status.replaceWith(...available.map(one => sendToItem(whoMark(one.title), one.title, "", !!selected && choices.roleKey(selected.ref) === choices.roleKey(one.ref), talk(one))));
      } catch (error) {
        if (!here()) return;
        if ((error as Problem).status === 403) { const line = el("div", "mw-menu__label", readText("workbench.assistant-choosers.roles-denied")); line.setAttribute("role", "status"); status.replaceWith(line); return; }
        const retry = el("button", "mw-menu__item", readText("workbench.assistant-choosers.roles-failed") + " · " + readText("common.control.retry"));
        retry.type = "button"; retry.setAttribute("role", "menuitem"); status.replaceWith(retry);
        retry.addEventListener("click", () => { if (document.activeElement === retry) group.querySelector("button")?.focus({ preventScroll: true }); retry.replaceWith(status); void read(); });
      }
    };
    void read();
  };
  const discussionSendToGroup = () => {
    if (!session.project) return [];
    const disc = globalThis.molisWorkDiscussion, topics = disc?.topics?.() || [], unread = disc?.unread?.() || {}, msgMark = glyphOf(sendToGlyphs.message);
    const items = [
      sendToItem(msgMark, readText("workbench.discussion.main-title"), "", display.discussionMode && !display.discussionThreadId, () => composer.enterDiscussion(""), unread[""]),
      ...topics.map((topic) => sendToItem(msgMark, topic.label, formatAgo(topic.updated_at), display.discussionMode && display.discussionThreadId === topic.id, () => composer.enterDiscussion(topic.id), unread[topic.id])),
    ];
    items.forEach((item, index) => { item.dataset.discussionTarget = index ? topics[index - 1]!.id : ""; });
    const group = sendToGroup(readText("workbench.discussion.group-in", { space: disc?.space() || session.project.title || readText("workbench.assistant-island.project") }), items); group.dataset.discussions = "";
    return [group];
  };
  return { sendToGlyphs, sendToItem, addRoles, discussionSendToGroup };
}

export function createRecipients(options: Options) {
  const { island, compose, host, choices, WORK_KIND, heading, switchTo, setPanel, editorState, display, session, readText, composer, materials, input } = options;
  const glyphSprite = island.querySelector<HTMLTemplateElement>("[data-assistant-glyphs]");
  const sendTo = el("div", "mw-menu assistant-send-to"); sendTo.dataset.assistantSendTo = ""; attr(sendTo, "role", "menu"); attr(sendTo, "aria-label", readText("workbench.assistant-composer.send-to"));
  if (typeof sendTo.showPopover === "function") sendTo.popover = "manual";
  island.append(sendTo);
  const sendToOpen = () => sendTo.matches(":popover-open");
  const receiverTag = () => compose.querySelector<HTMLElement>("[data-composer-receiver]");
  const sendToTag = () => receiverTag() ?? compose.querySelector<HTMLElement>("[data-composer-add]");
  let roles: AbortController | undefined;
  const closeSendTo = (back?: boolean) => {
    if (!sendToOpen()) return;
    roles?.abort(); roles = undefined; sendTo.hidePopover(); sendTo.replaceChildren(); attr(sendToTag(), "aria-expanded", "false");
    if (back) (materials.visible(sendToTag()) ? sendToTag() : input)?.focus();
  };
  const { sendToGlyphs, sendToItem, addRoles, discussionSendToGroup } = createRecipientMenuHelpers(options, closeSendTo);
  const refreshDiscussion = () => {
    if (!sendToOpen()) return;
    const previous = sendTo.querySelector<HTMLElement>("[data-discussions]"), [next] = discussionSendToGroup();
    if (!previous || !next) return;
    const focused = previous.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.discussionTarget : undefined;
    previous.replaceWith(next);
    if (focused !== undefined) { const topics = [...next.querySelectorAll<HTMLButtonElement>("[data-discussion-target]")]; (topics.find(button => button.dataset.discussionTarget === focused) ?? topics[0])?.focus({ preventScroll: true }); }
  };
  const paintSendTo = () => {
    const page = globalThis.molisBarReceivers?.front() || null, named = (page?.options as Extract<ComposerOptions, { kind: "ai" }> | undefined)?.receiver?.() || null;
    const line = session.project && host.lineEvents ? host.lineEvents() : null, discGroup = discussionSendToGroup();
    // The project list: the tag that names the space the words are about leads to the other spaces and nothing else; from ＋ they follow who takes the words.
    const folder = pageGlyph(glyphSprite, "folder"), spaces = host.spaces?.();
    // What is attached was given to the space it was attached for, so words that would go along without it stay there too, and the menu says why.
    const attached = Boolean(spaces) && options.carries() && composer.hasMaterials();
    const spaceGroup = !spaces ? [] : [sendToGroup(readText("workbench.assistant-composer.which-space"), attached ? [el("p", "mw-menu__desc assistant-send-to__note", readText("workbench.assistant-composer.attached-stay", { name: spaces.find(one => one.current)?.label ?? "" }))] : spaces.map(one => {
      const item = sendToItem(folder, one.label, "", one.current, () => { if (!one.current) options.carryTo(one.id); });
      item.dataset.space = one.id; return item;
    }))];
    const bySpace = Boolean(spaces && receiverTag()) && !display.discussionMode && !session.curId && !session.curEvent;
    if (bySpace || (!named && !line && !discGroup.length)) { sendTo.replaceChildren(...spaceGroup); return spaceGroup.length > 0; }
    const onPage = Boolean(named) && !display.discussionMode && editorState.boundPage === page, mark = named ? pageGlyph(glyphSprite, named.icon) : null, spark = glyphOf(sendToGlyphs.sparkles);
    const pageGroup = named ? [sendToGroup(readText("workbench.assistant-composer.this-page"), [sendToItem(mark, named.label, named.detail || "", onPage, () => { composer.leaveDiscussion(); editorState.declined = null; composer.syncComposer(); })])] : [];
    const othersGroup = named?.others?.length ? [sendToGroup(readText("workbench.assistant-composer.other-sessions"), named.others.map((one) => sendToItem(mark, one.label, one.detail || "", false, () => { composer.leaveDiscussion(); named.choose?.(one.id); })))] : [];
    if (line) {
      const leave = () => { composer.leaveDiscussion(); if (page) editorState.declined = page; };
      const now = !onPage && !display.discussionMode && !session.curEvent, to = now ? choices.chosenCharacter() : null;
      const talk = (ref: AssistantCharacter | null) => () => { leave(); void heading.talkTo(ref).then(composer.syncComposer); };
      const assistants = sendToGroup(readText("workbench.work-line.now"), [sendToItem(spark, readText("workbench.common.assistant"), "", now && !to && choices.allowsCharacter(), talk(null))]);
      roles = new AbortController(); addRoles(assistants, to ?? null, talk, roles.signal);
      sendTo.replaceChildren(...pageGroup, assistants, ...discGroup,
        ...(line.length ? [sendToGroup(readText("workbench.work-line.events-on-line"), line.map((event) => sendToItem(glyphOf(event.mark), event.title, "", !onPage && !display.discussionMode && (session.curEvent ? session.curEvent === heading.eventKey(event.subject) : event.subject.kind === WORK_KIND && event.subject.id === session.curId), () => { leave(); void heading.openEvent(event); composer.syncComposer(); })))] : []),
        ...othersGroup);
      return true;
    }
    const recent = session.works.filter((work) => !work.reply_target).sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || ""))).slice(0, 3);
    const assistant = (id: string | null) => () => { composer.leaveDiscussion(); editorState.declined = page; if (id && id === session.curId) composer.openConversation(); else { void switchTo(id); if (id) setPanel(true); } composer.syncComposer(); };
    sendTo.replaceChildren(...pageGroup, sendToGroup(readText("workbench.common.assistant"), [sendToItem(spark, readText("workbench.assistant-composer.new-conversation"), readText("workbench.assistant-composer.ask-outside-session"), !onPage && !display.discussionMode && !session.curId, assistant(null)), ...recent.map((work) => sendToItem(spark, work.title, formatAgo(work.updated_at), !onPage && !display.discussionMode && session.curId === work.work_id, assistant(work.work_id)))]), ...discGroup, ...othersGroup, ...spaceGroup);
    return true;
  };
  const openSendTo = () => {
    if (sendToOpen()) { closeSendTo(true); return; }
    const tag = sendToTag(); if (!tag || typeof sendTo.showPopover !== "function" || !paintSendTo()) return;
    const box = tag.getBoundingClientRect(), width = Math.min(300, window.innerWidth - 32);
    sendTo.style.width = width + "px"; sendTo.style.left = Math.round(Math.max(16, Math.min(box.left - 6, window.innerWidth - 16 - width))) + "px"; sendTo.style.bottom = Math.round(window.innerHeight - box.top + 8) + "px";
    sendTo.showPopover(); attr(tag, "aria-expanded", "true"); (sendTo.querySelector<HTMLElement>("[aria-checked=true]") || sendTo.querySelector("button"))?.focus();
  };
  sendTo.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeSendTo(true); return; }
    if (event.key === "Tab") { closeSendTo(false); return; }
    if (moveFocusByArrow([...sendTo.querySelectorAll("button")], document.activeElement, event.key, true)) event.preventDefault();
  });
  document.addEventListener("pointerdown", (event) => { if (sendToOpen() && event.target instanceof Element && !sendTo.contains(event.target) && !receiverTag()?.contains(event.target)) closeSendTo(false); }, { capture: true, signal: session.signal });
  window.addEventListener("resize", () => closeSendTo(false), { signal: session.signal });
  document.addEventListener("molis-work:plugins-changed", () => closeSendTo(true), { signal: session.signal });
  return { refreshDiscussion, openSendTo, closeSendTo };
}
