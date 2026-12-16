import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { OutlineDocument } from "../contract.js";
import { DEFAULT_PAGE_SIZE, outlineDocumentKey } from "../pagination.js";
import { pagePath } from "./directory.js";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { Failure, OutlineAttempt, Ppt, PptPage } from "./types.js";

const uiText = globalThis.t;

type OutlinePages = Page<OutlineDocument> & { unavailable_reason: string | null };
interface OutlineReply { presentation: Ppt; slide_count: number }

/** The outline dialog: pasted text or a document turned into slides, locally or through the model. */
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

  // The same outline asked for again (the same deck version, source and words) is the same request: one key until slides come back.
  let asked: { readonly fingerprint: string; readonly key: string } | null = null;
  /** A failure as the platform shows one: its words, its diagnostic ID, and checking when whether slides were added is not known. */
  const showOutlineFailure = (error: unknown, reply?: string) => {
    const errorBox = q<HTMLElement>("[data-ppt-outline-error]");
    if (!errorBox) return;
    errorBox.hidden = false;
    // Checking reads the open deck again (its slides and version), as a manual refresh does; once read, the next ask is a new one.
    molisWorkRequest.show(errorBox, error, uiText.text("ppt.error.request"), { check_result: () => {
      endOutline();
      void page.refresh({ trigger: "manual", signal: page.host.scope.signal })
        .then(() => { asked = null; box?.close(); }, (next: unknown) => showOutlineFailure(next));
    } });
    if (reply !== undefined) {
      const original = document.createElement("span");
      original.className = "ppt-outline-reply";
      original.textContent = reply;
      errorBox.append(original);
      errorBox.scrollIntoView({ block: "nearest" });
    }
  };
  const showOutlineError = (text: string, reply?: string) => {
    const errorBox = q<HTMLElement>("[data-ppt-outline-error]");
    if (!errorBox) return;
    errorBox.hidden = !text;
    errorBox.textContent = text || "";
    if (reply !== undefined) {
      const original = document.createElement("span");
      original.className = "ppt-outline-reply";
      original.textContent = reply;
      errorBox.append(original);
      errorBox.scrollIntoView({ block: "nearest" });
    }
  };

  const markCurrent = (selector: string, current: (button: HTMLElement) => boolean) => {
    box?.querySelectorAll<HTMLElement>(selector).forEach((button) => {
      const on = current(button);
      button.classList.toggle("is-current", on);
      button.setAttribute("aria-checked", String(on));
    });
  };

  let sourceRead = 0;
  const choices = new Map<string, OutlineDocument>();
  let lastChoice = "";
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
      const documents: OutlineDocument[] = [];
      let cursor: string | null = null, reason: string | null;
      do {
        const payload: OutlinePages = await page.request("GET", pagePath(page.api + "/outline-pages", DEFAULT_PAGE_SIZE, cursor), undefined, signal);
        if (signal.aborted || read !== sourceRead || !box.open) return;
        documents.push(...payload.items);
        cursor = payload.next_cursor;
        reason = payload.unavailable_reason;
      } while (cursor !== null);
      if (select) {
        // Retain the exact choice even across an empty list. Never let the browser pick a replacement.
        lastChoice = select.value || lastChoice;
        choices.clear();
        const options = document.createDocumentFragment();
        if (!reason) for (const doc of documents) {
          const option = document.createElement("option");
          const key = outlineDocumentKey(doc);
          option.value = key;
          choices.set(key, doc);
          const title = doc.title || uiText.text("ppt.outline.untitled-doc");
          option.textContent = uiText.text("ppt.outline.document-source", { title, provider: doc.provider_title });
          options.append(option);
        }
        if (lastChoice && !choices.has(lastChoice)) {
          const missing = document.createElement("option");
          missing.value = "";
          missing.disabled = true;
          missing.selected = true;
          missing.textContent = uiText.text("ppt.outline.source-unavailable");
          options.prepend(missing);
        }
        select.replaceChildren(options);
        if (lastChoice && choices.has(lastChoice)) select.value = lastChoice;
        if (reason) delete select.dataset.loaded;
        else select.dataset.loaded = "true";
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
    const selection = s.outlineKind === "page" ? q<HTMLSelectElement>("[data-ppt-outline-page]")?.value : undefined;
    const chosen = selection ? choices.get(selection) : undefined;
    if (s.outlineKind === "page" && !chosen) { showOutlineError(uiText.text("ppt.outline.pick-first")); return; }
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
      const body = { ...(chosen ? { page_id: chosen.id, page_source: chosen.page_source } : { text }), replace, read_version: record.version };
      const fingerprint = JSON.stringify([record.id, attempt.mode, body]);
      if (asked?.fingerprint !== fingerprint) asked = { fingerprint, key: crypto.randomUUID() };
      const payload = await page.request<OutlineReply>("POST", page.api + "/" + encodeURIComponent(record.id) + (attempt.mode === "ai" ? "/outline-ai" : "/outline"),
        body, attempt.controller.signal, asked.key);
      asked = null;
      if (s.outline !== attempt || !box.open || s.selected?.id !== record.id || s.editRev !== attempt.revision) return;
      // The first new slide; a replace that fell back to adding (the deck changed meanwhile) lands after the kept pages too.
      s.slideKey = payload.presentation.slides[Math.max(0, payload.presentation.slides.length - payload.slide_count)]?.id || s.slideKey;
      page.fillEditor(payload.presentation);
      await page.loadList();
      if (s.outline !== attempt || !box.open) return;
      const unchanged = (textarea?.value || "") === attempt.text && s.outlineMode === attempt.mode && s.outlineKind === attempt.source
        && (!chosen || q<HTMLSelectElement>("[data-ppt-outline-page]")?.value === selection);
      if (unchanged) { if (textarea) textarea.value = ""; endOutline(); box.close(); }
      page.showNote(uiText.text("ppt.outline.done", { count: payload.slide_count }), false);
    } catch (error) {
      if (s.outline === attempt && !attempt.controller.signal.aborted) {
        const failure = error as Failure;
        const details = failure?.code === "ppt.invalid" ? failure.body?.details : undefined;
        const truncated = details?.truncated === true;
        const reply = (truncated || details?.json_invalid === true) && typeof details?.text === "string" ? details.text : undefined;
        if (truncated) showOutlineError(uiText.text("common.model.answer-truncated"), reply);
        else showOutlineFailure(error, reply);
      }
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
