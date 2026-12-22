import type { ExternalSessionScopeView } from "@molis-ai/molis-work-contracts/services/sessions";
import { say } from "./parts.js";
import { api, keepFailure, names, type Selection, type Source, type SourceKind } from "./state.js";

export const directories: SourceKind[] = ["downloads", "documents", "desktop", "custom"];
export const sourceName = (kind: SourceKind) => say(names[kind]);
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

export function createSelection(selection: Selection, native: boolean) {
  const { grants, uploads, picked, existing } = selection;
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
  const mailTitle = (s?: Source) => mailProvider(s)?.title || say("workbench.context-onboarding.work-email");
  const mailAccountTitle = (s?: Source) => mailProvider(s)?.account_title || mailTitle(s);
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

  return { kinds, ready, previewReady, selectionTotal, mailProvider, mailConnections, mailConfigured, mailTitle, mailAccountTitle };
}
export type Sources = ReturnType<typeof createSelection>;

/**
 * The sessions of the person's own AI tools, for a project they have. The project's AI may read those filed to it only once the person allows
 * it, on this page or in 「外部会话」, and the permit is asked again at every read.
 */
export function createSessions(selection: Selection, request: typeof api = api) {
  const at = (path: string) => "/projects/" + encodeURIComponent(selection.journey!.project_id) + "/api/sessions/" + path;
  /** The project's AI read permit and what it reaches, read fresh: only the person's page reads the scope (the Sessions scope action). */
  async function refresh() {
    if (!selection.existing()) { selection.sessions = null; return; }
    try {
      const scope = await request<ExternalSessionScopeView>(at("scope?counts=1"));
      const row = (scope.project_ai_reads || []).find(one => one.current);
      selection.sessions = { allowed: Boolean(row?.allowed), readable: row?.counts?.ai_readable || 0 };
    } catch (error) { selection.sessions = { error: keepFailure(error), allowed: false, readable: 0 }; }
  }
  async function allow() {
    await request(at("project-ai-read"), { allowed: true });
    await refresh();
  }
  return { refresh, allow };
}
export type Sessions = ReturnType<typeof createSessions>;
