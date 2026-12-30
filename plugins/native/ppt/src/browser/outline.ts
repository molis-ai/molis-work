import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { UiFailureSteps } from "@molis-ai/molis-work-contracts/platform/ui";
import { codeOf, collectPages, isAbort, statusOf, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { sameDeckContent } from "./editor.js";
import type { OutlineDocument } from "../contract.js";
import { DEFAULT_PAGE_SIZE, outlineDocumentKey } from "../outline-helpers.js";
import { deckUrl, pagePath, saveSteps, type Failure, type OutlineAttempt, type Ppt, type PptPage } from "./page.js";

const uiText = globalThis.t;

type OutlinePages = Page<OutlineDocument> & { unavailable_reason: string | null };
interface OutlineReply { presentation: Ppt; slide_count: number }

interface OutlineContext {
  readonly page: PptPage;
  readonly box: HTMLDialogElement;
  readonly q: <T extends Element>(selector: string) => T | null;
  readonly choices: Map<string, OutlineDocument>;
  session: number;
  reviewed: Ppt | null;
  sourceRead: number;
  lastChoice: string;
  readonly pending: Map<string, { key: string; version: number }>;
}

const endOutline = (page: PptPage): void => {
  const attempt = page.s.outline;
  page.s.outline = null;
  if (!attempt) return;
  attempt.controller.abort();
  attempt.submit.disabled = false;
  attempt.submit.textContent = attempt.label;
};

const showOutlineError = (ctx: OutlineContext, text: string): void => {
  const errorBox = ctx.q<HTMLElement>("[data-ppt-outline-error]");
  if (!errorBox) return;
  errorBox.hidden = !text;
  errorBox.textContent = text;
};

/** A failure as the platform shows one: its words, its diagnostic ID, and checking when whether slides were added is not known. */
const showOutlineFailure = (ctx: OutlineContext, error: unknown, steps?: UiFailureSteps): void => {
  if (isAbort(error)) return;
  const errorBox = ctx.q<HTMLElement>("[data-ppt-outline-error]");
  if (!errorBox) return;
  errorBox.hidden = false;
  molisWorkRequest.show(errorBox, error, uiText.text("ppt.error.request"), steps);
  const failure = error as Failure;
  const details = failure?.code === "ppt.invalid" ? failure.body?.details : undefined;
  if ((details?.truncated === true || details?.json_invalid === true) && typeof details.text === "string") {
    const original = document.createElement("span");
    original.className = "ppt-outline-reply";
    original.textContent = details.text;
    errorBox.append(original);
    errorBox.scrollIntoView({ block: "nearest" });
  }
};

const markCurrent = (box: HTMLDialogElement | null, selector: string, current: (button: HTMLElement) => boolean): void => {
  box?.querySelectorAll<HTMLElement>(selector).forEach((button) => {
    const on = current(button);
    button.classList.toggle("is-current", on);
    button.setAttribute("aria-checked", String(on));
  });
};

async function paintOutlineSource(ctx: OutlineContext, signal = ctx.page.host.scope.signal, refresh = false): Promise<void> {
  const { page, box, q, choices } = ctx;
  const read = ++ctx.sourceRead;
  markCurrent(box, "[data-ppt-outline-source]", (button) => button.dataset.pptOutlineSource === page.s.outlineKind);
  const pageField = q<HTMLElement>("[data-ppt-outline-page-field]");
  const textField = q<HTMLElement>("[data-ppt-outline-text-field]");
  const pageNote = q<HTMLElement>("[data-ppt-outline-page-note]");
  const textarea = q<HTMLTextAreaElement>("[data-ppt-outline-text]");
  const usePage = page.s.outlineKind === "page";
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
    let reason: string | null = null, stale = false;
    const documents = await collectPages<OutlineDocument, OutlinePages>(
      cursor => page.request("GET", pagePath(page.api + "/outline-pages", DEFAULT_PAGE_SIZE, cursor), undefined, signal),
      {
        signal,
        onPage: payload => {
          if (read !== ctx.sourceRead || !box.open) { stale = true; return false; }
          reason = payload.unavailable_reason;
        },
      },
    );
    if (stale || signal.aborted || read !== ctx.sourceRead || !box.open) return;
    if (select) {
      // Retain the exact choice even across an empty list. Never let the browser pick a replacement.
      ctx.lastChoice = select.value || ctx.lastChoice;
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
      if (ctx.lastChoice && !choices.has(ctx.lastChoice)) {
        const missing = document.createElement("option");
        missing.value = "";
        missing.disabled = true;
        missing.selected = true;
        missing.textContent = uiText.text("ppt.outline.source-unavailable");
        options.prepend(missing);
      }
      select.replaceChildren(options);
      if (ctx.lastChoice && choices.has(ctx.lastChoice)) select.value = ctx.lastChoice;
      if (reason) delete select.dataset.loaded;
      else select.dataset.loaded = "true";
    }
    if (pageNote) {
      pageNote.hidden = !reason && documents.length > 0;
      pageNote.classList.remove("is-error");
      pageNote.textContent = reason || (documents.length ? "" : uiText.text("ppt.outline.no-docs"));
    }
  } catch (error) {
    if (signal.aborted || read !== ctx.sourceRead || !box.open || isAbort(error)) return;
    // Keep the choice on screen, but a retry must read past the last successful list.
    if (select) delete select.dataset.loaded;
    if (pageNote) {
      pageNote.hidden = false;
      pageNote.classList.add("is-error");
      molisWorkRequest.show(pageNote, error, uiText.text("ppt.outline.docs-failed"), { retry: () => void paintOutlineSource(ctx) });
    }
  }
}

async function submitOutline(ctx: OutlineContext): Promise<void> {
  const { page, box, q, choices } = ctx;
  const { s } = page;
  const open = s.selected;
  const reviewed = ctx.reviewed;
  if (!open || !reviewed || s.outline) return;
  const textarea = q<HTMLTextAreaElement>("[data-ppt-outline-text]");
  const text = (textarea?.value || "").trim();
  const selection = s.outlineKind === "page" ? q<HTMLSelectElement>("[data-ppt-outline-page]")?.value : undefined;
  const chosen = selection ? choices.get(selection) : undefined;
  if (s.outlineKind === "page" && !chosen) { showOutlineError(ctx, uiText.text("ppt.outline.pick-first")); return; }
  if (s.outlineKind === "text" && !text) { showOutlineError(ctx, uiText.text("ppt.outline.empty-text")); textarea?.focus(); return; }
  const submit = q<HTMLButtonElement>("[data-ppt-outline-submit]");
  if (!submit) return;
  const replace = Boolean(q<HTMLInputElement>("[data-ppt-outline-replace]")?.checked);
  showOutlineError(ctx, "");
  submit.disabled = true;
  const label = submit.textContent ?? "";
  const attempt: OutlineAttempt = { controller: new AbortController(), submit, label, id: open.id, revision: s.editRev, mode: s.outlineMode, source: s.outlineKind, text: textarea?.value || "" };
  s.outline = attempt;
  submit.textContent = s.outlineMode === "ai" ? uiText.text("ppt.outline.working") : label;
  const unchanged = () => (textarea?.value || "") === attempt.text && s.outlineMode === attempt.mode && s.outlineKind === attempt.source
    && Boolean(q<HTMLInputElement>("[data-ppt-outline-replace]")?.checked) === replace
    && (!chosen || q<HTMLSelectElement>("[data-ppt-outline-page]")?.value === selection);
  let fingerprint: string | undefined, fresh = false;
  try {
    await page.save();
    if (s.outline !== attempt || !box.open || s.selected?.id !== attempt.id || s.editRev !== attempt.revision) return;
    const record = page.open();
    const input = { ...(chosen ? { page_id: chosen.id, page_source: chosen.page_source } : { text }), replace };
    fingerprint = JSON.stringify([record.id, attempt.mode, input]);
    // A refresh may already include these slides. Keep each request and its original version across edits and deck switches.
    let asked = ctx.pending.get(fingerprint);
    if (!asked) {
      const changed = replace && reviewed.version !== record.version && !sameDeckContent(reviewed, record);
      asked = { key: crypto.randomUUID(), version: changed ? reviewed.version : record.version };
      ctx.pending.set(fingerprint, asked);
      fresh = true;
    }
    const payload = await page.request<OutlineReply>("POST", deckUrl(page, record.id, attempt.mode === "ai" ? "/outline-ai" : "/outline"),
      { ...input, read_version: asked.version }, attempt.controller.signal, asked.key);
    if (s.outline !== attempt || !box.open || s.selected?.id !== record.id || s.editRev !== attempt.revision) return;
    ctx.pending.delete(fingerprint);
    // The first new slide; a replace that fell back to adding (the deck changed meanwhile) lands after the kept pages too.
    s.slideKey = payload.presentation.slides[Math.max(0, payload.presentation.slides.length - payload.slide_count)]?.id || s.slideKey;
    // A replay can return the original receipt after a newer edit has already reached the page.
    page.fillEditor(record.version > payload.presentation.version ? record : payload.presentation);
    await page.loadList().catch(page.listFailed);
    if (s.outline !== attempt || !box.open) return;
    if (unchanged()) { if (textarea && !chosen) textarea.value = ""; endOutline(page); box.close(); }
    page.showNote(uiText.text("ppt.outline.done", { count: payload.slide_count }), false);
  } catch (error) {
    if (s.outline !== attempt || attempt.controller.signal.aborted || isAbort(error)) return;
    const current = (turn: number) => ctx.session === turn && box.open && !page.host.scope.signal.aborted;
    const submitted = fingerprint;
    if (!submitted) {
      // The deck save failed before an outline was requested. Check only that save and leave the outline ready to submit.
      const { session } = ctx;
      const saved = () => { if (current(session)) showOutlineError(ctx, ""); };
      const failed = (reason: unknown) => {
        if (current(session)) showOutlineFailure(ctx, reason, saveSteps(page, reason, failed, saved));
      };
      return failed(error);
    }
    if (fresh && stepOf(error) !== "check_result") ctx.pending.delete(submitted);
    // A completed HTTP key refuses a second POST, including after the dialog was closed. Read the deck, never infer success.
    const repeated = !fresh && statusOf(error) === 409 && codeOf(error) === "actions.conflict";
    const check = () => {
      const turn = ++ctx.session;
      endOutline(page);
      void page.refresh({ trigger: "manual", signal: page.host.scope.signal }).then(() => {
        if (!current(turn) || !unchanged()) return;
        ctx.pending.delete(submitted);
        box.close();
        if (repeated) page.showFailure(error);
      }, (next: unknown) => { if (current(turn)) showOutlineFailure(ctx, next, { retry: check }); });
    };
    if (repeated) check();
    else showOutlineFailure(ctx, error, { check_result: check });
  } finally {
    if (s.outline === attempt) endOutline(page);
  }
}

/** The outline dialog: pasted text or a document turned into slides, locally or through the model. */
export function installOutline(page: PptPage): void {
  const { el, s } = page;
  const box = el.outBox;
  // Already localized by the server (`ppt.list`) or from `ActionAvailability.text_key` (`model-ready`); fall back to the generic prompt.
  const noModel = () => s.aiUnavailableReason || uiText.text("ppt.outline.no-model");
  const ctx: OutlineContext | null = box ? {
    page,
    box,
    q: <T extends Element>(selector: string): T | null => box.querySelector<T>(selector),
    choices: new Map<string, OutlineDocument>(),
    session: 0,
    reviewed: null,
    sourceRead: 0,
    lastChoice: "",
    pending: new Map(),
  } : null;

  const drafts = new Map<string, string>();
  let draftId: string | undefined;
  page.closeOutline = () => {
    if (!ctx) return;
    ++ctx.session;
    endOutline(page);
    if (ctx.box.open) ctx.box.close();
  };

  page.refreshOutlineSource = async signal => {
    if (ctx && box?.open && s.outlineKind === "page") await paintOutlineSource(ctx, signal, true);
  };

  page.paintOutlineModes = () => {
    if (!ctx) return;
    const ai = ctx.q<HTMLButtonElement>('[data-ppt-outline-mode="ai"]');
    const reason = ctx.q<HTMLElement>("[data-ppt-outline-ai-reason]");
    if (ai) { ai.disabled = !s.aiAvailable; ai.title = s.aiAvailable ? "" : noModel(); }
    if (!s.aiAvailable && s.outlineMode === "ai") s.outlineMode = "local";
    const note = ctx.q<HTMLElement>("[data-ppt-outline-model-note]");
    if (note) note.hidden = s.outlineMode !== "ai";
    const local = ctx.q<HTMLElement>("[data-ppt-outline-local-hint]");
    if (local) local.hidden = s.outlineMode !== "local";
    markCurrent(box, "[data-ppt-outline-mode]", (button) => button.dataset.pptOutlineMode === s.outlineMode);
    if (reason) { reason.hidden = s.aiAvailable; reason.textContent = s.aiAvailable ? "" : noModel(); }
  };

  page.openOutline = () => {
    const open = s.selected;
    if (!ctx || !open) return;
    ++ctx.session;
    endOutline(page);
    ctx.reviewed = page.liveRecord();
    if (draftId !== open.id) {
      const text = ctx.q<HTMLTextAreaElement>("[data-ppt-outline-text]");
      if (draftId && text?.value) drafts.set(draftId, text.value);
      if (text) text.value = drafts.get(open.id) ?? "";
      drafts.delete(open.id);
      draftId = open.id;
      s.outlineKind = "text";
      s.outlineMode = "local";
      ctx.q<HTMLSelectElement>("[data-ppt-outline-page]")?.replaceChildren();
      ctx.choices.clear();
      ctx.lastChoice = "";
    }
    showOutlineError(ctx, "");
    const replace = ctx.q<HTMLInputElement>("[data-ppt-outline-replace]");
    const first = open.slides[0];
    const blank = open.slides.length === 1 && !first?.title && !first?.bullets.length && !first?.notes && !first?.image && !first?.chart;
    const replaceRow = replace?.closest("label");
    if (replace && replaceRow) { replace.checked = false; replaceRow.hidden = blank; }
    page.paintOutlineModes();
    const select = ctx.q<HTMLSelectElement>("[data-ppt-outline-page]");
    if (select) delete select.dataset.loaded;
    ctx.box.showModal();
    void paintOutlineSource(ctx);
    ctx.q<HTMLElement>(s.outlineKind === "page" ? "[data-ppt-outline-page]" : "[data-ppt-outline-text]")?.focus();
  };

  if (!ctx) return;
  ctx.box.addEventListener("click", (event) => {
    const target = event.target as Element;
    if (target.closest("[data-ppt-outline-close]")) { endOutline(page); ctx.box.close(); return; }
    const sourceButton = target.closest<HTMLElement>("[data-ppt-outline-source]");
    if (sourceButton) { s.outlineKind = sourceButton.dataset.pptOutlineSource === "page" ? "page" : "text"; void paintOutlineSource(ctx); return; }
    const mode = target.closest<HTMLButtonElement>("[data-ppt-outline-mode]");
    if (mode && !mode.disabled) { s.outlineMode = mode.dataset.pptOutlineMode === "ai" ? "ai" : "local"; page.paintOutlineModes(); }
  });
  ctx.box.addEventListener("cancel", () => endOutline(page));
  ctx.box.addEventListener("close", () => { if (!ctx.box.open) { ctx.reviewed = null; endOutline(page); } });
  el.outlineForm?.addEventListener("submit", (event) => { event.preventDefault(); ++ctx.session; void submitOutline(ctx); });
}
