import { escapeHtml, icon, renderStatusMark } from "@molis-ai/molis-work-plugin-sdk/ui";
import { EXTERNAL_SESSION_FILE_MAX_BYTES, type ExternalSessionSource } from "@molis-ai/molis-work-contracts/services/sessions";

const uiText = globalThis.t;

const STATE_TONES = {
  complete: "quiet",
  reading: "progress",
  needs_login: "attention",
  version_unreadable: "blocked",
  failed: "blocked",
  unsupported: "quiet",
  not_allowed: "quiet",
} as const;

const STATE_LABELS = {
  complete: "workbench.sessions.source-complete",
  reading: "workbench.sessions.source-reading",
  needs_login: "workbench.sessions.source-needs-login",
  version_unreadable: "workbench.sessions.source-unreadable",
  failed: "workbench.sessions.source-failed",
  unsupported: "workbench.sessions.source-unsupported",
  not_allowed: "workbench.sessions.source-not-allowed",
} as const;

const REASON_NOTES = {
  login_expired: "workbench.sessions.reason-login-expired",
  connection_removed: "workbench.sessions.reason-connection-removed",
  account_changed: "workbench.sessions.reason-account-changed",
  version_mismatch: "workbench.sessions.reason-version-mismatch",
  parse_error: "workbench.sessions.reason-parse-error",
  tool_missing: "workbench.sessions.reason-tool-missing",
  timed_out: "workbench.sessions.reason-timed-out",
  read_error: "workbench.sessions.reason-read-error",
  file_too_large: "workbench.sessions.file-too-large",
  adapter_pending: "workbench.sessions.reason-adapter-pending",
  tool_gap: "workbench.sessions.reason-tool-gap",
} as const;

function renderSourceActions(source: ExternalSessionSource): string {
  const id = escapeHtml(source.entry_id);
  if (source.state === "needs_login" && source.reason === "account_changed") {
    return `<div class="sessions-source-actions"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-source-retry="${id}">${icon("refresh")}<span>${uiText("workbench.sessions.account-switched-back")}</span></button><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-sessions-open-scope="tools">${uiText("workbench.sessions.switch-connection-in-scope")}</button></div>`;
  }
  if (source.state === "needs_login" && source.reason === "login_expired" && source.login_command) {
    return `<div class="sessions-source-code"><code>${escapeHtml(source.login_command)}</code><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-source-copy-cmd="${escapeHtml(source.login_command)}">${icon("copy")}<span>${uiText("workbench.sessions.copy-command")}</span></button></div><div class="sessions-source-actions"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-source-retry="${id}">${icon("refresh")}<span>${uiText("workbench.sessions.recheck-login")}</span></button></div>`;
  }
  if (source.state === "needs_login") {
    return `<div class="sessions-source-actions"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-sessions-open-scope="tools">${uiText("workbench.sessions.open-scope-connections")}</button></div>`;
  }
  if (source.state === "failed") {
    return `<div class="sessions-source-actions"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-source-retry="${id}">${icon("refresh")}<span>${uiText("common.control.retry")}</span></button></div>`;
  }
  return "";
}

export function renderSourceRow(source: ExternalSessionSource): string {
  const tone = STATE_TONES[source.state];
  const mark = renderStatusMark({
    label: uiText.text(STATE_LABELS[source.state]),
    tone,
    ...(source.state === "reading" ? { state: "running" as const } : source.state === "failed" ? { state: "failed" as const } : {}),
    plain: true,
  });
  const progress = source.state === "reading" && source.progress
    ? source.progress.total !== null
      ? uiText.text("workbench.sessions.reading-progress-total", { read: source.progress.read, total: source.progress.total })
      : uiText.text("workbench.sessions.reading-progress", { read: source.progress.read })
    : uiText.text("workbench.sessions.source-count", { count: source.session_count });
  const note = source.reason ? `<p class="sessions-source-note">${uiText(REASON_NOTES[source.reason], source.reason === "file_too_large"
    ? { limit: EXTERNAL_SESSION_FILE_MAX_BYTES / (1024 * 1024) } : undefined)}</p>` : "";
  return `<div class="sessions-source-item" data-source-entry="${escapeHtml(source.entry_id)}"><div class="sessions-source-top"><strong>${escapeHtml(source.display_name)}</strong>${mark}</div><p class="sessions-source-note">${escapeHtml(progress)}</p>${note}${renderSourceActions(source)}</div>`;
}

export function renderSourcesSection(
  container: HTMLDialogElement,
  sources: readonly ExternalSessionSource[],
  trigger: HTMLButtonElement,
): void {
  const active = sources.filter((item) => item.state !== "not_allowed" && item.state !== "unsupported");
  trigger.hidden = active.length === 0;
  const list = container.querySelector<HTMLElement>("[data-sources-list]")!;
  if (trigger.hidden) {
    container.close();
    list.replaceChildren();
    return;
  }
  const ready = active.filter((item) => item.state === "complete").length;
  const reading = active.filter((item) => item.state === "reading").length;
  const attention = active.filter((item) => item.state !== "complete" && item.state !== "reading").length;
  const summary = uiText.text("workbench.sessions.sources-summary", { ready, reading, attention });
  trigger.title = summary;
  list.innerHTML = `<p class="sessions-source-note">${escapeHtml(summary)}</p>${active.map(renderSourceRow).join("")}`;
}

export function bindSourcesEvents(
  container: HTMLElement,
  handlers: { onRetry: (entryId: string) => void },
): void {
  container.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.closest("[data-sources-close], [data-sessions-open-scope]")) target.closest<HTMLDialogElement>("[data-sessions-sources]")?.close();
    const copyBtn = target.closest<HTMLElement>("[data-source-copy-cmd]");
    if (copyBtn?.dataset.sourceCopyCmd) {
      void window.molisCopy!(copyBtn, copyBtn.dataset.sourceCopyCmd, { done: uiText.text("workbench.sessions.copied-command") });
      return;
    }
    const retryBtn = target.closest<HTMLElement>("[data-source-retry]");
    if (retryBtn?.dataset.sourceRetry) handlers.onRetry(retryBtn.dataset.sourceRetry);
  });
}
