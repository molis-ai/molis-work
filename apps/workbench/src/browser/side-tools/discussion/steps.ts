import { composing, createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { keepDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ImMessage } from "@molis-ai/molis-work-contracts/services/im";
import type { Drafts } from "./drafts.js";
import { conclusionKind } from "./notes.js";
import type { Sender } from "./outgoing.js";
import {
  conversationKey,
  el,
  formatTime,
  projectId,
  showError,
  smallButton,
  wordsOf,
  type DiscussionState,
  type Room,
} from "./room.js";

/** A page of its own inside the discussion: name a topic, or look at a reply before it goes to the main discussion. */
type Step = { kind: "topic"; source: ImMessage | null } | { kind: "share"; reply: ImMessage };
interface Open {
  step: Step;
  /** The conversation it was opened in. Going elsewhere, a message in the same one included, leaves the step; its words are kept. */
  target: DiscussionState["target"];
  busy: boolean;
  /** The receipt these very words were refused under. */
  sent: string;
  error: DiscussionState["error"];
  paint(): void;
}
interface StepActions {
  submit: Sender["submit"];
  takeBack: Sender["takeBack"];
  ensureReady: Room["ensureReady"];
  selectTarget: Room["selectTarget"];
  setError(message: string): void;
  paintNotices(): void;
  /** A conclusion being written is put away: the messages it is written under make room for the step. */
  leaveNote(): void;
}

const PLACES = ["[data-discussion-dock]", "[data-discussion-bottom]"] as const;
/** The box the person writes the conversation in, on the right or at the bottom. */
export function focusBox(state: DiscussionState): void {
  document
    .querySelector<HTMLElement>(
      state.dockedRight ? "[data-discussion-dock-input]" : "[data-assistant-composer] .mw-composer__input",
    )
    ?.focus();
}
/** Nothing is written here without a name. Leads to where it is asked for and says so; false when a name is not what is missing. */
export async function askName(state: DiscussionState, setError: (message: string) => void): Promise<boolean> {
  // The name could not be asked about: that is said already, with the way to try again.
  const unread = () => typeof state.error === "object";
  if (!state.booted || state.member || unread()) return false;
  showMessages(state);
  uncover();
  [...document.querySelectorAll<HTMLElement>("[data-discussion-name-gate] input, [data-discussion-dock-name-gate] input")]
    .find((node) => node.checkVisibility())
    ?.focus();
  // Messages that were folded away are read again as they open, which takes down whatever was said before.
  await state.booting;
  if (!state.member && !unread()) setError(globalThis.t.text("workbench.discussion.name-first"));
  return true;
}
/** Nobody is on anything in particular: the page has the focus, or the messages they pressed among. */
export const atRest = (active: Element | null): boolean =>
  !active || active === document.body || active.matches("[data-discussion-messages], [data-discussion-dock-messages]");
/** A phone, where the lists on the right take the place of the messages while they are open. */
export const onPhone = () => matchMedia("(max-width: 760px)").matches;
/** Opens or folds the lists of topics and results on the right, which are a drawer of its own. */
export function setDrawer(open: boolean): void {
  const drawer = document.querySelector<HTMLElement>("[data-discussion-dock-drawer]");
  if (drawer) drawer.hidden = !open;
  document.querySelector("[data-discussion-dock-topics-toggle]")?.setAttribute("aria-expanded", String(open));
}
/** At the bottom they are in the side of the assistant's panel, which belongs to the assistant: its own button turns it. */
export const turnSide = (): void => document.querySelector<HTMLElement>("[data-assistant-side-toggle]")?.click();
/** Whether what is said among the messages can be seen, in either place. */
export const inView = (): boolean =>
  [...document.querySelectorAll<HTMLElement>("[data-discussion-dock], [data-discussion-bottom]")].some((node) => node.checkVisibility());
/** The messages can be folded away or closed, in either place: something that happened among them brings them back. */
export function showMessages(state: DiscussionState): void {
  if (state.dockedRight) {
    if (!document.querySelector("[data-discussion-dock]")?.checkVisibility())
      document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "discussion", focus: false } }));
  } else if (!state.bottomActive && document.querySelector("[data-assistant-island][data-receiver=discussion]"))
    document.dispatchEvent(
      new CustomEvent("molis:discussion-return-bottom", { detail: { threadId: state.target.threadId } }),
    );
}
/** The lists stand over the messages when there is no room beside them; a step or a message opened from them needs that room. */
export function uncover(): void {
  setDrawer(false);
  if (document.querySelector("[data-assistant-panel][data-layout=drawer][data-side=open]")) turnSide();
}

function field<K extends "input" | "textarea">(tag: K, label: string, value: string) {
  const row = el("label", "mw-disc-step-field"),
    input = el(tag, tag === "input" ? "mw-input" : "mw-textarea");
  input.value = value;
  row.append(el("span", "", label), input);
  return { row, input };
}
function preview(message: ImMessage): HTMLElement {
  const box = el("div", "mw-disc-msg-quote mw-disc-step-preview");
  box.append(
    el(
      "span",
      "mw-disc-msg-time",
      (message.author?.display_name || "") + " · " + formatTime(message.created_at),
    ),
    ...conclusionKind(message),
    el("p", "", wordsOf(message)),
  );
  return box;
}

export function createSteps(state: DiscussionState, drafts: Drafts, actions: StepActions) {
  let open: Open | null = null;
  // Room lost while someone writes (the phone turned, its keyboard up) does not take the field they are in out of view.
  const room = new ResizeObserver(() => {
    const active = document.activeElement;
    if (active?.closest("[data-discussion-step]")) active.scrollIntoView({ block: "nearest" });
  });
  const placeNow = () => PLACES[state.dockedRight ? 0 : 1];
  /** Whether the person is still in the step, not writing somewhere else while it is on its way. */
  const attended = () => {
    const active = document.activeElement;
    return atRest(active) || Boolean(document.querySelector(placeNow() + " [data-discussion-step]")?.contains(active));
  };

  /** Takes the step off the page. Its words stay in the draft. */
  const clear = () => {
    if (!open) return;
    open = null;
    // The line beside the box says from here on how it goes.
    actions.paintNotices();
    for (const place of PLACES) {
      const container = document.querySelector<HTMLElement>(place),
        host = container?.querySelector<HTMLElement>("[data-discussion-step]");
      if (!container || !host) continue;
      container.toggleAttribute("data-stepping", false);
      host.hidden = true;
      host.replaceChildren();
    }
  };
  /** Back to the messages, and to the button that led here. */
  const back = () => {
    const left = open?.step;
    clear();
    if (!left) return;
    const container = document.querySelector<HTMLElement>(placeNow()),
      message = left.kind === "share" ? left.reply : left.source,
      row = message && container?.querySelector('[data-message="' + CSS.escape(message.id) + '"]'),
      opener =
        row?.querySelector<HTMLElement>("[data-discussion-act=" + left.kind + "]") ??
        [...document.querySelectorAll<HTMLElement>("[data-discussion-new-topic]")].find((node) => node.checkVisibility());
    if (opener) opener.focus({ preventScroll: true });
    else focusBox(state);
  };

  const topicForm = (mine: Open, source: ImMessage | null, fields: HTMLElement, send: HTMLButtonElement) => {
    const id = source?.id ?? "",
      kept = drafts.topicKey(id);
    let draft = drafts.readTopic(kept);
    // Refused after the form was left: its words come back to it, and why it was refused with them.
    const refused = draft.title || draft.text ? null : actions.takeBack(id);
    if (refused) {
      draft = { title: refused.topic.title, text: refused.topic.text, sent: refused.id };
      mine.error = refused.cause ? { cause: refused.cause } : globalThis.t.text("workbench.discussion.topic-not-created");
    }
    const title = field("input", globalThis.t.text("workbench.discussion.topic-title-placeholder"), draft.title),
      first = source ? null : field("textarea", globalThis.t.text("workbench.discussion.topic-first"), draft.text);
    title.input.dataset.discussionTopicTitle = "";
    if (source) fields.append(preview(source));
    fields.append(title.row);
    if (first) {
      first.input.dataset.discussionTopicBody = "";
      first.input.rows = 4;
      fields.append(first.row);
    }
    const now = () => ({ title: title.input.value, text: first?.input.value ?? "" }),
      ready = () => Boolean(now().title.trim() && (source || now().text.trim())),
      /** False when it will not outlive this window; the fields say so to whatever asks before closing it. */
      keep = (topic: typeof draft) => {
        const saved = drafts.writeTopic(kept, topic);
        keepDraft(first ? [title.input, first.input] : [title.input], saved);
        return saved;
      };
    keep(draft);
    fields.addEventListener("input", () => {
      mine.error = keep({ ...now(), sent: "" }) ? "" : globalThis.t.text("workbench.discussion.draft-only-here");
      mine.paint();
    });
    const ime = createImeGuard();
    ime.bind(title.input);
    title.input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && ime.isActive(event)) event.preventDefault();
    });
    return {
      field: title.input as HTMLElement,
      paint: () => {
        title.input.readOnly = mine.busy;
        if (first) first.input.readOnly = mine.busy;
        send.disabled = !ready();
      },
      submit: () => {
        const topic = now();
        if (!ready()) return;
        // The same words again after a refusal go under the same receipt; changed ones are a new topic.
        mine.sent = drafts.readTopic(kept).sent;
        void run(mine, { kind: "topic", topic: { ...topic, source: id } }, {
          taken: () => drafts.writeTopic(kept, { title: "", text: "", sent: "" }),
          refused: (sent) => keep({ ...topic, sent }),
        });
      },
    };
  };

  /** Asks for it and says here what became of it. Once the person has left, the line beside the box says it instead. */
  const run = async (
    mine: Open,
    ask: Parameters<Sender["submit"]>[0],
    draft: { taken?(): void; refused?(sent: string): void },
  ) => {
    if (mine.busy) return;
    // The project was changed behind it: nothing written for one is sent to another.
    if (state.projectId !== projectId()) return clear();
    const id = mine.sent || crypto.randomUUID(),
      // A message asked for meanwhile is where they are going now, before the step is off the page.
      here = () => open === mine && mine.target === state.target;
    let taken = false;
    mine.busy = true;
    mine.error = "";
    mine.paint();
    const out = await actions.submit(ask, id, {
      watched: () => open === mine,
      taken: () => {
        taken = true;
        draft.taken?.();
      },
      refused: (error) => {
        if (!here()) return false;
        mine.sent = id;
        draft.refused?.(id);
        mine.error = { cause: error };
        return true;
      },
      landed: (_answer, made) => {
        if (!here() || !made) return false;
        const stayed = attended();
        clear();
        // They have gone on writing somewhere else: the line beside the box says it, and nothing moves under their hands.
        if (!stayed) return false;
        actions.setError("");
        void actions.selectTarget(made.threadId, made.messageId);
        focusBox(state);
        return true;
      },
    });
    mine.busy = false;
    if (!here()) return;
    if (out.state === "failed" && !mine.error) {
      // Nobody knows yet whether it arrived, or an earlier one is still open: that is settled beside the messages.
      const stayed = attended();
      clear();
      if (!taken) actions.setError(out.message);
      if (stayed) document.querySelector<HTMLElement>(placeNow() + " [data-discussion-notices] button")?.focus();
      return;
    }
    mine.paint();
    // In a low window the whole step scrolls: why it was not taken comes into view, and the way to try again.
    document.querySelector(placeNow() + " .mw-disc-step-acts")?.scrollIntoView({ block: "nearest" });
  };

  const draw = (mine: Open, host: HTMLElement) => {
    const { step } = mine,
      share = step.kind === "share",
      title = share
        ? globalThis.t.text("workbench.discussion.share-main")
        : globalThis.t.text("workbench.discussion.new-topic");
    const form = el("form", "mw-disc-step-form"),
      head = el("div", "mw-disc-step-head"),
      // In a low panel only these scroll: what finishes the step stays below them, and covers none of what is written.
      fields = el("div", "mw-disc-step-fields"),
      status = el("p", "mw-disc-step-status"),
      acts = el("div", "mw-disc-step-acts"),
      cancel = smallButton(globalThis.t.text("common.control.cancel"), back),
      send = smallButton(share ? title : globalThis.t.text("workbench.discussion.create-topic"), undefined, "secondary");
    send.type = "submit";
    head.innerHTML = renderButton({
      variant: "ghost",
      size: "sm",
      icon: "back",
      iconOnly: true,
      label: globalThis.t.text("common.control.back"),
    });
    head.append(el("strong", "", title));
    head.querySelector("button")?.addEventListener("click", back);
    form.append(head, fields);
    const body =
      step.kind === "topic"
        ? topicForm(mine, step.source, fields, send)
        : {
            field: send as HTMLElement,
            paint: () => {},
            submit: () => void run(mine, { kind: "share", reply: step.reply.id }, {}),
          };
    if (step.kind === "share") fields.append(preview(step.reply));
    status.setAttribute("role", "status");
    // How it goes is said where it was pressed.
    acts.append(status, cancel, send);
    form.append(acts);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      body.submit();
    });
    mine.paint = () => {
      body.paint();
      // Still there to hold the focus; pressing it again while it is on its way does nothing.
      send.setAttribute("aria-disabled", String(mine.busy));
      form.setAttribute("aria-busy", String(mine.busy));
      status.classList.toggle("is-error", Boolean(mine.error));
      const going = share
        ? globalThis.t.text("workbench.discussion.sharing")
        : globalThis.t.text("workbench.discussion.topic-creating");
      showError(status, mine.busy ? going : mine.error);
    };
    mine.paint();
    host.replaceChildren(form);
    room.observe(host);
    body.field.focus();
  };

  /** Draws the step where the conversation is now, once; typing in it is never redrawn. */
  const paint = () => {
    if (!open) return;
    // Another conversation, or access that ended, takes the step with it: it shows someone's words.
    if (!state.booted || open.target !== state.target) return clear();
    for (const [index, place] of PLACES.entries()) {
      const container = document.querySelector<HTMLElement>(place),
        host = container?.querySelector<HTMLElement>("[data-discussion-step]"),
        on = (index === 0) === state.dockedRight;
      if (!container || !host) continue;
      container.toggleAttribute("data-stepping", on);
      host.hidden = !on;
      if (!on) host.replaceChildren();
      else if (!host.firstElementChild) {
        // Moved to the other place while it is on its way: the line beside the box follows it from here.
        if (open.busy) return clear();
        draw(open, host);
      }
    }
  };
  const start = (step: Step) => {
    clear();
    actions.leaveNote();
    open = { step, target: state.target, busy: false, sent: "", error: "", paint: () => {} };
    uncover();
    paint();
  };
  for (const place of PLACES)
    document
      .querySelector<HTMLElement>(place + " [data-discussion-step]")
      ?.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || composing(event)) return;
        event.preventDefault();
        event.stopPropagation();
        back();
      });

  return {
    paint,
    open: () => open !== null,
    /** Back to the messages: something else in the discussion was asked for. */
    leave: clear,
    share: (reply: ImMessage) => {
      if (state.projectId === projectId()) start({ kind: "share", reply });
    },
    topic: async (source: ImMessage | null = null) => {
      // Opening may turn to another project; the message pressed belongs to the one it was read in.
      const from = conversationKey(state);
      if (source && state.projectId !== projectId()) return;
      if (!(await actions.ensureReady())) {
        // Why it cannot be read, and the way to try again, stand where the messages are.
        if (!(await askName(state, actions.setError))) uncover();
      } else if (!source || from === conversationKey(state)) start({ kind: "topic", source });
    },
  };
}
export type Steps = ReturnType<typeof createSteps>;
