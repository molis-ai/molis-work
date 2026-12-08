import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OverviewReadResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";

/** A creation entry of the personal space that takes a sentence, as `/api/contextual/candidates` lists it there. */
type Entry = { key: string; offer_id: string; origin: string; title: string; provider_title: string; available: boolean; source: { provider_id?: string } };
type Created = { created: boolean; draft: { summary?: string } };

/** Which entry the person used last, kept for this account (`molis.home-action:` is an account-owned prefix). */
const LAST_ENTRY = "molis.home-action:personal-capture";
const entryKey = (entry: Entry) => (entry.source.provider_id ?? "") + "\u0000" + entry.offer_id;

/**
 * The personal space's to-dos, from no particular plugin (总规范 §5.9 第 132 条). In the personal space: every task row the plugins of every
 * readable space keep in the overview, grouped by plugin; a row opens in its owner's page, named by the plugin's UUID. Elsewhere: a sentence
 * put into the personal space through one of its creation entries that take text, found in its action directory like any other
 * destination (`intake`), the one used last chosen first. Cross-project data stays in the trusted shell.
 */
export function bindPersonalTasks(root: HTMLElement): () => void {
  const panel = root.querySelector<HTMLDetailsElement>("[data-personal-tasks]");
  const body = panel?.querySelector<HTMLElement>("[data-personal-tasks-body]");
  if (!panel || !body) return () => {};
  const personal = PERSONAL_SPACE_PROJECT_ID, prefix = "/projects/" + encodeURIComponent(personal);
  let read: AbortController | undefined;
  let retry: number | undefined;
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
        const directory: { id: string; uuid?: string }[] = parse("script[data-plugin-directory]", "[]"), titles: Record<string, string> = parse("#workbench-plugin-titles", "{}");
        names = new Map(directory.flatMap(entry => entry.uuid && typeof titles[entry.id] === "string" ? [[entry.uuid, titles[entry.id]!] as const] : []));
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
          retry = window.setTimeout(() => void refresh().catch(showError), 750);
          return;
        }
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

  // The thing in hand is the sentence, written on this project's home: its owner may keep where it came from.
  const focusOf = (text: string) => ({ context_id: "personal-capture", plugin_id: "home", activity: "editing", granularity: "object",
    object: { kind: "project", id: document.body.dataset.projectId || personal, ...(panel.dataset.taskFromTitle ? { title: panel.dataset.taskFromTitle } : {}) },
    targets: [{ kind: "object", role: "object", text }] });

  const capture = async (signal: AbortSignal) => {
    const { plan } = await request<{ plan: { candidates: Entry[] } }>(prefix + "/api/contextual/candidates", { method: "POST", body: { pane_id: "personal-capture", focus: focusOf("") }, signal });
    signal.throwIfAborted();
    const entries = plan.candidates.filter(entry => entry.origin === "intake" && entry.available);
    if (!entries.length) { body.textContent = t.text("workbench.personal-tasks.no-entry"); return; }
    const template = panel.querySelector<HTMLTemplateElement>("[data-personal-task-entry]");
    const form = template?.content.firstElementChild?.cloneNode(true) as HTMLFormElement | undefined;
    if (!form) return;
    const target = form.querySelector<HTMLElement>("[data-personal-task-target]")!, select = target.querySelector("select")!;
    const input = form.querySelector("input")!, save = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
    const failure = document.createElement("span");
    form.append(failure);
    let last: string | null = null;
    try { last = localStorage.getItem(LAST_ENTRY); } catch { /* a preference only */ }
    for (const entry of entries) {
      const option = document.createElement("option");
      option.value = entryKey(entry);
      option.textContent = entry.provider_title + " · " + entry.title;
      option.selected = option.value === last;
      select.append(option);
    }
    target.hidden = entries.length < 2;
    const chosen = () => entries.find(entry => entryKey(entry) === select.value) ?? entries[0]!;
    target.querySelector("span")!.textContent = t.text("workbench.personal-tasks.into");
    input.closest("label")!.querySelector("span")!.textContent = t.text("workbench.personal-tasks.prompt");
    save.textContent = t.text("workbench.personal-tasks.save");
    body.append(form);
    // One sentence is one request: a retry of the same sentence after a refusal is made once by the entry's owner.
    let requestId: string | undefined, requestFor = "";
    form.onsubmit = async (event) => {
      event.preventDefault();
      const text = input.value.trim(), entry = chosen();
      if (save.disabled || !text) return;
      if (requestFor !== entryKey(entry) + "\u0000" + text) { requestId = crypto.randomUUID(); requestFor = entryKey(entry) + "\u0000" + text; }
      save.disabled = true;
      input.readOnly = true;
      select.disabled = true;
      failure.textContent = "";
      try {
        const out = await request<Created>(prefix + "/api/contextual/create", { method: "POST", body: { pane_id: "personal-capture", focus: focusOf(text), intake_id: entry.offer_id, request_id: requestId }, signal });
        if (signal.aborted) return;
        try { localStorage.setItem(LAST_ENTRY, entryKey(entry)); } catch { /* a preference only */ }
        // An entry its owner does not make at once (it asks the person to confirm, or misses a detail) is finished in the owner's own page.
        body.textContent = out.created ? t.text("workbench.personal-tasks.saved") : t.text("workbench.personal-tasks.finish-there", { name: entry.provider_title });
      } catch (error) {
        if (!signal.aborted) {
          save.disabled = false;
          input.readOnly = false;
          select.disabled = false;
          request.show(failure, error);
        }
      }
    };
  };

  const draw = async () => {
    clearTimeout(retry);
    read?.abort();
    body.replaceChildren();
    if (!panel.open) return;
    const { signal } = (read = new AbortController());
    try {
      if (panel.dataset.personalTasks === "overview") {
        const { projects } = await request<{ projects: { project_id: string; display_name: string }[] }>("/api/settings/project-plugins", { signal });
        signal.throwIfAborted();
        await overview(signal, new Map(projects.map(place => [place.project_id, place.display_name])));
      } else await capture(signal);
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
