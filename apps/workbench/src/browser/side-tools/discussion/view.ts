import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { DISCUSSION_MESSAGE_KIND, type ImMessage } from "@molis-ai/molis-work-contracts/services/im";
import { afterPress } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { DiscussionObjectBridge } from "../../project-position.js";
import { createAttachedCheck, subjectKey, type Drafts } from "./drafts.js";
import { paintNotices as drawNotices } from "./notices.js";
import type { ConclusionList } from "./conclusions.js";
import { canCite, conclusionParts, paintNext, type Notes } from "./notes.js";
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
  headOf,
  showError,
  smallButton,
  writeHint,
  titleOf,
  today,
  wordsOf,
  type DiscussionState,
} from "./room.js";
import { focusBox, type Steps } from "./steps.js";
import { sortDiscussionTopics as sortTopics } from "./topics.js";
import type { Trail } from "./trail.js";

export type DiscussionObjects = (container: HTMLElement) => DiscussionObjectBridge | undefined;

type MessageAction = (message: ImMessage) => void;
interface StreamActions {
  paintAll(): void;
  saveAttached(): void;
  steps: Steps;
  trail: Trail;
  notes: Notes;
  hold: Reading["hold"];
}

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

function renderMessageRow(
  state: DiscussionState,
  msg: ImMessage,
  onQuote: MessageAction,
  onTopic: MessageAction,
  onShare: MessageAction,
  onNote: MessageAction | null,
  onFollow: (threadId: string, messageId: string, act: string) => void,
): HTMLElement {
  const row = el("article", "mw-disc-msg");
  row.dataset.message = msg.id;
  const head = el("div", "mw-disc-msg-head");
  head.append(el("span", "mw-disc-msg-author", msg.author?.display_name || ""), el("span", "mw-disc-msg-time"));
  const acts = el("span", "mw-disc-msg-acts");
  const act = (name: string, label: string, run: MessageAction) => {
    const button = smallButton(label, () => run(msg));
    button.dataset.discussionAct = name;
    acts.append(button);
  };
  const glyph = (name: string, icon: "flag" | "bookmark", label: string) => {
    acts.insertAdjacentHTML(
      "beforeend",
      renderButton({ variant: "ghost", size: "sm", icon, iconOnly: true, label, attrs: { "data-discussion-act": name } }),
    );
    return acts.lastElementChild as HTMLElement;
  };
  act("quote", globalThis.t.text("workbench.discussion.reply-quote"), onQuote);
  if (!msg.thread_id) act("topic", globalThis.t.text("workbench.discussion.start-topic"), onTopic);
  // A conclusion is shared from below its words, beside the way to revise it.
  else if (!msg.conclusion) act("share", globalThis.t.text("workbench.discussion.share-main"), onShare);
  if (onNote && canCite(msg)) {
    glyph("note", "flag", globalThis.t.text("workbench.discussion.record-conclusion")).addEventListener("click", () => onNote(msg));
  }
  if (globalThis.molisWorkMatters) {
    const button = glyph("matter", "bookmark", globalThis.t.text("workbench.discussion.put-in-matter"));
    button.addEventListener("click", () => globalThis.molisWorkMatters?.choose({ kind: DISCUSSION_MESSAGE_KIND, id: msg.id }, button));
  }
  head.append(acts);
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
  if (quoted) {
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
  row.append(bodyEl);
  if (shared) {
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
function paintStream(
  state: DiscussionState,
  { paintAll, saveAttached, steps, trail, notes, hold }: StreamActions,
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
  const onQuote = (msg: ImMessage) => {
    state.quote = {
      id: msg.id,
      sequence: msg.sequence,
      state: "read",
      author: msg.author?.display_name || "",
      body: wordsOf(msg),
    };
    saveAttached();
    paintAll();
    focusBox(state);
  };
  const keep = new Set(state.messages.map((msg) => msg.id));
  // Yesterday's page is still open today: what it shows then needs its date, so it is drawn anew.
  const day = keep.size ? today() : "",
    turned = days.get(scrollEl) !== day;
  days.set(scrollEl, day);
  for (const [id, node] of existing) {
    // One that someone is on stays under them, with its own time dated.
    const held = turned && node.contains(document.activeElement);
    if (keep.has(id) && (!turned || held)) {
      if (held) dateRow(node, state.messages.find((msg) => msg.id === id)!);
      continue;
    }
    node.remove();
    existing.delete(id);
  }
  let prev = emptyEl?.parentElement === scrollEl ? emptyEl : null;
  const followFrom = (from: string) => (threadId: string, messageId: string, act: string) =>
    trail.follow(threadId, messageId, { message: from, act });
  for (const msg of state.messages) {
    const old = existing.get(msg.id);
    const node = old || renderMessageRow(
      state,
      msg,
      onQuote,
      (source) => void steps.topic(source),
      steps.share,
      state.conclusions && notes.record,
      followFrom(msg.id),
    );
    paintNext(node, msg, state, { follow: followFrom(msg.id), revise: notes.revise, share: steps.share });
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

function paintStatusBars(state: DiscussionState): void {
  const isErr = Boolean(state.error);
  for (const status of document.querySelectorAll<HTMLElement>(
    "[data-discussion-dock-status], [data-discussion-status]",
  )) {
    showError(status, state.error, globalThis.t.text("workbench.discussion.read-failed"));
    status.classList.toggle("is-error", isErr);
    if (status.hasAttribute("data-discussion-status")) status.hidden = !isErr;
    if (state.retryRefresh && isErr)
      status.prepend(
        smallButton(globalThis.t.text("common.control.retry"), (retry) => {
          retry.disabled = true;
          state.retryRefresh?.();
        }),
      );
  }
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

function paintSourceAndQuote(state: DiscussionState, prefix: "" | "dock-"): void {
  const sourceBar = document.querySelector<HTMLElement>("[data-discussion-" + prefix + "source]");
  const sourceCopy = document.querySelector<HTMLElement>("[data-discussion-" + prefix + "source-copy]");
  if (sourceBar && sourceCopy) {
    sourceBar.hidden = !state.sourceMessage;
    if (state.sourceMessage)
      sourceCopy.title = sourceCopy.textContent = globalThis.t.text("workbench.discussion.from-source", {
        text: (state.sourceMessage.author?.display_name || "") + ": " + wordsOf(state.sourceMessage),
      });
  }
  const quoteBar = document.querySelector<HTMLElement>("[data-discussion-" + prefix + "quote]");
  const quoteCopy = document.querySelector<HTMLButtonElement>("[data-discussion-" + prefix + "quote-copy]");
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
        focusBox(state);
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
          else focusBox(state);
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
  for (const bar of document.querySelectorAll<HTMLElement>("[data-discussion-subjects], [data-im-draft-objects]")) {
    const change = (draw: () => void, next: () => string) => {
      draw();
      saveAttached();
      paintAll();
      const button = bar.querySelector<HTMLElement>(next());
      if (button) button.focus();
      else focusBox(state);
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
  for (const which of ["[data-discussion-dock-send]", "[data-discussion-note-save]"]) {
    const send = document.querySelector<HTMLButtonElement>(which);
    if (!send) continue;
    send.dataset.primaryYielded = String(yieldPrimary);
    send.classList.toggle("mw-btn--primary", !yieldPrimary);
    send.classList.toggle("mw-btn--secondary", yieldPrimary);
  }
  const island = document.querySelector<HTMLElement>("[data-assistant-island]");
  const bottomSend = island?.querySelector<HTMLButtonElement>("[data-assistant-composer] [data-composer-send]");
  if (bottomSend && island?.dataset.receiver === "discussion") {
    bottomSend.dataset.primaryYielded = String(yieldPrimary);
    bottomSend.classList.toggle("mw-btn--primary", !yieldPrimary);
    bottomSend.classList.toggle("mw-btn--secondary", yieldPrimary);
  }
}

interface ViewActions {
  roomPath(): string;
  settle(): Sender["settle"];
  steps(): Steps;
  trail(): Trail;
  notes(): Notes;
  conclusions(): ConclusionList;
}

/** The bottom and the right side render one conversation. `reading.ts` keeps the one place the person is at in it. */
export function createView(
  state: DiscussionState,
  drafts: Drafts,
  { roomPath, settle, steps, trail, notes, conclusions }: ViewActions,
  reading: Reading,
  discussionObjects?: DiscussionObjects,
) {
  const setError = (message: DiscussionState["error"], retryRefresh: DiscussionState["retryRefresh"] = null) => {
    state.error = message || "";
    // Something else is said now, or nothing.
    if (state.error !== state.waiting) state.waiting = "";
    const failed = Boolean(state.retryRefresh);
    state.retryRefresh = retryRefresh;
    paintStatusBars(state);
    // Whether a conclusion can be saved goes with whether the discussion can be read.
    if (failed !== Boolean(retryRefresh)) notes().paint();
  };
  const totalUnreadCount = () =>
    Object.values(state.unread || {}).reduce<number>(
      (sum, val) => sum + (typeof val === "number" ? val : val ? 1 : 0),
      0,
    );
  const visibleInSide = () =>
    Boolean(
      state.dockedRight &&
        document.querySelector<HTMLElement>("[data-discussion-dock]")?.checkVisibility({ visibilityProperty: true }),
    );
  /** While the lists of topics are folded, the button that opens them says that another conversation has something new. */
  const markLists = () => {
    const elsewhere = Object.entries(state.unread || {}).some(([id, count]) => id !== state.target.threadId && Boolean(count));
    for (const [buttons, here] of [
      ["[data-discussion-dock-topics-toggle]", state.dockedRight],
      ["[data-assistant-side-toggle], [data-assistant-info-toggle]", state.bottomActive],
    ] as const)
      for (const button of document.querySelectorAll<HTMLElement>(buttons)) {
        button.toggleAttribute("data-discussion-elsewhere", here && elsewhere);
        if (here && elsewhere) button.setAttribute("aria-describedby", "discussion-unread-elsewhere");
        else button.removeAttribute("aria-describedby");
      }
  };
  const emitState = () => {
    markLists();
    document.dispatchEvent(
      new CustomEvent("molis:discussion-state", {
        detail: {
          room: state.room,
          threads: sortTopics(state.threads, state.unread),
          unread: state.unread,
          unreadCount: totalUnreadCount(),
          target: state.target,
          dockedRight: state.dockedRight,
          bottomActive: state.bottomActive,
        },
      }),
    );
  };
  const stackRoot = document.querySelector<HTMLElement>("[data-work-pop]");
  if (stackRoot)
    new MutationObserver(syncPrimaryYield).observe(stackRoot, { childList: true, subtree: true, attributes: true });

  const bridges = new Map<HTMLElement, DiscussionObjectBridge>();
  const bridgeFor = (container: HTMLElement | null) => {
    if (!container || !discussionObjects) return null;
    let bridge = bridges.get(container);
    if (!bridge) {
      bridge = discussionObjects(container);
      if (bridge) bridges.set(container, bridge);
    }
    return bridge;
  };
  const anyBridge = () =>
    bridgeFor(document.querySelector<HTMLElement>("[data-discussion-dock]")) ||
    bridgeFor(document.querySelector<HTMLElement>("[data-discussion-bottom]"));
  const topicLists = "[data-discussion-topics], [data-discussion-dock-topics]";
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
    paintSourceAndQuote(state, "");
    paintSourceAndQuote(state, "dock-");
    const changed = () => {
      paintAttached();
      // The bottom's box can be sent for these alone, so it follows what is left of them.
      emitState();
    };
    paintExcerpts(state, drafts.saveAttached, changed, () => checkAttached());
    paintSubjectChips(state, drafts.saveAttached, changed);
  };
  const checkAttached = createAttachedCheck(
    state,
    roomPath,
    {
      named: (subjects) => (state.room ? anyBridge()?.named(state.room.id, subjects, new AbortController().signal) : undefined),
      sources: (subjects) => (state.room ? anyBridge()?.sources(state.room.id, subjects, new AbortController().signal) : undefined),
    },
    paintAttached,
  );
  const paintDraft = () => {
    drafts.showInDock();
    paintAttached();
    paintNotices();
  };
  /** What the right side is headed with, and the words that stand where nothing is written yet. The bottom's head is the assistant panel's (`head.ts`). */
  const paintPlace = () => {
    const { title, note } = headOf(state),
      hint = writeHint(state);
    for (const [selector, words] of [["title", title], ["meta", note]] as const) {
      const node = document.querySelector<HTMLElement>("[data-discussion-dock-" + selector + "]");
      if (node) node.title = node.textContent = words;
    }
    const input = document.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]");
    if (input) {
      input.ariaLabel = hint;
      input.placeholder = state.target.threadId ? globalThis.t.text("workbench.discussion.write-reply") : hint;
    }
    for (const empty of document.querySelectorAll<HTMLElement>("[data-discussion-empty], [data-discussion-dock-empty]"))
      empty.textContent = emptyWords();
  };
  const paintAll = () => {
    const needsName = Boolean(state.booted && !state.member);
    for (const gate of document.querySelectorAll<HTMLElement>(
      "[data-discussion-name-gate], [data-discussion-dock-name-gate]",
    ))
      gate.hidden = !needsName;
    const actions: StreamActions = {
      paintAll,
      saveAttached: drafts.saveAttached,
      steps: steps(),
      trail: trail(),
      notes: notes(),
      hold: reading.hold,
    };
    paintStream(
      state,
      actions,
      document.querySelector<HTMLElement>("[data-discussion-messages]"),
      document.querySelector<HTMLElement>("[data-discussion-empty]"),
    );
    paintTopics();
    const membersEl = document.querySelector<HTMLElement>("[data-discussion-members]");
    if (membersEl) membersEl.replaceChildren(...state.members.map((m) => el("li", "", m.display_name)));
    paintPlace();
    paintStream(
      state,
      actions,
      document.querySelector<HTMLElement>("[data-discussion-dock-messages]"),
      document.querySelector<HTMLElement>("[data-discussion-dock-empty]"),
    );
    paintDraft();
    paintStatusBars(state);
    steps().paint();
    notes().paint();
    conclusions().paint();
    trail().paint();
    const bottomContainer = document.querySelector<HTMLElement>("[data-discussion-bottom]"),
      bottomScroll = document.querySelector<HTMLElement>("[data-discussion-messages]");
    if (bottomContainer && bottomScroll)
      bridgeFor(bottomContainer)?.update(
        state.room?.id || "",
        bottomScroll,
        Boolean(state.room && !bottomContainer.closest("[hidden]")),
      );
    const dockContainer = document.querySelector<HTMLElement>("[data-discussion-dock]"),
      dockScroll = document.querySelector<HTMLElement>("[data-discussion-dock-messages]");
    if (dockContainer && dockScroll)
      bridgeFor(dockContainer)?.update(state.room?.id || "", dockScroll, Boolean(state.room && visibleInSide()));
    syncPrimaryYield();
    reading.settle();
    emitState();
  };
  /** Come back to on another day, what is on the page is dated anew. */
  const turnDay = () => {
    const stream = document.visibilityState !== "hidden" && state.messages.length > 0 && document.querySelector<HTMLElement>("[data-discussion-messages]");
    if (stream && days.get(stream) !== today()) paintAll();
  };
  document.addEventListener("visibilitychange", turnDay);
  window.addEventListener("focus", turnDay);
  return {
    paintAll,
    paintPlace,
    paintDraft,
    paintNotices,
    checkAttached,
    paintTopics,
    emitState,
    markLists,
    setError,
    syncPrimaryYield,
    activeTitle,
    totalUnreadCount,
    anyBridge,
  };
}
export type DiscussionView = ReturnType<typeof createView>;
