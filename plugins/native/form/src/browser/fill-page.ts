import type { FormRecord } from "../contract.js";
import { isAbort, svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { formPath, formTitle, make, type FormPage } from "./status.js";
import { answerProgress, answerSheet, collectAnswers, focusAnswer, loadResults, missingRequired, type Results } from "./results.js";

const uiText = globalThis.t;

/** Full-screen fill page on this computer: one person after another, each submission counted as a response. */
export const openFillPage = (page: FormPage, record: FormRecord) => {
  const { request } = page;
  const stage = make("dialog", "form-fill-page");
  const displayTitle = formTitle(record);
  stage.setAttribute("aria-label", uiText.text("form.fill.title") + " · " + displayTitle);
  const sheet = make("form", "form-fill-sheet");
  let active: ReturnType<typeof answerSheet> | undefined;
  let closed = false, asking = false, fields: HTMLElement | null = null;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (stage.open) stage.close();
    stage.remove();
  };
  const release = page.host.scope.own(cleanup);
  const close = () => { if (closed) return; cleanup(); release(); if (page.host.scope.alive && page.tab === "results") void loadResults(page); };
  const answering = () => fields !== null && Object.values(collectAnswers(fields)).some(Boolean);
  /** Esc and 「退出填写页」: answers typed and not submitted are asked about first. */
  const leave = async () => {
    if (closed || asking) return;
    if (active?.pending || answering()) {
      asking = true;
      const title = active?.pending ? uiText.text("form.fill.leave-pending") : uiText.text("form.fill.leave-confirm");
      const left = await page.host.confirm({ title, confirmLabel: uiText.text("form.dialog.discard"), cancelLabel: uiText.text("form.fill.keep"), tone: "danger" })
        .finally(() => { asking = false; });
      if (!left) return;
    }
    close();
  };
  stage.addEventListener("cancel", (event) => { event.preventDefault(); void leave(); });
  // Esc pressed again and again closes a dialog without asking the page. With answers still in it, it comes back and asks.
  stage.addEventListener("close", () => {
    if (closed) return;
    if (!active?.pending && !answering()) return close();
    stage.showModal();
    void leave();
  });
  const thanks = async () => {
    stage.scrollTop = 0;
    fields = null;
    active = undefined;
    sheet.onsubmit = null;
    const total = make("p", "form-fill-lede");
    total.hidden = true;
    const next = make("button", "mw-btn mw-btn--primary", uiText.text("form.fill.next")); next.type = "button"; next.onclick = draw;
    const quit = make("button", "mw-btn mw-btn--secondary", uiText.text("form.fill.exit")); quit.type = "button"; quit.onclick = close;
    const row = make("div", "form-fill-actions"); row.append(quit, next);
    sheet.replaceChildren(make("h1", "", uiText.text("form.fill.done-title")), total, row);
    next.focus();
    // The optional count only updates this receipt, even if the next person has already started.
    const results = await request<Results>("GET", formPath(record.id, "/results"), undefined, page.host.scope.signal).catch(() => null);
    const count = results?.analysis?.submission_count;
    if (typeof count === "number") {
      total.textContent = uiText.text("form.fill.done-count", { count });
      total.hidden = false;
    }
  };
  const draw = () => {
    sheet.replaceChildren();
    stage.scrollTop = 0;
    const head = make("div", "form-fill-actions");
    const exit = make("button", "mw-btn mw-btn--link");
    exit.type = "button";
    exit.innerHTML = svgIcon("chevron-left") + uiText("form.fill.exit");
    exit.onclick = () => void leave();
    const progress = make("span", "form-fill-kicker");
    progress.setAttribute("aria-live", "polite");
    head.append(exit, progress);
    const intro = make("div", "form-identity");
    intro.append(make("h1", "", displayTitle));
    if (record.description) intro.append(make("p", "form-description", record.description));
    sheet.append(head, intro);
    const asked = fields = make("div", "form-fill-fields");
    const response = active = answerSheet(page, record, asked, "fill");
    const status = make("p", "form-fill-lede"); status.setAttribute("role", "status"); status.hidden = true;
    const error = make("p", "form-fill-error"); error.setAttribute("role", "alert");
    const update = () => {
      const answers = collectAnswers(asked);
      answerProgress(progress, answers);
      if (error.dataset.required && !missingRequired(response.questions, answers)) {
        delete error.dataset.required;
        error.textContent = "";
      }
    };
    asked.addEventListener("input", update);
    asked.addEventListener("change", update);
    update();
    const actions = make("div", "form-fill-actions");
    const submit = make("button", "mw-btn mw-btn--primary", uiText.text("form.fill.submit")); submit.type = "submit";
    actions.append(make("p", "form-fill-kicker", uiText.text("form.fill.kicker")), submit);
    sheet.append(error, asked, status, actions);
    sheet.onsubmit = async (event) => {
      event.preventDefault();
      if (closed || submit.disabled || !page.host.scope.alive) return;
      status.hidden = true;
      const answers = collectAnswers(asked);
      const missing = missingRequired(response.questions, answers);
      if (missing) {
        error.dataset.required = "true";
        error.textContent = uiText.text("form.fill.missing-required-title", { title: missing.title });
        focusAnswer(asked, missing);
        return;
      }
      delete error.dataset.required;
      submit.disabled = true; error.textContent = "";
      let edited: boolean;
      try {
        edited = await response.submit(answers);
      } catch (failure) {
        if (!closed && page.host.scope.alive && !isAbort(failure)) {
          molisWorkRequest.show(error, failure, uiText.text("form.fill.failed"));
          error.scrollIntoView({ block: "nearest" });
        }
        return;
      } finally {
        submit.disabled = false;
      }
      if (closed || !page.host.scope.alive) return;
      if (!edited) return thanks();
      status.textContent = uiText.text("form.fill.edits-unsubmitted");
      status.hidden = false;
    };
    requestAnimationFrame(() => sheet.querySelector<HTMLElement>("input, select, textarea")?.focus({ preventScroll: true }));
  };
  draw();
  stage.append(sheet);
  document.body.append(stage);
  stage.showModal();
};
