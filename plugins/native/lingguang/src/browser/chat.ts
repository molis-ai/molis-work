import { MATERIAL_PASTED_FIELD_HEADER } from "@molis-ai/molis-work-contracts/platform/ui";
import { createImeGuard, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import { askDialog, required, textCard, type ConversationPayload, type Failure, type LingguangPage, type Message, type Reading, type Spark } from "./page.js";

const uiText = globalThis.t;

export const HANDOVER_MESSAGE_LIMIT = 6;

const roleName = (role: Message["role"]) => role === "assistant" ? uiText.text("lingguang.page.title") : uiText.text("lingguang.handover.me");

function messageCard(message: Pick<Message, "role" | "body" | "truncated">): HTMLElement {
  const card = textCard(roleName(message.role), message.body, "lingguang-message");
  card.dataset.role = message.role;
  if (message.truncated) {
    const note = document.createElement("p");
    note.className = "lingguang-reply-note";
    note.textContent = uiText.text("common.model.answer-truncated");
    card.append(note);
  }
  return card;
}

function createDraftCard(): { draft: HTMLElement; draftBody: HTMLParagraphElement } {
  const draft = document.createElement("article"), draftHead = document.createElement("strong"), draftBody = document.createElement("p");
  draft.className = "lingguang-message is-draft";
  draft.dataset.lingguangDraft = "";
  draft.setAttribute("aria-busy", "true");
  draftHead.textContent = uiText.text("lingguang.chat.draft-head");
  draft.append(draftHead, draftBody);
  return { draft, draftBody };
}

/*
 * Handing this spark to the Assistant: the spark itself and recent brainstorm messages.
 * Submitting the form sends the request. Attaching just the materials leaves the request in the editor.
 */
function handOverSpark(page: LingguangPage, purpose: string, text: string): void {
  const { host, el, s } = page;
  const open = s.selected;
  if (!open) return;
  const recent = s.shownMessages?.spark === open.id ? s.shownMessages.messages.slice(-HANDOVER_MESSAGE_LIMIT) : [];
  const name = open.title || uiText.text("lingguang.untitled");
  const materials = [{ title: uiText.text("lingguang.handover.material", { title: name }), text: (open.title || "") + (open.body ? "\n" + open.body : "") }];
  if (recent.length) {
    materials.push({
      title: uiText.text("lingguang.handover.recent", { count: recent.length }),
      text: recent.map(message => uiText.text("lingguang.handover.line", { who: roleName(message.role), text: message.body })).join("\n"),
    });
  }
  window.dispatchEvent(new CustomEvent("molis:assistant-message", { detail: {
    message_id: crypto.randomUUID(), purpose, source: { surface: host.pluginId, title: uiText.text("lingguang.page.title") },
    object: { kind: "lingguang_spark", id: open.id, title: name, version: open.updated_at },
    text, materials,
  } }));
  if (s.selected?.id !== open.id) return;
  if (text && text !== el.askInput.value.trim()) return;
  if (text) el.askInput.value = "";
  page.showAsk(false);
}

async function copySparkItems(page: LingguangPage, button: Element, ids: readonly string[]): Promise<void> {
  const open = page.s.selected;
  // The list carries first lines only: the whole text of each picked spark is read (the open one is the editor's).
  const items = await Promise.all(ids.map(async id => open?.id === id ? open
    : (await page.request<{ spark: Spark }>("GET", `${page.api}/${encodeURIComponent(id)}`)).spark));
  if (!items.length) throw new Error(uiText.text("lingguang.error.select-one"));
  const text = items.map(item => item.title + (item.body ? "\n" + item.body : "")).join("\n\n");
  // Pressed in a menu that has closed, the answer is the workbench's toast; on a bar that stays, it is on the button.
  const shown = button.checkVisibility?.() ?? false;
  if (!await window.molisCopy?.(button as HTMLElement, text, { done: uiText.text("lingguang.copy.done"), failed: uiText.text("lingguang.copy.failed") })) page.showNote(uiText.text("lingguang.copy.failed"), true);
  else if (!shown) page.say(uiText.text("lingguang.copy.done"));
}

/** The brainstorm, the hand-over to the Assistant and the copy of what is picked. */
export function installChat(page: LingguangPage): void {
  const { host, el, s, request, api } = page;
  // What was said and what it is about scroll together; the end stays in view while a reply is written, unless the person reads back.
  const talk = () => window.molisFollow?.(el.talk);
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
    const ideas = s.conversation?.spark_ids;
    s.shownMessages = ideas?.length === 1 ? { spark: ideas[0]!, messages: messages ?? [] } : undefined;
    el.messagesEl.replaceChildren(...(messages ?? []).map(messageCard), ...(waiting && waiting.id === s.conversation?.id ? waiting.cards : []));
    talk()?.pin();
  };
  const renderContext = (sparks: readonly Spark[] | undefined) => {
    el.contextEl.replaceChildren(...(sparks || []).map(spark => textCard(spark.title, spark.body || "")));
  };

  const requests = new Map<string, string>();
  page.switchRequest = id => {
    const previous = s.selected?.id;
    if (id === previous) return;
    if (previous && el.askInput.value) requests.set(previous, el.askInput.value);
    else if (previous) requests.delete(previous);
    el.askInput.value = id ? requests.get(id) ?? "" : "";
    page.showAsk(false);
    s.shownMessages = undefined;
  };
  const handingOver = new Set<string>();
  page.handOver = async purpose => {
    const id = s.selected?.id, place = host.placeKey;
    if (!id) return;
    const text = purpose === "delegate" ? el.askInput.value.trim() : "";
    if (purpose === "delegate" && !text) { el.askInput.focus(); return; }
    const key = JSON.stringify([id, purpose, text]);
    if (handingOver.has(key)) return;
    handingOver.add(key);
    try { await page.save(); }
    catch (error) { page.showFailure(error, uiText.text("lingguang.save.failed")); return; }
    finally { handingOver.delete(key); }
    if (page.life.alive && host.placeKey === place && s.selected?.id === id) handOverSpark(page, purpose, text);
  };
  page.copySparks = (button, ids) => copySparkItems(page, button, ids);
  el.askForm.addEventListener("submit", async event => {
    event.preventDefault();
    await page.handOver("delegate");
  });
  const askIme = createImeGuard();
  askIme.bind(el.askInput, page.life.signal);
  el.askForm.addEventListener("keydown", event => {
    if (askIme.isActive(event)) return;
    if (event.key === "Escape") { page.showAsk(false); el.workbench.querySelector<HTMLElement>("[data-lingguang-ask-toggle]")?.focus(); }
    if (event.key === "Enter" && event.target === el.askInput && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      el.askForm.requestSubmit();
    }
  });

  page.refreshConversation = async signal => {
    const conversation = s.conversation, id = conversation?.id;
    if (!id || s.sending) return false;
    const payload = await request<ConversationPayload>("GET", `${api}/conversations/${encodeURIComponent(id)}`, undefined, signal);
    if (signal.aborted || s.conversation !== conversation || s.sending) return false;
    renderContext(el.views.hidden ? payload.sparks : []);
    renderMessages(payload.messages);
    return true;
  };
  page.openBrainstorm = async ids => {
    if (!ids.length) throw new Error(uiText.text("lingguang.error.select-one"));
    const { here, current } = page.beginOpening("brainstorm");
    await page.save();
    if (!current()) return;
    const payload = await request<ConversationPayload>("POST", `${api}/conversations`, { spark_ids: ids });
    if (!here()) return;
    ids.forEach(id => s.fresh.delete(id));
    // The text remained editable during the request and while each save was on its way.
    while (current() && !s.composing && !s.conversation && (s.saveState === "unsaved" || s.saveState === "saving")) {
      if (s.saveState === "saving" && s.writing) await s.writing;
      else await page.save();
    }
    if (!current() || s.composing || s.saveState !== "saved") return;
    if (s.selected && ids.includes(s.selected.id)) host.view.onClosing(null);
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
    s.openSeq += 1;
    s.conversation = null;
    page.showChat(false);
    window.molisFit?.(el.bodyInput);
    el.bodyInput.focus();
  };

  /*
   * What was sent stands in the talk at once, and the reply shows under it as the model writes it, marked as not yet kept; only
   * what the Host checked and saved stays. Stop closes the request, which stops the call: nothing is saved and the words go back to
   * the box, ahead of anything typed meanwhile.
   */
  let controller: AbortController | null = null;
  // The same words sent again to the same conversation are the same request: one key until it is saved, so a reply the Host already
  // saved (its answer lost on the way) is never asked for and saved a second time.
  const attempts = new Map<string, { readonly body: string; readonly key: string }>();
  const stop = required<HTMLElement>(el.chatForm, "[data-lingguang-chat-stop]");
  stop.addEventListener("click", () => controller?.abort());
  el.chatForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!s.conversation || s.sending) return;
    const conversationId = s.conversation.id, body = el.chatInput.value;
    if (!body.trim()) { el.chatInput.focus(); return; }
    s.sending = true;
    const submit = el.chatForm.querySelector<HTMLButtonElement>('[type="submit"]');
    if (submit) submit.hidden = true;
    page.showNote("", false);
    const { draft, draftBody } = createDraftCard();
    let reply = "";
    const asked = messageCard({ role: "user", body });
    waiting = { id: conversationId, cards: [asked, draft] };
    el.messagesEl.append(asked, draft);
    unsent.delete(conversationId);
    showWords();
    talk()?.toLatest();
    controller = new AbortController();
    stop.hidden = false;
    const previous = attempts.get(conversationId);
    const attempt = { body, key: previous?.body === body ? previous.key : crypto.randomUUID() };
    attempts.set(conversationId, attempt);
    try {
      const payload = await molisWorkRequest.stream<ConversationPayload | null>(host.pluginRoute(`${api}/conversations/${encodeURIComponent(conversationId)}/messages`), {
        body: { body }, key: attempt.key, signal: controller.signal, scope: page.life,
        onProgress: progress => {
          if (typeof progress.text_delta !== "string" || !progress.text_delta) return;
          reply += progress.text_delta;
          if (window.molisStreamText) window.molisStreamText(draftBody, reply, { plain: true, reveal: true });
          else draftBody.textContent = reply;
          talk()?.pin();
        },
      });
      if (!payload) throw new Error(uiText.text("lingguang.chat.not-saved"));
      attempts.delete(conversationId);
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
      const current = () => s.conversation?.id === conversationId && attempts.get(conversationId) === attempt && !s.sending;
      if (isAbort(error)) page.showNote(uiText.text("lingguang.chat.stopped"));
      // Whether the reply was saved is not known: reading the conversation again shows it, and the words are in the box either way.
      // Once the person has looked, the next send is a new one. A reply the model left empty is asked for again by the same send.
      else page.showFailure(error, undefined, {
        check_result: () => {
          if (!current()) return;
          void page.refreshConversation(page.life.signal).then(checked => {
            if (!checked || !current()) return;
            attempts.delete(conversationId);
            page.showNote("");
          }, (next: unknown) => { if (current()) page.showFailure(next); });
        },
        retry: () => { if (current() && el.chatInput.value === body) el.chatForm.requestSubmit(); },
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
  el.chatForm.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.target !== el.chatInput || event.shiftKey || event.altKey || ime.isActive(event)) return;
    event.preventDefault();
    el.chatForm.requestSubmit();
  });
}

/** Reading a file or a page into a spark: the progress dialog, the link question and the import. */
export function installMaterial(page: LingguangPage): void {
  const { el, api } = page;
  /** Read a file or a page with its progress shown; closing the dialog stops it. The reading, or null when stopped. */
  page.readMaterial = async (path, payload) => {
    const controller = new AbortController();
    const dialog = el.readingDialog;
    required(dialog, "[data-lingguang-reading-text]").textContent = uiText.text("lingguang.reading.loading");
    const onClose = () => controller.abort();
    dialog.addEventListener("close", onClose);
    dialog.showModal();
    let result: Reading | null = null, failure: Failure | null = null;
    try {
      result = await molisWorkRequest.stream<Reading | null>(page.host.pluginRoute(path), { body: payload, ...(typeof payload.url === "string" ? { headers: { [MATERIAL_PASTED_FIELD_HEADER]: "url" } } : {}), signal: controller.signal, scope: page.life });
      if (!result) throw new Error(uiText.text("lingguang.reading.empty"));
    } catch (error) { failure = error as Failure; }
    finally { dialog.removeEventListener("close", onClose); if (dialog.open) dialog.close(); }
    if (failure) {
      if (isAbort(failure)) { page.say(uiText.text("lingguang.reading.stopped")); return null; }
      throw failure;
    }
    return result;
  };

  page.askLink = () => {
    const dialog = el.linkDialog, input = required<HTMLTextAreaElement>(dialog, "[data-lingguang-link-input]");
    input.value = "";
    return askDialog(dialog, page.life, accepted => {
      const value = input.value.trim();
      return accepted && value ? value : null;
    }, () => input.focus());
  };
  required(el.linkDialog, "[data-lingguang-link-cancel]").addEventListener("click", () => el.linkDialog.close("cancel"));

  /** A reading becomes one spark, its origin and anything it could not read said in it. */
  page.keepReading = async (reading, fallbackTitle, origin, opening) => {
    const issues = reading.partial && reading.issues && reading.issues.length
      ? uiText.text("lingguang.reading.issues", { issues: listArg(reading.issues) }) : "";
    const body = [reading.text, origin, issues].filter(Boolean).join("\n\n");
    if (await page.createSpark(opening, { title: reading.title || fallbackTitle, body }) && reading.partial) page.showNote(uiText.text("lingguang.reading.partial"));
  };

  el.fileInput.addEventListener("change", () => {
    const file = el.fileInput.files && el.fileInput.files[0];
    el.fileInput.value = "";
    if (!file) return;
    void (async () => {
      const opening = page.beginOpening("create");
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let start = 0; start < bytes.length; start += 32768) binary += String.fromCharCode(...bytes.subarray(start, start + 32768));
      const reading = await page.readMaterial(`${api}/material`, { file_name: file.name, data_base64: btoa(binary) });
      if (reading) await page.keepReading(reading, file.name.replace(/\.[^.]+$/, ""), uiText.text("lingguang.reading.origin-file", { name: file.name }), opening);
    })().catch((error: unknown) => page.showFailure(error));
  });
}
