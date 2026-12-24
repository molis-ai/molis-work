import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { keepDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ImMessage, ImMessagePage } from "@molis-ai/molis-work-contracts/services/im";
import type { Drafts, NoteDraft, NoteSource } from "./drafts.js";
import { canCite, sourceLine, sourceOf, type NoteActions, type Recorder } from "./notes.js";
import { conversationKey, el, imApi, showError, type DiscussionState } from "./room.js";
import { atRest, focusBox, uncover } from "./steps.js";

const PLACES = ["[data-discussion-dock]", "[data-discussion-bottom]"] as const;
/** Below this height the messages would keep hardly a line, so what is ticked is one line until it is asked for. */
const ROOMY_PX = 560;

interface Open {
  conversation: string;
  /** Where its draft is kept, and under which name there. */
  kept: string;
  name: string;
  note: NoteDraft;
  /** As it was when opened. Left like that, it leaves nothing behind. */
  first: string;
  /** The way back as it was then: Escape puts this away before it goes further back. */
  depth: number;
  busy: boolean;
  /** It will not outlive this window. */
  onlyHere: boolean;
  error: DiscussionState["error"];
  paint(): void;
}
const wordsIn = ({ text, open, sources }: NoteDraft) => JSON.stringify([text, open, sources.map(({ id }) => id)]);

/** Writes a conclusion under the messages it rests on. They stay in view and are ticked where they stand. */
function createRecorder(state: DiscussionState, drafts: Drafts, actions: NoteActions): Recorder {
  const { t } = globalThis;
  let open: Open | null = null;
  /** What a source said, read with today's access; null when it can no longer be read. */
  const known = new Map<string, ImMessage | null>(),
    asking = new Set<string>();
  const place = () => document.querySelector<HTMLElement>(PLACES[state.dockedRight ? 0 : 1]);
  /** In a low window the form scrolls with what is said around it: no further than brings all of it into view, or `part` where not all fits. */
  const show = (part: Element | null | undefined) => {
    const container = place(),
      form = container?.querySelector<HTMLElement>("[data-discussion-note]");
    if (!container || !form) return;
    container.scrollTop = 0;
    form.scrollIntoView({ block: "nearest" });
    part?.scrollIntoView({ block: "nearest" });
  };
  // It has more room a moment after it opened, where the box below was, and less with the phone turned.
  const room = new ResizeObserver(() => {
    const active = document.activeElement;
    if (here(open) && attended()) show(active?.closest("[data-discussion-note]") && active);
  });
  /** How the saving goes is said under the form. */
  const showStatus = () => show(place()?.querySelector("[data-discussion-note] .mw-disc-step-status"));
  const here = (mine: Open | null) => mine !== null && open === mine && state.booted && mine.conversation === conversationKey(state);

  const read = (id: string): ImMessage | null | undefined =>
    state.messages.find((message) => message.id === id) ?? (state.sourceMessage?.id === id ? state.sourceMessage : known.get(id));
  const lookUp = async ({ id, sequence, threadId }: NoteSource) => {
    if (asking.has(id)) return;
    asking.add(id);
    try {
      const page = await imApi<ImMessagePage>(actions.roomPath(threadId) + "/messages?limit=1&before=" + (sequence + 1));
      known.set(id, page.messages.find((message) => message.id === id) ?? null);
      open?.paint();
    } catch {
      /* Still said to be unread, and asked again the next time it is drawn. */
    } finally {
      asking.delete(id);
    }
  };

  /** Enough to save, and nothing says the discussion cannot be reached right now. */
  const ready = ({ text, sources }: NoteDraft) => Boolean(text.trim() && sources.length && !state.retryRefresh);
  const keep = (mine: Open): boolean => {
    const { text, sources } = mine.note,
      worth = wordsIn(mine.note) !== mine.first && (text.trim() || sources.length);
    return drafts.writeNote(mine.kept, mine.name, worth ? mine.note : null);
  };
  /** A free name for a draft that comes back: one begun meanwhile under the same name stays, each with a line of its own. */
  const vacant = (kept: string, name: string) =>
    drafts.readNotes(kept)[name] || state.note === kept + name ? name + ":" + Date.now() : name;
  /** Whether the person is still at the form, not writing somewhere else while it is on its way. */
  const attended = () => {
    const active = document.activeElement;
    return atRest(active) || Boolean(place()?.querySelector("[data-discussion-note]")?.contains(active));
  };
  /** Takes it off the page. Its draft was kept as it was written. */
  const clear = () => {
    open = null;
    state.note = "";
    known.clear();
    for (const selector of PLACES) {
      const container = document.querySelector<HTMLElement>(selector);
      container?.removeAttribute("data-recording");
      container?.querySelector("[data-discussion-note]")?.replaceChildren();
      for (const tick of container?.querySelectorAll("[data-discussion-tick]") ?? []) tick.remove();
    }
    actions.paintNotices();
  };
  const leave = () => {
    if (!open) return;
    const held = place()?.contains(document.activeElement);
    clear();
    if (!held) return;
    // The next step back, while there is one, is taken from where the focus is now: in the box, Escape would close the discussion.
    const back = state.trail.length ? place()?.querySelector<HTMLElement>("[data-discussion-back]") : null;
    if (back?.checkVisibility()) back.focus({ preventScroll: true });
    else focusBox(state);
  };

  const change = (mine: Open, what: Partial<NoteDraft>) => {
    Object.assign(mine.note, what, { sent: "" });
    mine.onlyHere = !keep(mine);
    mine.error = mine.onlyHere ? t.text("workbench.discussion.draft-only-here") : "";
    mine.paint();
    ticks(mine);
  };
  const cite = (mine: Open, source: NoteSource, on: boolean) => {
    const others = mine.note.sources.filter(({ id }) => id !== source.id);
    change(mine, { sources: on ? [...others, source] : others });
  };

  /** One tick on each message that can be a source, where its other buttons were. */
  const ticks = (mine: Open) => {
    const container = place(),
      ticked = new Set(mine.note.sources.map(({ id }) => id));
    const put = (host: HTMLElement | null | undefined, message: ImMessage) => {
      if (!host) return;
      let box = host.querySelector<HTMLInputElement>("[data-discussion-tick] input");
      if (!box) {
        const label = el("label", "mw-disc-tick");
        label.dataset.discussionTick = message.id;
        // It stands in the log of messages, where whatever is added is read out. This is no news.
        label.setAttribute("aria-live", "off");
        box = el("input", "mw-check");
        box.type = "checkbox";
        box.setAttribute("aria-label", t.text("workbench.discussion.conclusion-use-source", { text: sourceLine(message) }));
        box.addEventListener("change", (event) => {
          if (open && here(open) && !open.busy) cite(open, sourceOf(message), (event.target as HTMLInputElement).checked);
        });
        label.append(box);
        host.append(label);
      }
      box.checked = ticked.has(message.id);
      box.disabled = mine.busy;
    };
    for (const message of state.messages)
      if (canCite(message))
        put(container?.querySelector<HTMLElement>('[data-message="' + CSS.escape(message.id) + '"] > .mw-disc-msg-head'), message);
    const { sourceMessage } = state;
    if (sourceMessage && canCite(sourceMessage)) put(container?.querySelector<HTMLElement>(".mw-disc-source-bar"), sourceMessage);
  };

  const save = async (mine: Open) => {
    const { note } = mine;
    if (mine.busy || !ready(note) || !here(mine)) return;
    const id = note.sent || crypto.randomUUID();
    let taken = false;
    mine.busy = true;
    mine.error = "";
    mine.paint();
    ticks(mine);
    showStatus();
    const out = await actions.submit(
      { kind: "conclusion", note: { text: note.text, open: note.open, sources: note.sources, revises: note.revises } },
      id,
      {
        watched: () => here(mine),
        taken: () => {
          taken = true;
          drafts.writeNote(mine.kept, mine.name, null);
        },
        refused: (error) => {
          // The same words again go under the same receipt; changed ones are another conclusion.
          note.sent = id;
          drafts.noteReasons.set(id, error);
          if (open === mine) {
            keep(mine);
            mine.error = { cause: error };
          } else {
            drafts.writeNote(mine.kept, vacant(mine.kept, mine.name), note);
            actions.paintNotices();
          }
          return true;
        },
        landed: ({ message }, made) => {
          if (message) actions.saved(message);
          const from = message?.conclusion?.revises;
          if (from && message.conclusion!.version > from.version + 1)
            window.molisToast?.(t.text("workbench.discussion.conclusion-both-kept", { version: message.conclusion!.version - 1 }));
          if (open !== mine) return false;
          const staying = here(mine) && attended();
          clear();
          // They have gone on somewhere else: the line beside the box says it, and nothing moves under their hands.
          if (!staying || !made) return false;
          actions.setError("");
          void actions.selectTarget(made.threadId, made.messageId);
          focusBox(state);
          return true;
        },
      },
    );
    mine.busy = false;
    if (open !== mine) return;
    if (out.state === "failed" && !mine.error) {
      if (taken) {
        // Nobody knows yet whether it arrived: that is settled beside the messages, and the form does not offer it again.
        const staying = here(mine) && attended();
        clear();
        if (staying) place()?.querySelector<HTMLElement>("[data-discussion-notices] button")?.focus();
        return;
      }
      // What holds the next one up is said beside the messages, for as long as it does.
      if (out.feedback !== "page") mine.error = out.message;
    }
    mine.paint();
    if (!here(mine)) return;
    ticks(mine);
    if (mine.error && attended()) showStatus();
  };
  const discard = (mine: Open) => {
    const { kept, name, note } = mine,
      changed = wordsIn(note) !== mine.first;
    drafts.writeNote(kept, name, null);
    clear();
    focusBox(state);
    if (!changed) return;
    window.molisToast?.(t.text("workbench.discussion.conclusion-discarded"), {
      undo: () => {
        const back = vacant(kept, name);
        drafts.writeNote(kept, back, note);
        actions.paintNotices();
        if (open || mine.conversation !== conversationKey(state) || !state.booted) return;
        actions.leaveStep();
        resume(back);
      },
    });
  };

  const draw = (mine: Open, host: HTMLElement, roomy: boolean) => {
    const { note } = mine,
      form = el("form", "mw-disc-note"),
      head = el("div", "mw-disc-step-head"),
      text = el("textarea", "mw-textarea"),
      sources = el("details", "mw-disclosure mw-disc-conclusion-sources"),
      fold = el("summary", ""),
      count = el("span", ""),
      list = el("div", "mw-disc-note-sources"),
      unsettled = el("label", "mw-check-row"),
      box = el("input", "mw-check"),
      status = el("p", "mw-disc-step-status"),
      foot = el("div", "mw-disc-note-foot"),
      acts = el("div", "mw-disc-step-acts"),
      title = note.revises
        ? t.text("workbench.discussion.conclusion-revising", { version: note.revises.version })
        : t.text("workbench.discussion.record-conclusion");
    const button = (label: string, variant: "ghost" | "primary", attrs: Record<string, string>) => {
      const slot = el("span", "");
      slot.innerHTML = renderButton({ label, variant, size: "sm", attrs });
      return slot.firstElementChild as HTMLButtonElement;
    };
    form.setAttribute("aria-label", title);
    head.append(el("strong", "", title));
    head.insertAdjacentHTML(
      "beforeend",
      renderButton({ variant: "ghost", size: "sm", icon: "x", iconOnly: true, label: t.text("workbench.discussion.conclusion-fold") }),
    );
    head.querySelector("button")!.addEventListener("click", leave);
    text.rows = 2;
    text.dataset.discussionNoteText = "";
    text.placeholder = t.text("workbench.discussion.conclusion-write");
    text.setAttribute("aria-label", t.text("workbench.discussion.conclusion-label"));
    text.value = note.text;
    text.addEventListener("input", () => change(mine, { text: text.value }));
    sources.open = roomy;
    count.setAttribute("role", "status");
    fold.append(count);
    sources.append(fold, list);
    box.type = "checkbox";
    box.checked = note.open;
    box.addEventListener("change", () => change(mine, { open: box.checked }));
    // A conclusion cannot be deleted: Enter on a tick box does not save one.
    box.addEventListener("keydown", (event) => {
      if (event.key === "Enter") event.preventDefault();
    });
    unsettled.append(box, el("span", "", t.text("workbench.discussion.conclusion-unsettled")));
    status.setAttribute("role", "status");
    const drop = button(t.text("workbench.discussion.conclusion-discard"), "ghost", {}),
      send = button(t.text("workbench.discussion.conclusion-save"), "primary", { "data-discussion-note-save": "" });
    send.type = "submit";
    drop.addEventListener("click", () => discard(mine));
    acts.append(drop, send);
    foot.append(unsettled, acts);
    form.append(head, text, sources, status, foot);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void save(mine);
    });
    let listed = "";
    mine.paint = () => {
      text.readOnly = mine.busy;
      box.disabled = mine.busy;
      drop.disabled = mine.busy;
      send.disabled = !ready(note);
      send.setAttribute("aria-disabled", String(mine.busy));
      form.setAttribute("aria-busy", String(mine.busy));
      count.textContent = note.sources.length
        ? t.text("workbench.discussion.conclusion-sources", { count: note.sources.length })
        : t.text("workbench.discussion.conclusion-pick-sources");
      status.classList.toggle("is-error", Boolean(mine.error));
      showError(status, mine.busy ? t.text("workbench.discussion.conclusion-saving") : mine.error);
      keepDraft([text], !mine.onlyHere);
      const rows = note.sources.map((source) => {
        const message = read(source.id);
        if (message === undefined) void lookUp(source);
        return { source, message };
      });
      const now = JSON.stringify([mine.busy, rows.map(({ source, message }) => [source.id, message === undefined ? 0 : message ? 1 : 2])]);
      if (now === listed) return;
      listed = now;
      const active = list.contains(document.activeElement) ? [...list.children].findIndex((row) => row.contains(document.activeElement)) : -1;
      list.replaceChildren(
        ...rows.map(({ source, message }) => {
          const row = el("div", "mw-disc-note-source"),
            words = el(
              "button",
              "mw-disc-quote-copy",
              message
                ? sourceLine(message)
                : message === null
                  ? t.text("workbench.discussion.message-unavailable")
                  : t.text("workbench.discussion.quote-loading"),
            );
          words.type = "button";
          words.addEventListener("click", () => {
            // Beside the form already: gone to without a way back to keep.
            if (source.threadId === state.target.threadId) void actions.selectTarget(source.threadId, source.id, true);
            else actions.follow(source.threadId, source.id, { message: "", act: "note-source-" + source.id });
          });
          words.dataset.discussionAct = "note-source-" + source.id;
          words.disabled = !message;
          row.append(words);
          row.insertAdjacentHTML(
            "beforeend",
            renderButton({ variant: "ghost", size: "sm", icon: "x", iconOnly: true, label: t.text("workbench.discussion.conclusion-remove-source", { text: words.textContent! }) }),
          );
          const remove = row.lastElementChild as HTMLButtonElement;
          remove.disabled = mine.busy;
          remove.addEventListener("click", () => cite(mine, source, false));
          return row;
        }),
      );
      // The row under the keyboard is gone: the next one takes its place, or the words.
      if (active >= 0) (list.children[Math.min(active, list.childElementCount - 1)]?.querySelector<HTMLElement>("button:last-child") ?? text).focus();
    };
    mine.paint();
    host.replaceChildren(form);
    window.molisFit?.(text);
    return text;
  };

  const paint = () => {
    const mine = open;
    if (!mine) return;
    // Access that ended, another project or account: other people's words leave with it. What was written is kept.
    if (!state.booted) return clear();
    const shown = mine.conversation === conversationKey(state);
    // Back past where it was opened from: what is followed from here on leads away from it, and back to it.
    if (shown) mine.depth = Math.min(mine.depth, state.trail.length);
    // Gone to look at a source, it waits for the way back; gone elsewhere, it is put away.
    if (!shown && state.trail.length <= mine.depth) return clear();
    for (const [index, selector] of PLACES.entries()) {
      const container = document.querySelector<HTMLElement>(selector),
        host = container?.querySelector<HTMLElement>("[data-discussion-note]"),
        on = shown && (index === 0) === state.dockedRight;
      if (!container || !host) continue;
      container.toggleAttribute("data-recording", on);
      if (!on) {
        host.replaceChildren();
        for (const tick of container.querySelectorAll("[data-discussion-tick]")) tick.remove();
      } else if (host.firstElementChild) mine.paint();
      else {
        draw(mine, host, container.clientHeight >= ROOMY_PX);
        room.observe(container);
      }
    }
    if (shown) ticks(mine);
  };
  /** The messages have less room now: the one it began from stays in view. While it does so by itself, they go on following the newest. */
  const holdInView = (message: ImMessage) => {
    const row = place()?.querySelector<HTMLElement>('[data-message="' + CSS.escape(message.id) + '"]'),
      stream = row?.parentElement;
    if (!row || !stream) return;
    const box = stream.getBoundingClientRect(),
      at = row.getBoundingClientRect(),
      room = Math.max(8, stream.clientHeight - at.height - 8),
      // Following, they come to stand at their new end.
      top = at.top - box.top - (stream.dataset.follow === "following" ? stream.scrollHeight - stream.clientHeight - stream.scrollTop : 0);
    if (top >= 0 && top + at.height <= stream.clientHeight) return;
    actions.hold(message, Math.min(Math.max(at.top - box.top, 8), room));
  };
  const start = (name: string, note: NoteDraft, first: string, message?: ImMessage) => {
    clear();
    const why = drafts.noteReasons.get(note.sent);
    open = {
      conversation: conversationKey(state),
      kept: drafts.notesKey(),
      name,
      note,
      first,
      depth: state.trail.length,
      busy: false,
      onlyHere: false,
      // It came back refused and has not been changed since.
      error: why ? { cause: why } : note.sent ? t.text("workbench.discussion.conclusion-not-saved") : "",
      paint: () => {},
    };
    // It goes on from a draft: kept once more, which says whether it will outlive this window.
    if (!first) open.onlyHere = !keep(open);
    if (open.onlyHere) open.error ||= t.text("workbench.discussion.draft-only-here");
    state.note = open.kept + name;
    uncover();
    paint();
    actions.paintNotices();
    actions.yieldPrimary();
    const field = place()?.querySelector<HTMLElement>("[data-discussion-note-text]");
    field?.focus({ preventScroll: true });
    show(field);
    if (message) holdInView(message);
    // Begun while live updates are down: whether it can be saved is found out now.
    if (state.lost) actions.recheck();
  };
  const resume = (name: string) => {
    const note = drafts.readNotes(drafts.notesKey())[name];
    // It was worth keeping before, and still is when nothing more is done to it.
    if (note) start(name, note, "");
  };

  for (const selector of PLACES)
    document.querySelector<HTMLElement>(selector)?.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape" || composing(event) || !here(open)) return;
        const target = event.target as Element;
        // What is open over the messages, and the lists beside them, close first.
        if (target.closest("dialog[open], [popover]:popover-open, .mw-presentation__more[open]")) return;
        if (place()?.querySelector("[data-discussion-dock-drawer]:not([hidden])")) return;
        // Among the messages it goes back first where they followed something. In what is being written, it is that which closes.
        if (state.trail.length > open!.depth && !target.closest("[data-discussion-note], [data-discussion-tick]")) return;
        event.preventDefault();
        event.stopPropagation();
        leave();
      },
      true,
    );

  return {
    paint,
    leave,
    resume,
    away: () => (open && !here(open) ? open.depth + 1 : 0),
    record: (message) => {
      const source = sourceOf(message),
        before = drafts.readNotes(drafts.notesKey()).new;
      if (!before) {
        const note: NoteDraft = { text: "", open: false, sources: [source], revises: null, sent: "" };
        return start("new", note, wordsIn(note), message);
      }
      // One was begun already: this message joins what it rests on.
      const sources = before.sources.some(({ id }) => id === source.id) ? before.sources : [...before.sources, source];
      start("new", { ...before, sources, sent: sources === before.sources ? before.sent : "" }, "", message);
    },
    revise: (message) => {
      const { conclusion } = message;
      if (!conclusion) return;
      const before = drafts.readNotes(drafts.notesKey())[message.id];
      const note: NoteDraft = before ?? {
        text: message.body,
        open: conclusion.open,
        sources: conclusion.sources.map(sourceOf),
        revises: { id: message.id, version: conclusion.version },
        sent: "",
      };
      start(message.id, note, before ? "" : wordsIn(note), message);
      for (const source of conclusion.sources) known.set(source.id, source);
      open?.paint();
    },
  };
}
globalThis.molisWorkNote = { createRecorder };
