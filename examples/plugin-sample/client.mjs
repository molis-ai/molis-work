import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { mountConversations } from "./conversations.mjs";

function abortError(signal) {
  return signal?.reason ?? Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
}

// `UiPageActions.invokeAction` binds cancellation to `host.scope.signal`; racing with a per-refresh `signal` stops waiting immediately.
function raceWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener("abort", onAbort); resolve(value); },
      error => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

export default function mount(host) {
  const page = host.root;
  if (host.mount?.surface === "glance") return mountGlance(host, page);
  Object.assign(page.style, { overflow: "auto", boxSizing: "border-box", padding: "24px max(24px, calc((100% - 760px) / 2))" });
  if (host.mount?.surface === "detail") return mountDetail(host, page);
  mountList(host, page, host.mount?.surface === "checklist");
}

// A block on the person's home. The platform gives it a frame of its own: how wide is the person's choice, how tall the Manifest's
// `home_height`, and everything in it is this plugin's drawing. It reads like any other view, with the same grants.
function mountGlance(host, page) {
  const { scope } = host, doc = page.ownerDocument, svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg"), said = doc.createElement("button");
  Object.assign(page.style, { display: "grid", gridTemplateRows: "1fr auto", boxSizing: "border-box", height: "100%", padding: "10px 0" });
  svg.setAttribute("viewBox", "0 0 100 40"); svg.setAttribute("aria-hidden", "true");
  Object.assign(svg.style, { width: "100%", height: "100%", minHeight: "0" });
  // Pressing it opens the first note in this plugin's own page.
  let first;
  said.type = "button"; said.className = "mw-btn mw-btn--ghost mw-btn--sm"; said.style.justifySelf = "start";
  said.onclick = () => { if (first) host.openItem(host.pluginId, first.id, first.title); };
  page.append(svg, said);
  async function load(signal) {
    try {
      const { items } = await raceWithSignal(host.invokeAction({ capability_id: "com.example.notes.notes.list" }, { cursor: null }), signal);
      scope.assertCurrent(signal);
      // One stem for each note, as tall as its title is long.
      svg.replaceChildren(...items.slice(0, 12).map((note, index, all) => {
        const stem = doc.createElementNS("http://www.w3.org/2000/svg", "path"), x = (index + 1) * 100 / (all.length + 1), top = 34 - Math.min(26, 8 + note.title.length);
        stem.setAttribute("d", `M${x} 38C${x - 2} 28 ${x + 2} ${top + 8} ${x} ${top}`);
        stem.setAttribute("fill", "none"); stem.setAttribute("stroke", "currentColor"); stem.setAttribute("stroke-width", "1.6"); stem.setAttribute("stroke-linecap", "round");
        return stem;
      }));
      first = items[0];
      said.textContent = items.length ? t.text("notes.glance.count", { count: items.length }) : t.text("notes.list.empty");
    } catch (error) {
      if (scope.alive && !signal.aborted) molisWorkRequest.show(said, error);
    }
  }
  scope.whenVisible(signal => { void load(signal); return host.onRefresh(event => load(event.signal)); });
}

// The stage selects a note. The checklist keeps its own filter even when the selection changes.
function mountList(host, page, checklist) {
  const { scope } = host;
  page.innerHTML = checklist
    ? `<h2>${t("notes.checklist.title")}</h2>
       <label><input type="checkbox" data-pending> ${t("notes.checklist.pending")}</label>`
    : `<h2>${t("notes.main.title")}</h2>
       <button class="mw-btn mw-btn--primary" data-create>${t("notes.start.title")}</button>
       <button class="mw-btn mw-btn--secondary" data-open>${t("notes.checklist.title")}</button>`;
  const list = document.createElement("ul");
  const message = document.createElement("p");
  message.setAttribute("role", "status");
  page.append(list, message);
  if (!checklist) mountConversations(host, page.appendChild(document.createElement("section")));
  const filter = page.querySelector("[data-pending]");
  let selected, request = 0;

  function select(note) {
    selected = note?.id;
    if (note) host.root.dataset.assistantContext = JSON.stringify({ object: { kind: "sample_note", id: note.id, title: note.title } });
    else delete host.root.dataset.assistantContext;
  }

  function applyFilter() {
    for (const row of list.children) row.hidden = filter.checked && row.hasAttribute("data-dimmed");
    if (list.childElementCount) message.textContent = list.querySelector("li:not([hidden])") ? "" : t.text("notes.checklist.done");
  }

  function row(note) {
    const li = document.createElement("li"), label = document.createElement("label"), input = document.createElement("input");
    // One card: what flies when the person starts a platform move from it.
    li.setAttribute("data-mw-transfer-source", "");
    input.value = note.id;
    if (checklist) {
      // Processing is a local choice about the note, isolated by plugin and project to prevent cross-project collisions.
      const key = `processed:${host.pluginId}:${host.projectId()}:${note.id}`;
      input.type = "checkbox";
      input.checked = localStorage.getItem(key) === "1";
      li.toggleAttribute("data-dimmed", input.checked);
      input.onchange = () => {
        if (input.checked) localStorage.setItem(key, "1");
        else localStorage.removeItem(key);
        li.toggleAttribute("data-dimmed", input.checked);
        applyFilter();
      };
    } else {
      input.type = "radio";
      input.name = "note";
      input.dataset.noteId = note.id;
      input.checked = note.id === selected;
      input.onchange = () => select(note);
    }
    label.append(input, " ", note.title);
    li.append(label);
    return li;
  }

  async function load(signal, firstPage) {
    const current = ++request;
    try {
      const notes = [];
      let cursor = null;
      do {
        const result = checklist
          ? await raceWithSignal(host.invokeAction({ capability_id: "com.example.notes.notes.list" }, { cursor }), signal)
          : cursor === null && firstPage ? firstPage
          : (await host.view.readData({ input: cursor === null ? {} : { cursor }, signal })).data;
        scope.assertCurrent(signal);
        if (request !== current) return;
        notes.push(...result.items);
        cursor = result.next_cursor;
      } while (cursor !== null);
      if (!checklist) select(notes.find(note => note.id === selected) ?? notes[0]);
      const focused = list.querySelector("input:focus")?.value;
      list.replaceChildren(...notes.map(row));
      message.textContent = notes.length ? "" : t.text("notes.list.empty");
      if (checklist) applyFilter();
      if (focused) [...list.querySelectorAll("input")].find(input => input.value === focused)?.focus({ preventScroll: true });
    } catch (error) {
      if (!scope.alive || signal.aborted || current !== request) return;
      list.replaceChildren();
      if (!checklist) select(null);
      molisWorkRequest.show(message, error);
    }
  }

  if (checklist) {
    const filterKey = "pending:" + host.placeKey;
    filter.checked = localStorage.getItem(filterKey) === "1";
    filter.onchange = () => {
      localStorage.setItem(filterKey, filter.checked ? "1" : "0");
      applyFilter();
    };
  } else {
    page.querySelector("[data-open]").onclick = () =>
      host.messages.send({ type: "molis:side-open", tab: "plugin", view: host.pluginId + "/checklist" });
    const create = page.querySelector("[data-create]");
    create.onclick = async () => {
      create.disabled = true;
      try {
        const { note } = await host.invokeAction({ capability_id: "com.example.notes.notes.create" }, {});
        scope.assertCurrent();
        select(note);
        await load(scope.signal);
      } catch (error) {
        if (scope.alive) molisWorkRequest.show(message, error);
      } finally {
        if (scope.alive) create.disabled = false;
      }
    };
  }
  // Only the stage declares an initial query. A later visit reads the current installation again.
  let initial = checklist ? undefined : host.view.initial.data;
  scope.whenVisible(signal => {
    void load(signal, initial);
    initial = undefined;
    return host.onRefresh(event => load(event.signal));
  });
}

function mountDetail(host, page) {
  const { scope, messages } = host;
  let epoch = -1, id, request = 0, visible;
  async function read(signal) {
    const asked = id, at = epoch, current = ++request;
    if (!asked) return;
    // A → B → A may have the same id again. Discard late failures as well as late answers.
    const matches = () => asked === id && at === epoch && current === request;
    try {
      const note = await raceWithSignal(host.invokeAction({ capability_id: "com.example.notes.notes.read" }, { subject_id: asked }), signal);
      scope.assertCurrent(signal);
      if (!matches() || note.subject.kind !== "sample_note" || note.subject.id !== asked) return;
      const title = page.ownerDocument.createElement("h2"), reference = page.ownerDocument.createElement("p");
      title.textContent = note.title;
      reference.textContent = t.text("notes.detail.reference", { id: asked });
      page.replaceChildren(title, reference);
    } catch (error) {
      if (scope.alive && !signal.aborted && matches()) molisWorkRequest.show(page, error);
    }
  }

  scope.own(messages.listen(message => {
    if (message.type !== "molis:side-context" || message.context_epoch <= epoch) return;
    epoch = message.context_epoch;
    const context = message.context;
    id = context?.plugin_id === host.pluginId && context.object_ref.kind === "sample_note" ? context.object_ref.id : null;
    page.textContent = id ? t.text("notes.detail.loading") : t.text("notes.detail.select");
    if (visible && !visible.aborted) void read(visible);
  }));
  scope.whenVisible(signal => {
    visible = signal;
    void read(signal);
    return host.onRefresh(({ signal, target }) => {
      if (target?.subjects && !target.subjects.some(subject => subject.kind === "sample_note" && subject.id === id)) return;
      return read(signal);
    });
  });
  messages.send({ type: "molis:side-ready" });
}
