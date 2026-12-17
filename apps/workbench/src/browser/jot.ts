import { PERSONAL_SPACE_PROJECT_ID as PERSONAL } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { PLATFORM_RECEIVE_STATION } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readClientPluginDirectory, readClientPluginTitles } from "../client-directory.js";
import { createContextApi, newRequestId } from "./contextual/api.js";
import { enablePlugin, spacePlugins } from "./enable-plugin.js";
import type { BarMenus } from "./shell/bar-menus.js";
import type { createPlacement } from "./shell/placement.js";

/**
 * 「记一句」 (src/jot.ts draws it): a sentence into the personal space, from its home or from a project without leaving it. Where it can
 * go is what Manifests declare (`sentence_intake` of the page's plugin directory); it is created by the plugin's own entry through the
 * personal space's `/api/contextual/create`, as from anywhere else, and its owner's undo takes it back. What the person typed is sent
 * and kept exactly (decision 91): a sentence that was not saved stays in the field, also when the panel is closed and opened again.
 */
interface Place { plugin: string; intake: string; name: string; on: boolean }

/** Where the last one went, and the sentence not saved yet: both the account's own (browser/account-cache.ts). */
const LAST = "molis.home-action:jot-to", DRAFT = "molis.jot-draft";
const stored = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const store = (key: string, value: string) => {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch { /* Storage may be blocked: the field itself still holds the words. */ }
};

/** A write that may or may not have happened. */
const UNSURE = ["ui_host.outcome_unknown", "ui_host.invalid_response", "actions.outcome_unknown"];

const api = createContextApi(path => "/projects/" + encodeURIComponent(PERSONAL) + path);
const card: ReturnType<typeof createPlacement>["card"] = (...args) =>
  (globalThis as unknown as { molisPlacement: ReturnType<typeof createPlacement> }).molisPlacement.card(...args);

/** The person's own words, line by line, written in this space; taken from no object, so none is named for an owner to quote. */
const focusOf = (text: string): SurfaceFocus => {
  const lines = text.split("\n");
  return { context_id: "jot", plugin_id: "home", activity: "editing", granularity: lines.length > 1 ? "blocks" : "block",
    object: { kind: "project", id: document.body.dataset.projectId || PERSONAL }, targets: lines.map(line => ({ kind: "block", role: "paragraph", text: line })) };
};

const readBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

function bindJot(form: HTMLFormElement, saved?: () => void) {
  const text = form.querySelector<HTMLTextAreaElement>("[data-jot-text]")!, to = form.querySelector<HTMLSelectElement>("[data-jot-to]")!;
  const note = form.querySelector<HTMLElement>("[data-jot-note]")!;
  const lifetime = new AbortController(), { signal } = lifetime;
  let mine: Set<string> | undefined, reading: Promise<void> | undefined, turning: Promise<void> | undefined, saving = false;
  /** One sentence to one place is one request: sent again after a lost reply, its owner still makes it once. */
  let sent = { id: "", words: "" };

  const tell = (words = "") => {
    delete note.dataset.tone;
    note.textContent = words;
  };
  const fail = (lead: string, error?: unknown) => {
    note.dataset.tone = "error";
    note.textContent = lead;
    if (error) {
      const why = document.createElement("span");
      molisWorkRequest.show(why, error);
      note.append(" ", why);
    }
    // The panel was closed while it was being saved: the person is told where they are now.
    if (!form.checkVisibility()) card(lead, error, [], "error");
  };

  const places = (): Place[] => {
    const names = readClientPluginTitles(document);
    return readClientPluginDirectory(document).flatMap(({ id, sentence_intake: intake }) => intake ? [{ plugin: id, intake, name: names[id] ?? id, on: mine?.has(id) ?? true }] : []);
  };
  const chosen = () => places().find(place => place.plugin === to.value);
  const paint = () => {
    const list = places(), off = list.filter(place => !place.on);
    const option = (place: Place) => new Option(place.name, place.plugin);
    const group = document.createElement("optgroup");
    group.label = t.text("workbench.jot.off-group");
    group.append(...off.map(option));
    to.replaceChildren(...list.filter(place => place.on).map(option), ...(off.length ? [group] : []));
    const last = stored(LAST);
    to.value = (list.find(place => place.plugin === last) ?? list.find(place => place.on) ?? list[0])?.plugin ?? "";
  };
  /** The place the next sentence goes to is still off: said before it is turned on by saving. */
  const hint = () => {
    const place = chosen();
    if (!place || place.on) { tell(); return; }
    tell(t.text("workbench.jot.turns-on", { plugin: place.name }));
    note.dataset.tone = "off";
  };
  const load = () => reading ??= spacePlugins(PERSONAL, signal).then(space => {
    mine = new Set(space?.plugins);
    paint();
    if (!turning && (!note.textContent || note.dataset.tone === "off")) hint();
  }).catch(error => { reading = undefined; throw error; });
  /** The first use of the field reads which places are on. A failed read is tried again, and said, when the sentence is saved. */
  const use = () => void load().catch(() => undefined);

  const turnOn = (place: Place) => turning ??= (async () => {
    tell(t.text("workbench.jot.turning-on", { plugin: place.name }));
    try {
      await enablePlugin(PERSONAL, place.plugin);
      mine?.add(place.plugin);
      paint();
      tell(t.text("workbench.jot.turned-on", { plugin: place.name }));
    } finally { turning = undefined; }
  })();

  const write = (words: string) => {
    text.value = words;
    text.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const receipt = (place: Place, words: string, token?: string) => card(t.text("workbench.jot.saved", { plugin: place.name }), "", token ? [{
    label: t.text("common.control.undo"),
    async run() {
      const spent = token!;
      token = undefined;
      try {
        await api.undo(spent);
        if (!text.value) write(words);
        card(t.text("workbench.context-bus.undone"), "", [], "done");
      } catch (error) { card(t.text("workbench.context-bus.could-not-undo"), error, [], "error"); }
    },
  }] : [], "done", () => { if (token) void api.dismissUndo(token); });

  const save = async () => {
    const words = text.value.trim();
    if (saving || !words) return;
    saving = true;
    text.readOnly = to.disabled = true;
    form.setAttribute("aria-busy", "true");
    try {
      await load();
      await turning;
      const place = chosen();
      if (!place) { fail(t.text("workbench.jot.nowhere")); return; }
      if (!place.on) await turnOn(place);
      const key = place.plugin + "\n" + words;
      if (sent.words !== key) sent = { id: newRequestId(), words: key };
      const made = await api.create({ focus: focusOf(words), intake_id: place.intake, request_id: sent.id });
      if (!made.created) { fail(t.text("workbench.jot.needs-more", { plugin: place.name })); return; }
      sent.words = "";
      write("");
      tell();
      receipt(place, words, made.undo_token);
      saved?.();
    } catch (error) {
      if (signal.aborted) return;
      // No answer came, so it may have been kept. The same sentence goes with the same request, and its owner keeps it once.
      if (UNSURE.includes((error as { code?: string }).code ?? "")) fail(t.text("workbench.jot.unsure"));
      else fail(t.text("workbench.jot.kept"), error);
    } finally {
      saving = text.readOnly = to.disabled = false;
      form.removeAttribute("aria-busy");
    }
  };

  form.addEventListener("submit", event => event.preventDefault(), { signal });
  form.addEventListener("focusin", use, { signal });
  text.addEventListener("input", () => {
    store(DRAFT, text.value);
    if (note.textContent && note.dataset.tone !== "off") hint();
  }, { signal });
  text.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void save();
  }, { signal });
  to.addEventListener("change", async () => {
    store(LAST, to.value);
    try {
      await turning;
      const place = chosen();
      if (place && !place.on) await turnOn(place);
      else hint();
    } catch (error) { if (!signal.aborted) fail("", error); }
  }, { signal });
  paint();
  text.value = stored(DRAFT) ?? "";
  const refresh = () => {
    reading = undefined;
    use();
  };
  /** `refresh`: the panel opened, read which places are on. `changed`: the space's plugins did, read again only what was read. */
  return { signal, fail, refresh, changed: () => { if (mine) refresh(); }, dispose: () => lifetime.abort() };
}

/** The line on the personal space's home. Its files go to the Shelf, which opens with them. */
export function bindJotLine(root: HTMLElement): () => void {
  const form = root.querySelector<HTMLFormElement>("[data-jot]");
  if (!form) return () => {};
  const files = form.querySelector<HTMLButtonElement>("[data-jot-files]")!, pick = form.querySelector<HTMLInputElement>("[data-jot-pick]")!;
  const jot = bindJot(form), { signal } = jot;
  files.addEventListener("click", () => pick.click(), { signal });
  pick.addEventListener("change", () => void window.molisBusy!(files, async () => {
    const chosen = [...pick.files ?? []];
    pick.value = "";
    let kept = 0;
    for (const file of chosen) {
      try {
        await molisWorkRequest("/api/platform/shelf/items", { body: { filename: file.name, mime: file.type, bytes_base64: await readBase64(file) } });
        kept += 1;
      } catch (error) { jot.fail(file.name, error); }
    }
    if (!kept) return;
    globalThis.molisWorkOpenPlugin?.(PLATFORM_RECEIVE_STATION);
    card(t.text("workbench.jot.shelved"), "", [], "done");
  }), { signal });
  document.addEventListener("molis-work:plugins-changed", jot.changed, { signal });
  return jot.dispose;
}

/** In a project: the panel over the 项目 circle. Nothing is read before it opens. */
export function mountJotPanel(menus: BarMenus): void {
  const form = document.querySelector<HTMLFormElement>('[data-bar-panel="jot"] [data-jot]');
  let jot: ReturnType<typeof bindJot> | undefined;
  if (form) menus.on("jot", { opened: () => (jot ??= bindJot(form, () => { if (menus.isOpen("jot")) menus.close(true); })).refresh() });
}
