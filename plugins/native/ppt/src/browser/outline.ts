import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { DEFAULT_PAGE_SIZE } from "../pagination.js";
import { pagePath } from "./directory.js";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { OutlineAttempt, Ppt, PptPage } from "./types.js";

const uiText = globalThis.t;

type OutlinePages = Page<{ id: string; title: string }> & { unavailable_reason: string | null };
interface OutlineReply { presentation: Ppt; slide_count: number }

/** The outline action takes 20000 characters (actions.ts outlineInput.text.maxLength): a maxlength attribute counts UTF-16 units and
 * stopped a two-unit character at half of it, so the box is cut to whole characters at the same limit and says it in the page's words.
 * Returns the error line to show, or null to leave it as it is. */
const OUTLINE_MAX_CHARS = 20_000;
const capOutlineText = (area: HTMLTextAreaElement, error: HTMLElement | null): string | null => {
  const characters = [...area.value], limit = uiText.text("ppt.outline.too-long");
  if (characters.length <= OUTLINE_MAX_CHARS) return error?.textContent === limit ? "" : null;
  area.value = characters.slice(0, OUTLINE_MAX_CHARS).join("");
  return limit;
};

/** The outline dialog: pasted text or a Pages document turned into slides, locally or through the model. */
export function installOutline(page: PptPage): void {
  const { el, s } = page;
  const box = el.outBox;
  const q = <T extends Element>(selector: string): T | null => box?.querySelector<T>(selector) ?? null;
  // A reason the server gave is a sentence it wrote; the common translator knows it by its Chinese original.
  const noModel = () => (s.aiUnavailableReason || uiText.text("ppt.outline.no-model"));

  const endOutline = () => {
    const attempt = s.outline;
    s.outline = null;
    if (!attempt) return;
    attempt.controller.abort();
    attempt.submit.disabled = false;
    attempt.submit.textContent = attempt.label;
  };

  const showOutlineError = (text: string) => {
    const errorBox = q<HTMLElement>("[data-ppt-outline-error]");
    if (!errorBox) return;
    errorBox.hidden = !text;
    errorBox.textContent = text || "";
  };

  box?.querySelector<HTMLTextAreaElement>("[data-ppt-outline-text]")?.addEventListener("input", (event) => {
    const text = capOutlineText(event.target as HTMLTextAreaElement, q("[data-ppt-outline-error]"));
    if (text !== null) showOutlineError(text);
  });
  const markCurrent = (selector: string, current: (button: HTMLElement) => boolean) => {
    box?.querySelectorAll<HTMLElement>(selector).forEach((button) => {
      const on = current(button);
      button.classList.toggle("is-current", on);
      button.setAttribute("aria-checked", String(on));
    });
  };

  let sourceRead = 0;
  const paintOutlineSource = async (signal = page.host.scope.signal, refresh = false) => {
    const read = ++sourceRead;
    if (!box) return;
    markCurrent("[data-ppt-outline-source]", (button) => button.dataset.pptOutlineSource === s.outlineKind);
    const pageField = q<HTMLElement>("[data-ppt-outline-page-field]");
    const textField = q<HTMLElement>("[data-ppt-outline-text-field]");
    const pageNote = q<HTMLElement>("[data-ppt-outline-page-note]");
    const textarea = q<HTMLTextAreaElement>("[data-ppt-outline-text]");
    const usePage = s.outlineKind === "page";
    if (textField) textField.hidden = usePage;
    if (textarea) textarea.required = !usePage;
    if (pageField) pageField.hidden = !usePage;
    if (!usePage) { if (pageNote) pageNote.hidden = true; return; }
    const select = q<HTMLSelectElement>("[data-ppt-outline-page]");
    if (!refresh && select?.dataset.loaded === "true") return;
    if (pageNote) {
      pageNote.hidden = false;
      pageNote.classList.remove("is-error");
      pageNote.textContent = uiText.text("ppt.outline.loading");
    }
    try {
      const documents: { id: string; title: string }[] = [];
      let cursor: string | null = null, reason: string | null;
      do {
        const payload: OutlinePages = await page.request("GET", pagePath(page.api + "/outline-pages", DEFAULT_PAGE_SIZE, cursor), undefined, signal);
        if (signal.aborted || read !== sourceRead || !box.open) return;
        documents.push(...payload.items);
        cursor = payload.next_cursor;
        reason = payload.unavailable_reason;
      } while (cursor !== null);
      if (select && reason) {
        select.replaceChildren();
        delete select.dataset.loaded;
      } else if (select) {
        const selected = select.value;
        const options = document.createDocumentFragment();
        for (const doc of documents) {
          const option = document.createElement("option");
          option.value = doc.id;
          option.textContent = doc.title || uiText.text("ppt.outline.untitled-doc");
          options.append(option);
        }
        select.replaceChildren(options);
        if (documents.some(doc => doc.id === selected)) select.value = selected;
        select.dataset.loaded = "true";
      }
      if (pageNote) {
        pageNote.hidden = !reason && documents.length > 0;
        pageNote.classList.remove("is-error");
        pageNote.textContent = reason || (documents.length ? "" : uiText.text("ppt.outline.no-docs"));
      }
    } catch (error) {
      if (signal.aborted || read !== sourceRead || !box.open) return;
      if (pageNote) {
        pageNote.hidden = false;
        pageNote.classList.add("is-error");
        pageNote.textContent = messageOf(error) || uiText.text("ppt.outline.docs-failed");
      }
    }
  };

  page.refreshOutlineSource = async signal => {
    if (box?.open && s.outlineKind === "page") await paintOutlineSource(signal, true);
  };

  page.paintOutlineModes = () => {
    if (!box) return;
    const ai = q<HTMLButtonElement>('[data-ppt-outline-mode="ai"]');
    const reason = q<HTMLElement>("[data-ppt-outline-ai-reason]");
    if (ai) { ai.disabled = !s.aiAvailable; ai.title = s.aiAvailable ? "" : noModel(); }
    if (!s.aiAvailable && s.outlineMode === "ai") s.outlineMode = "local";
    markCurrent("[data-ppt-outline-mode]", (button) => button.dataset.pptOutlineMode === s.outlineMode);
    if (reason) { reason.hidden = s.aiAvailable; reason.textContent = s.aiAvailable ? "" : noModel(); }
  };

  page.openOutline = () => {
    const open = s.selected;
    if (!box || !open) return;
    endOutline();
    showOutlineError("");
    const replace = q<HTMLInputElement>("[data-ppt-outline-replace]");
    const first = open.slides[0];
    const blank = open.slides.length === 1 && !first?.title && !first?.bullets.length && !first?.notes;
    const replaceRow = replace?.closest("label");
    if (replace && replaceRow) { replace.checked = false; replaceRow.hidden = blank; }
    page.paintOutlineModes();
    const select = q<HTMLSelectElement>("[data-ppt-outline-page]");
    if (select) delete select.dataset.loaded;
    box.showModal();
    void paintOutlineSource();
    q<HTMLElement>(s.outlineKind === "page" ? "[data-ppt-outline-page]" : "[data-ppt-outline-text]")?.focus();
  };

  const submitOutline = async () => {
    const open = s.selected;
    if (!box || !open || s.outline) return;
    const textarea = q<HTMLTextAreaElement>("[data-ppt-outline-text]");
    const text = (textarea?.value || "").trim();
    const pageId = s.outlineKind === "page" ? (q<HTMLSelectElement>("[data-ppt-outline-page]")?.value || "") : "";
    if (s.outlineKind === "page" && !pageId) { showOutlineError(uiText.text("ppt.outline.pick-first")); return; }
    if (s.outlineKind === "text" && !text) { showOutlineError(uiText.text("ppt.outline.empty-text")); textarea?.focus(); return; }
    const submit = q<HTMLButtonElement>("[data-ppt-outline-submit]");
    if (!submit) return;
    const replace = Boolean(q<HTMLInputElement>("[data-ppt-outline-replace]")?.checked);
    showOutlineError("");
    submit.disabled = true;
    const label = submit.textContent ?? "";
    const attempt: OutlineAttempt = { controller: new AbortController(), submit, label, id: open.id, revision: s.editRev, mode: s.outlineMode, source: s.outlineKind, text: textarea?.value || "" };
    s.outline = attempt;
    submit.textContent = s.outlineMode === "ai" ? uiText.text("ppt.outline.working") : label;
    try {
      await page.save();
      if (s.outline !== attempt || !box.open || s.selected?.id !== attempt.id || s.editRev !== attempt.revision) return;
      const record = page.open();
      const payload = await page.request<OutlineReply>("POST", page.api + "/" + encodeURIComponent(record.id) + (attempt.mode === "ai" ? "/outline-ai" : "/outline"),
        { ...(pageId ? { page_id: pageId } : { text }), replace, read_version: record.version }, attempt.controller.signal);
      if (s.outline !== attempt || !box.open || s.selected?.id !== record.id || s.editRev !== attempt.revision) return;
      // The first new slide; a replace that fell back to adding (the deck changed meanwhile) lands after the kept pages too.
      s.slideKey = payload.presentation.slides[Math.max(0, payload.presentation.slides.length - payload.slide_count)]?.id || s.slideKey;
      page.fillEditor(payload.presentation);
      await page.loadList();
      if (s.outline !== attempt || !box.open) return;
      const unchanged = (textarea?.value || "") === attempt.text && s.outlineMode === attempt.mode && s.outlineKind === attempt.source
        && (!pageId || q<HTMLSelectElement>("[data-ppt-outline-page]")?.value === pageId);
      if (unchanged) { if (textarea) textarea.value = ""; endOutline(); box.close(); }
      page.showNote(uiText.text("ppt.outline.done", { count: payload.slide_count }), false);
    } catch (error) {
      if (s.outline === attempt && !attempt.controller.signal.aborted) showOutlineError(messageOf(error) || uiText.text("ppt.error.request"));
    } finally {
      if (s.outline === attempt) endOutline();
    }
  };

  box?.addEventListener("click", (event) => {
    const target = event.target as Element;
    if (target.closest("[data-ppt-outline-close]")) { endOutline(); box.close(); return; }
    const sourceButton = target.closest<HTMLElement>("[data-ppt-outline-source]");
    if (sourceButton) { s.outlineKind = sourceButton.dataset.pptOutlineSource === "page" ? "page" : "text"; void paintOutlineSource(); return; }
    const mode = target.closest<HTMLButtonElement>("[data-ppt-outline-mode]");
    if (mode && !mode.disabled) { s.outlineMode = mode.dataset.pptOutlineMode === "ai" ? "ai" : "local"; page.paintOutlineModes(); }
  });
  box?.addEventListener("cancel", endOutline);
  box?.addEventListener("close", () => { if (!box.open) endOutline(); });
  el.outlineForm?.addEventListener("submit", (event) => { event.preventDefault(); void submitOutline(); });
}
