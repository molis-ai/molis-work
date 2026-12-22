import type { ExternalSessionScopeView } from "@molis-ai/molis-work-contracts/services/sessions";
import { btn, choice, note } from "./parts.js";
import { failureText, keepFailure, names, type api as request, type Page, type Render, type Selection, type Source, type SourceKind } from "./state.js";

export const directories: SourceKind[] = ["downloads", "documents", "desktop", "custom"];
export const sourceName = (kind: SourceKind) => globalThis.t.text(names[kind]);
export const sourceIcons = {
  downloads: "folder",
  documents: "folder",
  desktop: "folder",
  custom: "folder",
  files: "file",
  directory: "folder",
  browser: "globe",
  mail: "mail",
  chat: "message",
  sessions: "history",
};
export const directory = (s: Source) => directories.includes(s.kind);
export const included = (s: Source) =>
  (s.metadata?.files || []).filter((f) => !(s.excluded || []).some((p) => f.path === p || f.path.startsWith(p + "/")));
export function invalidateSource(s: Source) {
  invalidateSourceForEdit(s);
  delete s.held_secrets;
  delete s.reused_references;
  delete s.staged_digests;
}
export function invalidateSourceForEdit(s: Source) {
  delete s.references;
  delete s.files;
  delete s.error;
  delete s.skipped;
  delete s.issues;
}
export const RANGES = [7, 30, 90, 0];
export const rangeLabel = (days: number) =>
  days === 0
    ? globalThis.t.text("workbench.context-onboarding.any-time")
    : globalThis.t.text("workbench.context-onboarding.range-days", { n: days });

export function createSelection(selection: Selection, native: boolean) {
  const { source, grants, uploads, picked, existing } = selection;
  const kinds: SourceKind[] = [...(native ? directories : (["directory"] as const)), "files", "browser", "mail", "chat", "sessions"];
  const mailboxes = () => selection.config.mailboxes || [];
  const mailProvider = (s?: Source) => {
    const list = mailboxes();
    if (s?.service_id) return list.find((m) => m.service_id === s.service_id);
    if (s?.connection_id) return list.find((m) => m.connections.some((c) => c.connection_id === s.connection_id));
    const connected = list.filter((m) => m.connections.some((c) => c.state === "connected"));
    return connected.length === 1 ? connected[0] : list.length === 1 ? list[0] : null;
  };
  const mailConnections = (s?: Source) => (mailProvider(s)?.connections || []).filter((c) => c.state === "connected");
  const mailConfigured = (s?: Source) => Boolean(mailProvider(s)?.configured);
  const mailTitle = (s?: Source) => mailProvider(s)?.title || globalThis.t.text("workbench.context-onboarding.work-email");
  const mailAccountTitle = (s?: Source) => mailProvider(s)?.account_title || mailTitle(s);
  const mailUnavailable = () => {
    const s = source("mail");
    return (
      !mailConfigured(s) &&
      !mailConnections(s).length &&
      !mailboxes().some((m) => m.configured || (m.connections || []).some((c) => c.state === "connected"))
    );
  };
  const stagedReady = (s: Source) => included(s).length > 0 && included(s).every((f) => Boolean(s.staged_digests?.[f.path]));
  const ready = (s: Source) =>
    s.references?.length || s.held_secrets?.length
      ? true
      : directory(s)
        ? native && grants[s.kind]?.state === "ready"
        : s.kind === "sessions"
          ? Boolean(existing() && selection.sessions?.allowed && selection.sessions.readable > 0)
          : s.kind === "mail"
            ? Boolean(s.connection_id && mailConnections(s).some((c) => c.connection_id === s.connection_id))
            : s.kind === "browser"
              ? Boolean(s.text?.trim())
              : Boolean(s.files?.length || uploads.has(s.kind) || stagedReady(s));
  const sourceStatus = (s: Source) =>
    globalThis.t.text(
      s.references?.length
        ? "workbench.context-onboarding.staged"
        : directory(s)
          ? grants[s.kind]?.state === "ready"
            ? "workbench.context-onboarding.authorized"
            : grants[s.kind]?.state === "unavailable"
              ? "workbench.context-onboarding.reauthorization-required"
              : "workbench.context-onboarding.awaiting-authorization"
          : ready(s)
            ? "workbench.context-onboarding.added"
            : s.kind === "mail"
              ? mailConfigured(s)
                ? "workbench.context-onboarding.awaiting-connection"
                : "workbench.context-onboarding.unavailable-now"
              : "workbench.context-onboarding.awaiting-material",
    );
  const docState = (s: Source) => (s.error ? "failed" : s.references?.length ? "done" : ready(s) ? "ready" : "pending");
  const previewReady = (s: Source) => ready(s) && (!directory(s) || Boolean(s.references?.length || s.metadata));
  function selectionTotal() {
    let count = 0,
      bytes = 0;
    for (const s of picked()) {
      if (s.metadata) {
        const files = included(s);
        count += files.length;
        bytes += files.reduce((n, f) => n + f.size, 0);
      } else if (s.references?.length) {
        count += s.references.length;
        bytes += s.references.reduce((n, r) => n + (r.original?.size_bytes || 0), 0);
      } else if (s.kind === "browser" && s.text?.trim()) {
        count++;
        bytes += new TextEncoder().encode(s.text).length;
      } else if (s.kind === "sessions") {
        count += selection.sessions?.readable || 0;
      }
    }
    return { count, bytes };
  }

  return {
    kinds,
    ready,
    sourceStatus,
    docState,
    previewReady,
    selectionTotal,
    mailboxes,
    mailProvider,
    mailConnections,
    mailConfigured,
    mailTitle,
    mailAccountTitle,
    mailUnavailable,
  };
}
export type Sources = ReturnType<typeof createSelection>;

function sessionsReason(selection: Selection) {
  if (!selection.sessions) return globalThis.t.text("workbench.context-onboarding.sessions-checking");
  if (selection.sessions.error) return failureText(selection.sessions.error);
  if (!selection.sessions.allowed) return globalThis.t.text("workbench.context-onboarding.sessions-permit-off");
  return selection.sessions.readable
    ? globalThis.t.text("workbench.context-onboarding.sessions-readable", { n: selection.sessions.readable })
    : globalThis.t.text("workbench.context-onboarding.sessions-none");
}

function sessionsPermitButton() {
  return btn({
    variant: "secondary",
    size: "sm",
    icon: "shield",
    label: globalThis.t.text("workbench.context-onboarding.sessions-permit-allow"),
    attrs: { "data-action": "sessions-permit" },
  });
}

function renderSessionsConfig(selection: Selection, ready: (s: Source) => boolean) {
  const s = selection.source("sessions");
  if (!selection.existing())
    return (
      '<div class="ob-cfg-block"><div class="ob-picks" role="group">' +
      choice({
        label: globalThis.t.text("workbench.context-onboarding.sessions-choose-later"),
        selected: Boolean(s?.selected),
        attrs: { "data-sessions-pick": "1" },
      }) +
      "</div></div>" +
      note(globalThis.t.text("workbench.context-onboarding.sessions-new-note"), "info")
    );
  const off = selection.sessions && !selection.sessions.error && !selection.sessions.allowed;
  const more = selection.sessions?.allowed
    ? [
        selection.sessions.reported
          ? globalThis.t.text("workbench.context-onboarding.sessions-reported", { n: selection.sessions.reported })
          : "",
        selection.sessions.blocked
          ? globalThis.t.text("workbench.context-onboarding.sessions-blocked", { n: selection.sessions.blocked })
          : "",
      ].filter(Boolean)
    : [];
  return (
    note(
      sessionsReason(selection),
      off ? "circle-alert" : selection.sessions?.allowed && selection.sessions.readable ? "check" : "info",
      off ? "warning" : undefined,
    ) +
    (off
      ? '<div class="ob-cfg-actions">' +
        sessionsPermitButton() +
        "</div>" +
        note(globalThis.t.text("workbench.context-onboarding.sessions-permit-note"), "shield")
      : "") +
    more.map((text) => note(text, "info")).join("") +
    (ready(s!)
      ? '<div class="ob-cfg-block"><div class="ob-picks" role="group">' +
        choice({
          label: globalThis.t.text("workbench.context-onboarding.sessions-use"),
          note: globalThis.t.text("workbench.context-onboarding.sessions-n", { n: selection.sessions!.readable }),
          selected: Boolean(s?.selected),
          attrs: { "data-sessions-pick": "1" },
        }) +
        "</div></div>"
      : "")
  );
}

/**
 * The onboarding step that brings in sessions from the person's AI tools (batch 35 item 1, SRB-09).
 * A round for an existing project reads those filed to it, as the project's AI, once the person allows that project's AI to read them; a new
 * project has none and no permit yet, so they are read in the step after it is made.
 */
export function createSessions(
  selection: Selection,
  page: Page,
  { ready }: Pick<Sources, "ready">,
  { api, render, save }: { api: typeof request; render: Render; save(): Promise<unknown> },
) {
  const { source, existing } = selection;
  const sessionsLater = () => !existing() && Boolean(source("sessions")?.selected);
  // The permit is the person's alone (sessions-rebuild contract design §7.4): this page is theirs, so it may turn it on, and says what that means.
  const sessionsWhy = () => sessionsReason(selection);
  const permitButton = sessionsPermitButton;
  const sessionsConfig = () => renderSessionsConfig(selection, ready);
  /** The project's AI read permit and what it reaches, read fresh: only the person's page reads the scope (the Sessions scope action). */
  async function refreshSessions() {
    if (!existing()) {
      selection.sessions = null;
      return;
    }
    try {
      const scope = await api<ExternalSessionScopeView>(
        "/projects/" + encodeURIComponent(selection.journey!.project_id) + "/api/sessions/scope?counts=1",
      );
      const row = (scope.project_ai_reads || []).find((r) => r.current) || null,
        counts = row?.counts || null;
      selection.sessions = {
        allowed: Boolean(row?.allowed),
        readable: counts?.ai_readable || 0,
        reported: counts?.reported || 0,
        blocked: (counts?.blocked || []).reduce((n, b) => n + b.count, 0),
      };
    } catch (err) {
      selection.sessions = { error: keepFailure(err), allowed: false, readable: 0, reported: 0, blocked: 0 };
    }
  }
  async function allowSessions() {
    page.busy = true;
    page.error = "";
    render();
    try {
      await api("/projects/" + encodeURIComponent(selection.journey!.project_id) + "/api/sessions/project-ai-read", { allowed: true });
      await refreshSessions();
      await useSessions();
    } catch (err) {
      page.error = keepFailure(err);
    } finally {
      page.busy = false;
      render();
    }
  }
  async function useSessions() {
    const s = source("sessions");
    if (s && ready(s) && !s.selected) {
      s.selected = true;
      await save();
    }
  }
  /** The project exists now: the sessions the person chose are read in the next step, in it, once they allow its AI to read them. */
  const sessionsNext = () => !selection.journey!.existing && selection.journey!.sources.some((s) => s.kind === "sessions" && s.selected);
  async function sessionsAct(b: { dataset: DOMStringMap }) {
    if (b.dataset.sessionsPick) {
      const s = source("sessions");
      if (s && (s.selected || !existing() || ready(s))) {
        s.selected = !s.selected;
        await save();
      }
      render();
      return true;
    }
    if (b.dataset.action === "sessions-permit") {
      await allowSessions();
      return true;
    }
    return false;
  }

  return { sessionsLater, sessionsWhy, permitButton, sessionsConfig, refreshSessions, useSessions, sessionsNext, sessionsAct };
}
export type Sessions = ReturnType<typeof createSessions>;
