import { MATERIAL_PASTED_FIELD_HEADER } from "@molis-ai/molis-work-contracts/platform/ui";
import { createImeGuard, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { icon, listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import { askDialog, required, textCard, type ConversationPayload, type Failure, type LingguangPage, type Message, type Reading, type Spark, type SparkDetail } from "./page.js";

const uiText = globalThis.t;

const HANDOVER_MESSAGE_LIMIT = 6;

const roleName = (role: Message["role"]) => role === "assistant" ? uiText.text("lingguang.page.title") : uiText.text("lingguang.handover.me");

function messageCard(message: Pick<Message, "role" | "body" | "truncated">): HTMLElement {
  const card = textCard(roleName(message.role), message.body, "lingguang-message");
  card.dataset.role = message.role;
  if (message.role === "assistant") required(card, "strong").innerHTML = icon("sparkles") + uiText("lingguang.page.title");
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
 * The person confirms what the dialog describes. Attaching alone leaves Send to them.
 */
type Attachment = Pick<Spark, "title" | "body"> & { discussion: SparkDetail["discussion"] };
const discussionOf = ({ conversation, messages }: ConversationPayload) =>
  ({ id: conversation.id, updated_at: conversation.updated_at, count: messages?.length ?? 0 });
const sameDiscussion = (a: Attachment["discussion"], b: Attachment["discussion"]) =>
  (a?.count ?? 0) === (b?.count ?? 0) && (!a?.count || a.id === b?.id && a.updated_at === b.updated_at);

// Sync can replace a turn without changing the count. The version lets us check a cached discussion without reading its history again.
async function readAttachment({ request, api, s }: LingguangPage, id: string) {
  const { discussion, recent } = s;
  if (!discussion?.count || recent) {
    const detail = await request<SparkDetail>("GET", api + "/" + encodeURIComponent(id));
    return { ...detail, recent: sameDiscussion(discussion, detail.discussion) ? recent : undefined };
  }
  const payload = await request<ConversationPayload>("GET", api + "/conversations/" + encodeURIComponent(discussion.id));
  const { conversation, sparks, messages } = payload;
  if (conversation.id !== discussion.id || conversation.spark_ids.length !== 1 || conversation.spark_ids[0] !== id || !messages) return;
  return { spark: sparks?.[0], discussion: discussionOf(payload), recent: messages.slice(-HANDOVER_MESSAGE_LIMIT) };
}

function handOverSpark(page: LingguangPage, purpose: string, text: string, open: Spark): void {
  const { host, el, s } = page, recent = s.recent ?? [];
  const name = open.title || uiText.text("lingguang.untitled");
  const materials = [{ title: uiText.text("lingguang.handover.material", { title: name }), text: (open.title || "") + (open.body ? "\n" + open.body : "") }];
  if (recent.length) {
    materials.push({
      title: uiText.text("lingguang.handover.recent", { count: recent.length }),
      text: recent.map(message => uiText.text("lingguang.handover.line", { who: roleName(message.role), text: message.body })).join("\n"),
    });
  }
  const base = s.editorBase;
  page.showAsk(false);
  window.dispatchEvent(new CustomEvent("molis:assistant-message", { detail: {
    message_id: crypto.randomUUID(), purpose, source: { surface: host.pluginId, title: uiText.text("lingguang.page.title") },
    object: { kind: "lingguang_spark", id: open.id, title: name, version: open.updated_at },
    text, materials,
  } }));
  if (s.editorBase === base && purpose === "delegate" && el.askInput.value.trim() === text) el.askInput.value = "";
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
  const stop = required<HTMLElement>(el.chatForm, "[data-lingguang-chat-stop]");
  const submit = required<HTMLButtonElement>(el.chatForm, '[type="submit"]');
  const sendState = () => {
    const here = !!waiting && waiting.id === s.conversation?.id;
    stop.hidden = !here;
    submit.hidden = here;
    submit.disabled = s.sending || !el.chatInput.value.trim();
  };
  const showWords = () => {
    el.chatInput.value = unsent.get(s.conversation?.id ?? "") ?? "";
    sendState();
    window.molisFit?.(el.chatInput);
  };
  el.chatInput.addEventListener("input", () => { if (s.conversation) unsent.set(s.conversation.id, el.chatInput.value); sendState(); });
  const renderMessages = (payload: ConversationPayload) => {
    const { conversation: { spark_ids }, messages } = payload;
    if (s.selected && spark_ids.length === 1 && spark_ids[0] === s.selected.id) {
      page.showDiscussion(discussionOf(payload));
      s.recent = messages?.slice(-HANDOVER_MESSAGE_LIMIT);
    }
    el.messagesEl.replaceChildren(...(messages ?? []).map(messageCard), ...(waiting && waiting.id === s.conversation?.id ? waiting.cards : []));
    talk()?.pin();
  };
  const renderContext = (sparks: readonly Spark[] | undefined) => {
    el.contextEl.replaceChildren(...(sparks || []).map(spark => textCard(spark.title, spark.body || "")));
  };

  const sendAsk = required<HTMLButtonElement>(el.workbench, "[data-lingguang-ask-send]");
  const bring = required<HTMLButtonElement>(el.workbench, "[data-lingguang-ask-bring]");
  let pending: number | undefined;
  const showActions = () => {
    bring.disabled = pending === s.askTurn;
    sendAsk.disabled = bring.disabled || !el.askInput.value.trim();
  };
  let shown: Attachment | undefined;
  const showAttachment = (changed: boolean, spark?: Spark) => {
    const count = Math.min(s.discussion?.count ?? 0, HANDOVER_MESSAGE_LIMIT);
    const title = spark?.title ?? el.titleInput.value.trim(), body = spark?.body ?? el.bodyInput.value;
    shown = { title, body, discussion: s.discussion };
    required(el.askForm, "[data-lingguang-ask-title]").textContent = title || uiText.text("lingguang.untitled");
    const scope = count ? uiText.text("lingguang.assistant.recent", { count }) : uiText.text("lingguang.assistant.note");
    required(el.askForm, "[data-lingguang-ask-note]").textContent = changed ? uiText.text("lingguang.assistant.changed", { scope }) : scope;
  };
  page.showAsk = open => {
    ++s.askTurn;
    el.askForm.hidden = !open;
    el.workbench.querySelector<HTMLElement>("[data-lingguang-ask-toggle]")?.setAttribute("aria-expanded", String(open));
    if (open) {
      showAttachment(false, s.saveState === "saved" ? s.editorBase?.record : undefined);
      showActions();
      el.askDialog.showModal();
    } else { shown = undefined; if (el.askDialog.open) el.askDialog.close(); }
  };
  el.askInput.addEventListener("input", showActions);
  el.askDialog.addEventListener("cancel", () => page.showAsk(false));
  page.handOver = async (purpose, text) => {
    const turn = s.askTurn, place = host.placeKey, id = s.editorBase?.record.id;
    if (pending === turn || !shown || !id) return;
    const current = () => page.life.alive && host.placeKey === place && s.askTurn === turn && s.editorBase?.record.id === id && !s.wantedId && s.saveState === "saved" && !s.composing;
    pending = turn;
    showActions();
    try {
      await page.save();
      if (!current()) return;
      const { discussion, editorBase } = s;
      const read = await readAttachment(page, id);
      if (!current()) return;
      if (s.editorBase !== editorBase || !sameDiscussion(s.discussion, discussion)) {
        showAttachment(true, s.editorBase?.record);
        return;
      }
      const spark = read?.spark;
      if (!spark || spark.id !== id || spark.status !== "inbox") throw new Error(uiText.text("lingguang.error.gone"));
      if (!sameDiscussion(discussion, read.discussion)) page.showDiscussion(read.discussion);
      s.recent = read.recent;
      if (shown.title !== spark.title || shown.body !== spark.body || !sameDiscussion(shown.discussion, read.discussion)
        || (read.discussion?.count && !read.recent)) {
        showAttachment(true, spark);
        return;
      }
      handOverSpark(page, purpose, text, spark);
    } catch (error) {
      if (s.askTurn !== turn) return;
      page.showAsk(false);
      page.showFailure(error, s.saveState === "failed" ? uiText.text("lingguang.save.failed") : undefined);
    } finally {
      if (pending === turn) pending = undefined;
      showActions();
    }
  };
  page.copySparks = (button, ids) => copySparkItems(page, button, ids);
  el.askForm.addEventListener("submit", async event => {
    event.preventDefault();
    const text = String(el.askInput.value || "").trim();
    if (!text) { el.askInput.focus(); return; }
    await page.handOver("delegate", text);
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

  // Only a newer result on screen supersedes a check. Starting a refresh that fails does not.
  let started = 0, shownRead = 0;
  const refreshConversation = async (signal: AbortSignal, checkReply?: () => void) => {
    const conversation = s.conversation;
    if (!conversation || s.sending) return false;
    const read = ++started, notice = el.note.firstChild;
    const current = () => !signal.aborted && read > shownRead && s.conversation === conversation;
    let payload: ConversationPayload;
    try {
      payload = await request<ConversationPayload>("GET", `${api}/conversations/${encodeURIComponent(conversation.id)}`, undefined, signal);
    } catch (error) {
      if (!checkReply) throw error;
      if (current() && el.note.firstChild === notice) page.showFailure(error, undefined, { retry: checkReply });
      return false;
    }
    if (!current()) return false;
    renderContext(el.views.hidden ? payload.sparks : []);
    renderMessages(payload);
    shownRead = read;
    if (checkReply) {
      attempts.delete(conversation.id);
      if (el.note.firstChild === notice) page.showNote("");
    }
    return true;
  };
  page.refreshConversation = refreshConversation;
  page.openBrainstorm = async ids => {
    if (!ids.length) throw new Error(uiText.text("lingguang.error.select-one"));
    const own = ids.length === 1 && ids[0] === s.selected?.id;
    if (!own) {
      if (s.selected) {
        if (s.conversation) s.conversation = null;
        if (!await page.leaveEditing()) return;
        if (!page.life.alive || s.wantedId || !ids.every(id => s.picks.has(id))) return;
        const left = s.selected?.id, keptPicks = [...s.picks];
        page.closeWorkspace();
        for (const id of keptPicks) s.picks.add(id);
        page.paintPicks();
        if (left && !ids.includes(left)) void page.dropBlank(left);
      } else if (s.conversation) {
        s.conversation = null;
      }
    } else if (s.conversation && (el.workspace.hidden || el.workbench.getAttribute("data-expanded") === "false")) {
      s.conversation = null;
    }
    const opening = page.beginOpening("brainstorm");
    const current = () => opening.current() && !s.conversation && (own || ids.every(id => s.picks.has(id)));
    if (own) await page.save();
    if (!current() || s.composing) return;
    const payload = await request<ConversationPayload>("POST", `${api}/conversations`, { spark_ids: ids });
    if (!opening.here()) return;
    page.keepForDiscussion(ids);
    // The editor stays live during the request and each write. Include anything typed in the meantime.
    while (own && current() && !s.composing && (s.saveState === "unsaved" || s.saveState === "saving")) {
      if (s.saveState === "saving" && s.writing) await s.writing;
      else await page.save();
    }
    if (!current() || s.composing || s.saveState !== "saved") return;
    page.rememberReading();
    s.conversation = payload.conversation;
    el.workbench.setAttribute("data-expanded", "true");
    el.workspace.hidden = false;
    // About the open spark, its text and the talk are two views of one thing; about several, the talk is the page.
    page.showChat(true, !own);
    el.titleEl.textContent = own ? s.selected?.title || uiText.text("lingguang.untitled") : uiText.text("lingguang.action.brainstorm");
    renderContext(own ? [] : payload.sparks);
    talk()?.resume();
    renderMessages(payload);
    showWords();
    el.chatInput.focus({ preventScroll: true });
  };
  page.closeBrainstorm = () => {
    if (!s.selected) return;
    s.openSeq += 1;
    if (!s.conversation) return;
    s.conversation = null;
    page.showChat(false);
    page.restoreReading();
    el.bodyInput.focus({ preventScroll: true });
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
  stop.addEventListener("click", () => controller?.abort());
  el.chatForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!s.conversation || s.sending) return;
    const conversationId = s.conversation.id, body = el.chatInput.value;
    if (!body.trim()) { el.chatInput.focus(); return; }
    shownRead = started; // No read from before this send owns its cards or its failure notice.
    s.sending = true;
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
    const previous = attempts.get(conversationId);
    const attempt = { body, key: previous?.body === body ? previous.key : crypto.randomUUID() };
    attempts.set(conversationId, attempt);
    const settleDraft = () => {
      if (reply && window.molisStreamText) window.molisStreamText(draftBody, reply, { plain: true, reveal: false });
    };
    try {
      const payload = await molisWorkRequest.stream<ConversationPayload | null>(host.pluginRoute(`${api}/conversations/${encodeURIComponent(conversationId)}/messages`), {
        body: { body }, key: attempt.key, signal: controller.signal, scope: page.life,
        onProgress: progress => {
          if (typeof progress.text_delta !== "string" || !progress.text_delta) return;
          reply += progress.text_delta;
          if (window.molisStreamText) window.molisStreamText(draftBody, reply, { plain: true, reveal: true });
          else draftBody.textContent = reply;
          if (s.conversation?.id === conversationId) talk()?.pin();
        },
      });
      settleDraft();
      if (!payload) throw new Error(uiText.text("lingguang.chat.not-saved"));
      attempts.delete(conversationId);
      waiting = null;
      if (s.conversation?.id !== conversationId) {
        if (s.discussion?.id === conversationId) page.showDiscussion(discussionOf(payload));
        return;
      }
      s.conversation = payload.conversation;
      renderContext(el.views.hidden ? payload.sparks : []);
      renderMessages(payload);
    } catch (error) {
      settleDraft();
      waiting = null;
      asked.remove();
      draft.remove();
      unsent.set(conversationId, [body, unsent.get(conversationId)].filter(Boolean).join("\n"));
      if (s.conversation?.id !== conversationId) return;
      showWords();
      const current = () => s.conversation?.id === conversationId && attempts.get(conversationId) === attempt && !s.sending;
      const checkReply = () => { if (current()) void refreshConversation(page.life.signal, checkReply); };
      if (isAbort(error)) page.showNote(uiText.text("lingguang.chat.stopped"));
      // Whether the reply was saved is not known: reading the conversation again shows it, and the words are in the box either way.
      // Once the person has looked, the next send is a new one. A reply the model left empty is asked for again by the same send.
      else page.showFailure(error, undefined, {
        check_result: checkReply,
        retry: () => { if (current() && el.chatInput.value === body) el.chatForm.requestSubmit(); },
      });
    } finally {
      s.sending = false;
      controller = null;
      sendState();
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
