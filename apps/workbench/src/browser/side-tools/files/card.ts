import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { KnowledgeCardFields, KnowledgeCardRecord } from "@molis-ai/molis-work-contracts/services/knowledge";
import { keywordFields } from "../../knowledge/keyword-fields.js";
import type { CardStatus, Selection } from "./types.js";

type CardForm = HTMLFormElement & {
  readKeywords(): string[];
  elements: { title: HTMLInputElement; brief: HTMLTextAreaElement };
};
interface CardHost {
  current(): Selection | null;
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body: unknown): Promise<T>;
  stateText(status?: CardStatus): string;
  stateOf(kind: string, id: string): CardStatus | undefined;
  paint(): void;
}

/** Keep the current form mounted across save failures and edits made while the save is in flight. */
export function bindCard(cardBox: HTMLElement & { cardRecord?: KnowledgeCardRecord }, host: CardHost) {
  const { current, get, post, stateText, stateOf, paint } = host;
  const showCardError = (container: HTMLElement, error: unknown) => {
    if (!container) return;
    let status = container.querySelector?.<HTMLElement>("[data-side-card-error]");
    if (!status && typeof document.createElement === "function") {
      status = document.createElement("p");
      status.className = "side-files-card-error";
      status.setAttribute("data-side-card-error", "");
      status.setAttribute("role", "alert");
      const actions = container.querySelector?.(".side-files-card-actions");
      if (actions?.parentNode === container && typeof container.insertBefore === "function") container.insertBefore(status, actions);
      else container.append?.(status);
    }
    if (status) {
      status.hidden = false;
      molisWorkRequest.show(status, error);
    }
  };
  // The piece's card above its preview: how far it is organized, its brief and keywords, and what the person can do with it.
  const showCard = async (kind: string, id: string, request: Selection) => {
    cardBox.hidden = true;
    cardBox.replaceChildren();
    let card = null;
    try {
      card = (
        await get<{ card: KnowledgeCardRecord | null }>(
          "/api/knowledge/card?kind=" + encodeURIComponent(kind) + "&id=" + encodeURIComponent(id),
        )
      ).card;
    } catch (error) {
      if (current() !== request) return;
      cardBox.innerHTML = '<p class="side-files-card-error" data-side-card-error role="alert"></p>';
      cardBox.hidden = false;
      const status = cardBox.querySelector<HTMLElement>("[data-side-card-error]");
      if (status) molisWorkRequest.show(status, error);
      return;
    }
    if (!card || current() !== request) return;
    paintCard(card, false);
  };
  const paintCard = (card: KnowledgeCardRecord, editing: boolean) => {
    const state =
      stateText({ state: card.state, excluded: card.excluded, changed: !!card.suggestion }) ||
      (card.state === "listed"
        ? globalThis.t.text("workbench.side-panel-files.title-only")
        : globalThis.t.text("workbench.side-panel-files.organized"));
    const words = globalThis.format.list.text(card.keywords || []);
    cardBox.innerHTML = editing
      ? '<form class="side-files-card-form" data-side-card-form><label>' +
        esc(globalThis.t.text("workbench.side-panel-files.title")) +
        '<input class="mw-input" name="title" value="' +
        esc(card.title) +
        '" required></label><label>' +
        esc(globalThis.t.text("workbench.side-panel-files.brief")) +
        '<textarea class="mw-textarea" name="brief" rows="3">' +
        esc(card.brief) +
        "</textarea></label><div>" +
        esc(globalThis.t.text("workbench.side-panel-files.keyword")) +
        '<div data-keyword-fields></div></div><p class="side-files-card-error" data-side-card-error role="alert" hidden></p><div class="side-files-card-actions"><button class="mw-btn mw-btn--primary mw-btn--sm" type="submit">' +
        esc(globalThis.t.text("workbench.side-panel-files.save-card")) +
        '</button><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-side-card="cancel">' +
        esc(globalThis.t.text("common.control.cancel")) +
        "</button></div></form>"
      : '<p class="side-files-card-head"><span class="mw-badge mw-badge--neutral">' +
        esc(state) +
        "</span>" +
        (card.state === "failed" && card.error ? '<span class="side-files-card-error">' + esc(card.error) + "</span>" : "") +
        '</p><p class="side-files-card-error" data-side-card-error role="alert" hidden></p>' +
        (card.brief ? '<p class="side-files-card-brief">' + esc(card.brief) + "</p>" : "") +
        (words ? '<p class="side-files-card-words">' + esc(words) + "</p>" : "") +
        '<div class="side-files-card-actions"><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-side-card="edit">' +
        esc(globalThis.t.text("workbench.side-panel-files.edit-card")) +
        '</button><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-side-card="organize">' +
        esc(globalThis.t.text("workbench.side-panel-files.organize-again")) +
        '</button><label class="side-files-card-keep"><input type="checkbox" data-side-card="exclude"' +
        (card.excluded ? " checked" : "") +
        "> " +
        esc(globalThis.t.text("workbench.side-panel-files.kept-agents")) +
        "</label></div>";
    if (editing) {
      const form = cardBox.querySelector<CardForm>("[data-side-card-form]")!;
      form.readKeywords = keywordFields(
        () => {
          const input = document.createElement("textarea");
          form.querySelector("[data-keyword-fields]")!.append(input);
          return input;
        },
        globalThis.t.text("workbench.side-panel-files.keyword"),
        card.keywords || [],
      );
    }
    cardBox.hidden = false;
    cardBox.dataset.kind = card.subject.kind;
    cardBox.dataset.id = card.subject.id;
    cardBox.cardRecord = card;
  };
  const cardAction = async (action: string | undefined, control: HTMLInputElement) => {
    const card = cardBox.cardRecord;
    if (!card) return;
    let updated: KnowledgeCardRecord | null = null;
    const status = cardBox.querySelector?.<HTMLElement>("[data-side-card-error]");
    if (status) {
      status.hidden = true;
      status.replaceChildren?.();
    }
    try {
      if (action === "edit") {
        paintCard(card, true);
        cardBox.querySelector("input")?.focus();
        return;
      }
      if (action === "cancel") {
        paintCard(card, false);
        return;
      }
      if (action === "organize") {
        await post("/api/knowledge/organize", { subjects: [card.subject] });
        updated = { ...card, state: "pending", error: null };
      }
      if (action === "exclude") {
        updated = await post<KnowledgeCardRecord>("/api/knowledge/exclude", { subject: card.subject, excluded: control.checked });
      }
      if (updated && cardBox.cardRecord === card) paintCard(updated, false);
    } catch (error) {
      if (cardBox.cardRecord === card) {
        if (control && action === "exclude") control.checked = !control.checked;
        showCardError(cardBox, error);
      }
      return;
    }
    const held = stateOf(card.subject.kind, card.subject.id);
    if (held && updated) {
      Object.assign(held, { state: updated.state, excluded: updated.excluded, changed: !!updated.suggestion });
      paint();
    }
  };
  cardBox.addEventListener("click", (event) => {
    const control = (event.target as Element | null)?.closest?.<HTMLInputElement>("[data-side-card]");
    if (control && control.type !== "checkbox") void cardAction(control.dataset.sideCard, control);
  });
  cardBox.addEventListener("change", (event) => {
    const control = (event.target as Element | null)?.closest?.<HTMLInputElement>('[data-side-card="exclude"]');
    if (control) void cardAction("exclude", control);
  });
  cardBox.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.target as CardForm,
      card = cardBox.cardRecord;
    if (!card) return;
    const status = form.querySelector?.<HTMLElement>("[data-side-card-error]");
    if (status) {
      status.hidden = true;
      status.replaceChildren?.();
    }
    const snapshot = () => ({
      title: form.elements.title.value.trim(),
      brief: form.elements.brief.value.trim(),
      keywords: form.readKeywords(),
    });
    const sent = snapshot(),
      change: Partial<KnowledgeCardFields> = {};
    if (sent.title !== card.title) change.title = sent.title;
    if (sent.brief !== card.brief) change.brief = sent.brief;
    if (JSON.stringify(sent.keywords) !== JSON.stringify(card.keywords)) change.keywords = sent.keywords;
    if (!Object.keys(change).length) {
      paintCard(card, false);
      return;
    }
    const save = form.querySelector<HTMLButtonElement>("[type=submit]")!;
    if (save.disabled) return;
    save.disabled = true;
    try {
      const next = await post<KnowledgeCardRecord>("/api/knowledge/edit", { subject: card.subject, ...change });
      if (cardBox.cardRecord === card && form.isConnected) {
        if (JSON.stringify(snapshot()) === JSON.stringify(sent)) paintCard(next, false);
        else cardBox.cardRecord = next;
      }
    } catch (error) {
      if (cardBox.cardRecord === card && form.isConnected) showCardError(form, error);
    } finally {
      save.disabled = false;
    }
  });
  return showCard;
}
