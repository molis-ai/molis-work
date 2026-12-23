import type { UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";
import type { UiPluginClientHost } from "@molis-ai/molis-work-plugin-sdk";
import type { ProbeNote } from "./actions.js";

declare const t: UiTextTool;
type Notes = { notes: ProbeNote[] };

/** Both distributions execute this entry only in the visible page. */
export default async function showNotes(host: UiPluginClientHost<HTMLElement>) {
  const { root, scope, view } = host;
  const side = host.mount?.surface === "aside";
  const heading = document.createElement("h2");
  heading.textContent = t.text("probe.name");
  const read = document.createElement("button");
  read.textContent = t.text("probe.notes.list");
  const note = document.createElement("p");
  note.setAttribute("role", "alert");
  note.hidden = true;
  const list = document.createElement("ol");
  list.className = "probe-notes";
  list.style.whiteSpace = "pre-wrap";
  root.replaceChildren(heading, read, note, list);
  if (!side) {
    const open = document.createElement("button");
    open.textContent = t.text("probe.notebook");
    open.addEventListener("click", () => {
      host.messages.send({ type: "molis:side-open", tab: "plugin", view: host.pluginId + "/aside" });
    }, { signal: scope.signal });
    root.append(open);
  }

  function draw({ notes }: Notes) {
    note.hidden = true;
    note.textContent = "";
    list.replaceChildren(...notes.map(({ title }) => {
      const row = document.createElement("li");
      row.textContent = title;
      return row;
    }));
  }
  // `UiPageActions.invokeAction` binds cancellation to `host.scope.signal`.
  const load = async () => side
    ? host.invokeAction<Notes>({ capability_id: "probe.notes.list" }, {})
    : (await view.readData({ signal: scope.signal })).data as Notes;
  const refresh = async () => {
    if (read.ariaBusy === "true") return;
    read.ariaBusy = "true";
    try {
      const next = await load();
      if (scope.alive) draw(next);
    } catch (error) {
      if (!scope.alive || (error as { name?: string } | null)?.name === "AbortError") return;
      note.hidden = false;
      molisWorkRequest.show(note, error, undefined, { retry: () => void refresh() });
    } finally {
      read.ariaBusy = null;
    }
  };
  read.addEventListener("click", () => void refresh(), { signal: scope.signal });
  if (!side) {
    draw(view.initial.data as Notes);
    return;
  }
  try {
    const initial = await load();
    if (scope.alive) draw(initial);
  } catch (error) {
    if (!scope.alive || (error as { name?: string } | null)?.name === "AbortError") return;
    note.hidden = false;
    molisWorkRequest.show(note, error, undefined, { retry: () => void refresh() });
  }
}
