import type { UiRequest, UiRequestInit } from "@molis-ai/molis-work-contracts/platform/ui";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

// The Host remains focused while focus moves between its controls and the discussion iframe.
export function cloudDiscussionForeground(panelVisible: boolean) {
  return panelVisible && !document.hidden && !parent.document.hidden && parent.document.hasFocus();
}

export function cloudDiscussion() {
  const project = new URLSearchParams(location.search).get("project");
  const request =
    window.parent !== window && project
      ? (window.parent as Window & { molisWorkRequest?: UiRequest }).molisWorkRequest
      : undefined;
  const base = "/projects/" + encodeURIComponent(project ?? "") + "/api/cloud-im";
  const call = <T>(path: string, init: UiRequestInit = {}) => request!<T>(base + path, { ...init, control: true });
  let active = false;
  const panel = document.querySelector<HTMLElement>("[data-cloud-settings]");
  const showError = (err: unknown) => {
    if (panel)
      panel.querySelector("[role=status]")!.textContent = request!.text(err, uiText.text("im-ui.transport.try-again"));
  };
  async function init() {
    if (!request || !panel) return;
    const state = await call<{
      available: boolean;
      teamProject?: boolean;
      linked?: boolean;
      revoked?: boolean;
      drafts?: string[];
      room?: string;
      member?: string;
    }>("/state");
    panel.hidden = !state.available || Boolean(state.teamProject);
    active = Boolean(state.linked || state.revoked);
    if (!state.available) return;
    const team = panel.querySelector<HTMLSelectElement>("[data-cloud-team]")!,
      shared = panel.querySelector<HTMLSelectElement>("[data-cloud-project]")!;
    const run = (work: () => Promise<void>) => () => {
      void work().catch(showError);
    };
    const loadShares = async () => {
      shared.replaceChildren();
      if (!team.value) return;
      const result = await call<{ projects: { projectId: string; title: string }[] }>(
        "/shares?tenantId=" + encodeURIComponent(team.value),
      );
      shared.replaceChildren(...result.projects.map((p) => new Option(p.title, p.projectId)));
    };
    panel.ontoggle = run(async () => {
      if (!panel.hasAttribute("open")) return;
      const teams = await call<{ name: string; tenantId: string }[]>("/teams");
      team.replaceChildren(...teams.map((t) => new Option(t.name, t.tenantId)));
      await loadShares();
    });
    team.onchange = run(loadShares);
    for (const op of ["publish", "join", "revoke"]) {
      const btn = panel.querySelector<HTMLButtonElement>("[data-cloud-" + op + "]")!;
      btn.hidden = op === "revoke" ? !state.linked : !!state.linked;
      btn.onclick = run(async () => {
        if (op !== "revoke" && (!team.value || (op === "join" && !shared.value))) return;
        btn.disabled = true;
        try {
          await call("/" + op, { body: { tenantId: team.value, projectId: shared.value } });
          location.reload();
        } finally {
          btn.disabled = false;
        }
      });
    }
    if (state.revoked) {
      const saved = state.drafts ?? [];
      if (state.member && state.room) {
        const key = "molis-im:" + state.member + ":drafts";
        const drafts = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<
          string,
          { client_id: string; body: string }
        >;
        for (const [target, draft] of Object.entries(drafts))
          if (target === state.room || target.startsWith(state.room + "/")) {
            drafts[target] = { client_id: draft.client_id, body: draft.body };
            if (draft.body) saved.push(draft.body);
          }
        localStorage.setItem(key, JSON.stringify(drafts));
      }
      for (const value of new Set(saved)) {
        const el = document.createElement("textarea");
        el.value = value;
        el.readOnly = true;
        panel.after(el);
      }
    }
    if (state.revoked) throw new Error(uiText.text("im-ui.status.access-expired"));
  }
  function subscribe(path: string, callbacks: { update(): void; revoked(): void; delivered(sent: { room: string; thread?: string; client: string }): void; offline(): void }) {
    const control = new AbortController();
    void (async () => {
      try {
        const res = await call<Response>(path + "/events", { as: "response", signal: control.signal });
        if (res.status === 403 || res.status === 401) {
          callbacks.revoked();
          return;
        }
        if (!res.ok || !res.body) throw Error();
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let text = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          text += value;
          let idx;
          while ((idx = text.indexOf("\n\n")) >= 0) {
            const record = text.slice(0, idx);
            text = text.slice(idx + 2);
            if (record.startsWith("event: revoked")) {
              callbacks.revoked();
              return;
            }
            if (record.startsWith("event: delivered")) {
              callbacks.delivered(JSON.parse(record.split("\ndata: ")[1]!));
              continue;
            }
            if (record.startsWith("event: offline")) callbacks.offline();
            else callbacks.update();
          }
        }
      } catch {
        if (!control.signal.aborted) callbacks.offline();
      }
    })();
    return { close: () => control.abort() };
  }
  return { init, active: () => active, call, subscribe };
}
