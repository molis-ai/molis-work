import { renderButton, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { DISCUSSION_MESSAGE_KIND, type ImMessage } from "@molis-ai/molis-work-contracts/services/im";
import { afterPress } from "@molis-ai/molis-work-plugin-sdk/browser";
import { openChoices, type Choice } from "../../notifications/later.js";
import type { DiscussionObjectBridge } from "../../project-position.js";
import { createAttachedCheck, subjectKey, type Drafts } from "./drafts.js";
import { paintNotices as drawNotices } from "./notices.js";
import type { ConclusionList } from "./conclusions.js";
import { canCite, conclusionParts, isNewest, paintNext, type Notes } from "./notes.js";
import type { Sender } from "./outgoing.js";
import type { Reading } from "./reading.js";
import {
  el,
  formatTime,
  lostAccess,
  replaceChanged,
  saidIn,
  sharedLine,
  emptyWords,
  showError,
  smallButton,
  writeHint,
  titleOf,
  today,
  wordsOf,
  type DiscussionState,
} from "./room-state.js";
import type { Own } from "./own.js";
import { focusBox, inView, pane, type Steps } from "./steps.js";
import { sortDiscussionTopics as sortTopics } from "./topics.js";
import type { Trail } from "./trail.js";

export type DiscussionObjects = (container: HTMLElement) => DiscussionObjectBridge | undefined;

type MessageAction = (message: ImMessage) => void;
const excerptFrom = (text: string) => el("div", "mw-disc-excerpt-from", text);
const assistantOf = (name = "") => globalThis.t.text("workbench.discussion.excerpt-assistant", { name });
/** Words from outside the chat, whole, and under them where they came from. */
function excerptBox(text: string, ...below: HTMLElement[]): HTMLElement {
  const box = el("blockquote", "mw-disc-excerpt");
  box.append(el("p", "", text), ...below);
  return box;
}

/** When it was said, for the eye and as part of what the message goes by for whoever hears it: each has the same buttons. */
function dateRow(row: HTMLElement, { author, created_at }: ImMessage): void {
  const time = formatTime(created_at);
  row.querySelector(".mw-disc-msg-time")!.textContent = time;
  row.setAttribute("aria-label", [author?.display_name, time].filter(Boolean).join(" · "));
}

/** One of the few people here, by the first letter of their name. */
export function avatar({ display_name }: Pick<ImMessage["author"], "display_name">): HTMLElement {
  const mark = el("span", "mw-avatar", Array.from(display_name.trim())[0]?.toUpperCase() ?? "");
  mark.setAttribute("aria-hidden", "true");
  return mark;
}

interface RowActions {
  quote: MessageAction;
  topic: MessageAction;
  share: MessageAction;
  note: MessageAction | null;
  /** Its own author goes on with a conclusion, from what it says now. */
  revise: MessageAction | null;
  ask: MessageAction;
  own: Own;
  newest(message: ImMessage): boolean;
  follow(threadId: string, messageId: string, act: string, from: string): void;
}

/** What else can be done with a message: the person's own can also be changed or taken back. */
function moreChoices(msg: ImMessage, mine: boolean, from: HTMLElement, { topic, share, revise, ask, own, quote, note }: RowActions): Choice[][] {
  const { t } = globalThis,
    choice = (glyph: PluginIconName, label: string, pick: () => void): Choice => ({ glyph, label, pick });
  const compact = !from.parentElement?.querySelector<HTMLElement>("[data-discussion-act=quote]")?.offsetWidth;
  return [
    compact ? [
      choice("undo", t.text("workbench.discussion.reply-quote"), () => quote(msg)),
      ...(note && canCite(msg) ? [choice("flag", t.text("workbench.discussion.record-conclusion"), () => note(msg))] : []),
    ] : [],
    [
      choice("assistant", t.text("workbench.discussion.ask-assistant"), () => ask(msg)),
      msg.thread_id
        ? choice("send", t.text("workbench.discussion.share-main"), () => share(msg))
        : choice("message", t.text("workbench.discussion.start-topic"), () => topic(msg)),
      ...(globalThis.molisWorkMatters
        ? [choice("bookmark", t.text("workbench.discussion.put-in-matter"), () => globalThis.molisWorkMatters?.choose({ kind: DISCUSSION_MESSAGE_KIND, id: msg.id }, from))]
        : []),
      choice("copy", t.text("common.control.copy"), () => {
        const show = (ok: boolean) => window.molisToast?.(ok ? t.text("common.request-client.copied") : t.text("common.request-client.could-not-copy"));
        // The menu is removed on selection. Keep the result outside it, without moving focus.
        void (async () => { try { await navigator.clipboard.writeText(wordsOf(msg)); show(true); } catch { show(false); } })();
      }),
    ],
    mine
      ? [
          ...(revise ? [choice("edit", t.text("workbench.discussion.conclusion-revise"), () => revise(msg))] : []),
          ...(msg.conclusion || msg.shared_reply ? [] : [choice("edit", t.text("workbench.discussion.edit"), () => own.edit(msg))]),
          choice("trash", t.text("common.control.delete"), () => void own.remove(msg)),
        ]
      : [],
  ];
}

function messageActions(row: HTMLElement, msg: ImMessage, mine: boolean, actions: RowActions) {
  const { quote: onQuote, note: onNote } = actions;
  const acts = el("span", "mw-disc-msg-acts");
  const act = (name: string, glyph: PluginIconName, label: string, run: (button: HTMLButtonElement) => void) => {
    acts.insertAdjacentHTML("beforeend", renderButton({ variant: "ghost", size: "sm", icon: glyph, iconOnly: true, label, attrs: { "data-discussion-act": name } }));
    const button = acts.lastElementChild as HTMLButtonElement;
    button.addEventListener("click", () => run(button));
    return button;
  };
  act("quote", "undo", globalThis.t.text("workbench.discussion.reply-quote"), () => onQuote(msg));
  if (onNote && canCite(msg)) act("note", "flag", globalThis.t.text("workbench.discussion.record-conclusion"), () => onNote(msg));
  act("more", "more", globalThis.t.text("workbench.discussion.more"), (button) =>
    void openChoices({ from: button, within: row, title: globalThis.t.text("workbench.discussion.more"), groups: moreChoices(msg, mine, button, { ...actions, revise: actions.revise && actions.newest(msg) ? actions.revise : null }) }),
  ).setAttribute("aria-haspopup", "menu");
  return acts;
}

function renderMessageRow(state: DiscussionState, msg: ImMessage, mine: boolean, actions: RowActions): HTMLElement {
  const onFollow = (thread: string, id: string, act: string) => actions.follow(thread, id, act, msg.id);
  const row = el("article", "mw-disc-msg");
  row.dataset.message = msg.id;
  const head = el("div", "mw-disc-msg-head");
  const author = el("span", "mw-disc-msg-author", msg.author.display_name);
  author.title = msg.author.display_name;
  head.append(avatar(msg.author), author, el("span", "mw-disc-msg-time"), messageActions(row, msg, mine, actions));
  row.append(head);
  dateRow(row, msg);
  /** Someone's words from elsewhere: pressing them leads to the message itself. */
  const reference = (cls: string, act: string, text: string, threadId: string, messageId: string) => {
    const button = el("button", cls + " mw-disc-reference", text);
    button.type = "button";
    button.dataset.discussionAct = act;
    button.title = globalThis.t.text("workbench.discussion.view-original");
    button.addEventListener("click", () => {
      if (getSelection()?.isCollapsed !== false) onFollow(threadId, messageId, act);
    });
    return button;
  };
  const quoted = msg.quoted_message,
    shared = msg.shared_reply;
  if (quoted?.deleted) row.append(el("p", "mw-disc-msg-quote mw-disc-gone", globalThis.t.text("workbench.discussion.message-deleted")));
  else if (quoted) {
    row.append(
      reference(
        "mw-disc-msg-quote",
        "open-quote",
        (quoted.author?.display_name || "") + ": " + (saidIn(quoted) || globalThis.t.text("workbench.discussion.view-original")),
        quoted.thread_id || "",
        quoted.id,
      ),
    );
  }
  row.append(
    ...(msg.excerpts ?? []).map(({ text, source }, index) => {
      const from = excerptFrom(source === "assistant" ? assistantOf(msg.author?.display_name) : "");
      // The workbench says it here, to who may know (project-position.ts).
      if (!source) from.dataset.discussionExcerpt = String(index);
      return excerptBox(text, from);
    }),
  );
  const conclusion = conclusionParts(msg, onFollow);
  row.append(...conclusion.above);
  const bodyEl = el("p", "mw-disc-msg-body", msg.body || "");
  if (!msg.body) bodyEl.classList.add("mw-disc-msg-body--empty");
  if (msg.edited_at) bodyEl.append(" ", el("small", "mw-disc-edited", globalThis.t.text("workbench.discussion.edited")));
  row.append(bodyEl);
  if (shared?.deleted) row.append(el("p", "mw-disc-msg-share mw-disc-gone", globalThis.t.text("workbench.discussion.message-deleted")));
  else if (shared) {
    row.append(
      reference(
        "mw-disc-msg-share",
        "open-share",
        sharedLine(shared, titleOf(state, shared.thread_id)),
        shared.thread_id,
        shared.message_id,
      ),
    );
  }
  row.append(...conclusion.below);
  return row;
}

/** As many faces as the title bar has room for. */
const FACES = 3;

let watchingMatters = false;
/** Which matter a message is in changes elsewhere too. They are read once messages are first shown, not before. */
function watchMatters(paintAll: () => void): void {
  if (watchingMatters || !globalThis.molisWorkMatters) return;
  watchingMatters = true;
  globalThis.molisWorkMatters.changed(paintAll);
  globalThis.molisWorkMatters.ready();
}

/** Where a message was put into a matter, the way there stands below it. */
function paintMatter(row: HTMLElement, id: string): void {
  const matter = globalThis.molisWorkMatters?.of({ kind: DISCUSSION_MESSAGE_KIND, id }),
    shown = row.querySelector<HTMLButtonElement>("[data-discussion-matter]");
  if (!matter) return void shown?.remove();
  const button = shown ?? el("button", "mw-disc-msg-share mw-disc-reference"),
    words = globalThis.t.text("workbench.discussion.in-matter", { name: matter.name });
  if (!shown) {
    button.type = "button";
    button.addEventListener("click", () => globalThis.molisWorkMatters?.open(button.dataset.discussionMatter!));
    row.append(button);
  }
  button.dataset.discussionMatter = matter.id;
  if (button.textContent !== words) button.textContent = words;
}

/** The day on which what a stream shows was drawn. */
const days = new WeakMap<HTMLElement, string>();
/** What a row was drawn from: words that were changed since are drawn again. */
const looks = new WeakMap<HTMLElement, string>();
// The top of a page can become the middle of a group while it is being read.
const heldHeadings = new WeakSet<HTMLElement>();
const lookOf = ({ body, edited_at, quoted_message, shared_reply, conclusion }: ImMessage) =>
  JSON.stringify([body, edited_at, quoted_message && [quoted_message.body, quoted_message.deleted], shared_reply && [shared_reply.body, shared_reply.deleted], conclusion?.sources.map((source) => [source.body, source.deleted])]);
/** Close enough to be the same person going on. */
const SAME_MS = 10 * 60_000;
const goesOn = (before: ImMessage | undefined, { author, created_at, conclusion }: ImMessage) =>
  before !== undefined && before.author.id === author.id && !conclusion && !before.conclusion && Date.parse(created_at) - Date.parse(before.created_at) < SAME_MS;
function paintStream(
  state: DiscussionState,
  paintAll: () => void,
  hold: Reading["hold"],
  actions: RowActions,
  scrollEl: HTMLElement | null,
  emptyEl: HTMLElement | null,
) {
  if (!scrollEl) return;
  const keepPlace = hold(scrollEl);
  if (state.messages.length) watchMatters(paintAll);
  // Until there is a name nothing is read, and nothing is waited for.
  scrollEl.setAttribute("aria-busy", String(!state.loaded && !state.error && !(state.booted && !state.member)));
  scrollEl.setAttribute("aria-label", titleOf(state, state.target.threadId));
  const existing = new Map(
    [...scrollEl.querySelectorAll<HTMLElement>(":scope > [data-message]")].map((node) => [node.dataset.message!, node]),
  );
  // An empty conversation is said to be empty only once it has been read.
  if (emptyEl) emptyEl.hidden = !state.loaded || state.messages.length > 0 || Boolean(state.error);
  const keep = new Set(state.messages.map((msg) => msg.id));
  // Yesterday's page is still open today: what it shows then needs its date, so it is drawn anew.
  const day = keep.size ? today() : "",
    turned = days.get(scrollEl) !== day;
  days.set(scrollEl, day);
  const first = existing.values().next().value;
  for (const [id, node] of existing) {
    // One that someone is on stays under them, with its own time dated.
    const held = turned && node.contains(document.activeElement);
    if (keep.has(id) && (!turned || held)) {
      if (held) dateRow(node, state.messages.find((msg) => msg.id === id)!);
      // Measure the old page edge before inserting anything above it. Once it leaves
      // the viewport, group its author and minute like any other message again.
      if (heldHeadings.has(node) || (node === first && id !== state.messages[0]?.id)) {
        const box = node.getBoundingClientRect(), view = scrollEl.getBoundingClientRect();
        if (box.bottom > view.top && box.top < view.bottom && !node.hasAttribute("data-same") && !node.hasAttribute("data-minute")) heldHeadings.add(node);
        else heldHeadings.delete(node);
      }
      continue;
    }
    node.remove();
    existing.delete(id);
  }
  let prev = emptyEl?.parentElement === scrollEl ? emptyEl : null;
  let before: ImMessage | undefined, previousText: ImMessage | undefined;
  const mine = (msg: ImMessage) => msg.author.id === state.member?.id;
  for (const msg of state.messages) {
    const drawn = existing.get(msg.id),
      look = lookOf(msg);
    // Its words being changed right now stay under the person's hands.
    const old = drawn && (looks.get(drawn) === look || actions.own.editing(msg.id)) ? drawn : undefined;
    if (drawn && !old) drawn.remove();
    const node = old || renderMessageRow(state, msg, mine(msg), actions);
    node.toggleAttribute("data-solo", mine(msg) && state.members.length < 2);
    if (!old) looks.set(node, look);
    const keepHeading = heldHeadings.has(node);
    node.toggleAttribute("data-same", !keepHeading && goesOn(before, msg));
    // A pinned decision has no visible row. Keep the minute on its first spoken line.
    const previous = before?.conclusion ? previousText : before;
    node.toggleAttribute("data-minute", !keepHeading && !!previous && !msg.conclusion && previous.author.id === msg.author.id
      && Math.floor(Date.parse(previous.created_at) / 60_000) === Math.floor(Date.parse(msg.created_at) / 60_000));
    if (!msg.conclusion || before?.conclusion) previousText = msg.conclusion ? undefined : msg;
    before = msg;
    paintNext(node, msg, state, (thread, id, act) => actions.follow(thread, id, act, msg.id));
    paintMatter(node, msg.id);
    // Earlier messages go in above; the rows already here, and the unread line between them, are not moved.
    const above = node.previousElementSibling;
    if (!old || (above?.matches("[data-discussion-unread]") ? above.previousElementSibling : above) !== prev) {
      if (prev) prev.after(node);
      else scrollEl.prepend(node);
    }
    prev = node;
  }
  keepPlace();
}

function paintStatus(state: DiscussionState): void {
  const status = document.querySelector<HTMLElement>("[data-discussion-status]");
  if (!status) return;
  showError(status, state.error, globalThis.t.text("workbench.discussion.read-failed"));
  status.classList.toggle("is-error", Boolean(state.error));
  if (state.retryRefresh && state.error)
    status.prepend(
      smallButton(globalThis.t.text("common.control.retry"), (retry) => {
        retry.disabled = true;
        state.retryRefresh?.();
      }),
    );
}

function paintTopicsList(
  state: DiscussionState,
  listEl: HTMLElement,
  choose: (threadId: string) => void,
): void {
  const known = new Map([...listEl.querySelectorAll<HTMLElement>("[data-discussion-topic]")].map((row) => [row.dataset.discussionTopic!, row]));
  const rowFor = (id: string, label: string) => {
    const key = id || "main",
      isUnread = Boolean(state.unread?.[id]);
    let btn = known.get(key);
    if (!btn) {
      const made = (btn = el("button", "mw-disc-topic-item"));
      made.type = "button";
      made.dataset.discussionTopic = key;
      made.addEventListener("click", () => choose(id));
    }
    btn.toggleAttribute("data-unread", isUnread);
    btn.title = label;
    if (state.target.threadId === id) btn.setAttribute("aria-current", "true");
    else btn.removeAttribute("aria-current");
    const parts: HTMLElement[] = [el("span", "mw-disc-topic-name", label)];
    if (isUnread) {
      const dot = el("i", "mw-disc-unread-dot");
      dot.dataset.discussionUnreadDot = "";
      dot.setAttribute("aria-hidden", "true");
      parts.push(dot, el("span", "mw-sr-only", globalThis.t.text("common.presentation.state.unread")));
    }
    replaceChanged(btn, parts);
    return btn;
  };
  const rows = [
    rowFor("", titleOf(state, "")),
    ...sortTopics(state.threads, state.unread).map((thread) => rowFor(thread.id, titleOf(state, thread.id))),
  ];
  // The row under someone's hand stays where it is: a message that comes in now is marked, and the order follows once they leave.
  if (inHand(listEl)) {
    const here = [...listEl.children].filter((row) => rows.includes(row as HTMLElement));
    rows.sort((one, other) => (here.indexOf(one) + 1 || rows.length + 1) - (here.indexOf(other) + 1 || rows.length + 1));
  }
  replaceChanged(listEl, rows);
}

const pointed = new WeakSet<HTMLElement>();
/** Someone is choosing from the list: with the mouse over it, or with the keyboard in it. */
const inHand = (list: HTMLElement) => pointed.has(list) || Boolean(list.querySelector(":focus-visible"));
function watchHand(list: HTMLElement, left: () => void): void {
  if (list.dataset.bound) return;
  list.dataset.bound = "1";
  list.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "mouse") pointed.add(list);
  });
  list.addEventListener("pointerleave", () => {
    if (pointed.delete(list)) left();
  });
  list.addEventListener("focusout", (event) => {
    if (!list.contains(event.relatedTarget as Node | null)) setTimeout(left, 0);
  });
}

function paintSourceAndQuote(state: DiscussionState): void {
  const sourceBar = document.querySelector<HTMLElement>("[data-discussion-source]");
  const sourceCopy = document.querySelector<HTMLElement>("[data-discussion-source-copy]");
  if (sourceBar && sourceCopy) {
    sourceBar.hidden = !state.sourceMessage;
    if (state.sourceMessage)
      sourceCopy.title = sourceCopy.textContent = globalThis.t.text("workbench.discussion.from-source", {
        text: (state.sourceMessage.author?.display_name || "") + ": " + wordsOf(state.sourceMessage),
      });
  }
  const quoteBar = document.querySelector<HTMLElement>("[data-discussion-quote]");
  const quoteCopy = document.querySelector<HTMLButtonElement>("[data-discussion-quote-copy]");
  if (quoteBar && quoteCopy) {
    quoteBar.hidden = !state.quote;
    quoteCopy.disabled = state.quote?.state !== "read";
    if (state.quote)
      quoteCopy.textContent =
        state.quote.state === "read"
          ? globalThis.t.text("workbench.discussion.quoting", { author: state.quote.author, text: state.quote.body })
          : state.quote.state === "gone" || lostAccess(state)
            ? globalThis.t.text("workbench.discussion.message-unavailable")
            : globalThis.t.text("workbench.discussion.quote-loading");
  }
}

/** The words that go with the next message, whole, with where they came from as far as it can be seen now. */
function paintExcerpts(state: DiscussionState, saveAttached: () => void, paintAll: () => void, ask: () => void): void {
  const { t } = globalThis;
  const fromOf = ({ source }: DiscussionState["excerpts"][number]): HTMLElement => {
    if (source.kind === "assistant") return excerptFrom(t.text("workbench.discussion.excerpt-own-assistant"));
    if (source.kind === "none") return excerptFrom("");
    const { origins } = state,
      key = subjectKey(source.subject),
      origin = origins.get(key);
    if (origin?.state === "read") return excerptFrom(origin.title ? t.text("workbench.discussion.excerpt-from", { title: origin.title }) : t.text("workbench.discussion.excerpt-unnamed"));
    if (origin?.state === "unread" && !lostAccess(state)) {
      const from = excerptFrom(""),
        again = el("button", "", t.text("workbench.discussion.excerpt-unread"));
      again.type = "button";
      again.addEventListener("click", () => {
        origins.delete(key);
        ask();
        paintAll();
        focusBox();
      });
      from.append(again);
      return from;
    }
    return excerptFrom(origin || lostAccess(state) ? t.text("workbench.discussion.excerpt-gone") : t.text("workbench.discussion.excerpt-checking"));
  };
  for (const bar of document.querySelectorAll<HTMLElement>("[data-discussion-excerpts]")) {
    replaceChanged(
      bar,
      state.excerpts.map((excerpt, index) => {
        const box = excerptBox(excerpt.text, fromOf(excerpt));
        box.insertAdjacentHTML(
          "beforeend",
          renderButton({ label: t.text("workbench.discussion.remove-excerpt", { at: index + 1 }), variant: "ghost", iconOnly: true, icon: "x", attrs: { "data-remove": "" } }),
        );
        box.lastElementChild!.addEventListener("click", () => {
          state.excerpts = state.excerpts.filter(({ id }) => id !== excerpt.id);
          saveAttached();
          paintAll();
          const next = bar.querySelectorAll<HTMLElement>("[data-remove]")[Math.min(index, state.excerpts.length - 1)];
          if (next) next.focus();
          else focusBox();
        });
        // Two with the same words are two: the one that is removed is the one that was pressed.
        box.dataset.excerpt = excerpt.id;
        return box;
      }),
    );
    bar.hidden = !state.excerpts.length;
  }
}

/** The objects that go with the next message, in the order they are sent. */
function paintSubjectChips(state: DiscussionState, saveAttached: () => void, paintAll: () => void): void {
  const { t } = globalThis;
  for (const bar of document.querySelectorAll<HTMLElement>("[data-im-draft-objects]")) {
    const change = (draw: () => void, next: () => string) => {
      draw();
      saveAttached();
      paintAll();
      const button = bar.querySelector<HTMLElement>(next());
      if (button) button.focus();
      else focusBox();
    };
    const move = (index: number, by: -1 | 1) =>
      change(
        () => state.subjects.splice(index + by, 0, ...state.subjects.splice(index, 1)),
        // It keeps the button that moved it, or the way back once it can go no further.
        () => {
          const chip = `:scope > :nth-child(${index + by + 1}) `;
          return bar.querySelector(chip + `[data-move="${by}"]`) ? chip + `[data-move="${by}"]` : chip + `[data-move="${-by}"]`;
        },
      );
    const had = bar.childElementCount;
    replaceChanged(
      bar,
      state.subjects.map((subject, index) => {
        const chip = el("span", "mw-disc-chip"),
          seen = state.checked.get(subject.kind + ":" + subject.id),
          label =
            seen ||
            (seen === undefined && !lostAccess(state)
              ? t.text("workbench.discussion.object-checking")
              : t.text("workbench.discussion.object-unavailable")),
          // The button keeps the focus as its object moves, so where that is now is part of what it is called.
          place = { name: label, at: index + 1, count: state.subjects.length };
        const act = (label: string, icon: "x" | "chevron-left" | "chevron-right", attrs: Record<string, string>) =>
          renderButton({ label, variant: "ghost", iconOnly: true, icon, attrs });
        chip.innerHTML =
          (index ? act(t.text("workbench.discussion.move-object-earlier", place), "chevron-left", { "data-move": "-1" }) : "") +
          (index + 1 < state.subjects.length
            ? act(t.text("workbench.discussion.move-object-later", place), "chevron-right", { "data-move": "1" })
            : "") +
          act(t.text("workbench.discussion.remove-object", { name: label }), "x", { "data-remove": "" });
        chip.prepend(el("span", "", label));
        for (const button of chip.querySelectorAll<HTMLElement>("[data-move]"))
          button.addEventListener("click", () => move(index, button.dataset.move === "1" ? 1 : -1));
        chip.querySelector("[data-remove]")!.addEventListener("click", () =>
          change(
            () => state.subjects.splice(index, 1),
            () => `:scope > :nth-child(${Math.min(index + 1, state.subjects.length)}) [data-remove]`,
          ),
        );
        return chip;
      }),
    );
    bar.hidden = state.subjects.length === 0;
    // What was just put in is in view, however many there are.
    if (state.subjects.length === had + 1) bar.lastElementChild!.scrollIntoView({ block: "nearest" });
  }
}

// Amber pending approval card ("轮到你") ALWAYS keeps the page's sole mw-btn--primary over discussion Send.
function syncPrimaryYield(): void {
  const yieldPrimary = Boolean(
    document.querySelector<HTMLElement>("[data-work-stack] .work-stack-card .mw-btn--primary")?.checkVisibility(),
  );
  for (const which of ["[data-discussion-send]", "[data-discussion-note-save]"]) {
    const send = document.querySelector<HTMLButtonElement>(which);
    if (!send) continue;
    send.dataset.primaryYielded = String(yieldPrimary);
    send.classList.toggle("mw-btn--primary", !yieldPrimary);
    send.classList.toggle("mw-btn--secondary", yieldPrimary);
  }
}

interface ViewActions {
  roomPath(): string;
  settle(): Sender["settle"];
  steps(): Steps;
  trail(): Trail;
  notes(): Notes;
  conclusions(): ConclusionList;
  own(): Own;
  ask(message: ImMessage): void;
}

/** Draws the open conversation. `reading.ts` keeps the one place the person is at in it. */
export function createView(
  state: DiscussionState,
  drafts: Drafts,
  { roomPath, settle, steps, trail, notes, conclusions, own, ask }: ViewActions,
  reading: Reading,
  discussionObjects?: DiscussionObjects,
) {
  const setError = (message: DiscussionState["error"], retryRefresh: DiscussionState["retryRefresh"] = null) => {
    state.error = message || "";
    // Something else is said now, or nothing.
    if (state.error !== state.waiting) state.waiting = "";
    const failed = Boolean(state.retryRefresh);
    state.retryRefresh = retryRefresh;
    paintStatus(state);
    // Whether a conclusion can be saved goes with whether the discussion can be read.
    if (failed !== Boolean(retryRefresh)) notes().paint();
  };
  const totalUnreadCount = () =>
    Object.values(state.unread || {}).reduce<number>(
      (sum, val) => sum + (typeof val === "number" ? val : val ? 1 : 0),
      0,
    );
  /** While the topics are folded, the button that opens them says that another conversation has something new. */
  const markLists = () => {
    const button = document.querySelector<HTMLElement>("[data-discussion-topics-toggle]"),
      elsewhere = Object.entries(state.unread || {}).some(([id, count]) => id !== state.target.threadId && Boolean(count));
    button?.toggleAttribute("data-discussion-elsewhere", elsewhere);
    if (elsewhere) button?.setAttribute("aria-describedby", "discussion-unread-elsewhere");
    else button?.removeAttribute("aria-describedby");
  };
  const stackRoot = document.querySelector<HTMLElement>("[data-work-pop]");
  if (stackRoot)
    new MutationObserver(syncPrimaryYield).observe(stackRoot, { childList: true, subtree: true, attributes: true });

  let mounted: DiscussionObjectBridge | undefined;
  /** What the workbench tells of the objects behind messages and drafts. */
  const bridge = () => {
    const container = pane();
    return (mounted ??= container ? discussionObjects?.(container) : undefined) ?? null;
  };
  const topicLists = "[data-discussion-topics]";
  // A finger is over the list only while it presses: the list is drawn once that press has done what it was for.
  const oncePressed = afterPress((target) => target instanceof Element && Boolean(target.closest(topicLists)));
  const drawTopics = () => {
    for (const list of document.querySelectorAll<HTMLElement>(topicLists)) {
      watchHand(list, paintTopics);
      paintTopicsList(state, list, trail().choose);
    }
  };
  const paintTopics = () => oncePressed(drawTopics);
  const activeTitle = () => titleOf(state, state.target.threadId);

  const paintNotices = () => drawNotices(state, drafts, settle(), notes().resume);
  const paintAttached = () => {
    paintSourceAndQuote(state);
    paintExcerpts(state, drafts.saveAttached, paintAttached, () => checkAttached());
    paintSubjectChips(state, drafts.saveAttached, paintAttached);
  };
  const checkAttached = createAttachedCheck(
    state,
    roomPath,
    {
      named: (subjects) => (state.room ? bridge()?.named(state.room.id, subjects, new AbortController().signal) : undefined),
      sources: (subjects) => (state.room ? bridge()?.sources(state.room.id, subjects, new AbortController().signal) : undefined),
    },
    paintAttached,
  );
  const paintDraft = () => {
    drafts.showDraft();
    paintAttached();
    paintNotices();
  };
  /** Which conversation is open, who is in it, and the words that stand where nothing is written yet. */
  const paintPlace = () => {
    const title = document.querySelector<HTMLElement>("[data-discussion-title]"),
      toggle = document.querySelector<HTMLElement>("[data-discussion-topics-toggle]"),
      people = document.querySelector<HTMLElement>("[data-discussion-people-toggle]"),
      members = document.querySelector<HTMLElement>("[data-discussion-members]"),
      input = document.querySelector<HTMLTextAreaElement>("[data-discussion-input]"),
      empty = document.querySelector<HTMLElement>("[data-discussion-empty]"),
      name = titleOf(state, state.target.threadId),
      // While there is only this person, the discussion is their own notes: who else is there says nothing.
      together = state.members.length > 1,
      who = JSON.stringify(state.members);
    if (title && title.textContent !== name) title.textContent = toggle!.title = name;
    if (people && people.dataset.members !== who) {
      people.dataset.members = who;
      people.hidden = !together;
      people.replaceChildren(...(together ? state.members.slice(0, FACES).map(avatar) : []));
      people.ariaLabel = people.title = globalThis.t.text("workbench.discussion.member-count", { count: state.members.length });
      members?.replaceChildren(
        ...state.members.map((member) => {
          const row = el("li", "");
          row.append(avatar(member), el("span", "", member.display_name));
          return row;
        }),
      );
      if (!together && members) members.hidden = true;
    }
    const hint = writeHint(state);
    if (input) {
      input.ariaLabel = hint;
      input.placeholder = state.target.threadId ? globalThis.t.text("workbench.discussion.write-reply") : hint;
    }
    empty?.replaceChildren(el("strong", "", globalThis.t.text("workbench.discussion.empty-title")), el("span", "", emptyWords(state)));
  };
  const onQuote = (msg: ImMessage) => {
    state.quote = {
      id: msg.id,
      sequence: msg.sequence,
      state: "read",
      author: msg.author?.display_name || "",
      body: wordsOf(msg),
    };
    drafts.saveAttached();
    paintAll();
    focusBox();
  };
  const rowActions = (): RowActions => ({
    quote: onQuote,
    topic: source => void steps().topic(source),
    share: steps().share,
    note: state.conclusions && notes().record,
    revise: state.conclusions && notes().revise,
    newest: message => isNewest(message, state),
    ask,
    own: own(),
    follow: (threadId, messageId, act, message) => trail().follow(threadId, messageId, { message, act }),
  });
  const paintAll = () => {
    const container = pane(),
      scroll = document.querySelector<HTMLElement>("[data-discussion-messages]"),
      gate = document.querySelector<HTMLElement>("[data-discussion-name-gate]");
    if (gate) gate.hidden = !(state.booted && !state.member);
    paintTopics();
    paintPlace();
    paintStream(
      state,
      paintAll, reading.hold, rowActions(),
      scroll,
      document.querySelector<HTMLElement>("[data-discussion-empty]"),
    );
    paintDraft();
    paintStatus(state);
    steps().paint();
    notes().paint();
    conclusions().paint();
    trail().paint();
    if (container && scroll) bridge()?.update(state.room?.id || "", scroll, Boolean(state.room && inView()));
    syncPrimaryYield();
    reading.settle();
    markLists();
  };
  /** Come back to on another day, what is on the page is dated anew. */
  const turnDay = () => {
    const stream = document.visibilityState !== "hidden" && state.messages.length > 0 && document.querySelector<HTMLElement>("[data-discussion-messages]");
    if (stream && days.get(stream) !== today()) paintAll();
  };
  document.addEventListener("visibilitychange", turnDay);
  window.addEventListener("focus", turnDay);
  return {
    decisionActions: (row: HTMLElement, message: ImMessage) => messageActions(row, message, message.author.id === state.member?.id, rowActions()),
    paintAll,
    paintPlace,
    paintDraft,
    paintNotices,
    checkAttached,
    paintTopics,
    markLists,
    setError,
    syncPrimaryYield,
    activeTitle,
    totalUnreadCount,
    bridge,
  };
}
export type DiscussionView = ReturnType<typeof createView>;
