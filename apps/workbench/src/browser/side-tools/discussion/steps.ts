import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ImMessage } from "@molis-ai/molis-work-contracts/services/im";
import type { Drafts } from "./drafts.js";
import type { Sender } from "./outgoing.js";
import { conversationKey, el, errorText, formatTime, type DiscussionState, type Room } from "./room.js";

/** A page of its own inside the discussion: name a topic, or look at a reply before it goes to the main discussion. */
type Step = { kind: "topic"; source: ImMessage | null } | { kind: "share"; reply: ImMessage };
interface Open {
  step: Step;
  /** The conversation it was opened in. Leaving that conversation leaves the step; what was typed is kept. */
  at: string;
  busy: boolean;
  error: string;
  paint(): void;
}
interface StepActions {
  submit: Sender["submit"];
  ensureReady: Room["ensureReady"];
  selectTarget: Room["selectTarget"];
  setError(message: string): void;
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
/** The lists stand over the messages when there is no room beside them; a step or a message opened from them needs that room. */
export function uncover(): void {
  const drawer = document.querySelector<HTMLElement>("[data-discussion-dock-drawer]");
  if (drawer) drawer.hidden = true;
  document.querySelector("[data-discussion-dock-topics-toggle]")?.setAttribute("aria-expanded", "false");
  if (document.querySelector("[data-assistant-panel][data-layout=drawer][data-side=open]"))
    document.querySelector<HTMLElement>("[data-assistant-side-toggle]")?.click();
}

function button(label: string, type: "button" | "submit", variant: "ghost" | "secondary"): HTMLButtonElement {
  const node = el("button", "mw-btn mw-btn--" + variant + " mw-btn--sm", label);
  node.type = type;
  return node;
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
    el("p", "", message.body),
  );
  return box;
}

export function createSteps(state: DiscussionState, drafts: Drafts, actions: StepActions) {
  let open: Open | null = null;

  /** Takes the step off the page. Its words stay in the draft. */
  const clear = () => {
    open = null;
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
    const container = document.querySelector<HTMLElement>(PLACES[state.dockedRight ? 0 : 1]),
      message = left.kind === "share" ? left.reply : left.source,
      row = message && container?.querySelector('[data-message="' + CSS.escape(message.id) + '"]'),
      opener =
        row?.querySelector<HTMLElement>("[data-discussion-act=" + left.kind + "]") ??
        [...document.querySelectorAll<HTMLElement>("[data-discussion-new-topic]")].find((node) => node.checkVisibility());
    if (opener) opener.focus({ preventScroll: true });
    else focusBox(state);
  };

  const topicForm = (mine: Open, source: ImMessage | null, form: HTMLFormElement, send: HTMLButtonElement) => {
    const id = source?.id ?? "",
      draft = drafts.readTopic(id),
      title = field("input", globalThis.t.text("workbench.discussion.topic-title-placeholder"), draft.title),
      first = source ? null : field("textarea", globalThis.t.text("workbench.discussion.topic-first"), draft.text);
    title.input.dataset.discussionTopicTitle = "";
    if (source) form.append(preview(source));
    form.append(title.row);
    if (first) {
      first.input.dataset.discussionTopicBody = "";
      first.input.rows = 4;
      form.append(first.row);
    }
    const now = () => ({ title: title.input.value, text: first?.input.value ?? "" }),
      ready = () => Boolean(now().title.trim() && (source || now().text.trim()));
    form.addEventListener("input", () => {
      const kept = drafts.writeTopic(id, { ...now(), sent: "" });
      mine.error = kept ? "" : globalThis.t.text("workbench.discussion.draft-only-here");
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
        send.disabled = mine.busy || !ready();
      },
      submit: () => {
        const topic = now();
        if (!ready()) return;
        // The same words again after a refusal go under the same receipt; changed ones are a new topic.
        void run(mine, { kind: "topic", topic: { ...topic, source: id } }, drafts.readTopic(id).sent, {
          taken: () => drafts.writeTopic(id, { title: "", text: "", sent: "" }),
          refused: (sent) => drafts.writeTopic(id, { ...topic, sent }),
        });
      },
    };
  };

  /** Asks for it and says here what became of it. Once the person has left, the line beside the box says it instead. */
  const run = async (
    mine: Open,
    ask: Parameters<Sender["submit"]>[0],
    sent: string,
    draft: { taken?(): void; refused?(sent: string): void },
  ) => {
    if (mine.busy) return;
    const id = sent || crypto.randomUUID(),
      here = () => open === mine;
    mine.busy = true;
    mine.error = "";
    mine.paint();
    const out = await actions.submit(ask, id, {
      taken: () => draft.taken?.(),
      refused: (error) => {
        if (!here()) return false;
        draft.refused?.(id);
        mine.error = errorText(error);
        return true;
      },
      landed: (_answer, made) => {
        if (!here() || !made) return false;
        clear();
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
      clear();
      actions.setError(out.message);
      document
        .querySelector<HTMLElement>(PLACES[state.dockedRight ? 0 : 1] + " [data-discussion-notices] button")
        ?.focus();
      return;
    }
    mine.paint();
  };

  const draw = (mine: Open, host: HTMLElement) => {
    const { step } = mine,
      share = step.kind === "share",
      title = share
        ? globalThis.t.text("workbench.discussion.share-main")
        : globalThis.t.text("workbench.discussion.new-topic");
    const form = el("form", "mw-disc-step-form"),
      head = el("div", "mw-disc-step-head"),
      status = el("p", "mw-disc-step-status"),
      acts = el("div", "mw-disc-step-acts"),
      cancel = button(globalThis.t.text("common.control.cancel"), "button", "ghost"),
      send = button(share ? title : globalThis.t.text("workbench.discussion.create-topic"), "submit", "secondary");
    head.innerHTML = renderButton({
      variant: "ghost",
      size: "sm",
      icon: "back",
      iconOnly: true,
      label: globalThis.t.text("common.control.back"),
    });
    head.append(el("strong", "", title));
    head.querySelector("button")?.addEventListener("click", back);
    cancel.addEventListener("click", back);
    form.append(head);
    const body =
      step.kind === "topic"
        ? topicForm(mine, step.source, form, send)
        : {
            field: send as HTMLElement,
            paint: () => {
              send.disabled = mine.busy;
            },
            submit: () => void run(mine, { kind: "share", reply: step.reply.id }, "", {}),
          };
    if (step.kind === "share") form.append(preview(step.reply));
    status.setAttribute("role", "status");
    acts.append(cancel, send);
    form.append(status, acts);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      body.submit();
    });
    mine.paint = () => {
      body.paint();
      form.setAttribute("aria-busy", String(mine.busy));
      status.classList.toggle("is-error", Boolean(mine.error));
      status.textContent = mine.busy
        ? share
          ? globalThis.t.text("workbench.discussion.sharing")
          : globalThis.t.text("workbench.discussion.topic-creating")
        : mine.error;
    };
    mine.paint();
    host.replaceChildren(form);
    body.field.focus();
  };

  /** Draws the step where the conversation is now, once; typing in it is never redrawn. */
  const paint = () => {
    if (!open) return;
    // Another conversation, or access that ended, takes the step with it: it shows someone's words.
    if (!state.booted || open.at !== conversationKey(state)) return clear();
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
    open = { step, at: conversationKey(state), busy: false, error: "", paint: () => {} };
    uncover();
    paint();
  };
  for (const place of PLACES)
    document
      .querySelector<HTMLElement>(place + " [data-discussion-step]")
      ?.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        back();
      });

  return {
    paint,
    share: (reply: ImMessage) => start({ kind: "share", reply }),
    topic: async (source: ImMessage | null = null) => {
      if (await actions.ensureReady()) start({ kind: "topic", source });
    },
  };
}
export type Steps = ReturnType<typeof createSteps>;
