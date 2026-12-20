import type { AssistantCharacter } from "@molis-ai/molis-work-contracts/services/assistant";
import type { ComposerOptions } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { createChoosers } from "./choosers.js";
import type { createComposer } from "./composer.js";
import type { createHead } from "./head.js";
import type { createMaterials } from "./materials.js";
import { attr } from "./shared.js";
import { el, typeableOrCap } from "./stage.js";
import type { ReadText, Host, Session, Display, Editor, Problem } from "./types.js";

import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";
interface Options {
  island: HTMLElement;
  compose: HTMLElement;
  host: Host;
  choices: ReturnType<typeof createChoosers>;
  WORK_KIND: string;
  heading: ReturnType<typeof createHead>;
  switchTo: (id: string | null) => Promise<void>;
  setPanel: (open: boolean) => void;
  editorState: Editor;
  display: Display;
  session: Session;
  readText: ReadText;
  composer: ReturnType<typeof createComposer>;
  materials: ReturnType<typeof createMaterials>;
  input: HTMLTextAreaElement;
}

/* A page's glyph in 「发给」 comes from the same rendered sprite the side pane draws from (data-assistant-glyphs, the platform
   icons rendered once by SDK icon()): the page's icon name is checked by the frame bridge, so nothing the page wrote is drawn
   and the composer's own DOM is not read. A name the sprite does not hold gets no mark; the row still names the page. */
export const pageGlyph = (glyphSprite: HTMLTemplateElement | null, name?: string) => {
  if (typeof name !== "string" || !/^[a-z0-9-]+$/.test(name) || !glyphSprite || !glyphSprite.content) return null;
  const found = glyphSprite.content.querySelector<HTMLElement>('[data-glyph="' + name + '"]'), holder = el("span", "assistant-glyph-icon");
  attr(holder, "aria-hidden", "true");
  if (found && found.firstElementChild) holder.append(found.firstElementChild.cloneNode(true));
  return holder.childElementCount ? holder : null;
};

export function createRecipients({
  island, compose, host, choices, WORK_KIND, heading, switchTo, setPanel, editorState, display, session, readText,
  composer, materials, input,
}: Options) {
  /* 「发给」 (one input, unified-input-voice §10.4, O4): with a page in front that takes words, the tag beside ＋ lists who the next
     Send can go to — this page's receiver, the Assistant (a new work or a recent one) and the page's other receivers — in the
     platform's menu, risen from the tag. What is in the box stays with the receiver it was written for (each keeps its own draft). */

  const sendToGlyphs = { sparkles: icon("sparkles"), check: icon("check"), message: icon("message") };
  const glyphOf = (html: string) => { const shell = document.createElement("template"); shell.innerHTML = html; return shell.content.firstElementChild!; };
  const glyphSprite = island.querySelector<HTMLTemplateElement>("[data-assistant-glyphs]");
  const sendTo = el("div", "mw-menu assistant-send-to"); sendTo.dataset.assistantSendTo = ""; attr(sendTo, "role", "menu"); attr(sendTo, "aria-label", readText("workbench.assistant-composer.send-to"));
  if (typeof sendTo.showPopover === "function") sendTo.popover = "manual";
  island.append(sendTo);
  const sendToOpen = () => sendTo.matches(":popover-open");
  // The ＋ menu is gone by the time its action opens this picker. Anchor to its opener.
  const receiverTag = () => compose.querySelector<HTMLElement>("[data-composer-receiver]");
  const sendToTag = () => receiverTag() ?? compose.querySelector<HTMLElement>("[data-composer-add]");
  const ago = (iso: string) => {
    const at = Date.parse(iso || ""), minutes = Math.round((at - Date.now()) / 60000);
    if (!Number.isFinite(at)) return "";
    const format = new Intl.RelativeTimeFormat(document.documentElement.lang || undefined, { numeric: "auto" });
    return Math.abs(minutes) < 60 ? format.format(minutes, "minute") : Math.abs(minutes) < 1440 ? format.format(Math.round(minutes / 60), "hour") : format.format(Math.round(minutes / 1440), "day");
  };
  const sendToItem = (mark: Element | null, label: string, detail: string, on: boolean, pick: () => void, unreadCount = 0) => {
    const item = el("button", "mw-menu__item mw-menu__item--described"); item.type = "button";
    attr(item, "role", "menuitemradio"); attr(item, "aria-checked", String(on));
    const named = el("span"); named.dataset.slot = "menu-item-label"; named.append(el("span", "", label), ...(detail ? [el("small", "mw-menu__desc", detail)] : []));
    item.append(...(mark ? [mark.cloneNode(true)] : []), named);
    if (unreadCount > 0) {
      const badge = el("span", "mw-disc-unread-badge", String(unreadCount));
      badge.dataset.discussionUnreadCount = String(unreadCount);
      item.append(badge);
    }
    if (on) { const tick = el("span", "mw-menu__shortcut"); attr(tick, "aria-hidden", "true"); tick.append(glyphOf(sendToGlyphs.check)); item.append(tick); }
    item.addEventListener("click", () => { closeSendTo(false); pick(); typeableOrCap(input, session.signal); });
    return item;
  };
  const sendToGroup = (label: string, items: HTMLElement[]) => {
    const group = el("div", "mw-menu__group"), head = el("div", "mw-menu__label", label);
    attr(group, "role", "group"); attr(group, "aria-label", label); attr(head, "aria-hidden", "true");
    group.append(head, ...items);
    return group;
  };
  const whoMark = (name: string) => { const mark = el("span", "work-reply-who", Array.from(name)[0] || ""); mark.setAttribute("aria-hidden", "true"); return mark; };
  let roles: AbortController | undefined;
  const addRoles = (group: HTMLElement, selected: AssistantCharacter | null, talk: (ref: AssistantCharacter | null) => () => void) => {
    const status = el("div", "mw-menu__label", readText("workbench.characters.loading"));
    status.setAttribute("role", "status");
    group.append(status);
    const { signal } = roles = new AbortController();
    const read = async () => {
      const here = () => !signal.aborted && !session.signal.aborted && group.isConnected;
      try {
        const available = await choices.characterChoices(signal);
        if (!here()) return;
        const items = available.map(one => sendToItem(whoMark(one.title), one.title, "",
          !!selected && choices.roleKey(selected.ref) === choices.roleKey(one.ref), talk(one)));
        status.replaceWith(...items);
      } catch (error) {
        if (!here()) return;
        const denied = (error as Problem).status === 403;
        if (denied) {
          const line = el("div", "mw-menu__label", readText("workbench.assistant-choosers.roles-denied"));
          line.setAttribute("role", "status");
          status.replaceWith(line);
          return;
        }
        const retry = el("button", "mw-menu__item", readText("workbench.assistant-choosers.roles-failed") + " · " + readText("common.control.retry"));
        retry.type = "button";
        retry.setAttribute("role", "menuitem");
        status.replaceWith(retry);
        retry.addEventListener("click", () => {
          if (document.activeElement === retry) group.querySelector("button")?.focus({ preventScroll: true });
          retry.replaceWith(status); void read();
        });
      }
    };
    void read();
  };
  const discussionSendToGroup = () => {
    if (!session.project) return [];
    const disc = globalThis.molisWorkDiscussion;
    const topics = disc?.topics?.() || [];
    const unread = disc?.unread?.() || {};
    const msgMark = glyphOf(sendToGlyphs.message);
    const items = [
      sendToItem(msgMark, readText("workbench.discussion.main-title"), "", display.discussionMode && !display.discussionThreadId, () => composer.enterDiscussion(""), unread[""] ? (typeof unread[""] === "number" ? unread[""] : 1) : 0),
      ...topics.map((topic) => sendToItem(msgMark, topic.title, ago(topic.updated_at), display.discussionMode && display.discussionThreadId === topic.id, () => composer.enterDiscussion(topic.id), Number(unread[topic.id] ?? 0))),
    ];
    items.forEach((item, index) => { item.dataset.discussionTarget = index ? topics[index - 1]!.id : ""; });
    const group = sendToGroup(readText("workbench.discussion.group-label"), items);
    group.dataset.discussions = "";
    return [group];
  };
  const refreshDiscussion = () => {
    if (!sendToOpen()) return;
    const previous = sendTo.querySelector<HTMLElement>("[data-discussions]");
    if (!previous) return;
    const [next] = discussionSendToGroup();
    if (!next) return;
    const focused = previous.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.discussionTarget : undefined;
    previous.replaceWith(next);
    if (focused !== undefined) {
      const topics = [...next.querySelectorAll<HTMLButtonElement>("[data-discussion-target]")];
      (topics.find(button => button.dataset.discussionTarget === focused) ?? topics[0])?.focus({ preventScroll: true });
    }
  };
  const paintSendTo = () => {
    const page = globalThis.molisBarReceivers?.front() || null, named = (page?.options as Extract<ComposerOptions, { kind: "ai" }> | undefined)?.receiver?.() || null;
    // On a project the line's events, project discussion, and who can be spoken to are listed too (specs/work-line §4.4, WLN-40, BLIND-25).
    const line = session.project && host.lineEvents ? host.lineEvents() : null;
    const discGroup = discussionSendToGroup();
    if (!named && !line && !discGroup.length) return false;
    const onPage = Boolean(named) && !display.discussionMode && editorState.boundPage === page, mark = named ? pageGlyph(glyphSprite, named.icon) : null, spark = glyphOf(sendToGlyphs.sparkles);
    if (line) {
      const leave = () => { composer.leaveDiscussion(); if (page) editorState.declined = page; };
      // Who carries the conversation in front from its next round, or the new one the next Send starts (WLN-40).
      const now = !onPage && !display.discussionMode && !session.curEvent, to = now ? choices.chosenCharacter() : null;
      const talk = (ref: AssistantCharacter | null) => () => { leave(); void heading.talkTo(ref).then(composer.syncComposer); };
      const assistants = sendToGroup(readText("workbench.work-line.now"), [
        sendToItem(spark, readText("workbench.common.assistant"), "", now && !to && choices.allowsCharacter(), talk(null)),
      ]);
      // Only this group gains rows when the read finishes. A person moving
      // by keyboard keeps the same item and can still activate it.
      addRoles(assistants, to ?? null, talk);
      sendTo.replaceChildren(
        ...(named ? [sendToGroup(readText("workbench.assistant-composer.this-page"), [sendToItem(mark, named.label, named.detail || "", onPage, () => { composer.leaveDiscussion(); editorState.declined = null; composer.syncComposer(); })])] : []),
        assistants,
        ...discGroup,
        ...(line.length ? [sendToGroup(readText("workbench.work-line.events-on-line"), line.map((event) => sendToItem(glyphOf(event.mark), event.title, "",
          !onPage && !display.discussionMode && (session.curEvent ? session.curEvent === heading.eventKey(event.subject) : event.subject.kind === WORK_KIND && event.subject.id === session.curId), () => { leave(); void heading.openEvent(event); composer.syncComposer(); })))] : []),
        ...(named?.others?.length ? [sendToGroup(readText("workbench.assistant-composer.other-sessions"), named.others.map((one) => sendToItem(mark, one.label, one.detail || "", false, () => { composer.leaveDiscussion(); named.choose?.(one.id); })))] : []));
      return true;
    }
    const recent = session.works.filter((work) => !work.reply_target).sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || ""))).slice(0, 3);
    const assistant = (id: string | null) => () => { composer.leaveDiscussion(); editorState.declined = page; if (id && id === session.curId) composer.openConversation(); else { void switchTo(id); if (id) setPanel(true); } composer.syncComposer(); };
    sendTo.replaceChildren(
      ...(named ? [sendToGroup(readText("workbench.assistant-composer.this-page"), [sendToItem(mark, named.label, named.detail || "", onPage, () => { composer.leaveDiscussion(); editorState.declined = null; composer.syncComposer(); })])] : []),
      sendToGroup(readText("workbench.common.assistant"), [sendToItem(spark, readText("workbench.assistant-composer.new-conversation"), readText("workbench.assistant-composer.ask-outside-session"), !onPage && !display.discussionMode && !session.curId, assistant(null)),
        ...recent.map((work) => sendToItem(spark, work.title, ago(work.updated_at), !onPage && !display.discussionMode && session.curId === work.work_id, assistant(work.work_id)))]),
      ...discGroup,
      ...(named?.others?.length ? [sendToGroup(readText("workbench.assistant-composer.other-sessions"), named.others.map((one) => sendToItem(mark, one.label, one.detail || "", false, () => { composer.leaveDiscussion(); named.choose?.(one.id); })))] : []));
    return true;
  };
  function closeSendTo(back?: boolean) {
    if (!sendToOpen()) return;
    roles?.abort(); roles = undefined;
    sendTo.hidePopover(); sendTo.replaceChildren(); attr(sendToTag(), "aria-expanded", "false");
    if (back) (materials.visible(sendToTag()) ? sendToTag() : input)?.focus();
  }
  function openSendTo() {
    if (sendToOpen()) { closeSendTo(true); return; }
    const tag = sendToTag();
    if (!tag || typeof sendTo.showPopover !== "function") return;
    if (!paintSendTo()) return;
    // Rises from the tag: its left edge under the tag's, as wide as the mockup's 300px, inside the window's 16px gutter.
    const box = tag.getBoundingClientRect(), width = Math.min(300, window.innerWidth - 32);
    sendTo.style.width = width + "px";
    sendTo.style.left = Math.round(Math.max(16, Math.min(box.left - 6, window.innerWidth - 16 - width))) + "px";
    sendTo.style.bottom = Math.round(window.innerHeight - box.top + 8) + "px";
    sendTo.showPopover(); attr(tag, "aria-expanded", "true");
    (sendTo.querySelector<HTMLElement>("[aria-checked=true]") || sendTo.querySelector("button"))?.focus();
  }
  sendTo.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeSendTo(true); return; }
    if (event.key === "Tab") { closeSendTo(false); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = [...sendTo.querySelectorAll("button")], at = items.indexOf(document.activeElement as HTMLButtonElement);
    event.preventDefault();
    items[event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  });
  document.addEventListener("pointerdown", (event) => {
    if (sendToOpen() && event.target instanceof Element && !sendTo.contains(event.target) && !receiverTag()?.contains(event.target)) closeSendTo(false);
  }, { capture: true, signal: session.signal });
  window.addEventListener("resize", () => closeSendTo(false), { signal: session.signal });

  document.addEventListener("molis-work:plugins-changed", () => closeSendTo(true), { signal: session.signal });
  return { refreshDiscussion, openSendTo, closeSendTo };
}
