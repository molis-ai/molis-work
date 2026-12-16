import { names, type Source, type SourceKind } from "./types.js";
import type { Selection } from "./state.js";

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
