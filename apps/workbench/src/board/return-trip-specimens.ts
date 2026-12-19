import { t as uiText, escapeHtml, renderReturnBar, renderResumePrompt, type ReturnBarState } from "@molis-ai/molis-work-plugin-sdk/ui";

/** The workbench return control and the separate prompt to resume a step after a reload (§9, U2 and U4). */
type Say = (text: string, values?: Record<string, string | number>) => string;

function figure(_L: Say, caption: string, body: string): string {
  return `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(caption)}</figcaption>${body}</figure>`;
}

function bar(name: string, state: ReturnBarState, body: string, kept = false): string {
  return renderReturnBar({
    back: state === "gone" ? uiText.text("workbench.settings-return.close-settings") : uiText.text("workbench.settings-return.name", { name }),
    stay: state === "waiting" ? uiText.text("workbench.settings-return.cancel-auto") : uiText.text("workbench.settings-return.stay"),
    body: body + (kept ? uiText.text("workbench.settings-return.what-wrote-kept") : ""),
    label: uiText.text("workbench.settings-directory.where-came"), state,
  });
}

function barsSpecimen(): string {
  const row = (label: string, body: string) => `<li><span>${escapeHtml(uiText.text(label))}</span>${body}</li>`;
  return `<ul class="mw-return-board__states">
    ${row("workbench.return-trip-specimens.waiting", bar("Coding", "waiting", uiText.text("workbench.settings-return.waiting-model"), true))}
    ${row("workbench.return-trip-specimens.waiting-connect", bar("Feed", "waiting", uiText.text("workbench.settings-return.waiting-connection")))}
    ${row("workbench.return-trip-specimens.already-set-up", bar("Feed", "look", uiText.text("workbench.settings-return.back-instruction")))}
    ${row("workbench.return-trip-specimens.set-up", bar("Coding", "ready", uiText.text("workbench.settings-return.ready")))}
    ${row("workbench.return-trip-specimens.page-closed", bar("Images", "gone", uiText.text("workbench.settings-return.source-closed")))}
  </ul>`;
}

function narrowSpecimen(): string {
  return `<div class="mw-return-board__narrow">${bar("Cognia", "waiting", uiText.text("workbench.settings-return.waiting-model"))}</div>`;
}

function resumeSpecimen(_L: Say): string {
  const prompt = (title: string, body: string, resume: string) =>
    renderResumePrompt({ title: uiText.text(title), body: uiText.text(body), resume: uiText.text(resume), dismiss: uiText.text("workbench.return-trip-specimens.not-now") });
  return `<div class="mw-return-board__prompts">
    ${prompt("workbench.return-trip-specimens.model-went-set-up-ready", "workbench.return-trip-specimens.what-wrote-still-message-box", "workbench.return-trip-specimens.send-now")}
    ${prompt("workbench.return-trip-specimens.git-hub-connected", "workbench.return-trip-specimens.push-these-3-commits-now", "workbench.return-trip-specimens.push-now")}
  </div>`;
}

export function renderReturnTripSection(readText: Say): string {
  return `<section class="mw-catalog__section" id="return-trips" data-primitive="return-trips"><h2>${escapeHtml(uiText.text("workbench.return-trip-specimens.back-where-were"))}</h2>
    <div class="mw-catalog__specimens">
      ${figure(readText, uiText.text("workbench.return-trip-specimens.return-control"), barsSpecimen())}
      ${figure(readText, uiText.text("workbench.return-trip-specimens.return-bar-narrow-390"), narrowSpecimen())}
      ${figure(readText, uiText.text("workbench.return-trip-specimens.carry-back-after-reload-reopen-asked-once-before"), resumeSpecimen(readText))}
    </div>
  </section>`;
}

/** The board's own layout for the section; the parts' look is the design system's (`.mw-return-bar`, `.mw-resume-prompt`). */
export const RETURN_TRIP_SECTION_STYLES = ".mw-return-board__states{display:grid;gap:12px;max-width:760px;margin:0;padding:0;list-style:none}"
  + ".mw-return-board__states>li{display:grid;grid-template-columns:96px minmax(0,1fr);align-items:center;gap:12px;min-width:0}"
  + ".mw-return-board__states>li>span:first-child{color:var(--ink-soft);font-size:12px}"
  + ".mw-return-board__narrow{box-sizing:border-box;width:390px;max-width:100%;padding:16px;border:1px dashed var(--line);border-radius:12px}"
  + ".mw-return-board__prompts{display:grid;gap:24px;max-width:560px}"
  + "@media (max-width:760px){.mw-return-board__states>li{grid-template-columns:minmax(0,1fr);gap:4px}}";
