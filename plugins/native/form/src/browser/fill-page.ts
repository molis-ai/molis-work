import type { UiRequestFailure } from "@molis-ai/molis-work-contracts/platform/ui";
import type { FormRecord } from "../contract.js";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { formPath, formTitle, make, type FormPage } from "./status.js";
import { buildFields, collectAnswers, loadResults, missingRequired, type Results } from "./results.js";

const uiText = globalThis.t;

/** Full-screen fill page on this computer: one person after another, each submission counted as a response. */
export const openFillPage = (page: FormPage, record: FormRecord) => {
  const { request } = page;
  const stage = make("dialog", "form-fill-page");
  const displayTitle = formTitle(record);
  stage.setAttribute("aria-label", uiText.text("form.fill.title") + " · " + displayTitle);
  const sheet = make("form", "form-fill-sheet");
  let closed = false, asking = false, unconfirmed = false, fields: HTMLElement | null = null;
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
    if (unconfirmed || answering()) {
      asking = true;
      const title = unconfirmed ? uiText.text("form.fill.leave-pending") : uiText.text("form.fill.leave-confirm");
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
    if (!unconfirmed && !answering()) return close();
    stage.showModal();
    void leave();
  });
  const thanks = () => {
    fields = null;
    sheet.onsubmit = null;
    const count = make("p", "form-fill-lede");
    count.hidden = true;
    const next = make("button", "mw-btn mw-btn--primary", uiText.text("form.fill.next")); next.type = "button"; next.onclick = draw;
    const quit = make("button", "mw-btn mw-btn--secondary", uiText.text("form.fill.exit")); quit.type = "button"; quit.onclick = close;
    const row = make("div", "form-fill-actions"); row.append(quit, next);
    sheet.replaceChildren(make("h1", "", uiText.text("form.fill.done-title")), row, count);
    next.focus();
    // The receipt is complete. A late count can only update its own paragraph, never the next person's fields.
    void request<Results>("GET", formPath(record.id, "/results")).then(({ analysis }) => {
      if (closed || fields) return;
      count.textContent = uiText.text("form.fill.done-count", { count: analysis.submission_count });
      count.hidden = false;
    }, () => { /* The total is optional. */ });
  };
  const draw = () => {
    sheet.replaceChildren();
    sheet.append(make("p", "form-fill-kicker", uiText.text("form.fill.kicker")), make("h1", "", displayTitle));
    if (record.description) sheet.append(make("p", "form-fill-lede", record.description));
    const asked = fields = make("div", "form-fill-fields");
    buildFields(asked, record.questions || []);
    const error = make("p", "form-fill-error"); error.setAttribute("role", "alert");
    const receipt = make("p", "form-fill-lede");
    receipt.setAttribute("role", "status");
    receipt.hidden = true;
    const actions = make("div", "form-fill-actions");
    const exit = make("button", "mw-btn mw-btn--secondary", uiText.text("form.fill.exit")); exit.type = "button"; exit.onclick = () => void leave();
    const submit = make("button", "mw-btn mw-btn--primary", uiText.text("form.fill.submit")); submit.type = "submit";
    actions.append(exit, submit);
    sheet.append(asked, receipt, error, actions);
    let attempt: { fingerprint: string; key: string } | null = null;
    sheet.onsubmit = async (event) => {
      event.preventDefault();
      if (submit.disabled || closed) return;
      const answers = collectAnswers(asked);
      const missing = missingRequired(record.questions || [], answers);
      if (missing) { error.textContent = uiText.text("form.fill.missing-required-title", { title: missing.title }); return; }
      const fingerprint = JSON.stringify(answers);
      if (!attempt || attempt.fingerprint !== fingerprint) attempt = { fingerprint, key: crypto.randomUUID() };
      unconfirmed = submit.disabled = true;
      error.textContent = "";
      receipt.hidden = true;
      try {
        await request("POST", formPath(record.id, "/submit"), { answers, request_id: attempt.key, source: "fill" });
        unconfirmed = false;
        attempt = null;
      } catch (failure) {
        if (closed) return;
        submit.disabled = false;
        if (isAbort(failure)) return;
        unconfirmed = (failure as UiRequestFailure).recovery === "check_result";
        molisWorkRequest.show(error, failure, uiText.text("form.fill.failed"));
        return;
      }
      if (closed) return;
      if (JSON.stringify(collectAnswers(asked)) !== fingerprint) {
        receipt.textContent = uiText.text("form.fill.later-edits");
        receipt.hidden = submit.disabled = false;
        return;
      }
      thanks();
    };
    requestAnimationFrame(() => sheet.querySelector<HTMLElement>("input, select, textarea")?.focus());
  };
  draw();
  stage.append(sheet);
  document.body.append(stage);
  stage.showModal();
};
