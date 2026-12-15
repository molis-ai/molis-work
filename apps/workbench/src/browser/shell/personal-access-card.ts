interface PersonalAccessRequest {
  client_id: string;
  client_title: string;
  conversation_id?: string;
  asked_at: string;
}
/**
 * The card that asks the person, on the page they are on, whether an outside AI tool may use their personal space (S-mcp-personal-binding,
 * batch 110-3; user decisions 2026-12-10). The Host lists the tools waiting in `/api/attention` (`personal_access`); this script shows the
 * oldest one as the design system's alert dialog with three answers: allow (lasting; taken back on the permissions page), this conversation
 * only (only when the tool named its conversation), and don't allow (remembered: the tool is refused without asking again). The answer goes to
 * `POST /api/settings/mcp/personal-access`; the Host drops the request and says so, and every open page closes its card on the next read.
 * A refused answer shows the card's own words in the page's language, never the Host's message.
 * Closing the card without answering leaves the request waiting and does not show it again on this page; the tool keeps being told that the
 * person has not answered. A page inside another page (a frame) shows no card: the page around it does.
 */
export const mountPersonalAccessCard = () => {
  if (globalThis.molisWorkPersonalAccessCard || window.top !== window) return;
  globalThis.molisWorkPersonalAccessCard = true;
  const words = (key: string, values?: Parameters<typeof globalThis.t.text>[1]) => globalThis.t.text(key, values);
  const keyOf = (request: PersonalAccessRequest) => JSON.stringify([request.client_id, request.conversation_id, request.asked_at]);
  const put = <K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, className: string, text?: string) => {
    const value = document.createElement(tag);
    if (className) value.className = className;
    if (text !== undefined) value.textContent = text;
    parent.append(value);
    return value;
  };
  const setAside = new Set<string>();
  let shown: { key: string; dialog: HTMLDialogElement } | null = null;
  const close = () => {
    if (!shown) return;
    const { dialog } = shown;
    shown = null;
    if (dialog.open) dialog.close();
    dialog.remove();
  };
  const show = (request: PersonalAccessRequest) => {
    const dialog = document.createElement("dialog");
    dialog.className = "mw-dialog mw-dialog--alert";
    dialog.dataset.personalAccess = request.client_id;
    const form = put(dialog, "form", "mw-form mw-dialog__shell");
    form.method = "dialog";
    const header = put(form, "header", "mw-form__header");
    const title = put(header, "h2", "", words("workbench.personal-access.title", { client: request.client_title }));
    title.id = "personal-access-" + crypto.randomUUID();
    dialog.setAttribute("aria-labelledby", title.id);
    const body = put(form, "div", "mw-form__body");
    put(body, "p", "", words("workbench.personal-access.body"));
    const status = put(body, "p", "mw-alert mw-alert--danger");
    status.setAttribute("role", "alert");
    status.hidden = true;
    const footer = put(form, "footer", "mw-form__footer");
    const buttons: HTMLButtonElement[] = [];
    const button = (answer: "deny" | "conversation" | "allow", className: string, label: string) => {
      const value = put(footer, "button", className, label);
      value.type = "button";
      value.dataset.answer = answer;
      buttons.push(value);
      return value;
    };
    button("deny", "mw-btn mw-btn--ghost", words("workbench.personal-access.deny"));
    if (request.conversation_id) button("conversation", "mw-btn", words("workbench.personal-access.conversation"));
    button("allow", "mw-btn mw-btn--primary", words("workbench.personal-access.allow"));
    footer.addEventListener("click", async (event) => {
      const target =
        event.target instanceof Element ? (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-answer]") : null;
      if (!target || !event.isTrusted) return;
      for (const item of buttons) item.disabled = true;
      status.hidden = true;
      try {
        await molisWorkRequest("/api/settings/mcp/personal-access", {
          body: {
            client_id: request.client_id,
            answer: target.dataset.answer,
            ...(request.conversation_id ? { conversation_id: request.conversation_id } : {}),
          },
          fallback: words("workbench.personal-access.could-not-save"),
        });
        if (shown?.dialog === dialog) close();
        window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
      } catch {
        status.textContent = words("workbench.personal-access.could-not-save");
        status.hidden = false;
        for (const item of buttons) item.disabled = false;
      } finally {
        document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"));
      }
    });
    // Escape sets the card aside on this page; the request stays waiting for the next page the person opens.
    dialog.addEventListener("cancel", () => {
      setAside.add(keyOf(request));
      close();
    });
    document.body.append(dialog);
    shown = { key: keyOf(request), dialog };
    dialog.showModal();
    // The card comes up on its own while the person may be typing elsewhere: focus rests on the card itself, not on an answer, so a stray
    // Enter or Space answers nothing. "Allow" is lasting; it is pressed on purpose.
    dialog.tabIndex = -1;
    dialog.focus();
  };
  document.addEventListener("molis-work:attention", (event) => {
    const waiting = (event as CustomEvent).detail?.personal_access;
    if (!Array.isArray(waiting)) return;
    for (const key of setAside) if (!waiting.some((request) => keyOf(request) === key)) setAside.delete(key);
    if (shown && !waiting.some((request) => keyOf(request) === shown!.key)) close();
    const next = waiting.find((request) => !setAside.has(keyOf(request)));
    if (!shown && next) show(next);
  });
};
