import { composerKey, createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ImMessage } from "@molis-ai/molis-work-contracts/services/im";
import type { Room } from "./room.js";
import { conversationKey, el, imApi, showError, type DiscussionState } from "./room-state.js";
import { toastFailure } from "../../browser-utils.js";
import { focusBox, pane } from "./steps.js";

/** The person's own messages after they were sent: their words can be changed where they stand, and one taken back can come again. */
export function createOwn(state: DiscussionState, room: () => Pick<Room, "reread">, paint: () => void) {
  const { t } = globalThis;
  let open: { id: string; form: HTMLFormElement; close(): void } | null = null;
  const ask = async (roomId: string, id: string, change: "edit" | "delete" | "restore", body = {}) =>
    (
      await imApi<{ message: ImMessage }>("/rooms/" + encodeURIComponent(roomId) + "/messages/" + encodeURIComponent(id) + "/" + change, {
        ...body,
        client_id: crypto.randomUUID(),
      })
    ).message;
  const rowOf = (id: string) => pane()?.querySelector<HTMLElement>('[data-discussion-messages] > [data-message="' + CSS.escape(id) + '"]');
  /** Whatever quotes it, rests on it or lists it says so too. */
  const settled = () => {
    paint();
    void room().reread();
  };

  const edit = (msg: ImMessage) => {
    open?.close();
    const roomId = state.room?.id;
    const row = rowOf(msg.id),
      words = row?.querySelector<HTMLElement>(":scope > .mw-disc-msg-body");
    if (!roomId || !row || !words) return;
    const from = conversationKey(state),
      form = el("form", "mw-disc-edit"),
      field = el("textarea", "mw-textarea"),
      status = el("p", "mw-disc-step-status is-error"),
      acts = el("div", "mw-disc-step-acts"),
      ime = createImeGuard();
    let busy = false;
    field.value = msg.body;
    field.rows = 1;
    field.setAttribute("aria-label", t.text("workbench.discussion.edit"));
    status.setAttribute("role", "status");
    acts.innerHTML =
      renderButton({ variant: "ghost", size: "sm", label: t.text("common.control.cancel"), attrs: { "data-edit-cancel": "" } }) +
      renderButton({ variant: "secondary", size: "sm", label: t.text("common.control.save"), type: "submit" });
    form.append(field, status, acts);
    const mine = {
      id: msg.id,
      form,
      close: () => {
        if (open !== mine) return;
        open = null;
        if (form.isConnected) form.replaceWith(words);
      },
    };
    const leave = () => {
      mine.close();
      row.querySelector<HTMLElement>("[data-discussion-act=more]")?.focus({ preventScroll: true });
    };
    ime.bind(field);
    form.addEventListener("keydown", (event) => {
      if (ime.isActive(event)) {
        if (event.key === "Enter" && !event.shiftKey) event.preventDefault();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        leave();
      } else if (event.target === field && composerKey(event) === "send") {
        event.preventDefault();
        form.requestSubmit();
      }
    });
    acts.querySelector("[data-edit-cancel]")!.addEventListener("click", leave);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const text = field.value.trim();
      if (busy) return;
      if (text === msg.body) return leave();
      busy = field.readOnly = true;
      form.setAttribute("aria-busy", "true");
      status.textContent = "";
      try {
        const changed = await ask(roomId, msg.id, "edit", { body: text });
        if (from !== conversationKey(state)) return;
        state.messages = state.messages.map((one) => (one.id === changed.id ? changed : one));
        leave();
        settled();
      } catch (error) {
        showError(status, { cause: error });
      } finally {
        busy = field.readOnly = false;
        form.removeAttribute("aria-busy");
      }
    });
    open = mine;
    words.replaceWith(form);
    window.molisFit?.(field);
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  };

  const bringBack = async (msg: ImMessage, from: string, roomId: string) => {
    try {
      const back = await ask(roomId, msg.id, "restore");
      if (from !== conversationKey(state)) return;
      const at = state.messages.findIndex(({ sequence }) => sequence > back.sequence);
      state.messages = at < 0 ? [...state.messages, back] : [...state.messages.slice(0, at), back, ...state.messages.slice(at)];
      settled();
    } catch (error) {
      toastFailure(error, globalThis.t.text("workbench.discussion.request-failed"));
    }
  };
  const remove = async (msg: ImMessage) => {
    const roomId = state.room?.id;
    if (!roomId) return;
    const from = conversationKey(state);
    try {
      await ask(roomId, msg.id, "delete");
    } catch (error) {
      toastFailure(error, globalThis.t.text("workbench.discussion.request-failed"));
      return;
    }
    window.molisToast?.(t.text("workbench.discussion.deleted"), { duration: "long", undo: () => void bringBack(msg, from, roomId) });
    if (from !== conversationKey(state)) return;
    if (open?.id === msg.id) open.close();
    state.messages = state.messages.filter(({ id }) => id !== msg.id);
    if (state.quote?.id === msg.id) state.quote = { id: msg.id, sequence: msg.sequence, state: "gone" };
    settled();
    focusBox();
  };
  const close = () => open?.close();
  const editing = (id: string) => {
    if (!open) return false;
    if (!open.form.isConnected) {
      open = null;
      return false;
    }
    return open.id === id;
  };
  return { edit, remove, close, editing };
}
export type Own = ReturnType<typeof createOwn>;
