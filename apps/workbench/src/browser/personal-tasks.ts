import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OverviewReadResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";

/** Cross-project data stays in the trusted shell. Opening a result goes to its owner's ordinary item page. */
export function bindPersonalTasks(root: HTMLElement): () => void {
  const panel = root.querySelector<HTMLDetailsElement>("[data-personal-tasks]");
  const body = panel?.querySelector<HTMLElement>("[data-personal-tasks-body]");
  if (!panel || !body) return () => {};
  const { taskMember, taskOwner, taskRoute } = panel.dataset;
  if (!taskMember || !taskOwner || !taskRoute) return () => {};
  const personal = PERSONAL_SPACE_PROJECT_ID,
    prefix = "/projects/" + encodeURIComponent(personal);
  let read: AbortController | undefined;
  let retry: number | undefined;
  const request = globalThis.molisWorkRequest;
  type Place = { project_id: string; display_name: string; plugins: string[]; revision: string };
  let lastPaint: (() => void) | undefined;
  const show = (paint: () => void) => {
    lastPaint = paint;
    paint();
  };
  const repaint = () => lastPaint?.();
  const button = () => {
    const control = document.createElement("button");
    control.type = "button";
    control.className = "mw-btn mw-btn--secondary";
    return control;
  };
  const draw = async () => {
    clearTimeout(retry);
    read?.abort();
    lastPaint = undefined;
    body.replaceChildren();
    if (!panel.open) return;
    const { signal } = (read = new AbortController());
    try {
      const { projects } = await request<{ projects: Place[] }>("/api/settings/project-plugins", { signal });
      signal.throwIfAborted();
      if (panel.dataset.personalTasks === "overview") {
        const names = new Map(projects.map((place) => [place.project_id, place.display_name]));
        const showError = (error: unknown) => {
          if (!signal.aborted) request.show(body, error);
        };
        const refresh = async () => {
          const list = document.createElement("ul");
          const more = button(), status = document.createElement("p");
          status.setAttribute("role", "status");
          let incomplete = false;
          const load = async (cursor: string | null) => {
            const result = await request<OverviewReadResult>("/api/runtime/overview/read", {
              method: "POST",
              body: { kinds: ["task"], cursor },
              signal,
            });
            signal.throwIfAborted();
            for (const row of result.items) {
              if (row.plugin_id !== taskOwner || typeof row.fields.title !== "string" || !names.has(row.partition_id)) continue;
              const link = document.createElement("a"), li = document.createElement("li");
              const url = new URL("/projects/" + encodeURIComponent(row.partition_id) + "/", location.origin);
              url.searchParams.set("openPlugin", taskMember);
              url.searchParams.set("openItem", row.row_id);
              const desktop = new URLSearchParams(location.search).get("desktop");
              if (desktop) url.searchParams.set("desktop", desktop);
              link.href = url.pathname + url.search;
              link.textContent = names.get(row.partition_id) + " · " + row.fields.title;
              li.append(link);
              list.append(li);
            }
            incomplete ||= Boolean(result.incomplete);
            const next = result.next_cursor;
            more.disabled = false;
            show(() => {
              body.replaceChildren();
              if (list.childElementCount) body.append(list);
              if (result.updating || incomplete) {
                status.textContent = result.updating ? t.text("workbench.home.refreshing") : t.text("workbench.personal-tasks.incomplete");
                body.append(status);
              } else if (!list.childElementCount && next === null) body.textContent = t.text("workbench.personal-tasks.empty");
              if (next !== null && !result.updating) {
                more.textContent = t.text("workbench.personal-tasks.load-more");
                body.append(more);
              }
            });
            if (result.updating) {
              retry = window.setTimeout(() => void refresh().catch(showError), 750);
            } else if (next !== null) {
              more.onclick = async () => {
                more.disabled = true;
                try { await load(next); }
                catch (error) {
                  if (signal.aborted) return;
                  more.disabled = false;
                  body.append(status);
                  request.show(status, error);
                }
              };
            }
          };
          await load(null);
        };
        await refresh();
        return;
      }
      const place = projects.find((row) => row.project_id === personal);
      if (!place) return;
      if (!place.plugins.includes(taskMember)) {
        const prompt = document.createElement("p");
        const enable = button(), cancel = button(), failure = document.createElement("span");
        let retryEnable = false;
        show(() => {
          prompt.textContent = t.text("workbench.side-view.enable-personal", { name: t.text("workbench.personal-tasks.name") });
          enable.textContent = retryEnable ? t.text("common.control.retry") : t.text("workbench.side-view.enable-confirm");
          cancel.textContent = t.text("common.control.cancel");
        });
        enable.onclick = async () => {
          enable.disabled = true;
          try {
            await request("/api/settings/projects/" + encodeURIComponent(personal) + "/plugins", {
              method: "POST",
              body: { plugin_id: taskMember, expected_revision: place.revision },
              signal,
            });
            if (!signal.aborted) await draw();
          } catch (error) {
            if (!signal.aborted) {
              enable.disabled = false;
              request.show(failure, error);
              retryEnable = true;
              repaint();
              enable.onclick = draw;
            }
          }
        };
        cancel.onclick = () => {
          panel.open = false;
        };
        body.append(prompt, failure, enable, cancel);
        return;
      }
      const template = panel.querySelector<HTMLTemplateElement>("[data-personal-task-entry]");
      const form = template?.content.firstElementChild?.cloneNode(true) as HTMLFormElement | undefined;
      if (!form) return;
      const input = form.querySelector("input")!;
      const save = form.querySelector("button")!;
      const failure = document.createElement("span");
      form.append(failure);
      show(() => {
        form.querySelector("label span")!.textContent = t.text("workbench.personal-tasks.prompt");
        save.textContent = t.text("workbench.personal-tasks.save");
      });
      body.append(form);
      form.onsubmit = async (event) => {
        event.preventDefault();
        if (save.disabled || !input.value.trim()) return;
        save.disabled = true;
        input.readOnly = true;
        try {
          await request(prefix + "/api/plugins/" + encodeURIComponent(taskOwner) + taskRoute, {
            method: "POST",
            body: { title: input.value.trim() },
            signal,
          });
          if (!signal.aborted) show(() => { body.textContent = t.text("workbench.personal-tasks.saved"); });
        } catch (error) {
          if (!signal.aborted) {
            save.disabled = false;
            input.readOnly = false;
            request.show(failure, error);
          }
        }
      };
    } catch (error) {
      if (!signal.aborted) request.show(body, error);
    }
  };
  panel.addEventListener("toggle", draw);
  if (panel.open) void draw();
  return () => {
    clearTimeout(retry);
    read?.abort();
    panel.removeEventListener("toggle", draw);
  };
}
