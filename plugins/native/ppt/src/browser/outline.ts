import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { collectPages, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { isBlank, type OutlineDocument, type PptOutline } from "../contract.js";
import { DEFAULT_PAGE_SIZE, outlineDocumentKey } from "../outline-helpers.js";
import { deckUrl, pagePath, type Failure, type OutlineAttempt, type Ppt, type PptPage } from "./page.js";

const uiText = globalThis.t;

type OutlinePages = Page<OutlineDocument> & { unavailable_reason: string | null };
interface OutlineReply { presentation: Ppt; slide_count: number }

interface Review {
  readonly record: Ppt;
  readonly replace: boolean;
  readonly outline: PptOutline;
}

interface OutlineContext {
  review: Review | null;
  readonly page: PptPage;
  readonly box: HTMLDialogElement;
  readonly q: <T extends Element>(selector: string) => T | null;
  readonly choices: Map<string, OutlineDocument>;
  sourceRead: number;
  lastChoice: string;
  asked: { readonly fingerprint: string; readonly key: string } | null;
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
const showOutlineFailure = (ctx: OutlineContext, error: unknown, reply?: string): void => {
  if (isAbort(error)) return;
  const errorBox = ctx.q<HTMLElement>("[data-ppt-outline-error]");
  if (!errorBox) return;
  errorBox.hidden = false;
  // Checking reads the open deck again (its slides and version), as a manual refresh does; once read, the next ask is a new one.
  molisWorkRequest.show(errorBox, error, uiText.text("ppt.error.request"), { check_result: () => {
    endOutline(ctx.page);
    void ctx.page.refresh({ trigger: "manual", signal: ctx.page.host.scope.signal })
      .then(() => { ctx.asked = null; ctx.box.close(); }, (next: unknown) => showOutlineFailure(ctx, next));
  } });
  if (reply !== undefined) {
    const original = document.createElement("span");
    original.className = "ppt-outline-reply";
    original.textContent = reply;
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
    if (pageNote) {
      pageNote.hidden = false;
      pageNote.classList.add("is-error");
      molisWorkRequest.show(pageNote, error, uiText.text("ppt.outline.docs-failed"), { retry: () => void paintOutlineSource(ctx) });
    }
  }
}

/** A preview is tied to exactly the text the person saw and the version it could replace. */
function showReview(ctx: OutlineContext, review: Review | null): void {
  const { q } = ctx;
  ctx.review = review;
  q<HTMLElement>("[data-ppt-outline-input]")!.hidden = !!review;
  q<HTMLElement>("[data-ppt-outline-back]")!.hidden = !review;
  const list = q<HTMLOListElement>("[data-ppt-draft]")!;
  list.hidden = !review;
  list.replaceChildren();
  const submit = q<HTMLButtonElement>("[data-ppt-outline-submit]")!;
  submit.textContent = uiText.text("ppt.outline.submit");
  const title = q<HTMLElement>("[data-ppt-draft-title]")!;
  title.hidden = !review || !!review.record.title || !review.outline.title;
  title.textContent = review?.outline.title || "";
  if (!review) return;
  const { record, replace, outline } = review;
  for (const slide of outline.slides) {
    const row = document.createElement("li");
    const heading = document.createElement("strong");
    heading.textContent = slide.title || uiText.text("ppt.slide.untitled");
    row.append(heading);
    if (slide.bullets.length) {
      const points = document.createElement("ul");
      for (const text of slide.bullets) {
        const point = document.createElement("li");
        point.textContent = text;
        points.append(point);
      }
      row.append(points);
    }
    if (slide.notes) {
      const notes = document.createElement("small");
      notes.textContent = uiText.text("ppt.slide.notes") + " · " + slide.notes;
      row.append(notes);
    }
    list.append(row);
  }
  submit.textContent = isBlank(record) ? uiText.text("ppt.outline.fill") : replace ? uiText.text("ppt.outline.replace-confirm")
    : uiText.text("ppt.outline.add", { count: outline.slides.length });
  list.focus();
}

async function submitOutline(ctx: OutlineContext): Promise<void> {
  const { page, box, q, choices, review } = ctx;
  const { s } = page;
  const open = s.selected;
  if (!open || s.outline || (review && review.record.id !== open.id)) return;
  const textarea = q<HTMLTextAreaElement>("[data-ppt-outline-text]");
  const text = (textarea?.value || "").trim();
  const selection = s.outlineKind === "page" ? q<HTMLSelectElement>("[data-ppt-outline-page]")?.value : undefined;
  const chosen = selection ? choices.get(selection) : undefined;
  if (!review && s.outlineKind === "page" && !chosen) { showOutlineError(ctx, uiText.text("ppt.outline.pick-first")); return; }
  if (!review && s.outlineKind === "text" && !text) { showOutlineError(ctx, uiText.text("ppt.outline.empty-text")); textarea?.focus(); return; }
  const submit = q<HTMLButtonElement>("[data-ppt-outline-submit]");
  if (!submit) return;
  showOutlineError(ctx, "");
  submit.disabled = true;
  const label = submit.textContent ?? "";
  const attempt: OutlineAttempt = { controller: new AbortController(), submit, label, id: open.id, revision: s.editRev, mode: s.outlineMode, source: s.outlineKind, text: textarea?.value || "" };
  s.outline = attempt;
  submit.textContent = !review && s.outlineMode === "ai" ? uiText.text("ppt.outline.working") : label;
  try {
    await page.save();
    if (s.outline !== attempt || !box.open || s.selected?.id !== attempt.id || s.editRev !== attempt.revision) return;
    const record = review?.record ?? page.open();
    const route = review ? "/outline" : attempt.mode === "ai" ? "/preview-ai" : "/preview";
    const body = review ? { draft: review.outline, replace: review.replace, read_version: record.version }
      : { ...(chosen ? { page_id: chosen.id, page_source: chosen.page_source } : { text }), read_version: record.version };
    const fingerprint = JSON.stringify([record.id, route, body]);
    if (ctx.asked?.fingerprint !== fingerprint) ctx.asked = { fingerprint, key: crypto.randomUUID() };
    const reply = await page.request<PptOutline | OutlineReply>("POST", deckUrl(page, record.id, route), body, attempt.controller.signal, ctx.asked.key);
    if (s.outline !== attempt || !box.open || s.selected?.id !== record.id || s.editRev !== attempt.revision) return;
    ctx.asked = null;
    if (!("presentation" in reply)) {
      if ((textarea?.value || "") !== attempt.text || s.outlineMode !== attempt.mode || s.outlineKind !== attempt.source
        || (chosen && q<HTMLSelectElement>("[data-ppt-outline-page]")?.value !== selection)) return;
      endOutline(page);
      showReview(ctx, { record, replace: Boolean(q<HTMLInputElement>("[data-ppt-outline-replace]")?.checked), outline: reply });
      return;
    }
    const { presentation, slide_count } = reply;
    const first = Math.max(0, presentation.slides.length - slide_count);
    s.slideKey = presentation.slides[first]?.id || s.slideKey;
    page.fillEditor(presentation);
    page.remember(presentation);
    if (textarea) textarea.value = "";
    endOutline(page);
    box.close();
    const changed = first > 0 && (review?.replace || isBlank(record));
    page.showNote(changed ? uiText.text("ppt.outline.changed") : uiText.text("ppt.outline.done", { count: slide_count }), false);
  } catch (error) {
    if (s.outline === attempt && !attempt.controller.signal.aborted) {
      const failure = error as Failure;
      const details = failure?.code === "ppt.invalid" ? failure.body?.details : undefined;
      const truncated = details?.truncated === true;
      const reply = (truncated || details?.json_invalid === true) && typeof details?.text === "string" ? details.text : undefined;
      // The failure says itself which it was (the output limit before a format error); the reply it kept is shown under it.
      showOutlineFailure(ctx, error, reply);
    }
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
    review: null,
    page,
    box,
    q: <T extends Element>(selector: string): T | null => box.querySelector<T>(selector),
    choices: new Map<string, OutlineDocument>(),
    sourceRead: 0,
    lastChoice: "",
    asked: null,
  } : null;

  page.refreshOutlineSource = async signal => {
    if (ctx && !ctx.review && box?.open && s.outlineKind === "page") await paintOutlineSource(ctx, signal, true);
  };

  page.paintOutlineModes = () => {
    if (!ctx) return;
    const ai = ctx.q<HTMLButtonElement>('[data-ppt-outline-mode="ai"]');
    const reason = ctx.q<HTMLElement>("[data-ppt-outline-ai-reason]");
    if (ai) { ai.disabled = !s.aiAvailable; ai.title = s.aiAvailable ? "" : noModel(); }
    if (!s.aiAvailable && s.outlineMode === "ai") s.outlineMode = "local";
    markCurrent(box, "[data-ppt-outline-mode]", (button) => button.dataset.pptOutlineMode === s.outlineMode);
    if (reason) { reason.hidden = s.aiAvailable; reason.textContent = s.aiAvailable ? "" : noModel(); }
  };

  page.openOutline = () => {
    const open = s.selected;
    if (!ctx || !open) return;
    endOutline(page);
    showOutlineError(ctx, "");
    const replace = ctx.q<HTMLInputElement>("[data-ppt-outline-replace]");
    showReview(ctx, null);
    const blank = isBlank(open);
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
    if (target.closest("[data-ppt-outline-back]")) {
      if (s.outline) return;
      showReview(ctx, null);
      showOutlineError(ctx, "");
      void paintOutlineSource(ctx);
      ctx.q<HTMLElement>(s.outlineKind === "page" ? "[data-ppt-outline-page]" : "[data-ppt-outline-text]")?.focus();
      return;
    }
    const sourceButton = target.closest<HTMLElement>("[data-ppt-outline-source]");
    if (sourceButton) { s.outlineKind = sourceButton.dataset.pptOutlineSource === "page" ? "page" : "text"; void paintOutlineSource(ctx); return; }
    const mode = target.closest<HTMLButtonElement>("[data-ppt-outline-mode]");
    if (mode && !mode.disabled) { s.outlineMode = mode.dataset.pptOutlineMode === "ai" ? "ai" : "local"; page.paintOutlineModes(); }
  });
  ctx.box.addEventListener("cancel", () => endOutline(page));
  ctx.box.addEventListener("close", () => { if (!ctx.box.open) endOutline(page); });
  el.outlineForm?.addEventListener("submit", (event) => { event.preventDefault(); void submitOutline(ctx); });
}
