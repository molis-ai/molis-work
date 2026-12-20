import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import { isAbort, required, textCard } from "./dom.js";
import type { ConversationPayload, LingguangPage, Message, Spark } from "./types.js";

const uiText = globalThis.t;

/** The brainstorm, the hand-over to the Assistant and the copy of what is picked. */
export function installChat(page: LingguangPage): void {
  const { host, el, s, request, api } = page;
  const roleName = (message: Pick<Message, "role">) => message.role === "assistant" ? uiText.text("lingguang.page.title") : uiText.text("lingguang.handover.me");
  // What was said and what it is about scroll together; the end stays in view while a reply is written, unless the person reads back.
  const talk = () => window.molisFollow?.(el.talk);
  const cardOf = (message: Pick<Message, "role" | "body">) => {
    const card = textCard(roleName(message), message.body, "lingguang-message");
    card.dataset.role = message.role;
    return card;
  };
  /** The words on their way and the reply being written, shown where they will stand; going to the text and back keeps them. */
  let waiting: { readonly id: string; readonly cards: readonly HTMLElement[] } | null = null;
  /** What is written but not sent, by conversation. */
  const unsent = new Map<string, string>();
  const showWords = () => {
    el.chatInput.value = unsent.get(s.conversation?.id ?? "") ?? "";
    window.molisFit?.(el.chatInput);
  };
  el.chatInput.addEventListener("input", () => { if (s.conversation) unsent.set(s.conversation.id, el.chatInput.value); });
  const renderMessages = (messages: readonly Message[] | undefined) => {
    s.shownMessages = [...(messages || [])];
    el.messagesEl.replaceChildren(...s.shownMessages.map(message => {
      const card = cardOf(message);
      if (message.truncated) {
        const note = document.createElement("p");
        note.className = "lingguang-reply-note";
        note.textContent = uiText.text("common.model.answer-truncated");
        card.append(note);
      }
      return card;
    }), ...(waiting && waiting.id === s.conversation?.id ? waiting.cards : []));
    talk()?.pin();
  };
  const renderContext = (sparks: readonly Spark[] | undefined) => {
    el.contextEl.replaceChildren(...(sparks || []).map((spark) => textCard(spark.title, spark.body || "")));
  };

  /*
   * Handing this spark to the Assistant: the spark itself and only the last few brainstorm lines, named as such —
   * never the whole conversation. Submitting the form is the person's asking; “只带过去” leaves Send to them.
   */
  page.handOver = (purpose, text) => {
    const open = s.selected;
    if (!open) return;
    const recent = s.shownMessages.slice(-6);
    const name = open.title || uiText.text("lingguang.page.title");
    const materials = [{ title: uiText.text("lingguang.handover.material", { title: name }), text: (open.title || "") + (open.body ? "\n" + open.body : "") }];
    if (recent.length) {
      materials.push({
        title: uiText.text("lingguang.handover.recent", { count: recent.length }),
        text: recent.map((message) => uiText.text("lingguang.handover.line", { who: message.role === "assistant" ? uiText.text("lingguang.page.title") : uiText.text("lingguang.handover.me"), text: message.body })).join("\n"),
      });
    }
    window.dispatchEvent(new CustomEvent("molis:assistant-message", { detail: {
      message_id: crypto.randomUUID(), purpose, source: { surface: host.pluginId, title: uiText.text("lingguang.page.title") },
      object: { kind: "lingguang_spark", id: open.id, title: name, version: open.updated_at + ":" + (open.status || "inbox") },
      text, materials,
    } }));
    page.showAsk(false);
    el.askInput.value = "";
  };
  el.askForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = String(el.askInput.value || "").trim();
    if (!text) { el.askInput.focus(); return; }
    try {
      await page.save();
    } catch (error) {
      page.showFailure(error, uiText.text("lingguang.save.failed"));
      return;
    }
    page.handOver("delegate", text);
  });
  el.askForm.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { page.showAsk(false); el.workbench.querySelector<HTMLElement>("[data-lingguang-ask-toggle]")?.focus(); }
  });

  page.refreshConversation = async signal => {
    const id = s.conversation?.id;
    if (!id || s.sending) return;
    const payload = await request<ConversationPayload>("GET", `${api}/conversations/${encodeURIComponent(id)}`, undefined, signal);
    if (signal.aborted || s.conversation?.id !== id || s.sending) return;
    renderContext(el.views.hidden ? payload.sparks : []);
    renderMessages(payload.messages);
  };

  page.openBrainstorm = async (ids) => {
    if (!ids.length) throw new Error(uiText.text("lingguang.error.select-one"));
    await page.save();
    ids.forEach((id) => s.fresh.delete(id));
    const payload = await request<ConversationPayload>("POST", `${api}/conversations`, { spark_ids: ids });
    const own = s.selected && ids.length === 1 && s.selected.id === ids[0] ? s.selected : null;
    s.conversation = payload.conversation;
    el.workbench.setAttribute("data-expanded", "true");
    el.workspace.hidden = false;
    // About the open spark, its text and the talk are two views of one thing; about several, the talk is the page.
    page.showChat(true, !own);
    el.titleEl.textContent = own ? own.title || uiText.text("lingguang.untitled") : uiText.text("lingguang.action.brainstorm");
    renderContext(own ? [] : payload.sparks);
    talk()?.resume();
    renderMessages(payload.messages);
    showWords();
    el.chatInput.focus();
  };

  page.closeBrainstorm = () => {
    if (!s.selected) return;
    s.conversation = null;
    page.showChat(false);
    window.molisFit?.(el.bodyInput);
    el.bodyInput.focus();
  };

  page.copySparks = async (button, ids) => {
    const open = s.selected;
    // The list carries first lines only: the whole text of each picked spark is read (the open one is the editor's).
    const items = await Promise.all(ids.map(async (id) => open?.id === id ? open
      : (await request<{ spark: Spark }>("GET", `${api}/${encodeURIComponent(id)}`)).spark));
    if (!items.length) throw new Error(uiText.text("lingguang.error.select-one"));
    const text = items.map((item) => item.title + (item.body ? "\n" + item.body : "")).join("\n\n");
    // Pressed in a menu that has closed, the answer is the workbench's toast; on a bar that stays, it is on the button.
    const shown = button.checkVisibility?.() ?? false;
    if (!await window.molisCopy?.(button as HTMLElement, text, { done: uiText.text("lingguang.copy.done"), failed: uiText.text("lingguang.copy.failed") })) page.showNote(uiText.text("lingguang.copy.failed"), true);
    else if (!shown) page.say(uiText.text("lingguang.copy.done"));
  };

  /*
   * What was sent stands in the talk at once, and the reply shows under it as the model writes it, marked as not yet kept; only
   * what the Host checked and saved stays. Stop closes the request, which stops the call: nothing is saved and the words go back to
   * the box, ahead of anything typed meanwhile.
   */
  let controller: AbortController | null = null;
  // The same words sent again to the same conversation are the same request: one key until it is saved, so a reply the Host already
  // saved (its answer lost on the way) is never asked for and saved a second time.
  let attempt: { readonly fingerprint: string; readonly key: string } | null = null;
  const stop = required<HTMLElement>(el.chatForm, "[data-lingguang-chat-stop]");
  stop.addEventListener("click", () => controller?.abort());
  el.chatForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!s.conversation || s.sending) return;
    const conversationId = s.conversation.id, body = el.chatInput.value;
    if (!body.trim()) { el.chatInput.focus(); return; }
    s.sending = true;
    const submit = el.chatForm.querySelector<HTMLButtonElement>('[type="submit"]');
    if (submit) submit.hidden = true;
    page.showNote("", false);
    const draft = document.createElement("article"), draftHead = document.createElement("strong"), draftBody = document.createElement("p");
    draft.className = "lingguang-message is-draft";
    draft.dataset.lingguangDraft = "";
    draft.setAttribute("aria-busy", "true");
    draftHead.textContent = uiText.text("lingguang.chat.draft-head");
    draftBody.textContent = "";
    draft.append(draftHead, draftBody);
    const asked = cardOf({ role: "user", body });
    waiting = { id: conversationId, cards: [asked, draft] };
    el.messagesEl.append(asked, draft);
    unsent.delete(conversationId);
    showWords();
    talk()?.toLatest();
    controller = new AbortController();
    stop.hidden = false;
    const fingerprint = JSON.stringify([conversationId, body]);
    if (attempt?.fingerprint !== fingerprint) attempt = { fingerprint, key: crypto.randomUUID() };
    try {
      const payload = await molisWorkRequest.stream<ConversationPayload | null>(host.pluginRoute(`${api}/conversations/${encodeURIComponent(conversationId)}/messages`), {
        body: { body }, key: attempt.key, signal: controller.signal, scope: page.life,
        onProgress: (progress) => { if (typeof progress.text_delta === "string") { draftBody.textContent += progress.text_delta; talk()?.pin(); } },
      });
      if (!payload) throw new Error(uiText.text("lingguang.chat.not-saved"));
      attempt = null;
      waiting = null;
      if (s.conversation?.id !== conversationId) return;
      s.conversation = payload.conversation;
      renderContext(el.views.hidden ? payload.sparks : []);
      renderMessages(payload.messages);
    } catch (error) {
      waiting = null;
      asked.remove();
      draft.remove();
      unsent.set(conversationId, [body, unsent.get(conversationId)].filter(Boolean).join("\n"));
      if (s.conversation?.id !== conversationId) return;
      showWords();
      if (isAbort(error)) page.showNote(uiText.text("lingguang.chat.stopped"));
      // Whether the reply was saved is not known: reading the conversation again shows it, and the words are in the box either way.
      // Once the person has looked, the next send is a new one. A reply the model left empty is asked for again by the same send.
      else page.showFailure(error, undefined, {
        check_result: () => {
          attempt = null;
          void page.refreshConversation(page.life.signal).then(() => page.showNote(""), (next: unknown) => page.showFailure(next));
        },
        retry: () => el.chatForm.requestSubmit(),
      });
    } finally {
      s.sending = false;
      controller = null;
      stop.hidden = true;
      if (submit) submit.hidden = false;
    }
  });
  // Enter sends and Shift+Enter starts a new line; the Enter that ends an input-method composition never sends.
  const ime = createImeGuard();
  ime.bind(el.chatInput, page.life.signal);
  el.chatForm.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.target !== el.chatInput || event.shiftKey || event.altKey || ime.isActive(event)) return;
    event.preventDefault();
    el.chatForm.requestSubmit();
  });
}
