import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { BrowserPageState } from "@molis-ai/molis-work-contracts/services/browser";
import { browserButton } from "./chrome.js";

interface Site {
  scope: string;
  decision: "allow" | "block";
}
const sitesUrl = "/api/browser/sites";
export const setSite = (scope: string, decision: Site["decision"] | "forget") =>
  molisWorkRequest(sitesUrl, { body: { scope, decision }, fallback: globalThis.t.text("workbench.side-panel-browser.not-saved") });

export function bindSites(
  sitesBox: HTMLElement,
  current: () => BrowserPageState | null,
  say: (text: string, urgent?: boolean) => void,
  fail: (error: unknown, fallback?: string) => void,
) {
  let sitesRender = 0;
  const renderSites = async () => {
    const here = current()?.origin || "",
      request = ++sitesRender;
    let rows, enabled;
    try {
      rows = (await molisWorkRequest<{ sites: Site[] }>(sitesUrl)).sites || [];
      enabled = (await molisWorkRequest<{ enabled: boolean }>("/api/browser/assistant")).enabled !== false;
    } catch (error) {
      if (request !== sitesRender || sitesBox.hidden) return;
      sitesBox.innerHTML =
        "<h2>" +
        esc(globalThis.t.text("workbench.side-panel-browser.what-assistant-may-do-sites")) +
        '</h2><p class="side-browser-sites-error" role="alert"></p><div class="side-browser-actions-row">' +
        browserButton("sites-retry", globalThis.t.text("common.control.retry")) +
        "</div>";
      molisWorkRequest.show(sitesBox.querySelector<HTMLElement>(".side-browser-sites-error")!, error);
      return;
    }
    if (request !== sitesRender || sitesBox.hidden) return;
    const mine = rows.find((row) => row.scope === here);
    const label = (row: Site) =>
      row.decision === "allow"
        ? globalThis.t.text("workbench.side-panel-browser.may-act-without-asking")
        : globalThis.t.text("workbench.side-panel-browser.blocked-looking-acting");
    sitesBox.innerHTML =
      "<h2>" +
      esc(globalThis.t.text("workbench.side-panel-browser.what-assistant-may-do-sites")) +
      "</h2>" +
      (here
        ? "<p>" +
          esc(here) +
          " · " +
          esc(mine ? label(mine) : globalThis.t.text("workbench.side-panel-browser.asks-before-every-action")) +
          '</p><div class="side-browser-actions-row">' +
          (mine?.decision !== "allow"
            ? browserButton("site-allow", globalThis.t.text("workbench.side-panel-browser.may-act-without-asking"), "secondary", here)
            : "") +
          (mine?.decision !== "block"
            ? browserButton("site-block", globalThis.t.text("workbench.side-panel-browser.block-assistant-site"), "secondary", here)
            : "") +
          (mine
            ? browserButton("site-forget", globalThis.t.text("workbench.side-panel-browser.ask-every-time-again"), "ghost", here)
            : "") +
          "</div>"
        : "<p>" + esc(globalThis.t.text("workbench.side-panel-browser.open-site-set-here")) + "</p>") +
      (rows.filter((row) => row.scope !== here).length
        ? "<ul>" +
          rows
            .filter((row) => row.scope !== here)
            .map(
              (row) =>
                "<li><span>" +
                esc(row.scope) +
                " · " +
                esc(label(row)) +
                '</span><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-browser-action="site-forget" data-scope="' +
                esc(row.scope) +
                '">' +
                esc(globalThis.t.text("workbench.side-panel-browser.undo")) +
                "</button></li>",
            )
            .join("") +
          "</ul>"
        : "") +
      '<p class="side-browser-cover-copy">' +
      esc(globalThis.t.text("workbench.side-panel-browser.uploading-file-always-asks-first")) +
      "</p>" +
      '<label class="side-browser-toggle"><input type="checkbox" data-browser-assistant' +
      (enabled ? " checked" : "") +
      "> " +
      esc(globalThis.t.text("workbench.side-panel-browser.let-assistant-use-side-panel-browser")) +
      "</label>";
  };
  sitesBox.addEventListener("change", async (event) => {
    const target = event.target as HTMLInputElement | null;
    if (target?.nodeType !== 1 || !target.matches("input[data-browser-assistant]")) return;
    const enabled = target.checked;
    try {
      await molisWorkRequest("/api/browser/assistant", { body: { enabled } });
    } catch (error) {
      target.checked = !enabled;
      fail(error, globalThis.t.text("workbench.side-panel-browser.not-saved"));
      return;
    }
    say(
      enabled
        ? globalThis.t.text("workbench.side-panel-browser.assistant-may-use-side-panel-browser-still-asks")
        : globalThis.t.text("workbench.side-panel-browser.assistant-no-longer-uses-side-panel-browser"),
    );
  });

  return {
    renderSites,
    async toggle(button: HTMLElement) {
      const open = sitesBox.hidden;
      sitesBox.hidden = !open;
      button.setAttribute("aria-expanded", String(open));
      if (open) await renderSites();
      else sitesRender++;
    },
  };
}
