import type { FormRecord } from "../contract.js";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { make } from "./dom.js";
import { buildFields, collectAnswers, missingRequired } from "./fields.js";
import type { FormPage } from "./page.js";
import { loadResults, type Results } from "./results.js";

const uiText = globalThis.t;

/** Full-screen fill page on this computer: one person after another, each submission counted as a response. */
export const openFillPage = (page: FormPage, record: FormRecord) => {
  const { request } = page;
  const stage = make("dialog", "form-fill-page");
  const displayTitle = record.title || uiText.text("form.untitled");
  stage.setAttribute("aria-label", uiText.text("form.fill.title") + " · " + displayTitle);
  const sheet = make("form", "form-fill-sheet");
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
    if (answering()) {
      asking = true;
      const left = await page.host.confirm({ title: uiText.text("form.fill.leave-confirm"), confirmLabel: uiText.text("form.dialog.discard"), cancelLabel: uiText.text("form.fill.keep"), tone: "danger" })
        .finally(() => { asking = false; });
      if (!left) return;
    }
    close();
  };
  stage.addEventListener("cancel", (event) => { event.preventDefault(); void leave(); });
  // Esc pressed again and again closes a dialog without asking the page. With answers still in it, it comes back and asks.
  stage.addEventListener("close", () => {
    if (closed) return;
    if (!answering()) return close();
    stage.showModal();
    void leave();
  });
  const renderThanks = (countValue?: number) => {
    sheet.replaceChildren();
    fields = null;
    const done = make("h1", "", uiText.text("form.fill.done-title"));
    const children: HTMLElement[] = [done];
    if (typeof countValue === "number") {
      const count = make("p", "form-fill-lede");
      count.textContent = uiText.text("form.fill.done-count", { count: countValue });
      children.push(count);
    }
    const next = make("button", "mw-btn mw-btn--primary", uiText.text("form.fill.next")); next.type = "button"; next.onclick = draw;
    const quit = make("button", "mw-btn mw-btn--secondary", uiText.text("form.fill.exit")); quit.type = "button"; quit.onclick = close;
    const row = make("div", "form-fill-actions"); row.append(quit, next);
    children.push(row);
    sheet.append(...children);
    next.focus();
  };
  const thanks = async () => {
    try {
      const results = await request<Results>("GET", "/" + encodeURIComponent(record.id) + "/results");
      if (!page.host.scope.alive || closed) return;
      renderThanks(results.analysis?.submission_count || 0);
    } catch {
      if (!page.host.scope.alive || closed) return;
      renderThanks();
    }
  };
  const draw = () => {
    sheet.replaceChildren();
    const kicker = make("p", "form-fill-kicker", uiText.text("form.fill.kicker"));
    const heading = make("h1", "", displayTitle);
    sheet.append(kicker, heading);
    if (record.description) { const lede = make("p", "form-fill-lede", record.description); sheet.append(lede); }
    const asked = fields = make("div", "form-fill-fields");
    buildFields(asked, record.questions || []);
    const error = make("p", "form-fill-error"); error.setAttribute("role", "alert");
    const actions = make("div", "form-fill-actions");
    const exit = make("button", "mw-btn mw-btn--secondary", uiText.text("form.fill.exit")); exit.type = "button"; exit.onclick = () => void leave();
    const submit = make("button", "mw-btn mw-btn--primary", uiText.text("form.fill.submit")); submit.type = "submit";
    actions.append(exit, submit);
    sheet.append(asked, error, actions);
    let attempt: { fingerprint: string; key: string } | null = null;
    sheet.onsubmit = async (event) => {
      event.preventDefault();
      const answers = collectAnswers(asked);
      const missing = missingRequired(record.questions || [], answers);
      if (missing) { error.textContent = uiText.text("form.fill.missing-required-title", { title: missing.title }); return; }
      const fingerprint = JSON.stringify(answers);
      if (!attempt || attempt.fingerprint !== fingerprint) attempt = { fingerprint, key: crypto.randomUUID() };
      submit.disabled = true; error.textContent = "";
      try {
        await request("POST", "/" + encodeURIComponent(record.id) + "/submit", { answers, request_id: attempt.key, source: "fill" });
        attempt = null;
      } catch (failure) {
        if (!page.host.scope.alive || isAbort(failure)) return;
        molisWorkRequest.show(error, failure, uiText.text("form.fill.failed"));
        submit.disabled = false;
        return;
      }
      await thanks();
    };
    requestAnimationFrame(() => sheet.querySelector<HTMLElement>("input, select, textarea")?.focus());
  };
  draw();
  stage.append(sheet);
  document.body.append(stage);
  stage.showModal();
};
