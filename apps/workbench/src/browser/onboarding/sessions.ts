import type { ExternalSessionScopeView } from "@molis-ai/molis-work-contracts/services/sessions";
import { failureText, keepFailure, type api as request } from "./api.js";
import { btn, choice, note } from "./parts.js";
import type { Sources } from "./selection.js";
import type { Page, Selection } from "./state.js";
import type { Render } from "./types.js";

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
  function sessionsWhy() {
    if (!selection.sessions) return globalThis.t.text("workbench.context-onboarding.sessions-checking");
    if (selection.sessions.error) return failureText(selection.sessions.error);
    if (!selection.sessions.allowed) return globalThis.t.text("workbench.context-onboarding.sessions-permit-off");
    return selection.sessions.readable
      ? globalThis.t.text("workbench.context-onboarding.sessions-readable", { n: selection.sessions!.readable })
      : globalThis.t.text("workbench.context-onboarding.sessions-none");
  }
  const permitButton = () =>
    btn({
      variant: "secondary",
      size: "sm",
      icon: "shield",
      label: globalThis.t.text("workbench.context-onboarding.sessions-permit-allow"),
      attrs: { "data-action": "sessions-permit" },
    });
  function sessionsConfig() {
    const s = source("sessions");
    if (!existing())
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
        sessionsWhy(),
        off ? "circle-alert" : selection.sessions?.allowed && selection.sessions.readable ? "check" : "info",
        off ? "warning" : undefined,
      ) +
      (off
        ? '<div class="ob-cfg-actions">' +
          permitButton() +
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
