import type { UiClientTranslate, UiPluginClientHost } from "@molis-ai/molis-work-plugin-sdk";
import type { ProbeNote } from "./actions.js";

declare const t: UiClientTranslate;
type Notes = { notes: ProbeNote[] };

/** Both distributions execute this entry only in the visible page. */
export default async function showNotes(host: UiPluginClientHost<HTMLElement>) {
  const { root, scope, view } = host;
  const side = host.mount?.surface === "aside";
  const heading = document.createElement("h2");
  heading.textContent = t("probe.name");
  const read = document.createElement("button");
  read.textContent = t("probe.notes.list");
  const list = document.createElement("ol");
  list.className = "probe-notes";
  list.style.whiteSpace = "pre-wrap";
  root.replaceChildren(heading, read, list);
  if (!side) {
    const open = document.createElement("button");
    open.textContent = t("probe.notebook");
    open.addEventListener("click", () => {
      host.messages.send({ type: "molis:side-open", tab: "plugin", view: host.pluginId + "/aside" });
    }, { signal: scope.signal });
    root.append(open);
  }

  function draw({ notes }: Notes) {
    list.replaceChildren(...notes.map(({ title }) => {
      const row = document.createElement("li");
      row.textContent = title;
      return row;
    }));
  }
  const load = async () => side
    ? host.invokeAction<Notes>({ capability_id: "probe.notes.list" }, {})
    : (await view.readData({ signal: scope.signal })).data as Notes;
  read.addEventListener("click", async () => {
    if (read.ariaBusy === "true") return;
    read.ariaBusy = "true";
    try {
      draw(await load());
    } finally {
      read.ariaBusy = null;
    }
  }, { signal: scope.signal });
  draw(side ? await load() : view.initial.data as Notes);
}
