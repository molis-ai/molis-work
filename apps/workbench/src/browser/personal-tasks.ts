import type { OverviewReadResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { subscribeShellEvents } from "./shell-event-stream.js";

/**
 * The to-dos of every space, on the personal space's home and from no particular plugin (总规范 §5.9 第 132 条): every task row the plugins
 * of each readable space keep in the overview, grouped by plugin; a row opens in its owner's page, named by the plugin's UUID.
 * Cross-project data stays in the trusted shell.
 */
export function bindPersonalTasks(root: HTMLElement): () => void {
  const panel = root.querySelector<HTMLDetailsElement>("[data-personal-tasks]");
  const body = panel?.querySelector<HTMLElement>("[data-personal-tasks-body]");
  if (!panel || !body) return () => {};
  let read: AbortController | undefined;
  let stream: ReturnType<typeof subscribeShellEvents> | undefined;
  const stopStream = () => { stream?.close(); stream = undefined; };
  const request = globalThis.molisWorkRequest;
  const status = (key: string) => {
    const line = document.createElement("p");
    line.setAttribute("role", "status");
    line.textContent = t.text(key);
    return line;
  };

  /** Each plugin's name on this page: its directory entry by UUID, then the tab title the page carries for that entry. */
  const pluginName = (() => {
    let names: Map<string, string> | undefined;
    return (uuid: string) => {
      if (!names) {
        const parse = (selector: string, fallback: string) => { try { return JSON.parse(document.querySelector(selector)?.textContent || fallback); } catch { return JSON.parse(fallback); } };
        const directory: { id: string }[] = parse("script[data-plugin-directory]", "[]"), titles: Record<string, string> = parse("#workbench-plugin-titles", "{}");
        names = new Map(directory.flatMap(entry => typeof titles[entry.id] === "string" ? [[entry.id, titles[entry.id]!] as const] : []));
      }
      return names.get(uuid) ?? t.text("workbench.personal-tasks.another-plugin");
    };
  })();

  const overview = async (signal: AbortSignal, names: Map<string, string>) => {
    const showError = (error: unknown) => { if (!signal.aborted) request.show(body, error); };
    const refresh = async () => {
      // Read page by page with the shared cursor (#2641): a further page is read when the person asks for it.
      const groups = new Map<string, HTMLUListElement>();
      const more = document.createElement("button");
      more.type = "button";
      let incomplete = false;
      const load = async (cursor: string | null) => {
        const result = await request<OverviewReadResult>("/api/runtime/overview/read", { method: "POST", body: { kinds: ["task"], cursor }, signal });
        signal.throwIfAborted();
        for (const row of result.items) {
          if (typeof row.fields.title !== "string" || !names.has(row.partition_id)) continue;
          let list = groups.get(row.plugin_id);
          if (!list) groups.set(row.plugin_id, list = document.createElement("ul"));
          const link = document.createElement("a"), item = document.createElement("li");
          const url = new URL("/projects/" + encodeURIComponent(row.partition_id) + "/", location.origin);
          url.searchParams.set("openPlugin", row.plugin_id);
          url.searchParams.set("openItem", row.row_id);
          link.href = url.pathname + url.search;
          link.textContent = names.get(row.partition_id) + " · " + row.fields.title;
          item.append(link);
          list.append(item);
        }
        incomplete ||= Boolean(result.incomplete);
        const next = result.next_cursor;
        more.disabled = false;
        body.replaceChildren();
        for (const [plugin, list] of groups) {
          const section = document.createElement("section"), heading = document.createElement("h3");
          heading.textContent = pluginName(plugin);
          section.append(heading, list);
          body.append(section);
        }
        if (result.updating) {
          body.append(status("workbench.home.refreshing"));
          if (!stream) {
            stream = subscribeShellEvents({
              frame(frame) {
                if (!panel.open || signal.aborted) { stopStream(); return; }
                if (frame.kind === "reset" || (frame.kind === "platform" && frame.topic === "overview")) void refresh().catch(showError);
              },
            });
          }
          return;
        }
        stopStream();
        if (incomplete) body.append(status("workbench.personal-tasks.incomplete"));
        else if (!groups.size && next === null) body.textContent = t.text("workbench.personal-tasks.empty");
        if (next === null) return;
        more.textContent = t.text("workbench.personal-tasks.load-more");
        body.append(more);
        more.onclick = async () => {
          more.disabled = true;
          try { await load(next); }
          catch (error) {
            if (signal.aborted) return;
            more.disabled = false;
            const failure = document.createElement("p");
            failure.setAttribute("role", "status");
            body.append(failure);
            request.show(failure, error);
          }
        };
      };
      await load(null);
    };
    await refresh();
  };

  const draw = async () => {
    stopStream();
    read?.abort();
    body.replaceChildren();
    if (!panel.open) return;
    const { signal } = (read = new AbortController());
    try {
      const { projects } = await request<{ projects: { project_id: string; display_name: string }[] }>("/api/settings/project-plugins", { signal });
      signal.throwIfAborted();
      await overview(signal, new Map(projects.map(place => [place.project_id, place.display_name])));
    } catch (error) {
      if (!signal.aborted) request.show(body, error);
    }
  };
  panel.addEventListener("toggle", draw);
  if (panel.open) void draw();
  return () => {
    stopStream();
    read?.abort();
    panel.removeEventListener("toggle", draw);
  };
}
